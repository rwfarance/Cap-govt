import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { CARDS, HOME, MASTER, MASTER_PIN, start } from "./setup.mjs";

let w;
before(async () => (w = await start()));
after(() => w?.mf.dispose());

let ips = 0;
let codes = 2000000000000;
const PIN = "member-pin-01";
const JPEG = null;
async function call(origin, path, { body, cookie, token, ip, headers = {} } = {}) {
  const res = await w.mf.dispatchFetch(origin + path, {
    method: body ? "POST" : "GET",
    headers: { "CF-Connecting-IP": ip ?? `203.0.113.${++ips}`, ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { Origin: origin } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, data, text, cookie: res.headers.get("Set-Cookie")?.split(";")[0] };
}
const sso = async (...a) => (await w.mf.dispatchFetch("https://probe.test/", { method: "POST", body: JSON.stringify(a) })).json();
async function makeCard(extra = {}) {
  const code = String(++codes);
  const r = await call(CARDS, "/api/cards", { body: { code, full_name: "Test Person", rank: "founder", dob: "2000-01-01", registered: "2026-12-01", renewed: null, photo: JPEG, pin: PIN, email: `m${code}@example.com`, ...extra } });
  assert.equal(r.status, 201, r.text);
  return { code, token: r.data.token };
}
const login = (code, more = {}, o = {}) => call(HOME, "/api/login", { body: { code, ...more }, ...o });
async function signIn(code, pin = PIN) {
  const r = await login(code, { pin });
  assert.equal(r.status, 200, r.text);
  return r.cookie;
}
const masterToken = async () => (await call(CARDS, "/api/login", { body: { code: MASTER, pin: MASTER_PIN } })).data.token;
function asker() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("hex") };
}
async function getPass(cookie, site, challenge) {
  const r = await call(HOME, "/api/pass", { body: { site, challenge }, cookie });
  assert.equal(r.status, 200, r.text);
  const url = new URL(r.data.url);
  return { origin: url.origin, pass: new URLSearchParams(url.hash.slice(1)).get("pass") };
}

test("the code alone signs nobody in", async () => {
  const { code } = await makeCard();
  const r = await login(code);
  assert.deepEqual(r.data, { needPin: true });
  assert.equal(r.cookie, undefined);
  const wrong = await login(code, { pin: "wrong-pin-00" });
  assert.equal(wrong.status, 401);
  assert.ok(wrong.data.fields.pin);
  assert.equal((await login("9999999999999")).status, 404);
});

test("a member signs in with code and PIN, and sees their card and photo", async () => {
  const { code } = await makeCard();
  await w.cards.batch([w.cards.prepare("UPDATE cards SET has_photo = 1 WHERE code = ?").bind(code), w.cards.prepare("INSERT INTO photos (code, photo) VALUES (?, ?)").bind(code, btoa("jpeg-bytes"))]);
  const cookie = await signIn(code);
  const me = await call(HOME, "/api/me", { cookie });
  assert.equal(me.data.card.code, code);
  assert.equal(me.data.card.has_photo, true);
  assert.equal(me.data.card.card_id, undefined);
  assert.equal((await call(HOME, "/api/me/photo", { cookie })).text, "jpeg-bytes");
  assert.equal((await call(HOME, "/api/admin/accounts", { cookie })).status, 403);
});

test("a card without a PIN chooses one here", async () => {
  const code = String(++codes);
  const token = await masterToken();
  await call(CARDS, "/api/admin/save", { token, body: { code, full_name: "No Pin", rank: "citizen", dob: "2000-01-01", registered: "2026-12-01", renewed: null, original_code: null } });
  assert.deepEqual((await login(code)).data, { needNewPin: true });
  const short = await login(code, { newPin: "123" });
  assert.equal(short.status, 400);
  assert.ok(short.data.fields.newPin);
  assert.equal((await login(code, { newPin: "chosen-pin-1" })).status, 200);
  await signIn(code, "chosen-pin-1");
});

