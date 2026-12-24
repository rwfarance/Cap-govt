import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { hashPin } from "../src/auth";
import worker, { LIMITS, rateKey } from "../src/worker";
import { fakeJpeg, toBase64, type FakeJpegOptions } from "./jpeg-fixture";

const MASTER = "5550100200300"; // made-up test master number (matches vitest.config.ts)
const PIN = "test-master-pin-001";
const MPIN = "member-pin-01"; // every test member's PIN
/** A base64 JPEG the Worker accepts (or not, depending on the options). The image data isn't decoded. */
const jpeg = (opts: FakeJpegOptions = {}) => toBase64(fakeJpeg(opts));
const JPEG_B64 = jpeg();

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

/** Makes a card and types the emailed code (123456, see home-stub.js), as its maker does. Answers with the sign-in, or the refusal. */
async function makeAndVerify(fields: Record<string, unknown>, ip?: string) {
  const r = await call("/api/cards", { body: fields, ip });
  if (r.status !== 201) return r;
  const s = await call("/api/login", { body: { code: fields.code, pin: fields.pin, emailCode: "123456" } });
  return { ...r, json: s.json };
}

function card(code: string, extra: Record<string, unknown> = {}) {
  return { code, full_name: "Test Member", rank: "citizen", dob: "2012-05-17", registered: "2026-11-11", renewed: null, pin: MPIN, email: "member@example.com", ...extra };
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
  it("opens at its new address once MOVED_TO is set, and keeps its API", async () => {
    const moved = { ...env, MOVED_TO: "https://new.example/cards/" };
    const page = await worker.fetch(new Request("https://cards.test/"), moved);
    expect([page.status, page.headers.get("Location")]).toEqual([302, "https://new.example/cards/"]);
    expect((await worker.fetch(new Request("https://cards.test/api/me"), moved)).status).toBe(401);
  });

  it("serves the page with security headers, and its script", async () => {
    const r = await call("/");
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(r.headers.get("X-Frame-Options")).toBe("DENY");
    const js = `/${/app\.[0-9a-f]+\.js/.exec(r.text)![0]}`;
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
    const r = await makeAndVerify({ ...card(code), photo: JPEG_B64 });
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

  it("only takes the kind of photo the page makes", async () => {
    const status = async (photo: string) => (await call("/api/cards", { body: { ...card(newCode()), photo } })).status;
    expect(await status(btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0)))).toBe(400); // PNG
    expect(await status("not base64!")).toBe(400);
    expect(await status(btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01)))).toBe(400); // no frame header
    expect(await status(jpeg({ w: 640, h: 480 }))).toBe(400); // wrong size
    expect(await status(jpeg({ components: 4 }))).toBe(400); // CMYK
    expect(await status(jpeg({ marker: 0xc3 }))).toBe(400); // lossless JPEG
    expect(await status(jpeg({ noTables: true }))).toBe(400); // no quantization/Huffman tables
    expect(await status(jpeg({ headerOnly: true }))).toBe(400); // stops after the frame header
    expect(await status(jpeg({ noEnd: true }))).toBe(400); // cut off before the end-of-image marker
    expect(await status(JPEG_B64.slice(0, -4) + "A".repeat(400_000))).toBe(400); // over the size cap
    expect(await status(jpeg({ marker: 0xc2 }))).toBe(201); // progressive is fine
  });

  it("refuses Exif rotation anywhere before the image data, and accepts Exif without one (Safari)", async () => {
    const status = async (photo: string) => (await call("/api/cards", { body: { ...card(newCode()), photo } })).status;
    expect(await status(jpeg({ exif: {} }))).toBe(201); // Safari: Exif with no Orientation tag
    expect(await status(jpeg({ exif: { orientation: 1, littleEndian: true } }))).toBe(201); // upright
    expect(await status(jpeg({ exif: { orientation: 6 } }))).toBe(400);
    expect(await status(jpeg({ exif: { orientation: 8, littleEndian: true } }))).toBe(400);
    expect(await status(jpeg({ exif: { orientation: 6, afterFrame: true } }))).toBe(400); // after the frame header
    expect(await status(jpeg({ exif: { orientation: 1, broken: true } }))).toBe(400); // unreadable Exif
    expect(await status(jpeg({ exif: { orientation: 6, padByte: 0xff } }))).toBe(400); // browsers ignore the pad byte
  });

  it("limits how many cards one address can make in a day", async () => {
    const ip = newIp();
    for (let i = 0; i < LIMITS.maxMade; i++) expect((await call("/api/cards", { body: card(newCode()), ip })).status).toBe(201);
    expect((await call("/api/cards", { body: card(newCode()), ip })).status).toBe(429);
  });

  it("never goes over the limit when requests arrive all at once", async () => {
    const ip = newIp();
    const statuses = await Promise.all(Array.from({ length: LIMITS.maxMade + 20 }, () => call("/api/cards", { body: card(newCode()), ip }).then((r) => r.status)));
    const made = statuses.filter((s) => s === 201).length;
    expect(made).toBeGreaterThan(0);
    expect(made).toBeLessThanOrEqual(LIMITS.maxMade);
    expect(statuses.every((s) => s === 201 || s === 429)).toBe(true);
  });

  it("counts an IPv6 /64 as one address", async () => {
    expect(rateKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(rateKey("2001:0db8:0001:0002:ffff:0:0:9")).toBe("2001:db8:1:2::/64");
    expect(rateKey("2001:db8::5")).toBe("2001:db8:0:0::/64");
    expect(rateKey("::ffff:198.51.100.7")).toBe("198.51.100.7");
    expect(rateKey("198.51.100.7")).toBe("198.51.100.7");
    for (let i = 1; i <= LIMITS.maxFails; i++) {
      expect((await call("/api/login", { body: { code: "9999999999999" }, ip: `2001:db8:77:1::${i.toString(16)}` })).status).toBe(404);
    }
    expect((await call("/api/login", { body: { code: "9999999999999" }, ip: "2001:db8:77:1:ffff::99" })).status).toBe(429);
  });

  const today = () => new Date().toISOString().slice(0, 10);
  const setToday = (cards: number, bytes: number) =>
    env.DB.prepare("INSERT INTO daily (day, cards, bytes) VALUES (?1, ?2, ?3) ON CONFLICT (day) DO UPDATE SET cards = ?2, bytes = ?3").bind(today(), cards, bytes).run();

  it("stops all public cards for the day after the global cap", async () => {
    await setToday(LIMITS.maxMadeGlobal, 0);
    const ip = newIp();
    const r = await call("/api/cards", { body: card(newCode()), ip });
    expect(r.status).toBe(429);
    expect(r.json.error).toContain("all the cards it can today");
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM made WHERE ip = ?").bind(ip).first<{ n: number }>())!;
    expect(n).toBe(0); // the address's own count is given back
    await setToday(0, 0);
  });

  it("stops public photos for the day once their storage budget is used", async () => {
    await setToday(0, LIMITS.maxMadeBytes - 100);
    const r = await call("/api/cards", { body: { ...card(newCode()), photo: JPEG_B64 } });
    expect(r.status).toBe(429);
    expect(r.json.error).toContain("all the cards it can today");
    expect((await call("/api/cards", { body: card(newCode()) })).status).toBe(201); // a card without a photo still fits
    await setToday(0, 0);
  });

  it("gives back today's count when a card isn't made", async () => {
    await setToday(5, 1000);
    const code = newCode();
    expect((await call("/api/cards", { body: { ...card(code), photo: JPEG_B64 } })).status).toBe(201);
    expect((await call("/api/cards", { body: { ...card(code), photo: JPEG_B64 } })).status).toBe(409); // taken
    expect((await call("/api/cards", { body: card(MASTER) })).status).toBe(409);
    const row = (await env.DB.prepare("SELECT cards, bytes FROM daily WHERE day = ?").bind(today()).first<{ cards: number; bytes: number }>())!;
    expect(row).toEqual({ cards: 6, bytes: 1000 + JPEG_B64.length });
    await setToday(0, 0);
  });

  it("stops public cards when the database nears the Free plan's size, and keeps sign-ins working", async () => {
    const saved = LIMITS.publicDbBytes;
    LIMITS.publicDbBytes = 1;
    try {
      const ip = newIp();
      const r = await call("/api/cards", { body: card(newCode()), ip });
      expect(r.status).toBe(507);
      expect(r.json.error).toContain("full");
      const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM made WHERE ip = ?").bind(ip).first<{ n: number }>())!;
      expect(n).toBe(0); // checked before the card is booked
      expect((await call("/api/login", { body: { code: MASTER, pin: PIN } })).status).toBe(200);
    } finally {
      LIMITS.publicDbBytes = saved;
    }
  });

  it("locks out an address that keeps making refused cards, after which nothing is written", async () => {
    const ip = newIp();
    for (let i = 0; i < LIMITS.maxMade; i++) expect((await call("/api/cards", { body: card(newCode()), ip })).status).toBe(201);
    const statuses: number[] = [];
    for (let i = 0; i < LIMITS.maxFails + 15; i++) statuses.push((await call("/api/cards", { body: card(newCode()), ip })).status);
    expect(statuses.every((st) => st === 429)).toBe(true);
    const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ip = ?`).bind(ip).first<{ n: number }>())!.n;
    expect(await count("fails")).toBe(LIMITS.maxFails); // each refusal counted, then refused before any write
    expect(await count("made")).toBe(LIMITS.maxMade);
  });
});

describe("signing in", () => {
  it("opens a card with its number (spaces allowed) and refuses unknown numbers", async () => {
    const code = newCode();
    await makeAndVerify(card(code));
    const r = await call("/api/login", { body: { code: `${code.slice(0, 4)} ${code.slice(4)}`, pin: MPIN } });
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

  it("writes nothing for tries refused while locked out", async () => {
    const ip = newIp();
    for (let i = 0; i < LIMITS.maxFails; i++) await call("/api/login", { body: { code: "9999999999999" }, ip });
    for (let i = 0; i < 25; i++) expect((await call("/api/login", { body: { code: "9999999999999" }, ip })).status).toBe(429);
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM fails WHERE ip = ?").bind(ip).first<{ n: number }>())!;
    expect(n).toBe(LIMITS.maxFails);
  });

  it("checks no more than the limit when wrong PINs arrive all at once", async () => {
    const ip = newIp();
    const statuses = await Promise.all(Array.from({ length: 30 }, (_, i) => call("/api/login", { body: { code: MASTER, pin: `wrong-pin-${i}-xxxxx` }, ip }).then((r) => r.status)));
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(LIMITS.maxFails);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(30 - LIMITS.maxFails);
  });

  it("checks nothing when a try can't be recorded (fails closed)", async () => {
    await env.DB.prepare("ALTER TABLE fails RENAME TO fails_off").run();
    try {
      const r = await call("/api/login", { body: { code: MASTER, pin: PIN } });
      expect(r.status).toBe(503);
      expect(r.json.token).toBeUndefined();
    } finally {
      await env.DB.prepare("ALTER TABLE fails_off RENAME TO fails").run();
    }
  });

  it("doesn't count successful sign-ins against the address", async () => {
    const ip = newIp();
    for (let i = 0; i < LIMITS.maxFails + 5; i++) expect((await call("/api/login", { body: { code: MASTER, pin: PIN }, ip })).status).toBe(200);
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

describe("members' PINs", () => {
  const make = async (extra = {}) => {
    const code = newCode();
    const r = await makeAndVerify(card(code, extra));
    expect(r.status).toBe(201);
    return { code, token: r.json.token as string };
  };
  const login = (code: string, more: Record<string, unknown> = {}, ip?: string) => call("/api/login", { body: { code, ...more }, ip });
  const idOf = async (code: string) => (await env.DB.prepare("SELECT card_id FROM cards WHERE code = ?").bind(code).first<{ card_id: string }>())!.card_id;

  it("never opens a card with the number alone", async () => {
    const { code } = await make();
    expect((await login(code)).json).toEqual({ needPin: true });
    const wrong = await login(code, { pin: "not-the-pin" });
    expect(wrong.status).toBe(401);
    expect(wrong.json.token).toBeUndefined();
    expect((await login(code, { newPin: "attacker-pin" })).json).toEqual({ needPin: true }); // can't replace a PIN
    expect((await login(code, { pin: MPIN })).json.card.code).toBe(code);
  });

  it("needs a sensible PIN to make a card", async () => {
    const code = "4821930576142";
    for (const pin of [undefined, "", "short", "11111111", "12345678", "87654321", code.slice(0, 8), "x".repeat(129)]) {
      const r = await call("/api/cards", { body: card(code, { pin }) });
      expect(r.status).toBe(400);
      expect(r.json.fields.pin).toBeTruthy();
    }
  });

  it("lets a card without a PIN choose one, once", async () => {
    const code = newCode();
    const now = Date.now();
    // A card made by the Worker from before migration 0004: no id, no PIN.
    await env.DB.prepare("INSERT INTO cards (code, full_name, rank, dob, registered, created, updated) VALUES (?, 'Old Card', 'citizen', '2010-01-01', '2026-01-01', ?, ?)").bind(code, now, now).run();
    expect((await login(code)).json).toEqual({ needNewPin: true });
    expect((await login(code, { newPin: "short" })).status).toBe(400);
    const both = await Promise.all(["first-pin-1", "second-pin-2"].map((newPin) => login(code, { newPin })));
    expect(both.filter((r) => r.json.token).length).toBe(1);
    expect((await login(code)).json).toEqual({ needPin: true });
  });

  it("stops guessing at one card from many addresses, and leaves other cards alone", async () => {
    const { code } = await make();
    const other = await make();
    const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => login(code, { pin: `wrong-guess-${i}` })));
    expect(tries.filter((r) => r.status === 401).length).toBe(LIMITS.maxPinFails);
    expect(tries.filter((r) => r.status === 429).length).toBe(12 - LIMITS.maxPinFails);
    expect((await login(code, { pin: MPIN })).status).toBe(429);
    expect((await login(other.code, { pin: MPIN })).status).toBe(200);
  });

  it("changes your own PIN and ends your other sessions", async () => {
    const { code, token } = await make();
    expect((await call("/api/me/pin", { token, body: { current: "wrong-pin-1", next: "brand-new-pin" } })).status).toBe(401);
    expect((await call("/api/me/pin", { token, body: { current: MPIN, next: "123" } })).status).toBe(400);
    const r = await call("/api/me/pin", { token, body: { current: MPIN, next: "brand-new-pin" } });
    expect(r.status).toBe(200);
    expect((await call("/api/me", { token })).status).toBe(401);
    expect((await call("/api/me", { token: r.json.token })).json.card.code).toBe(code);
    expect((await login(code, { pin: MPIN })).status).toBe(401);
    expect((await login(code, { pin: "brand-new-pin" })).status).toBe(200);
  });

  it("lets only the master reset a PIN, which ends the member's sessions", async () => {
    const { code, token } = await make();
    expect((await call("/api/admin/reset-pin", { token, body: { code } })).status).toBe(403);
    const m = await masterToken();
    expect((await call("/api/admin/reset-pin", { token: m, body: { code } })).json).toEqual({ reset: code });
    expect((await call("/api/me", { token })).status).toBe(401);
    expect((await login(code)).json).toEqual({ needNewPin: true });
    expect((await call("/api/admin/reset-pin", { token: m, body: { code: newCode() } })).status).toBe(404);
  });

  it("gives a reused number a new id, and nothing of the old card's", async () => {
    const { code, token } = await make();
    const id = await idOf(code);
    await login(code, { pin: "wrong-guess-1" });
    await call("/api/admin/delete", { token: await masterToken(), body: { code } });
    expect(await env.DB.prepare("SELECT 1 FROM pins WHERE card_id = ?1 UNION SELECT 1 FROM pin_fails WHERE card_id = ?1").bind(id).first()).toBeNull();
    expect((await call("/api/cards", { body: card(code, { pin: "someone-else" }) })).status).toBe(201);
    expect(await idOf(code)).not.toBe(id);
    expect((await call("/api/me", { token })).status).toBe(401);
  });

  it("keeps PIN hashes and tags out of every answer", async () => {
    const { code } = await make();
    const m = await masterToken();
    const row = (await env.DB.prepare("SELECT hash, tag FROM pins WHERE card_id = ?").bind(await idOf(code)).first<{ hash: string; tag: string }>())!;
    for (const r of [await login(code, { pin: MPIN }), await call("/api/admin/cards", { token: m, body: { q: code } })]) {
      expect(r.text).not.toContain(row.hash);
      expect(r.text).not.toContain(row.tag);
    }
  });
});

describe("your own photo", () => {
  const tokenFor = async (code: string, extra = {}) => (await makeAndVerify({ ...card(code), ...extra })).json.token as string;
  const OTHER = jpeg({ scanBytes: 500 });

  it("adds and then changes the photo, and leaves the rest of the card alone", async () => {
    const code = newCode();
    const token = await tokenFor(code);
    await call("/api/admin/review", { token: await masterToken(), body: { code, decision: "approve" } });
    const r = await call("/api/me/photo", { token, body: { photo: JPEG_B64, code: MASTER, rank: "founder" } });
    expect(r.status).toBe(200);
    expect(r.json.card).toMatchObject({ code, rank: "citizen", status: "approved", has_photo: true });
    expect((await call("/api/me/photo", { token })).json.photo).toBe(JPEG_B64);
    expect((await call("/api/me/photo", { token, body: { photo: OTHER } })).status).toBe(200);
    expect((await call("/api/me/photo", { token })).json.photo).toBe(OTHER);
  });

  it("needs a sign-in, a member and a real photo", async () => {
    const token = await tokenFor(newCode());
    expect((await call("/api/me/photo", { body: { photo: JPEG_B64 } })).status).toBe(401);
    expect((await call("/api/me/photo", { token: await masterToken(), body: { photo: JPEG_B64 } })).status).toBe(400);
    expect((await call("/api/me/photo", { token, body: {} })).status).toBe(400);
    expect((await call("/api/me/photo", { token, body: { photo: jpeg({ w: 640, h: 480 }) } })).status).toBe(400);
    expect((await call("/api/me", { token })).json.card.has_photo).toBe(false);
  });

  it("limits how many photos one address can send in a day", async () => {
    const token = await tokenFor(newCode());
    const ip = newIp();
    for (let i = 0; i < LIMITS.maxMade; i++) expect((await call("/api/me/photo", { token, ip, body: { photo: JPEG_B64 } })).status).toBe(200);
    expect((await call("/api/me/photo", { token, ip, body: { photo: JPEG_B64 } })).status).toBe(429);
  });

  it("opens only its own card from an emailed link, until it expires or the PIN is reset", async () => {
    const code = newCode();
    await tokenFor(code);
    const add = async (token: string, until: number) => {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
      const hash = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
      await env.DB.prepare("INSERT INTO photo_links (hash, card_id, epoch, until) SELECT ?, c.card_id, p.epoch, ? FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.code = ?").bind(hash, until, code).run();
    };
    await add(`good-${code}`, Date.now() + 60_000);
    await add(`old-${code}`, Date.now() - 1);
    const open = (token: string) => call("/api/photo-link", { body: { token } });
    const r = await open(`good-${code}`);
    expect(r.status).toBe(200);
    expect(r.json.card.code).toBe(code);
    expect((await call("/api/me/photo", { token: r.json.token, body: { photo: JPEG_B64 } })).status).toBe(200);
    expect((await call("/api/admin/cards", { token: r.json.token, body: {} })).status).toBe(403);
    expect((await open(`old-${code}`)).status).toBe(401);
    expect((await open("nope")).status).toBe(401);
    expect((await call("/api/photo-link", { body: {} })).status).toBe(401);
    await call("/api/admin/reset-pin", { token: await masterToken(), body: { code } });
    expect((await open(`good-${code}`)).status).toBe(401);
    await call("/api/login", { body: { code, newPin: MPIN } }); // whoever chooses the next PIN
    expect((await open(`good-${code}`)).status).toBe(401);
  });
});

describe("master", () => {
  it("is the only one who sees, changes and deletes every card", async () => {
    const code = newCode();
    const made = await makeAndVerify({ ...card(code), photo: JPEG_B64 });
    const member = made.json.token;
    expect((await call("/api/admin/cards", { token: member, body: {} })).status).toBe(403);
    expect((await call("/api/admin/delete", { token: member, body: { code } })).status).toBe(403);

    const token = await masterToken();
    const list = await call("/api/admin/cards", { token, body: { status: "" } });
    expect(list.json.cards.some((c: { code: string }) => c.code === code)).toBe(true);
    expect(list.text).not.toContain(JPEG_B64); // the list never carries photos
    expect(list.json.cards.find((c: { code: string }) => c.code === code).status).toBe("pending"); // made publicly
    expect(list.json.status_counts.pending).toBeGreaterThan(0);
    expect((await call("/api/admin/photo", { token, body: { code } })).json.photo).toBe(JPEG_B64);

    // Change rank, renewal and number; keep the photo.
    const moved = newCode();
    const saved = await call("/api/admin/save", { token, body: { ...card(moved, { rank: "treasurer", renewed: "2027-05-11" }), original_code: code } });
    expect(saved.json.card).toMatchObject({ code: moved, rank: "treasurer", renewed: "2027-05-11", has_photo: true });
    // Its holder stays signed in: the session hangs on the card's permanent id, not its number.
    expect((await call("/api/me", { token: member })).json.card.code).toBe(moved);
    // Remove the photo.
    expect((await call("/api/admin/save", { token, body: { ...card(moved), original_code: moved, photo: null } })).json.card.has_photo).toBe(false);
    // The master may use the master number for the Founder's own card.
    const founder = await call("/api/admin/save", { token, body: { ...card(MASTER, { rank: "founder" }), original_code: null } });
    expect([201, 409]).toContain(founder.status);
    expect((await call("/api/admin/delete", { token, body: { code: moved } })).json.deleted).toBe(moved);
    expect((await call("/api/admin/delete", { token, body: { code: moved } })).status).toBe(404);
    expect((await call("/api/me", { token: member })).status).toBe(401);
    // Photos live in their own table and follow their card: renamed above, gone now.
    expect(await env.DB.prepare("SELECT 1 FROM photos WHERE code IN (?, ?)").bind(code, moved).first()).toBeNull();
  });

  it("keeps photos in step with their card: replace, remove, rename", async () => {
    const token = await masterToken();
    const a = newCode();
    const b = newCode();
    const other = jpeg({ scanBytes: 64 });
    const photoOf = async (code: string) => (await call("/api/admin/photo", { token, body: { code } })).json.photo;
    expect((await call("/api/admin/save", { token, body: { ...card(a), photo: JPEG_B64, original_code: null } })).status).toBe(201);
    expect((await call("/api/admin/save", { token, body: { ...card(a), photo: other, original_code: a } })).json.card.has_photo).toBe(true);
    expect(await photoOf(a)).toBe(other);
    const renamed = await call("/api/admin/save", { token, body: { ...card(b), original_code: a } });
    expect(renamed.json.card).toMatchObject({ code: b, has_photo: true });
    expect(await photoOf(b)).toBe(other);
    expect((await call("/api/admin/save", { token, body: { ...card(b), photo: null, original_code: b } })).json.card.has_photo).toBe(false);
    expect(await photoOf(b)).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM photos WHERE code IN (?, ?)").bind(a, b).first()).toBeNull();
    // A taken number never touches the existing card's photo (the card and photo go in one transaction).
    const t = newCode();
    expect((await call("/api/admin/save", { token, body: { ...card(t), photo: JPEG_B64, original_code: null } })).status).toBe(201);
    expect((await call("/api/cards", { body: { ...card(t), photo: other } })).status).toBe(409);
    expect((await call("/api/admin/save", { token, body: { ...card(t), photo: other, original_code: null } })).status).toBe(409);
    expect(await photoOf(t)).toBe(JPEG_B64);
    await call("/api/admin/delete", { token, body: { code: t } });
    // The same rename sent twice: the second finds its card gone and leaves the renamed card's photo alone.
    const d1 = newCode();
    const d2 = newCode();
    await call("/api/admin/save", { token, body: { ...card(d1), photo: other, original_code: null } });
    const twice = await Promise.all([1, 2].map(() => call("/api/admin/save", { token, body: { ...card(d2), original_code: d1 } })));
    expect(twice.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await photoOf(d2)).toBe(other);
    // The same rename sent twice within one millisecond: the guard doesn't rely on the clock.
    const e1 = newCode();
    const e2 = newCode();
    await call("/api/admin/save", { token, body: { ...card(e1), photo: other, original_code: null } });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      const both = await Promise.all([1, 2].map(() => call("/api/admin/save", { token, body: { ...card(e2), original_code: e1 } })));
      expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
    } finally {
      clock.mockRestore();
    }
    expect(await photoOf(e2)).toBe(other);
    expect(await env.DB.prepare("SELECT 1 FROM meta WHERE k LIKE 'save:%'").first()).toBeNull(); // markers removed
    // Renaming onto a taken number changes nothing.
    const c = newCode();
    await call("/api/admin/save", { token, body: { ...card(c), photo: JPEG_B64, original_code: null } });
    expect((await call("/api/admin/save", { token, body: { ...card(b), photo: other, original_code: c } })).status).toBe(409);
    expect(await photoOf(c)).toBe(JPEG_B64);
  });

  it("searches by name (ignoring spaces and hyphens), number and rank", async () => {
    const token = await masterToken();
    const a = newCode();
    const b = newCode();
    await call("/api/admin/save", { token, body: { ...card(a, { full_name: "Mary-Jane Quill", rank: "archivist" }), original_code: null } });
    await call("/api/admin/save", { token, body: { ...card(b, { full_name: "Percy 100% Odd_Name", rank: "archivist" }), original_code: null } });
    const find = async (q: string, rank = "") => (await call("/api/admin/cards", { token, body: { q, rank, status: "" } })).json.cards.map((c: { code: string }) => c.code);
    expect(await find("mary jane")).toEqual([a]);
    expect(await find("MaryJane")).toEqual([a]);
    expect(await find(a.slice(4, 10))).toContain(a);
    expect(await find("100%")).toEqual([b]); // % is matched literally
    expect(await find("_")).toEqual([b]);
    expect(await find("", "archivist")).toEqual(expect.arrayContaining([a, b]));
    expect(await find("quill", "founder")).toEqual([]);
  });

  it("finds accented names however they're typed, and takes long searches", async () => {
    const token = await masterToken();
    const a = newCode();
    const b = newCode();
    await call("/api/admin/save", { token, body: { ...card(a, { full_name: "Zoë Ångström-Lund" }), original_code: null } });
    const longName = "Maximiliana Alexandrina Konstantina Wilhelmina Tester";
    await call("/api/admin/save", { token, body: { ...card(b, { full_name: longName }), original_code: null } });
    const find = async (q: string) => {
      const r = await call("/api/admin/cards", { token, body: { q, status: "" } });
      expect(r.status).toBe(200);
      return r.json.cards.map((c: { code: string }) => c.code);
    };
    for (const q of ["Ångström", "ÅNGSTRÖM", "angstrom", "zoe angstrom lund", "Zoë", "ZOE"]) expect(await find(q)).toEqual([a]);
    expect(await find(longName)).toEqual([b]); // over D1's 50-byte LIKE limit
    expect(await find("é%_\\".repeat(20))).toEqual([]);
    // A card saved before migration 0002 (or by an older Worker) has no key yet: the list keys it.
    const old = newCode();
    const now = Date.now();
    await env.DB.prepare("INSERT INTO cards (code, full_name, rank, dob, registered, created, updated) VALUES (?, 'José García-Núñez', 'citizen', '2010-01-01', '2026-01-01', ?, ?)").bind(old, now, now).run();
    for (const q of ["José", "garcia", "NÚÑEZ", "José García-Núñez"]) expect(await find(q)).toEqual([old]);
    // Saving re-keys the name.
    await call("/api/admin/save", { token, body: { ...card(a, { full_name: "Émile Durand" }), original_code: a } });
    expect(await find("emile")).toEqual([a]);
    expect(await find("angstrom")).toEqual([]);
  });

  it("makes public cards wait for approval, and lets only the master approve or reject them", async () => {
    const token = await masterToken();
    const pub = newCode();
    const made = await makeAndVerify(card(pub, { rank: "registrar" }));
    expect(made.json.card.status).toBe("pending");
    const member = made.json.token;
    expect((await call("/api/me", { token: member })).json.card.status).toBe("pending");
    expect((await call("/api/login", { body: { code: pub, pin: MPIN } })).json.card.status).toBe("pending"); // still opens
    const own = newCode();
    expect((await call("/api/admin/save", { token, body: { ...card(own), original_code: null } })).json.card.status).toBe("approved");

    // Only the master reviews; bad input and unknown numbers are refused.
    expect((await call("/api/admin/review", { token: member, body: { code: pub, decision: "approve" } })).status).toBe(403);
    expect((await call("/api/admin/review", { token, body: { code: pub, decision: "maybe" } })).status).toBe(400);
    expect((await call("/api/admin/review", { token, body: { code: "12", decision: "approve" } })).status).toBe(400);
    expect((await call("/api/admin/review", { token, body: { code: newCode(), decision: "approve" } })).status).toBe(404);

    // Waiting cards: filter, counts; rank counts include approved cards only.
    const before = await call("/api/admin/cards", { token, body: { status: "pending" } });
    expect(before.json.cards.every((c: { status: string }) => c.status === "pending")).toBe(true);
    expect(before.json.cards.some((c: { code: string }) => c.code === pub)).toBe(true);
    expect(before.json.status_counts.pending).toBeGreaterThan(0);
    const registrars = before.json.rank_counts.registrar ?? 0;

    const approved = await call("/api/admin/review", { token, body: { code: pub, decision: "approve" } });
    expect(approved.json.card.status).toBe("approved");
    expect(approved.json.card.updated).toBeGreaterThanOrEqual(made.json.card.updated);
    const after = await call("/api/admin/cards", { token, body: { status: "" } });
    expect(after.json.rank_counts.registrar).toBe(registrars + 1);
    expect(after.json.status_counts.pending).toBe(before.json.status_counts.pending - 1);
    expect((await call("/api/me", { token: member })).json.card.status).toBe("approved");

    // Reject, then change your mind; editing keeps the status.
    expect((await call("/api/admin/review", { token, body: { code: pub, decision: "reject" } })).json.card.status).toBe("rejected");
    expect((await call("/api/admin/cards", { token, body: { status: "rejected" } })).json.cards.map((c: { code: string }) => c.code)).toContain(pub);
    const edited = await call("/api/admin/save", { token, body: { ...card(pub, { full_name: "Renamed Member" }), original_code: pub } });
    expect(edited.json.card.status).toBe("rejected");
    expect((await call("/api/admin/review", { token, body: { code: pub, decision: "approve" } })).json.card.status).toBe("approved");
    expect((await call("/api/admin/lookup", { token, body: { codes: [pub] } })).json.cards[0].status).toBe("approved");
  });

  it("fails closed for writers and pages from before approval", async () => {
    const token = await masterToken();
    // A card written without a status (an older Worker during a deploy) waits for approval.
    const raw = newCode();
    const now = Date.now();
    await env.DB.prepare("INSERT INTO cards (code, full_name, name_key, rank, dob, registered, created, updated) VALUES (?, 'Raw Insert', 'rawinsert', 'citizen', '2010-01-01', '2026-01-01', ?, ?)").bind(raw, now, now).run();
    expect((await call("/api/admin/lookup", { token, body: { codes: [raw] } })).json.cards[0].status).toBe("pending");
    // A master page from before approval sends no status: it only gets approved cards to print.
    const old = await call("/api/admin/cards", { token, body: { q: "raw insert" } });
    expect(old.json.cards).toEqual([]);
    const now2 = await call("/api/admin/cards", { token, body: { q: "raw insert", status: "" } });
    expect(now2.json.cards.map((c: { code: string }) => c.code)).toEqual([raw]);
  });

  it("looks cards up by number: those that still exist, as they are now", async () => {
    const token = await masterToken();
    const a = newCode();
    const gone = newCode();
    await call("/api/admin/save", { token, body: { ...card(a, { email: undefined }), original_code: null } });
    const r = await call("/api/admin/lookup", { token, body: { codes: [a, gone] } });
    expect(r.status).toBe(200);
    expect(r.json.cards.map((c: { code: string }) => c.code)).toEqual([a]);
    expect((await call("/api/admin/lookup", { token, body: { codes: ["12"] } })).status).toBe(400);
    expect((await call("/api/admin/lookup", { token, body: { codes: Array(LIMITS.listLimit + 1).fill(a) } })).status).toBe(400);
    const member = (await call("/api/login", { body: { code: a, newPin: MPIN } })).json.token;
    expect((await call("/api/admin/lookup", { token: member, body: { codes: [a] } })).status).toBe(403);
  });

  it("changes the PIN and signs out older master sessions", async () => {
    const old = await masterToken();
    expect((await call("/api/admin/pin", { token: old, body: { current: "wrong-pin-000000", next: "another-pin-0001" } })).status).toBe(401);
    expect((await call("/api/admin/pin", { token: old, body: { current: PIN, next: "short" } })).status).toBe(400);
    const changed = await call("/api/admin/pin", { token: old, body: { current: PIN, next: "another-pin-0001" } });
    expect(changed.status).toBe(200);
    expect((await call("/api/admin/cards", { token: old, body: {} })).status).toBe(401);
    expect((await call("/api/admin/cards", { token: changed.json.token, body: {} })).status).toBe(200);
    expect((await call("/api/login", { body: { code: MASTER, pin: PIN } })).status).toBe(401);
    // Put it back for other tests.
    expect((await call("/api/admin/pin", { token: changed.json.token, body: { current: "another-pin-0001", next: PIN } })).status).toBe(200);
  });
});

describe("the emailed code", () => {
  it("is needed once after making a card, whatever the PIN", async () => {
    const code = newCode();
    const made = await call("/api/cards", { body: card(code) });
    expect(made.json).toMatchObject({ needCode: true, card: { code, status: "pending" } });
    expect(made.json.token).toBeUndefined();
    const login = (more = {}) => call("/api/login", { body: { code, pin: MPIN, ...more } });
    expect((await login()).json).toEqual({ needCode: true, sent: false });
    expect((await login({ sendCode: true })).json).toEqual({ needCode: true, sent: true });
    const wrong = await login({ emailCode: "654321" });
    expect(wrong.status).toBe(401);
    expect(wrong.json.fields.emailCode).toBeTruthy();
    expect((await call("/api/login", { body: { code, pin: "not-the-pin", emailCode: "123456" } })).status).toBe(401);
    expect((await login({ emailCode: "123 456" })).json.role).toBe("member");
    expect((await login()).json.role).toBe("member");
  });

  it("leaves no card behind when the email can't be sent", async () => {
    const code = newCode();
    const r = await call("/api/cards", { body: { ...card(code, { email: "bounce@example.com" }), photo: JPEG_B64 } });
    expect(r.status).toBe(502);
    expect(r.json.fields.email).toBeTruthy();
    for (const [t, col] of [["cards", "code"], ["photos", "code"]]) {
      expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = ?`).bind(code).first("n")).toBe(0);
    }
    expect((await call("/api/cards", { body: card(code) })).status).toBe(201);
  });

  it("isn't needed once the master approves the card or resets its PIN", async () => {
    const token = await masterToken();
    const a = newCode(), b = newCode();
    for (const code of [a, b]) await call("/api/cards", { body: card(code) });
    await call("/api/admin/review", { token, body: { code: a, decision: "approve" } });
    expect((await call("/api/login", { body: { code: a, pin: MPIN } })).json.role).toBe("member");
    await call("/api/admin/reset-pin", { token, body: { code: b } });
    expect((await call("/api/login", { body: { code: b, newPin: "chosen-again" } })).json.role).toBe("member");
  });
});
