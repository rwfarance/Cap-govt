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
  const r = await w.makeCard({ code, full_name, rank: "founder", dob: "2000-01-01", registered: "2026-12-01", renewed: null, email: `m${code}@example.com`, photo: null, pin: PIN }, { "CF-Connecting-IP": `198.51.100.${(codes % 250) + 1}` });
  assert.equal(r.status, 201);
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

const plain = (over = {}) => ({ format: "drafted", status: "draft", kind: "File", name: "Note", title: "NOTE", numLabel: "FILE NO.", num: "", lead: "", date: "2026-12-01", summary: "", body: "Text", bold: false, hb: false, signers: [], nb: { on: false, state: "", county: "" }, drive: "", ...over });
const list = async (b, col = "docs") => (await b(RECORDS, `/api/col/${col}`)).data.docs;

test("a Founder makes one unsigned registration record per card, and only officials can see them", async () => {
  await makeCard("Reg Person");
  const rejected = await makeCard("Rejected Person");
  await setStatus(rejected, "rejected");
  const { b: official, o } = await connected({ perms: [] });
  const cards = (await w.cards.prepare("SELECT code, card_id, dob FROM cards WHERE status != 'rejected'").all()).results;
  assert.equal((await browser()(RECORDS, "/api/registrations")).status, 403);
  assert.equal((await official(RECORDS, "/api/registrations", {}, { headers: { "x-cg-me": o.id } })).status, 403);
  assert.deepEqual((await boss(RECORDS, "/api/registrations")).data, { accounts: cards.length, missing: cards.length });
  const [one, two] = await Promise.all([boss(RECORDS, "/api/registrations", {}), boss(RECORDS, "/api/registrations", {})]);
  assert.ok([one, two].some((r) => r.status === 200), one.text + two.text);
  while ((await boss(RECORDS, "/api/registrations", {})).data.missing !== 0);
  assert.deepEqual((await boss(RECORDS, "/api/registrations", {})).data, { made: 0, missing: 0 });

  const regs = (await list(boss)).filter((d) => d.data.kind === "Registration");
  assert.equal(regs.length, cards.length);
  assert.equal(new Set(regs.map((d) => d.data.num)).size, cards.length);
  assert.ok(!JSON.stringify(regs).includes("Rejected Person"));
  for (const { data } of regs) {
    assert.equal(data.status, "draft");
    assert.equal(data.private, true);
    assert.deepEqual([data.signers, data.nb.on, data.notary, data.seal], [[], false, undefined, undefined]);
  }
  for (const c of cards) for (const secret of [c.code, c.card_id, c.dob]) assert.ok(!JSON.stringify(regs).includes(secret), "no member number, card id or birth date");
  const bytes = async () => [Number((await w.records.prepare("SELECT v FROM meta WHERE k = 'bytes'").first()).v), (await w.records.prepare("SELECT SUM(length(data)) AS n FROM records").first()).n];
  assert.equal(...(await bytes()));

  assert.equal((await list(official)).filter((d) => d.data.private).length, cards.length);
  const member = browser();
  await capSignIn(member, await makeCard("Plain Member"));
  for (const b of [browser(), member]) {
    assert.ok(!(await b(RECORDS, "/api/col/docs")).text.includes("Reg Person"));
    assert.deepEqual((await b(RECORDS, `/api/doc/docs/${regs[0].id}`)).data, { exists: false });
  }
  assert.equal((await boss(RECORDS, "/api/registrations")).data.missing, 1);
  // The list cached for the public is not taken for the officials' list, or the other way round.
  const tag = (await w.mf.dispatchFetch(`${RECORDS}/api/col/docs`)).headers.get("etag");
  assert.equal((await boss(RECORDS, "/api/col/docs", undefined, { headers: { "if-none-match": tag } })).status, 200);
});