test("the master login works, and isn't carried to other sites", async () => {
  assert.deepEqual((await login(MASTER)).data, { needPin: true });
  const { cookie, data } = await login(MASTER, { pin: MASTER_PIN });
  assert.equal(data.role, "master");
  assert.equal((await call(HOME, "/api/me", { cookie })).data.role, "master");
  assert.equal((await call(HOME, "/api/admin/accounts?q=test", { cookie })).status, 200);
  assert.equal((await call(HOME, "/api/pass", { cookie, body: { site: "records", challenge: asker().challenge } })).status, 403);
  await w.cards.prepare("UPDATE meta SET v = '2' WHERE k = 'pin_ver'").run();
  assert.equal((await call(HOME, "/api/me", { cookie })).data.role, null);
  await w.cards.prepare("UPDATE meta SET v = '1' WHERE k = 'pin_ver'").run();
});

test("ten wrong tries lock an address out", async () => {
  const ip = "198.51.100.9";
  const { code } = await makeCard();
  const all = await Promise.all(Array.from({ length: 14 }, () => login("9999999999999", {}, { ip })));
  assert.equal(all.filter((r) => r.status === 404).length, 10);
  assert.equal((await login(code, { pin: PIN }, { ip })).status, 429);
  await signIn(code);
});

test("a pass signs the member in on that site, once, and only in the browser that asked", async () => {
  const { code } = await makeCard();
  const cookie = await signIn(code);
  const a = asker();
  const { origin, pass } = await getPass(cookie, "records", a.challenge);
  assert.equal(origin, "https://cap-records.capgov.workers.dev");
  assert.equal(await sso("redeem", "records", pass, asker().verifier), null, "another browser");
  assert.equal(await sso("redeem", "cards", pass, a.verifier), null, "another site");
  const both = await Promise.all([1, 2].map(() => sso("redeem", "records", pass, a.verifier)));
  const won = both.filter(Boolean);
  assert.equal(won.length, 1, "used once");
  assert.equal(won[0].code, code);
  assert.equal(won[0].status, "pending", "made publicly, not approved yet");
  assert.match(won[0].card_id, /^[0-9a-f]{32}$/);
  const { ref } = won[0];
  assert.equal((await sso("check", "records", ref)).code, code);
  assert.equal(await sso("check", "cards", ref), null, "a ref belongs to one site");
});

test("a pass runs out, and nobody signed out can get one", async () => {
  const { code } = await makeCard();
  const cookie = await signIn(code);
  const a = asker();
  const { pass } = await getPass(cookie, "records", a.challenge);
  await w.home.prepare("UPDATE grants SET pass_until = ?").bind(Date.now() - 1).run();
  assert.equal(await sso("redeem", "records", pass, a.verifier), null);
  assert.equal((await call(HOME, "/api/pass", { body: { site: "records", challenge: a.challenge } })).status, 401);
  for (const bad of [{ site: "evil", challenge: a.challenge }, { site: "__proto__", challenge: a.challenge }, { site: "records", challenge: "x" }]) assert.equal((await call(HOME, "/api/pass", { cookie, body: bad })).status, 400);
  assert.equal((await call(HOME, "/api/pass", { cookie, body: { site: "records", challenge: a.challenge }, headers: { Origin: "https://evil.example" } })).status, 403);
});

test("signing out, a new PIN, a reset or a deleted card ends the sign-in everywhere", async () => {
  const carried = async () => {
    const { code, token } = await makeCard();
    const cookie = await signIn(code);
    const a = asker();
    const { pass } = await getPass(cookie, "records", a.challenge);
    const { ref } = await sso("redeem", "records", pass, a.verifier);
    return { code, token, cookie, ref };
  };
  const ended = async (s) => {
    assert.equal(await sso("check", "records", s.ref), null);
    assert.equal((await call(HOME, "/api/me", { cookie: s.cookie })).data.role, null);
  };
  let s = await carried();
  await call(HOME, "/api/logout", { cookie: s.cookie, body: {} });
  await ended(s);
  s = await carried();
  await sso("end", "records", s.ref);
  await ended(s);
  s = await carried();
  assert.equal((await call(CARDS, "/api/me/pin", { token: s.token, body: { current: PIN, next: "another-pin-2" } })).status, 200);
  await ended(s);
  s = await carried();
  assert.equal((await call(CARDS, "/api/admin/reset-pin", { token: await masterToken(), body: { code: s.code } })).status, 200);
  await ended(s);
  s = await carried();
  await call(CARDS, "/api/admin/delete", { token: await masterToken(), body: { code: s.code } });
  await makeCard({ code: s.code, pin: "someone-else" });
  await ended(s);
});

