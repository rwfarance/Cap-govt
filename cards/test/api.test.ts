import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPin } from "../src/auth";
import { LIMITS } from "../src/worker";

const MASTER = "5550100200300"; // made-up test master number (matches vitest.config.ts)
const PIN = "test-master-pin-001";
// A tiny JPEG (header only is enough: the Worker checks the first bytes and the size).
const JPEG_B64 = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01));

let ipCounter = 0;
const newIp = () => `203.0.113.${++ipCounter}`;

async function call(path: string, opts: { method?: string; body?: unknown; token?: string; ip?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "CF-Connecting-IP": opts.ip ?? newIp(), ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await exports.default.fetch(
    new Request(`https://cards.capgov.workers.dev${path}`, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers,
      body: opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
    }),
  );
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}

function card(code: string, extra: Record<string, unknown> = {}) {
  return { code, full_name: "Test Member", rank: "citizen", dob: "2012-05-17", registered: "2026-11-11", renewed: null, ...extra };
}

let codeCounter = 1000000000000;
const newCode = () => String(++codeCounter);

async function masterToken(): Promise<string> {
  const r = await call("/api/login", { body: { code: MASTER, pin: PIN } });
  expect(r.status).toBe(200);
  return r.json.token;
}

beforeAll(async () => {
  await env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('pin', ?), ('pin_ver', '1')").bind(await hashPin(PIN)).run();
});

describe("pages", () => {
  it("serves the page with security headers, and its script", async () => {
    const r = await call("/");
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(r.headers.get("X-Frame-Options")).toBe("DENY");
    const js = /\/app\.[0-9a-f]+\.js/.exec(r.text)![0];
    const s = await call(js);
    expect(s.status).toBe(200);
    expect(s.headers.get("Content-Type")).toContain("javascript");
    expect((await call("/nope")).status).toBe(404);
    expect((await call("/robots.txt")).text).toContain("Disallow: /");
  });
});

describe("making a card (anyone)", () => {
  it("creates a card and signs its maker in", async () => {
    const code = newCode();
    const r = await call("/api/cards", { body: { ...card(code), photo: JPEG_B64 } });
    expect(r.status).toBe(201);
    expect(r.json.card).toMatchObject({ code, full_name: "Test Member", has_photo: true });
    const me = await call("/api/me", { token: r.json.token });
    expect(me.json).toMatchObject({ role: "member", card: { code } });
    const photo = await call("/api/me/photo", { token: r.json.token });
    expect(photo.json.photo).toBe(JPEG_B64);
  });

  it("refuses a number that is taken, and the master number", async () => {
    const code = newCode();
    expect((await call("/api/cards", { body: card(code) })).status).toBe(201);
    const again = await call("/api/cards", { body: card(code) });
    expect(again.status).toBe(409);
    expect(again.json.fields.code).toContain("taken");
    const master = await call("/api/cards", { body: card(MASTER) });
    expect(master.status).toBe(409);
    expect(master.json.error).toBe(again.json.error); // no hint that it's the master number
  });

  it("reports each bad field", async () => {
    const r = await call("/api/cards", { body: { code: "12", full_name: "", rank: "king", dob: "nope", registered: "2026-11-11" } });
    expect(r.status).toBe(400);
    expect(Object.keys(r.json.fields).sort()).toEqual(["code", "dob", "full_name", "rank"]);
  });

  it("only takes JPEG photos under the size limit", async () => {
    const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0));
    expect((await call("/api/cards", { body: { ...card(newCode()), photo: png } })).status).toBe(400);
    expect((await call("/api/cards", { body: { ...card(newCode()), photo: "not base64!" } })).status).toBe(400);
    const big = "/9j/" + "A".repeat(1_400_000);
    expect((await call("/api/cards", { body: { ...card(newCode()), photo: big } })).status).toBe(400);
  });

  it("limits how many cards one address can make in a day", async () => {
    const ip = newIp();
    for (let i = 0; i < LIMITS.maxMade; i++) expect((await call("/api/cards", { body: card(newCode()), ip })).status).toBe(201);
    expect((await call("/api/cards", { body: card(newCode()), ip })).status).toBe(429);
  });
});