test("a private record's files, earlier versions and Notary book lines follow it, and an ordinary save can't change that", async () => {
  const send = async (id, d, method = "PUT") => { const r = await boss(RECORDS, `/api/doc/docs/${id}`, d, { method }); assert.equal(r.status, 200, r.text); return r.data.data; };
  const upload = async (text) => {
    const cookie = (await (await w.mf.dispatchFetch(`${RECORDS}/api/login`, { method: "POST", headers: { "x-cg": "1", "content-type": "application/json", "CF-Connecting-IP": "192.0.2.77" }, body: JSON.stringify({ code: RECOVERY }) })).headers.getSetCookie())[0].split(";")[0];
    return (await w.mf.dispatchFetch(`${RECORDS}/api/upload`, { method: "POST", headers: { "x-cg": "1", cookie, "content-type": "application/pdf" }, body: "%PDF-1.4 " + text })).json();
  };
  const f = await upload("private"), g = await upload("public");
  const file = (u) => ({ asset: u.id, name: "a.pdf", size: u.sizeBytes, sha: u.sha, thumb: null, pages: 1, a4: true });
  let d = await send("privfile", plain({ format: "file", private: true, name: "Secret file", file: file(f) }));
  await send("pubfile", plain({ format: "file", name: "Open file", file: file(g) }));
  const pub = browser();
  assert.equal((await pub(RECORDS, `/_blob/${f.id}`)).status, 404);
  assert.equal((await boss(RECORDS, `/_blob/${f.id}`)).status, 200);
  assert.equal((await pub(RECORDS, `/_blob/${g.id}`)).status, 200);
  assert.equal((await boss(RECORDS, "/api/doc/docs/thief", plain({ format: "file", private: true, file: file(g) }), { method: "PUT" })).status, 409);
  assert.equal((await pub(RECORDS, `/_blob/${g.id}`)).status, 200);
  assert.equal((await boss(RECORDS, "/api/doc/docs/privfile", { private: false, seen: d.updated }, { method: "PATCH" })).status, 403);

  d = await send("privfile", { status: "sealed", seen: d.updated }, "PATCH");
  assert.equal(d.private, true);
  const line = await boss(RECORDS, "/api/doc/notary/line1", { notary: "N", doc: "Secret file", docId: "privfile", date: "2026-12-02", note: "" }, { method: "PUT" });
  assert.equal(line.status, 200, line.text);
  await boss(RECORDS, "/api/doc/notary/line2", { notary: "N", doc: "Paper", date: "2026-12-02", note: "" }, { method: "PUT" });
  assert.deepEqual((await list(pub, "notary")).map((x) => x.id), ["line1", "line2"].slice(1));
  assert.equal((await list(boss, "notary")).length, 2);
  assert.equal((await pub(RECORDS, "/api/doc/notary/line1")).data.exists, false);
  const founders = (await boss(RECORDS, "/api/officials")).data.officials.filter((o) => o.role === "Founder" && o.active).map((o) => o.name);
  await send("privfile", { status: "amending", amend: { method: "formal", approvers: founders, executor: "X", reason: "Y" }, seen: d.updated }, "PATCH");
  assert.equal((await list(boss, "versions")).length, 1);
  assert.equal((await list(pub, "versions")).length, 0);
  assert.equal((await pub(RECORDS, "/api/doc/versions/privfile~v1")).data.exists, false);
  assert.equal((await list(pub)).some((x) => x.id === "pubfile"), true);

  // A Founder makes it public, with its earlier version, its files and its line in the Notary book, and back again.
  const flip = async (id, priv, by = boss) => {
    const seen = (await boss(RECORDS, `/api/doc/docs/${id}`)).data.data?.updated ?? 0;
    return by(RECORDS, `/api/visibility/${id}`, { private: priv, seen });
  };
  const bytes = async () => Number(await w.records.prepare("SELECT v FROM meta WHERE k = 'bytes'").first("v")) - (await w.records.prepare("SELECT SUM(length(data)) AS n FROM records").first("n"));
  const drift = await bytes(), seal = (await boss(RECORDS, "/api/doc/versions/privfile~v1")).data.data.snap.seal;
  const tag = async () => (await w.mf.dispatchFetch(`${RECORDS}/api/col/docs`)).headers.get("etag");
  const before = await tag();
  assert.equal((await pub(RECORDS, "/api/visibility/privfile", { private: false, seen: 0 })).status, 401);
  assert.equal((await boss(RECORDS, "/api/visibility/privfile", { private: false, seen: 1 })).status, 409);
  assert.equal((await boss(RECORDS, "/api/visibility/privfile", { private: "no", seen: 1 })).status, 400);
  assert.equal((await flip("no-such-record", false)).status, 404);
  const open = await flip("privfile", false);
  assert.equal(open.status, 200, open.text);
  assert.equal("private" in open.data.data, false);
  assert.equal(open.data.data.log.at(-1).what, "Made public");
  assert.notEqual(await tag(), before);
  assert.equal((await pub(RECORDS, `/_blob/${f.id}`)).status, 200);
  assert.equal((await list(pub, "notary")).length, 2);
  const old = (await pub(RECORDS, "/api/doc/versions/privfile~v1")).data.data;
  assert.deepEqual(old.snap.seal, seal);
  assert.equal(await bytes(), drift);

  assert.equal((await flip("privfile", true)).status, 200);
  assert.equal((await pub(RECORDS, `/_blob/${f.id}`)).status, 404);
  assert.equal((await list(pub, "notary")).length, 1);
  assert.equal((await list(pub, "versions")).length, 0);
  assert.equal((await list(pub)).some((x) => x.id === "privfile"), false);
  assert.equal(await bytes(), drift);

  // A file that a public record also uses stays open when the other record is made private.
  await send("pubfile2", plain({ format: "file", name: "Same file", file: file(g) }));
  assert.equal((await flip("pubfile2", true)).status, 200);
  assert.equal((await pub(RECORDS, `/_blob/${g.id}`)).status, 200);
  assert.equal((await flip("pubfile", true)).status, 200);
  assert.equal((await pub(RECORDS, `/_blob/${g.id}`)).status, 404);
  assert.equal((await flip("pubfile2", false)).status, 200);
  assert.equal((await pub(RECORDS, `/_blob/${g.id}`)).status, 404, "still needed private by the other record");
});