test("Home stores no usable secret, and the Sso methods aren't on the web", async () => {
  const { code } = await makeCard();
  const cookie = await signIn(code);
  const { pass } = await getPass(cookie, "records", asker().challenge);
  const dump = JSON.stringify([(await w.home.prepare("SELECT * FROM sessions").all()).results, (await w.home.prepare("SELECT * FROM grants").all()).results]);
  assert.ok(!dump.includes(cookie.split("=")[1]) && !dump.includes(pass));
  for (const p of ["/redeem", "/check", "/api/redeem", "/api/check"]) assert.equal((await call(HOME, p, { cookie })).status, 404);
});

const contact = (cookie, body) => call(HOME, "/api/me/contact", { cookie, body });
const EMPTY = { email: "", phone: "", other: "", updated: null, confirmed: null };
const DETAILS = { email: "kid@example.com", phone: "+1 (555) 010-0200", other: "Ask at the front desk" };
/** A card with nothing on its Information tab: a new card starts with the email it was made with. */
async function makeCardNoContact() {
  const c = await makeCard();
  await w.home.prepare("DELETE FROM contacts").run();
  return c;
}
const contactRows = async () => (await w.home.prepare("SELECT * FROM contacts").all()).results;

test("a member saves, changes and clears their own contact details", async () => {
  const { code } = await makeCardNoContact();
  const cookie = await signIn(code);
  assert.deepEqual((await contact(cookie)).data.contact, EMPTY);
  const saved = await contact(cookie, { ...DETAILS, email: " kid@example.com " });
  assert.equal(saved.status, 200, saved.text);
  const again = (await contact(await signIn(code))).data.contact;
  assert.ok(again.updated);
  assert.deepEqual({ ...again, updated: null }, { ...DETAILS, updated: null, confirmed: null });
  assert.equal((await contact(cookie, { ...DETAILS, phone: "" })).status, 200);
  assert.equal((await contact(cookie)).data.contact.phone, "");
  assert.equal((await contact(cookie, { email: "", phone: "", other: " " })).status, 200);
  assert.deepEqual((await contact(cookie)).data.contact, EMPTY);
  assert.equal((await contactRows()).length, 0);
});

test("contact details that aren't valid are refused, field by field", async () => {
  const cookie = await signIn((await makeCardNoContact()).code);
  const r = await contact(cookie, { email: "not an email", phone: "12", other: "x".repeat(301) });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.data.fields), ["email", "phone", "other"]);
  assert.equal((await contactRows()).length, 0);
});

test("nobody else sees a member's contact details", async () => {
  const a = await makeCardNoContact();
  const cookie = await signIn(a.code);
  await contact(cookie, DETAILS);
  const other = (await contact(await signIn((await makeCard()).code))).data.contact;
  assert.notEqual(other.email, DETAILS.email);
  assert.equal((await contact()).status, 401);
  assert.equal((await contact(undefined, DETAILS)).status, 401);
  assert.equal((await call(HOME, "/api/me/contact", { cookie, body: DETAILS, headers: { Origin: "https://evil.example" } })).status, 403);
  const master = (await login(MASTER, { pin: MASTER_PIN })).cookie;
  assert.equal((await contact(master)).status, 403);
  const { verifier, challenge } = asker();
  const { pass } = await getPass(cookie, "records", challenge);
  const shown = [
    await sso("redeem", "records", pass, verifier),
    (await call(HOME, "/api/me", { cookie: master })).data,
    (await call(HOME, "/api/admin/accounts", { cookie: master })).data,
  ];
  assert.ok(!/kid@example|010-0200|front desk/.test(JSON.stringify(shown)));
});

test("details survive a new PIN, but not a reset PIN or a deleted card", async () => {
  await w.home.prepare("DELETE FROM contacts").run();
  const a = await makeCardNoContact();
  await contact(await signIn(a.code), DETAILS);
  assert.equal((await call(CARDS, "/api/me/pin", { token: a.token, body: { current: PIN, next: "another-pin-2" } })).status, 200);
  const cookie = await signIn(a.code, "another-pin-2");
  assert.equal((await contact(cookie)).data.contact.email, DETAILS.email);

  await call(CARDS, "/api/admin/reset-pin", { token: await masterToken(), body: { code: a.code } });
  const taken = await login(a.code, { newPin: "someone-else" });
  assert.equal(taken.status, 200, taken.text);
  assert.deepEqual((await contact(taken.cookie)).data.contact, EMPTY);
  assert.equal((await contactRows()).length, 0, "erased, not just hidden");

  await contact(taken.cookie, DETAILS);
  await call(CARDS, "/api/admin/delete", { token: await masterToken(), body: { code: a.code } });
  await signIn((await makeCardNoContact()).code);
  assert.equal((await contactRows()).length, 0);
});