describe("signing in", () => {
  it("opens a card with its number (spaces allowed) and refuses unknown numbers", async () => {
    const code = newCode();
    await call("/api/cards", { body: card(code) });
    const r = await call("/api/login", { body: { code: `${code.slice(0, 4)} ${code.slice(4)}` } });
    expect(r.json).toMatchObject({ role: "member", card: { code } });
    expect((await call("/api/login", { body: { code: "9999999999999" } })).status).toBe(404);
    expect((await call("/api/login", { body: { code: "123" } })).status).toBe(400);
  });

  it("asks for the PIN on the master number and checks it", async () => {
    expect((await call("/api/login", { body: { code: MASTER } })).json).toEqual({ needPin: true });
    expect((await call("/api/login", { body: { code: MASTER, pin: "wrong-pin-000000" } })).status).toBe(401);
    expect((await call("/api/login", { body: { code: MASTER, pin: PIN } })).json.role).toBe("master");
  });

  it("locks an address out after too many wrong tries", async () => {
    const ip = newIp();
    for (let i = 0; i < LIMITS.maxFails; i++) expect((await call("/api/login", { body: { code: "9999999999999" }, ip })).status).toBe(404);
    expect((await call("/api/login", { body: { code: MASTER, pin: PIN }, ip })).status).toBe(429);
    expect((await call("/api/login", { body: { code: MASTER, pin: PIN } })).status).toBe(200); // other addresses unaffected
  });

  it("refuses requests from other sites and bad tokens", async () => {
    expect((await call("/api/login", { body: { code: MASTER }, headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect((await call("/api/me", { token: "v1.abc.def" })).status).toBe(401);
    expect((await call("/api/me")).status).toBe(401);
  });

  it("refuses oversized requests", async () => {
    expect((await call("/api/login", { body: "x".repeat(LIMITS.maxBodyBytes + 10) })).status).toBe(413);
  });
});

describe("master", () => {
  it("is the only one who sees, changes and deletes every card", async () => {
    const code = newCode();
    const made = await call("/api/cards", { body: { ...card(code), photo: JPEG_B64 } });
    const member = made.json.token;
    expect((await call("/api/admin/cards", { token: member })).status).toBe(403);
    expect((await call("/api/admin/delete", { token: member, body: { code } })).status).toBe(403);

    const token = await masterToken();
    const list = await call("/api/admin/cards", { token });
    expect(list.json.cards.some((c: { code: string }) => c.code === code)).toBe(true);
    expect(list.text).not.toContain(JPEG_B64); // the list never carries photos
    expect((await call("/api/admin/photo", { token, body: { code } })).json.photo).toBe(JPEG_B64);

    // Change rank, renewal and number; keep the photo.
    const moved = newCode();
    const saved = await call("/api/admin/save", { token, body: { ...card(moved, { rank: "treasurer", renewed: "2027-05-11" }), original_code: code } });
    expect(saved.json.card).toMatchObject({ code: moved, rank: "treasurer", renewed: "2027-05-11", has_photo: true });
    // The old number's session no longer opens anything.
    expect((await call("/api/me", { token: member })).status).toBe(401);
    // Remove the photo.
    expect((await call("/api/admin/save", { token, body: { ...card(moved), original_code: moved, photo: null } })).json.card.has_photo).toBe(false);
    // The master may use the master number for the Founder's own card.
    const founder = await call("/api/admin/save", { token, body: { ...card(MASTER, { rank: "founder" }), original_code: null } });
    expect([201, 409]).toContain(founder.status);
    expect((await call("/api/admin/delete", { token, body: { code: moved } })).json.deleted).toBe(moved);
    expect((await call("/api/admin/delete", { token, body: { code: moved } })).status).toBe(404);
  });

  it("changes the PIN and signs out older master sessions", async () => {
    const old = await masterToken();
    expect((await call("/api/admin/pin", { token: old, body: { current: "wrong-pin-000000", next: "another-pin-0001" } })).status).toBe(401);
    expect((await call("/api/admin/pin", { token: old, body: { current: PIN, next: "short" } })).status).toBe(400);
    const changed = await call("/api/admin/pin", { token: old, body: { current: PIN, next: "another-pin-0001" } });
    expect(changed.status).toBe(200);
    expect((await call("/api/admin/cards", { token: old })).status).toBe(401);
    expect((await call("/api/admin/cards", { token: changed.json.token })).status).toBe(200);
    expect((await call("/api/login", { body: { code: MASTER, pin: PIN } })).status).toBe(401);
    // Put it back for other tests.
    expect((await call("/api/admin/pin", { token: changed.json.token, body: { current: "another-pin-0001", next: PIN } })).status).toBe(200);
  });
});