test("only a Founder makes records public or private; registration records and records being edited stay as they are", async () => {
  const { b, o } = await connected({ perms: ["draft", "file", "seal"] });
  const h = { "x-cg-me": o.id };
  assert.equal((await b(RECORDS, "/api/doc/docs/vis-1", plain({ name: "Mine", private: true }), { method: "PUT", headers: h })).status, 200);
  const seen = (await boss(RECORDS, "/api/doc/docs/vis-1")).data.data.updated;
  assert.equal((await b(RECORDS, "/api/visibility/vis-1", { private: false, seen }, { headers: h })).status, 403);
  assert.equal((await b(RECORDS, "/api/lock/vis-1", {}, { headers: { ...h, "x-cg-tab": "tabtabtab1" } })).status, 200);
  assert.equal((await boss(RECORDS, "/api/visibility/vis-1", { private: false, seen })).status, 409);
  const reg = (await list(boss)).find((d) => d.id.startsWith("reg-"));
  assert.equal((await boss(RECORDS, `/api/visibility/${reg.id}`, { private: false, seen: reg.data.updated })).status, 403);
});

test("folders: made, filled, renamed and deleted by officials, without touching the records", async () => {
  const { b, o } = await connected({ perms: ["draft"] });
  const h = { "x-cg-me": o.id };
  const put = async (id, d) => { const r = await b(RECORDS, `/api/doc/docs/${id}`, d, { method: "PUT", headers: h }); assert.equal(r.status, 200, r.text); };
  const call = (path, body, method) => b(RECORDS, `/api/folders${path}`, body, { method, headers: h });
  const stored = (id) => w.records.prepare("SELECT data FROM records WHERE col = 'docs' AND id = ?").bind(id).first("data");
  await put("fo-open", plain({ name: "Open note" }));
  await put("fo-priv", plain({ name: "Private note", private: true }));
  const before = [await stored("fo-open"), await stored("fo-priv")];

  // A folder with only a private record in it, or none, is not shown to the public, by name, id or place.
  const made = await call("", { name: "  Secret\n plans ", docs: ["fo-priv", "no-such-record"] });
  assert.equal(made.status, 200, made.text);
  const id = made.data.id;
  assert.deepEqual(made.data.folders.find((f) => f.id === id), { id, name: "Secret plans" });
  assert.equal(made.data.places["fo-priv"], id);
  assert.ok(!("no-such-record" in made.data.places));
  const visitor = browser(), member = browser();
  await capSignIn(member, await makeCard("Folder Member"));
  for (const x of [visitor, member]) assert.deepEqual((await x(RECORDS, "/api/folders")).data, { folders: [], places: {} });

  // Once a public record is in it, the public sees the folder and that record, still not the private one.
  assert.equal((await call("/move", { docs: ["fo-open"], folder: id })).status, 200);
  assert.deepEqual((await visitor(RECORDS, "/api/folders")).data, { folders: [{ id, name: "Secret plans" }], places: { "fo-open": id } });
  assert.deepEqual([await stored("fo-open"), await stored("fo-priv")], before);

  // A record is in one folder at a time, and a new one can start in a folder.
  const two = (await call("", { name: "Second" })).data.id;
  assert.equal((await call("/move", { docs: ["fo-open"], folder: two })).data.places["fo-open"], two);
  await put("fo-new", { ...plain({ name: "Started inside" }), folder: two });
  assert.equal((await call("")).data.places["fo-new"], two);
  assert.ok(!(await stored("fo-new")).includes(two));

  for (const [path, body, method, status] of [
    ["", { name: "SECRET PLANS" }, "POST", 409], ["", { name: " " }, "POST", 400], ["", { name: "x".repeat(81) }, "POST", 400], ["", { name: "ok", docs: [1] }, "POST", 400],
    [`/${two}`, { name: "secret plans" }, "PATCH", 409], ["/gone", { name: "x" }, "PATCH", 404], ["/move", { docs: ["fo-open"], folder: "gone" }, "POST", 404],
  ]) assert.equal((await call(path, body, method)).status, status, `${method} ${path} ${JSON.stringify(body)}`);
  assert.equal((await call(`/${two}`, { name: "Renamed" }, "PATCH")).data.folders.find((f) => f.id === two).name, "Renamed");

  // Only officials who draft or file may change folders.
  const { b: other, o: oo } = await connected({ perms: ["notarize"] });
  assert.equal((await other(RECORDS, "/api/folders", { name: "No" }, { headers: { "x-cg-me": oo.id } })).status, 403);
  for (const x of [visitor, member]) assert.equal((await x(RECORDS, `/api/folders/${two}`, undefined, { method: "DELETE" })).status, 401);

  // Deleting a record forgets its place; deleting a folder keeps its records.
  assert.equal((await b(RECORDS, "/api/doc/docs/fo-new", undefined, { method: "DELETE", headers: h })).status, 200);
  assert.equal((await w.records.prepare("SELECT COUNT(*) AS n FROM places WHERE doc = 'fo-new'").first()).n, 0);
  const left = await call(`/${two}`, undefined, "DELETE");
  assert.ok(!left.data.folders.some((f) => f.id === two) && !("fo-open" in left.data.places));
  assert.equal(await stored("fo-open"), before[0]);
});