test("a member sets a password: it replaces the PIN, this sign-in goes on and the others end", async () => {
  const { code } = await makeCard();
  const here = await signIn(code);
  const there = await signIn(code);
  const a = asker();
  const { pass } = await getPass(here, "records", a.challenge);
  const { ref, pin_epoch } = await sso("redeem", "records", pass, a.verifier);
  const set = (cookie, body) => call(HOME, "/api/password", { cookie, body });
  const next = "three quiet green boats";

  assert.equal((await set(undefined, { current: PIN, next })).status, 401);
  const wrong = await set(here, { current: "not-the-pin-1", next });
  assert.equal(wrong.status, 401);
  assert.ok(wrong.data.fields.current);
  for (const weak of ["short", "password123", "12345678", code.slice(0, 8), PIN]) {
    const r = await set(here, { current: PIN, next: weak });
    assert.equal(r.status, 400, weak);
    assert.ok(r.data.fields.next, weak);
  }
  assert.equal((await call(HOME, "/api/me", { cookie: there })).data.role, "member", "refused changes change nothing");

  const done = await set(here, { current: PIN, next });
  assert.equal(done.status, 200, done.text);
  assert.equal((await call(HOME, "/api/me", { cookie: here })).data.role, "member");
  assert.equal((await call(HOME, "/api/me", { cookie: there })).data.role, null);
  const who = await sso("check", "records", ref);
  assert.equal(who.pin_epoch, pin_epoch, "an official's connection survives");
  assert.equal((await login(code, { pin: PIN })).status, 401, "the old PIN is gone");
  await signIn(code, next);
  assert.equal((await call(CARDS, "/api/login", { body: { code, pin: next } })).status, 200, "and it works on Cards");
});

test("wrong current passwords count as guesses, and the master can't use it", async () => {
  const { code } = await makeCard();
  const cookie = await signIn(code);
  const got = [];
  for (let i = 0; i < 6; i++) got.push((await call(HOME, "/api/password", { cookie, body: { current: `guess-${i}-xx`, next: "three quiet boats" } })).status);
  assert.deepEqual(got, [401, 401, 401, 401, 401, 429]);
  const m = await call(HOME, "/api/login", { body: { code: MASTER, pin: MASTER_PIN } });
  assert.equal((await call(HOME, "/api/password", { cookie: m.cookie, body: { current: MASTER_PIN, next: "three quiet boats" } })).status, 403);
});

// ---------- emails ----------
const outbox = async (code) => (await w.home.prepare("SELECT * FROM outbox WHERE card_id = ? ORDER BY created").bind(await cardId(code)).all()).results;
const cardId = async (code) => (await w.cards.prepare("SELECT card_id FROM cards WHERE code = ?").bind(code).first()).card_id;
const linkToken = (mail) => /#confirm=([\w-]{43})/.exec(mail.body)[1];
const confirm = (token) => call(HOME, "/api/confirm-email", { body: { token } });
const unconfirmed = async (cookie) => (await call(HOME, "/api/me", { cookie })).data.unconfirmed;
const byMaster = async (extra) => {
  const code = String(++codes);
  const r = await call(CARDS, "/api/admin/save", { token: await masterToken(), body: { code, full_name: "New Member", rank: "citizen", dob: "2000-01-01", registered: "2026-12-01", renewed: null, original_code: null, ...extra } });
  return { code, ...r };
};

