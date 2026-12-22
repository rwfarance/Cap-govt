// Sign in with CAP on Government Records: the real Home, Cards and Records Workers together.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { CARDS, HOME, MASTER, MASTER_PIN, RECORDS, RECOVERY, start } from "./setup.mjs";

let w, boss;
let ips = 0;
let codes = 4000000000000;
const PIN = "member-pin-01";

// A browser: keeps cookies per site and never mixes them.
function browser() {
  const jar = {};
  return async (origin, path, body, { method, headers = {} } = {}) => {
    const mine = (jar[origin] ??= new Map());
    const res = await w.mf.dispatchFetch(origin + path, {
      method: method ?? (body ? "POST" : "GET"),
      headers: {
        "CF-Connecting-IP": `198.51.100.${(++ips % 250) + 1}`,
        ...(mine.size ? { Cookie: [...mine].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(origin === RECORDS ? { "x-cg": "1" } : body ? { Origin: origin } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0].split(/=(.*)/s);
      /Max-Age=0/.test(c) ? mine.delete(k) : mine.set(k, v);
    }
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, data, text, setCookie: res.headers.getSetCookie() };
  };
}
async function makeCard(full_name = "Test Person") {
  const code = String(++codes);
  const r = await browser()(CARDS, "/api/cards", { code, full_name, rank: "founder", dob: "2000-01-01", registered: "2026-12-01", renewed: null, photo: null, pin: PIN });
  assert.equal(r.status, 201, r.text);
  await setStatus(code, "approved");
  return code;
}
const setStatus = (code, s) => w.cards.prepare("UPDATE cards SET status = ? WHERE code = ?").bind(s, code).run();
async function capSignIn(b, code, pin = PIN) {
  if (code) assert.equal((await b(HOME, "/api/login", { code, pin })).status, 200);
  const verifier = randomBytes(32).toString("base64url");
  const p = await b(HOME, "/api/pass", { site: "records", challenge: createHash("sha256").update(verifier).digest("hex") });
  const pass = new URLSearchParams(new URL(p.data.url).hash.slice(1)).get("pass");
  const r = await b(RECORDS, "/api/sso", { pass, verifier });
  assert.equal(r.status, 200, r.text);
  return { pass, verifier, r };
}
async function makeOfficial(over = {}) {
  const r = await boss(RECORDS, "/api/officials", { name: "Test Official", role: "Official", perms: ["draft"], ...over });
  assert.equal(r.status, 200, r.text);
  return r.data.official;
}
const link = async (id) => (await boss(RECORDS, `/api/officials/${id}/links`, {})).data.token;
const whoami = async (b) => (await b(RECORDS, "/api/session")).data;
const change = (b, id, patch) => b(RECORDS, `/api/officials/${id}`, patch, { method: "PATCH" });
async function connected(over) {
  const o = await makeOfficial(over);
  const code = await makeCard("Card Holder");
  const b = browser();
  await capSignIn(b, code);
  const r = await b(RECORDS, "/api/connect", { once: await link(o.id) });
  assert.equal(r.status, 200, r.text);
  return { o, code, b };
}
const masterCall = async (path, body) => {
  const { data } = await browser()(CARDS, "/api/login", { code: MASTER, pin: MASTER_PIN });
  return browser()(CARDS, path, body, { headers: { Authorization: `Bearer ${data.token}` } });
};

before(async () => {
  w = await start();
  boss = browser();
  await boss(HOME, "/api/me");
  assert.equal((await boss(RECORDS, "/api/login", { code: RECOVERY })).status, 200);
});
after(() => w?.mf.dispose());

test("a member who isn't an official gets a name and no powers, whatever their rank", async () => {
  const b = browser();
  const { r } = await capSignIn(b, await makeCard("Plain Member"));
  assert.match(r.setCookie[0], /^__Host-cg_c=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
  assert.deepEqual(await whoami(b), { official: null, member: { name: "Plain Member", approved: true, relink: false } });
  assert.equal((await b(RECORDS, "/api/doc/docs/x1", { name: "x" }, { method: "PUT" })).status, 401);
  assert.equal((await b(RECORDS, "/api/officials", { name: "Me" })).status, 401);
  assert.ok((await b(RECORDS, "/api/officials")).data.officials.every((o) => !("code" in o) && !("card" in o)));
});

test("a one-time link connects a card once, and then the card alone signs in with that official's powers", async () => {
  const o = await makeOfficial({ role: "Founder" });
  const code = await makeCard("Card Holder");
  const once = await link(o.id);
  const b = browser();
  assert.equal((await b(RECORDS, "/api/connect", { once })).status, 401, "needs a CAP sign-in first");
  await capSignIn(b, code);
  assert.equal((await b(RECORDS, "/api/connect", { once: "0".repeat(32) })).status, 401);
  const r = await b(RECORDS, "/api/connect", { once });
  assert.equal(r.data.official.id, o.id);
  const elsewhere = browser();
  await capSignIn(elsewhere, code);
  assert.equal((await whoami(elsewhere)).official.id, o.id);
  assert.equal((await elsewhere(RECORDS, "/api/officials")).data.officials.find((x) => x.id === o.id).card, "Card Holder");
  const thief = browser();
  await capSignIn(thief, await makeCard());
  assert.equal((await thief(RECORDS, "/api/connect", { once })).status, 401, "the link is used up");
  assert.equal((await thief(RECORDS, "/api/login", { once })).status, 401);
  assert.equal((await whoami(elsewhere)).official.id, o.id);
});

test("two people opening one link at the same moment: only one is connected", async () => {
  const o = await makeOfficial();
  const once = await link(o.id);
  const people = await Promise.all([1, 2, 3].map(async () => { const b = browser(); await capSignIn(b, await makeCard()); return b; }));
  const got = await Promise.all(people.map((b) => b(RECORDS, "/api/connect", { once })));
  assert.deepEqual(got.map((r) => r.status).sort(), [200, 401, 401]);
});

test("a card belongs to one official, and a refused link stays usable", async () => {
  const { b } = await connected();
  const o2 = await makeOfficial();
  const once = await link(o2.id);
  assert.equal((await b(RECORDS, "/api/connect", { once })).status, 409);
  const right = browser();
  await capSignIn(right, await makeCard());
  assert.equal((await right(RECORDS, "/api/connect", { once })).status, 200);
});

test("a PIN reset takes the official's powers away until a new link; changing the PIN doesn't", async () => {
  const { o, code, b } = await connected();
  const { data } = await browser()(CARDS, "/api/login", { code, pin: PIN });
  const changed = await browser()(CARDS, "/api/me/pin", { current: PIN, next: "member-pin-02" }, { headers: { Authorization: `Bearer ${data.token}` } });
  assert.equal(changed.status, 200, changed.text);
  assert.equal((await whoami(b)).member, null, "the old PIN's sign-in ended");
  await capSignIn(b, code, "member-pin-02");
  assert.equal((await whoami(b)).official.id, o.id);

  assert.equal((await masterCall("/api/admin/reset-pin", { code })).status, 200);
  assert.equal((await whoami(b)).official, null);
  const finder = browser(); // anyone who has seen the number
  assert.equal((await finder(HOME, "/api/login", { code, newPin: "stolen-pin-1" })).status, 200);
  await capSignIn(finder);
  assert.deepEqual(await whoami(finder), { official: null, member: { name: "Card Holder", approved: true, relink: true } });
  assert.equal((await finder(RECORDS, "/api/connect", { once: await link(o.id) })).status, 200);
  assert.equal((await whoami(finder)).official.id, o.id);
});

test("only approved cards count, now and later", async () => {
  const { o, code, b } = await connected();
  for (const s of ["pending", "rejected"]) {
    await setStatus(code, s);
    assert.equal((await whoami(b)).official, null, s);
  }
  assert.equal((await b(RECORDS, "/api/connect", { once: await link(o.id) })).status, 403);
  await setStatus(code, "approved");
  assert.equal((await whoami(b)).official.id, o.id);
});

test("switching an official off, disconnecting the card or removing them ends the powers at once", async () => {
  const { o, b } = await connected();
  await change(boss, o.id, { active: false });
  assert.equal((await whoami(b)).official, null);
  await change(boss, o.id, { active: true });
  assert.equal((await whoami(b)).official.id, o.id);
  assert.equal((await change(boss, o.id, { card: "someone" })).status, 400, "a card can't be connected by hand");
  const r = await change(boss, o.id, { card: null });
  assert.equal(r.data.official.card, null);
  assert.equal((await whoami(b)).official, null);
  const two = await connected();
  assert.equal((await boss(RECORDS, `/api/officials/${two.o.id}`, undefined, { method: "DELETE" })).status, 200);
  assert.equal((await whoami(two.b)).official, null);
});

test("signing out on Records signs out of Home, and signing out of Home ends Records", async () => {
  const { code, b } = await connected();
  const r = await b(RECORDS, "/api/logout", {});
  assert.equal(r.status, 200);
  assert.equal((await b(HOME, "/api/me")).data.role, null);
  assert.deepEqual(await whoami(b), { official: null, member: null });
  await capSignIn(b, code);
  assert.ok((await whoami(b)).official);
  await b(HOME, "/api/logout", {});
  assert.deepEqual(await whoami(b), { official: null, member: null });
});

test("a pass works once, and only with its verifier", async () => {
  const b = browser();
  const { pass, verifier } = await capSignIn(b, await makeCard());
  for (const body of [{ pass, verifier }, { pass, verifier: "A".repeat(43) }, {}, { pass: 5, verifier: null }]) {
    const x = browser();
    const r = await x(RECORDS, "/api/sso", body);
    assert.equal(r.status, 401);
    assert.deepEqual(r.setCookie, []);
  }
  assert.equal((await browser()(RECORDS, "/api/sso", { pass, verifier }, { headers: { "x-cg": "0" } })).status, 403);
});

test("the old ways in still work, and the latest sign-in replaces the other kind", async () => {
  const { o, code, b } = await connected();
  const old = browser();
  assert.equal((await old(RECORDS, "/api/login", { code: o.code })).data.official.id, o.id);
  assert.equal((await whoami(old)).official.cap, undefined);
  const byLink = browser();
  assert.equal((await byLink(RECORDS, "/api/login", { once: await link(o.id) })).data.official.id, o.id);
  await capSignIn(old, await makeCard("Someone Else"));
  assert.deepEqual((await whoami(old)).official, null);
  assert.equal((await old(RECORDS, "/api/login", { code: o.code })).status, 200);
  assert.equal((await whoami(old)).member, null);
  // Signing out of one CAP sign-in leaves the official's code sessions alone.
  await capSignIn(b, code);
  await b(RECORDS, "/api/logout", {});
  assert.equal((await whoami(old)).official.id, o.id);
});

test("a connected Founder can make themself a new code and stays signed in by card", async () => {
  const { o, b } = await connected({ role: "Founder" });
  const r = await change(b, o.id, { newCode: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.setCookie, []);
  const me = await whoami(b);
  assert.equal(me.official.id, o.id);
  assert.equal(me.official.cap, true);
});

test("connected officials can draft, under the permissions Founders set", async () => {
  const { o, b } = await connected({ perms: ["draft"] });
  const h = { "x-cg-me": o.id, "x-cg-tab": "testtab00001" };
  const doc = { format: "drafted", status: "draft", kind: "Act", name: "Test Act", title: "A test", numLabel: "", num: "", lead: "", date: "", summary: "", body: "Text", bold: false, hb: false, signers: [], nb: { on: false, state: "", county: "" }, drive: "", file: null, a4: null, notary: null, seal: null, amend: null, log: [], created: Date.now(), updated: Date.now() };
  const put = await b(RECORDS, "/api/doc/docs/testdoc1", doc, { method: "PUT", headers: h });
  assert.equal(put.status, 200, put.text);
  await change(boss, o.id, { perms: [] });
  const again = await b(RECORDS, "/api/doc/docs/testdoc2", doc, { method: "PUT", headers: h });
  assert.equal(again.status, 403, again.text);
});