test("a new card needs an email, and queues one with a link that confirms it", async () => {
  const bad = await call(CARDS, "/api/cards", { body: { code: String(++codes), full_name: "No Mail", rank: "citizen", dob: "2000-01-01", registered: "2026-12-01", renewed: null, pin: PIN } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields.email);

  const { code } = await makeCard({ full_name: "Visit Evil Site" });
  const [mail, ...rest] = await outbox(code);
  assert.equal(rest.length, 0);
  assert.equal(mail.email, `m${code}@example.com`);
  assert.ok(mail.body.includes(code) && !mail.body.includes(PIN) && !mail.body.includes("Evil"), "no PIN and no words chosen by the sender");
  const cookie = await signIn(code);
  assert.equal(await unconfirmed(cookie), mail.email);
  assert.equal((await confirm("x".repeat(43))).status, 404);
  assert.equal((await confirm(linkToken(mail))).status, 200);
  assert.equal((await confirm(linkToken(mail))).status, 200, "pressing it twice is fine");
  assert.equal(await unconfirmed(cookie), "");
});

test("approving a card waits for the confirmed email, unless the master insists", async () => {
  const token = await masterToken();
  const review = (code, more) => call(CARDS, "/api/admin/review", { token, body: { code, decision: "approve", ...more } });
  const a = await makeCard(), b = await makeCard();
  const early = await review(a.code);
  assert.equal(early.status, 409);
  assert.equal(early.data.unconfirmed, true);
  await confirm(linkToken((await outbox(a.code))[0]));
  assert.equal((await review(a.code)).status, 200);
  assert.equal((await review(b.code, { anyway: true })).status, 200);
});

test("a card the master makes with an email gets a starter PIN that works", async () => {
  const { code, status, data } = await byMaster({ email: "new@example.com" });
  assert.equal(status, 201);
  assert.equal(data.emailed, true);
  const [mail] = await outbox(code);
  const pin = /Starter PIN: (\d{8})\n/.exec(mail.body)[1];
  assert.ok(!JSON.stringify(data).includes(pin));
  assert.ok(mail.body.startsWith("Hello New Member,"));
  await signIn(code, pin);
  assert.equal((await byMaster({ email: "nope" })).status, 400);
  const without = await byMaster({});
  assert.equal(without.data.emailed, undefined);
  assert.deepEqual((await login(without.code)).data, { needNewPin: true });
});

test("a changed email must be confirmed again, and the old link stops working", async () => {
  const { code } = await makeCard();
  const cookie = await signIn(code);
  const first = linkToken((await outbox(code))[0]);
  await confirm(first);
  const saved = await contact(cookie, { email: `m${code}@example.com`, phone: "555 010 0200", other: "" });
  assert.ok(saved.data.contact.confirmed, "a new phone number keeps the confirmation");
  assert.equal(saved.data.queued, undefined);
  const moved = await contact(cookie, { email: `n${code}@example.com`, phone: "", other: "" });
  assert.equal(moved.data.queued, true);
  assert.equal(moved.data.contact.confirmed, null);
  assert.equal((await confirm(first)).status, 404);
  assert.equal(await unconfirmed(cookie), `n${code}@example.com`);
  await confirm(linkToken((await outbox(code)).find((m) => m.email[0] === "n")));
  assert.equal(await unconfirmed(cookie), "");
});

test("asking again never piles emails up, and each address has a daily limit", async () => {
  const { code } = await makeCard({ email: "victim@example.com" });
  const cookie = await signIn(code);
  const again = () => call(HOME, "/api/me/confirm", { cookie, body: {} });
  assert.equal((await again()).data.queued, true);
  assert.equal((await outbox(code)).length, 1, "one is already waiting");
  await w.home.prepare("UPDATE outbox SET sent = 1, body = '' WHERE email = 'victim@example.com'").run();
  assert.equal((await again()).status, 200);
  assert.equal((await outbox(code)).length, 2);
  await makeCard({ email: "Victim@example.com" });
  assert.equal((await call(CARDS, "/api/cards", { body: { code: String(++codes), full_name: "Fourth", rank: "citizen", dob: "2000-01-01", registered: "2026-12-01", renewed: null, pin: PIN, email: "victim@example.com" } })).data.emailed, false);
  const blocked = await byMaster({ email: "victim@example.com" });
  assert.equal(blocked.data.emailed, false);
  assert.deepEqual((await login(blocked.code)).data, { needNewPin: true }, "nobody is left with a PIN they were never told");
});

test("a reset PIN or a deleted card takes its unsent email along", async () => {
  const a = await byMaster({ email: "a@example.com" }), b = await byMaster({ email: "b@example.com" });
  const token = await masterToken();
  const ids = [await cardId(a.code), await cardId(b.code)];
  await call(CARDS, "/api/admin/reset-pin", { token, body: { code: a.code } });
  await call(CARDS, "/api/admin/delete", { token, body: { code: b.code } });
  for (const t of ["outbox", "contacts"]) assert.equal((await w.home.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE card_id IN (?, ?)`).bind(...ids).first()).n, 0);
});
