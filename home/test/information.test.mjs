// The Bureau of Information, run together with the real Home, Cards and Records Workers.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { HOME, INFORMATION, MASTER, MASTER_PIN, start } from "./setup.mjs";

let mf, makeCard, cards, db, records, homeDb;
const who = {};
before(async () => {
  ({ mf, makeCard, cards, records, home: homeDb, information: db } = await start());
  await signIn("boss", "4000000000001", "1980-01-01");
  await signIn("adult", "4000000000002", "1990-01-01");
  await signIn("teen", "4000000000003", "2012-05-05");
  await signIn("teen2", "4000000000004", "2013-05-05");
  await signIn("waiting", "4000000000005", "1990-01-01", "pending");
  await db.prepare("INSERT INTO staff (card_id, epoch, desks, added) VALUES (?, ?, 'news,distribution,mail', 0)").bind(who.boss.id, who.boss.epoch).run();
});
after(() => mf.dispose());

const cookie = (r) => r.headers.get("Set-Cookie").split(";")[0];
const homePost = (path, body, c) => mf.dispatchFetch(HOME + path, { method: "POST", headers: { Origin: HOME, ...(c ? { Cookie: c } : {}) }, body: JSON.stringify(body) });

async function signIn(name, code, dob, status = "approved") {
  const made = await makeCard({ code, full_name: `Test ${name}`, rank: "founder", dob, registered: "2026-12-01", renewed: null, email: `${name}@example.com`, pin: `pin-of-${name}` }, { "CF-Connecting-IP": `10.0.0.${code.slice(-1)}` });
  assert.equal(made.status, 201);
  await cards.prepare("UPDATE cards SET status = ? WHERE code = ?").bind(status, code).run();
  const home = cookie(await homePost("/api/login", { code, pin: `pin-of-${name}` }));
  who[name] = { home, cookie: await carry(home) };
  const row = await cards.prepare("SELECT c.card_id AS id, p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.code = ?").bind(code).first();
  Object.assign(who[name], row);
}
/** Carries a sign-in on Home to the Bureau. Returns its cookie there. */
async function carry(home) {
  const verifier = randomBytes(32).toString("base64url");
  const { url } = await (await homePost("/api/pass", { site: "information", challenge: createHash("sha256").update(verifier).digest("hex") }, home)).json();
  assert.ok(url.startsWith(`${INFORMATION}/#pass=`));
  const r = await mf.dispatchFetch(`${INFORMATION}/api/sso`, { method: "POST", headers: { Origin: INFORMATION }, body: JSON.stringify({ pass: url.split("=")[1], verifier }) });
  assert.equal(r.status, 200);
  return cookie(r);
}
async function call(name, method, path, body, headers = {}) {
  const r = await mf.dispatchFetch(INFORMATION + path, { method, headers: { ...(name ? { Cookie: who[name].cookie } : {}), ...(method === "POST" ? { Origin: INFORMATION } : {}), ...headers }, body: body instanceof Uint8Array ? body : body && JSON.stringify(body) });
  const type = r.headers.get("Content-Type");
  return { status: r.status, headers: r.headers, data: type.startsWith("application/json") ? await r.json() : new Uint8Array(await r.arrayBuffer()) };
}
const get = (name, path) => call(name, "GET", path);
const post = (name, path, body = {}) => call(name, "POST", path, body);
/** Sends a message as the page does: a form with files. */
async function send(name, chat, body, files = [], shared = []) {
  const f = new FormData();
  f.set("body", body);
  for (const [n, bytes] of files) f.append("file", new Blob([bytes]), n);
  for (const r of shared) f.append("record", r);
  const q = new Request("http://x", { method: "POST", body: f });
  const bytes = new Uint8Array(await q.arrayBuffer());
  return call(name, "POST", `/api/chats/${chat}/send`, bytes, { "Content-Type": q.headers.get("Content-Type"), "Content-Length": String(bytes.length) });
}
const chatWith = async (a, b) => (await post(a, "/api/chats", { to: who[b].id })).data.id;

test("anyone reads news; only officials post it, whatever their rank", async () => {
  assert.equal((await post(null, "/api/posts", { desk: "news", title: "x", body: "y" })).status, 401);
  assert.equal((await post("adult", "/api/posts", { desk: "news", title: "x", body: "y" })).status, 403);
  assert.deepEqual((await post("boss", "/api/posts", { desk: "news", title: " ", body: "y" })).data.fields, { title: "Give it a title." });
  const { data } = await post("boss", "/api/posts", { desk: "news", title: "Open", body: "Hello" });
  assert.equal((await get(null, "/api/posts?desk=news")).data.posts[0].title, "Open");
  assert.equal((await post("adult", `/api/posts/${data.post.id}/delete`)).status, 403);
  assert.equal((await post("boss", `/api/posts/${data.post.id}`, { title: "Open now", body: "Hi", pinned: true })).status, 200);
  const [p] = (await get(null, "/api/posts?desk=news")).data.posts;
  assert.deepEqual([p.title, p.pinned, "by_card" in p], ["Open now", true, false]);
});

test("newsletters are for approved members, and new ones are counted once", async () => {
  await post("boss", "/api/posts", { desk: "distribution", title: "Issue", body: "News" });
  assert.equal((await get(null, "/api/posts?desk=distribution")).status, 401);
  assert.equal((await get("waiting", "/api/posts?desk=distribution")).status, 403);
  assert.equal((await get("teen", "/api/me")).data.me.newIssues, 1);
  assert.equal((await get("teen", "/api/posts?desk=distribution")).data.posts[0].fresh, true);
  assert.equal((await get("teen", "/api/me")).data.me.newIssues, 0);
});

test("the calendar hides members' dates from visitors and makes calendar files", async () => {
  const e = { kind: "vote", title: "Vote; now, or never", day: "2027-01-05", time: "17:00", place: "Hall", details: "One\ntwo", open: false };
  assert.equal((await post("adult", "/api/events", e)).status, 403);
  assert.equal((await post("boss", "/api/events", { ...e, day: "2027-02-30" })).data.fields.day, "Choose a date.");
  const { id } = (await post("boss", "/api/events", e)).data;
  const open = (await post("boss", "/api/events", { ...e, title: "Open", time: "", open: true })).data.id;
  const range = "/api/events?from=2027-01-01&to=2027-01-31";
  assert.deepEqual((await get(null, range)).data.events.map((x) => x.title), ["Open"]);
  assert.equal((await get("teen", range)).data.events.length, 2);
  assert.equal((await get("waiting", range)).data.events.length, 1);
  assert.equal((await get(null, `/api/events/${id}.ics`)).status, 404);
  const ics = new TextDecoder().decode((await get("teen", `/api/events/${id}.ics`)).data);
  assert.match(ics, /DTSTART:20270106T000000Z\r\n/); // 5 PM in Arizona
  assert.match(ics, /SUMMARY:Vote\\; now\\, or never\r\n/);
  assert.match(new TextDecoder().decode((await get(null, `/api/events/${open}.ics`)).data), /DTSTART;VALUE=DATE:20270105\r\nDTEND;VALUE=DATE:20270106/);
});

test("members are found by name, without contact details", async () => {
  assert.equal((await get(null, "/api/people?q=test")).status, 401);
  assert.equal((await get("waiting", "/api/people?q=test")).status, 403);
  const found = (await get("teen", "/api/people?q=TEST")).data.people;
  assert.deepEqual(found.map((p) => p.name), ["Test adult", "Test boss", "Test teen2"]);
  assert.deepEqual(Object.keys(found[0]).sort(), ["id", "name", "rank"]);
  assert.equal((await get("teen", "/api/people?q=%25%25")).data.people.length, 0);
});

test("an adult can't find or start with someone under 18, but can answer; mail officials can", async () => {
  assert.deepEqual((await get("adult", "/api/people?q=test")).data.people.map((p) => p.name), ["Test boss"]);
  assert.equal((await get("boss", "/api/people?q=teen")).data.people.length, 2);
  assert.equal((await post("adult", "/api/chats", { to: who.teen2.id })).status, 404);
  const id = await chatWith("teen2", "adult");
  assert.equal((await send("teen2", id, "Hi")).status, 201);
  assert.equal(await chatWith("adult", "teen2"), id);
  assert.equal((await send("adult", id, "Hello")).status, 201);
});

test("messages reach only the two members, and are encrypted in the database", async () => {
  const id = await chatWith("teen", "teen2");
  assert.equal(await chatWith("teen2", "teen"), id);
  assert.equal((await send("teen", id, "")).status, 400);
  const doc = randomBytes(2 ** 20 + 5000);
  assert.equal((await send("teen", id, "secret words", [["my plän.pdf", doc]])).status, 201);
  assert.equal((await get("teen2", "/api/me")).data.me.newMail, 2); // with the adult's answer above
  const { messages } = (await get("teen2", `/api/chats/${id}`)).data;
  assert.deepEqual([messages[0].text, messages[0].mine, messages[0].files[0].name], ["secret words", false, "my plän.pdf"]);
  assert.equal((await get("teen2", "/api/me")).data.me.newMail, 1);
  const file = `/api/files/${messages[0].files[0].id}`;
  const got = await get("teen2", file);
  assert.ok(Buffer.from(got.data).equals(doc));
  assert.match(got.headers.get("Content-Disposition"), /^attachment; .*my%20pl%C3%A4n\.pdf/);
  for (const other of ["adult", "boss"]) {
    assert.equal((await get(other, `/api/chats/${id}`)).status, 404);
    assert.equal((await get(other, file)).status, 404);
    assert.equal((await send(other, id, "x")).status, 404);
  }
  const raw = Buffer.concat((await db.prepare("SELECT sealed FROM messages").all()).results.map((r) => Buffer.from(r.sealed)));
  assert.ok(raw.length && !raw.includes("secret words") && !raw.includes(".pdf"));
  const chunk = Buffer.from((await db.prepare("SELECT data FROM file_chunks WHERE seq = 0").first()).data);
  assert.ok(!chunk.includes(doc.subarray(0, 64)));
});

test("documents: only known kinds and sizes; public records can be shared, private ones can't", async () => {
  const id = await chatWith("teen", "teen2");
  assert.equal((await send("teen", id, "", [["run.html", Buffer.from("x")]])).status, 415);
  assert.equal((await send("teen", id, "", [["big.pdf", Buffer.alloc(5 * 2 ** 20 + 1)]])).status, 413);
  await mf.dispatchFetch("https://cap-records.capgov.workers.dev/api/session"); // makes the tables
  const add = (rid, data) => records.prepare("INSERT INTO records (col, id, data, updated) VALUES ('docs', ?, ?, 0)").bind(rid, JSON.stringify(data)).run();
  await add("cg-open", { name: "Open law", num: "CG-1" });
  await add("cg-hidden", { name: "Hidden law", num: "CG-2", private: true });
  assert.deepEqual((await get(null, "/api/records?q=law")).data.records, [{ id: "cg-open", name: "Open law", num: "CG-1", kind: "", date: "" }]);
  assert.equal((await send("teen", id, "", [], ["cg-hidden"])).status, 404);
  assert.equal((await send("teen", id, "", [], ["cg-open"])).status, 201);
  assert.equal((await get("teen2", `/api/chats/${id}`)).data.messages.at(-1).records[0].name, "Open law");
});

test("blocking stops messages both ways", async () => {
  const id = await chatWith("teen2", "adult");
  await post("teen2", `/api/chats/${id}/block`, { blocked: true });
  assert.equal((await send("adult", id, "x")).status, 403);
  assert.equal((await send("teen2", id, "x")).status, 403);
  await post("teen2", `/api/chats/${id}/block`, { blocked: false });
  assert.equal((await send("adult", id, "x")).status, 201);
});

test("officials read a conversation only while it is reported, and never judge their own", async () => {
  const id = await chatWith("teen", "teen2");
  const file = `/api/files/${(await get("teen", `/api/chats/${id}`)).data.messages[0].files[0].id}`;
  assert.equal((await post("teen2", `/api/chats/${id}/report`, { reason: "Rude" })).status, 201);
  assert.equal((await post("teen2", `/api/chats/${id}/report`, { reason: "Rude" })).status, 409);
  assert.equal((await get("adult", "/api/reports")).status, 403);
  const [r] = (await get("boss", "/api/reports")).data.reports;
  assert.deepEqual([r.by_name, r.about], ["Test teen2", "Test teen"]);
  assert.equal((await get("boss", `/api/reports/${r.id}`)).data.messages[0].text, "secret words");
  assert.equal((await get("boss", file)).status, 200);
  assert.equal((await post("boss", `/api/reports/${r.id}/close`)).status, 200);
  assert.equal((await get("boss", `/api/reports/${r.id}`)).status, 404);
  assert.equal((await get("boss", file)).status, 404);

  const own = await chatWith("teen", "boss");
  await send("teen", own, "Hello");
  await post("teen", `/api/chats/${own}/report`, { reason: "Rude" });
  assert.equal((await get("boss", "/api/reports")).data.reports.length, 0);
});

test("only the admin sign-in sees the card database, and can choose officials", async () => {
  for (const name of [null, "waiting", "teen", "boss"]) {
    assert.equal((await get(name, "/api/cards")).status, 403);
    assert.equal((await get(name, `/api/cards/${who.teen.id}/photo`)).status, 403);
    assert.equal((await post(name, `/api/cards/${who.adult.id}/desks`, { desks: ["news"] })).status, 403);
  }
  const home = cookie(await homePost("/api/login", { code: MASTER, pin: MASTER_PIN }));
  who.admin = { home, cookie: await carry(home) };
  // Home still refuses to carry the master login anywhere else.
  assert.equal((await homePost("/api/pass", { site: "records", challenge: "0".repeat(64) }, home)).status, 403);

  await cards.prepare("INSERT INTO photos (code, photo) VALUES ('4000000000003', ?)").bind(Buffer.from("jpeg").toString("base64")).run();
  const list = (await get("admin", "/api/cards")).data.cards;
  assert.equal(list.length, 5);
  const teen = list.find((c) => c.id === who.teen.id);
  assert.deepEqual([teen.code, teen.dob, teen.ready, "epoch" in teen], ["4000000000003", "2012-05-05", true, false]);
  assert.equal(new TextDecoder().decode((await get("admin", `/api/cards/${teen.id}/photo`)).data), "jpeg");

  assert.equal((await post("admin", `/api/cards/${who.waiting.id}/desks`, { desks: ["news"] })).status, 409);
  assert.deepEqual((await post("admin", `/api/cards/${who.adult.id}/desks`, { desks: ["news", "cards", "x"] })).data.desks, ["news"]);
  assert.equal((await post("adult", "/api/posts", { desk: "news", title: "By adult", body: "x" })).status, 201);
  await post("admin", `/api/cards/${who.adult.id}/desks`, { desks: [] });
  assert.equal((await post("adult", "/api/posts", { desk: "news", title: "x", body: "x" })).status, 403);

  assert.equal((await post("admin", "/api/posts", { desk: "distribution", title: "From the office", body: "x" })).data.post.by_name, "Founder's office");
  assert.equal((await get("admin", "/api/posts?desk=distribution")).status, 200);
  assert.equal((await get("admin", "/api/chats")).status, 403);
  assert.equal((await get("admin", "/api/people?q=test")).status, 403);
  assert.equal((await get("admin", "/api/reports")).data.reports.length, 1); // the one about an official's own conversation

  // CAP Cards, shown on this site, takes the same sign-ins.
  const page = await get(null, "/cards/");
  assert.match(new TextDecoder().decode(page.data), /<title>CAP Cards<\/title>/);
  assert.equal((await get("admin", "/cards/api/me")).data.role, "master");
  assert.equal((await get("teen", "/cards/api/me")).data.card.code, "4000000000003");
  assert.equal((await get(null, "/cards/api/me")).status, 401);
  assert.equal((await call(null, "GET", "/cards/api/me", undefined, { "X-Cap-Ref": who.admin.cookie.split("=")[1] })).status, 401);
  assert.equal((await mf.dispatchFetch("https://cards.capgov.workers.dev/api/me", { headers: { "X-Cap-Ref": who.admin.cookie.split("=")[1] } })).status, 401);
  assert.equal((await post("boss", "/cards/api/admin/delete", { code: "4000000000005" })).status, 403);
  assert.equal((await call("admin", "POST", "/cards/api/admin/delete", { code: "4000000000005" }, { Origin: HOME })).status, 403);
  assert.equal((await post("admin", "/cards/api/admin/save", { code: "4000000000009", full_name: "Made Here", rank: "citizen", dob: "2000-01-01", registered: "2026-12-01", renewed: null })).status, 201);
  assert.equal((await post("admin", "/cards/api/admin/delete", { code: "4000000000005" })).status, 200);
  assert.deepEqual((await get("admin", "/api/cards")).data.cards.map((c) => c.name).filter((n) => /Made|waiting/.test(n)), ["Made Here"]);

  await homePost("/api/logout", {}, home);
  assert.equal((await get("admin", "/api/cards")).status, 403);
  assert.equal((await get("admin", "/cards/api/me")).status, 401);
});

test("the admin sign-in sees every document and makes one public or private; nobody else can", async () => {
  const home = cookie(await homePost("/api/login", { code: MASTER, pin: MASTER_PIN }));
  who.admin = { home, cookie: await carry(home) };
  const names = async (as) => (await get(as, "/api/records?q=")).data.records.map((r) => r.id);
  const all = (await get("admin", "/api/records?q=")).data.records;
  const secret = all.find((r) => r.private), open = all.find((r) => !r.private);
  assert.ok(secret && open);
  for (const as of [null, "adult", "boss"]) {
    assert.ok(!(await names(as)).includes(secret.id));
    assert.equal((await post(as, `/api/records/${secret.id}`, { private: false, seen: secret.updated ?? 0 })).status, 403);
  }
  const r = await post("admin", `/api/records/${secret.id}`, { private: false, seen: secret.updated ?? 0 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.record.private, false);
  assert.ok((await names(null)).includes(secret.id));
  assert.equal((await post("admin", `/api/records/${secret.id}`, { private: true, seen: 5 })).status, 409);
  assert.equal((await post("admin", `/api/records/${secret.id}`, { private: true, seen: r.data.record.updated })).status, 200);
  assert.ok(!(await names(null)).includes(secret.id));
});

test("a PIN reset closes old conversations and takes powers away", async () => {
  const id = await chatWith("teen", "teen2");
  await cards.prepare("UPDATE pins SET epoch = 'new' WHERE card_id = ?").bind(who.teen2.id).run();
  assert.equal((await get("teen2", `/api/chats/${id}`)).status, 404);
  assert.equal((await get("teen2", "/api/chats")).data.chats.length, 0);
  assert.equal((await send("teen", id, "still you?")).status, 403);
  await cards.prepare("UPDATE pins SET epoch = 'new' WHERE card_id = ?").bind(who.boss.id).run();
  assert.deepEqual((await get("boss", "/api/me")).data.me.desks, []);
});

test("other sites can't post, and signing out of Home signs out here", async () => {
  assert.equal((await call("teen", "POST", "/api/chats", { to: who.adult.id }, { Origin: HOME })).status, 403);
  await homePost("/api/logout", {}, who.teen.home);
  assert.equal((await get("teen", "/api/me")).data.me, null);
});

test("a member's card can be made an admin: what the master login opens, plus their own mail, until the PIN is reset", async () => {
  const homeGet = (path) => mf.dispatchFetch(HOME + path, { headers: { Cookie: who.adult.home } });
  const grant = (epoch) => homeDb.prepare("INSERT OR REPLACE INTO admins (card_id, epoch, added) VALUES (?, ?, 0)").bind(who.adult.id, epoch).run();
  const shut = async () => {
    assert.equal((await get("adult", "/api/cards")).status, 403);
    assert.equal((await homeGet("/api/admin/accounts")).status, 403);
    assert.equal((await get("adult", "/api/me")).data.me.admin, false);
    assert.notEqual((await get("adult", "/cards/api/me")).data.role, "master");
  };
  await shut();
  await grant("another-epoch"); // given under an earlier PIN
  await shut();
  await grant(who.adult.epoch);
  await cards.prepare("UPDATE cards SET status = 'pending' WHERE card_id = ?").bind(who.adult.id).run();
  await shut();
  await cards.prepare("UPDATE cards SET status = 'approved' WHERE card_id = ?").bind(who.adult.id).run();

  const me = (await get("adult", "/api/me")).data.me;
  assert.deepEqual([me.admin, me.card, me.desks.length], [true, true, 3]);
  assert.equal((await get("adult", "/api/cards")).status, 200);
  assert.equal((await homeGet("/api/admin/accounts")).status, 200);
  assert.equal((await (await homeGet("/api/me")).json()).admin, true);
  assert.equal((await get("adult", "/cards/api/me")).data.role, "master");
  assert.equal((await get("adult", "/api/chats")).status, 200);
  const doc = (await get("adult", "/api/records?q=")).data.records.find((r) => r.private);
  assert.equal((await post("adult", `/api/records/${doc.id}`, { private: false, seen: doc.updated })).status, 200);
  const kept = JSON.parse(await records.prepare("SELECT data FROM records WHERE col = 'docs' AND id = ?").bind(doc.id).first("data"));
  assert.equal(kept.log.at(-1).by, "Test adult");
  // The rule about members under 18 stays as it is for an adult.
  assert.ok(!(await get("adult", "/api/people?q=test")).data.people.some((p) => p.name === "Test teen2"));
  assert.equal((await post("adult", "/api/chats", { to: who.teen2.id })).status === 201, false);
  // Nobody else gained anything.
  for (const name of ["boss", "teen", "waiting"]) assert.equal((await get(name, "/api/cards")).status, 403);

  await cards.prepare("UPDATE pins SET epoch = 'after-a-reset' WHERE card_id = ?").bind(who.adult.id).run();
  await shut();
  await cards.prepare("UPDATE pins SET epoch = ? WHERE card_id = ?").bind(who.adult.epoch, who.adult.id).run();
});

test("a card with the admin number and the admin sign-in are one account: one number, one PIN", async () => {
  await cards.prepare("INSERT INTO cards (code, full_name, rank, dob, registered, created, updated, status, card_id, name_key) VALUES (?, 'Test chief', 'founder', '1980-01-01', '2026-12-01', 1, 1, 'pending', 'chief-card', 'test chief')").bind(MASTER).run();
  const login = (pin) => homePost("/api/login", { code: MASTER, pin });
  const me = async (c) => (await mf.dispatchFetch(`${HOME}/api/me`, { headers: { Cookie: c } })).json();
  assert.equal((await me(cookie(await login(MASTER_PIN)))).role, "master", "a card that isn't approved gives nothing");
  await cards.prepare("UPDATE cards SET status = 'approved' WHERE card_id = 'chief-card'").run();
  // The number alone never offers to choose a PIN, and a made-up one is refused.
  assert.deepEqual(await (await homePost("/api/login", { code: MASTER })).json(), { needPin: true });
  assert.equal((await homePost("/api/login", { code: MASTER, newPin: "a-new-pin-1234" })).headers.get("Set-Cookie"), null);
  assert.equal((await login("a-new-pin-1234")).status, 401);

  const home = cookie(await login(MASTER_PIN));
  const chief = await me(home);
  assert.deepEqual([chief.role, chief.admin, chief.card.full_name], ["member", true, "Test chief"]);
  who.chief = { home, cookie: await carry(home) };
  assert.equal((await get("chief", "/api/cards")).status, 200);
  assert.equal((await get("chief", "/api/chats")).status, 200);
  assert.equal((await get("chief", "/cards/api/me")).data.role, "master");
  assert.ok((await get("adult", "/api/people?q=chief")).data.people.length === 1, "members can find the card's owner");

  // Changing the PIN on Home changes the admin PIN and ends every other sign-in.
  const other = cookie(await login(MASTER_PIN));
  const next = "another-admin-pin-77";
  assert.equal((await homePost("/api/password", { current: MASTER_PIN, next: "short-one" }, home)).status, 400);
  assert.equal((await homePost("/api/password", { current: MASTER_PIN, next }, home)).status, 200);
  assert.equal((await me(home)).admin, true);
  assert.equal((await me(other)).role, null);
  assert.equal((await login(MASTER_PIN)).status, 401);
  const again = cookie(await login(next));
  assert.equal((await me(again)).admin, true);
  assert.equal((await homePost("/api/password", { current: next, next: MASTER_PIN }, again)).status, 200);
  // Resetting the card's PIN from the card list leaves the admin PIN as it is.
  who.chief.home = cookie(await login(MASTER_PIN));
  who.chief.cookie = await carry(who.chief.home);
  assert.equal((await post("chief", "/cards/api/admin/reset-pin", { code: MASTER })).status, 200);
  assert.equal((await me(who.chief.home)).role, null);
  assert.equal((await me(cookie(await login(MASTER_PIN)))).admin, true);
});

test("every approved founder is an admin on all the sites, once an admin has vouched for them", async () => {
  await cards.prepare("DELETE FROM cards WHERE card_id = 'chief-card'").run();
  const home = cookie(await homePost("/api/login", { code: MASTER, pin: MASTER_PIN }));
  who.admin = { home, cookie: await carry(home) };
  const review = (body) => post("admin", "/cards/api/admin/review", { decision: "approve", ...body });
  const isAdmin = async (name) => (await get(name, "/api/me")).data.me.admin;
  const card = async (id) => (await get("admin", "/api/cards")).data.cards.find((c) => c.id === id);

  // Calling yourself a founder on a new card gives nothing until an admin approves it, and they are warned first.
  await signIn("fresh", "4000000000021", "1985-01-01", "pending");
  assert.equal(await isAdmin("fresh"), false);
  const asked = await review({ code: "4000000000021" });
  assert.deepEqual([asked.status, asked.data.unconfirmed], [409, true]);
  assert.match(asked.data.error, /founders get every admin tool/);
  assert.equal((await review({ code: "4000000000021", anyway: true })).status, 200);
  assert.equal(await isAdmin("fresh"), true);
  assert.equal((await card(who.fresh.id)).admin, true);
  assert.equal((await get("fresh", "/cards/api/me")).data.role, "master");

  // Another rank ends it at once, and the rank given by an admin brings it back.
  const save = (rank) => post("fresh", "/cards/api/admin/save", { original_code: "4000000000021", code: "4000000000021", full_name: "Test fresh", rank, dob: "1985-01-01", registered: "2026-12-01", renewed: null });
  assert.equal((await save("citizen")).status, 200);
  assert.equal(await isAdmin("fresh"), false);
  assert.equal((await save("founder")).status, 403);
  const { data } = await post("admin", "/cards/api/admin/save", { original_code: "4000000000021", code: "4000000000021", full_name: "Test fresh", rank: "founder", dob: "1985-01-01", registered: "2026-12-01", renewed: null });
  assert.equal(data.card.rank, "founder");
  assert.equal(await isAdmin("fresh"), true);

  // After a PIN reset, whoever has the number chooses the PIN: an admin has to turn it on again.
  await post("admin", "/cards/api/admin/reset-pin", { code: "4000000000021" });
  assert.equal((await post("admin", `/api/cards/${who.fresh.id}/admin`)).status, 409);
  const again = cookie(await homePost("/api/login", { code: "4000000000021", newPin: "a-chosen-pin-55" }));
  who.fresh.home = again;
  who.fresh.cookie = await carry(again);
  assert.equal(await isAdmin("fresh"), false);
  assert.equal((await post("fresh", `/api/cards/${who.fresh.id}/admin`)).status, 403);
  assert.equal((await post("admin", `/api/cards/${who.fresh.id}/admin`)).status, 200);
  assert.equal(await isAdmin("fresh"), true);
  // Nobody who isn't a founder can be made one this way.
  await cards.prepare("UPDATE cards SET rank = 'governor' WHERE card_id = ?").bind(who.boss.id).run();
  assert.equal((await post("fresh", `/api/cards/${who.boss.id}/admin`)).status, 409);
});

test("a founder sets what others may do in the Bureau and in Government Records", async () => {
  const RECORDS = "https://cap-records.capgov.workers.dev";
  const recordsMe = async (name) => {
    const verifier = randomBytes(32).toString("base64url");
    const { url } = await (await homePost("/api/pass", { site: "records", challenge: createHash("sha256").update(verifier).digest("hex") }, who[name].home)).json();
    const r = await mf.dispatchFetch(`${RECORDS}/api/sso`, { method: "POST", headers: { Origin: RECORDS, "x-cg": "1" }, body: JSON.stringify({ pass: url.split("=")[1], verifier }) });
    assert.equal(r.status, 200);
    const c = r.headers.getSetCookie().map((x) => x.split(";")[0]).find((x) => x.startsWith("__Host-cg_c="));
    return async () => (await (await mf.dispatchFetch(`${RECORDS}/api/session`, { headers: { Cookie: c } })).json()).official;
  };
  const chief = await (await recordsMe("fresh"))();
  assert.deepEqual([chief.founder, chief.name], [true, "Test fresh"]);

  const set = (by, perms) => post(by, `/api/cards/${who.boss.id}/records`, { perms });
  const theirs = await recordsMe("boss");
  assert.equal(await theirs(), null);
  assert.equal((await set("boss", ["seal"])).status, 403);
  assert.equal((await set("teen", ["seal"])).status, 403);
  assert.deepEqual((await set("fresh", ["seal", "draft", "founder"])).data.records, ["draft", "seal"]);
  assert.deepEqual([(await theirs()).perms, (await theirs()).founder], [["draft", "seal"], false]);
  assert.deepEqual((await get("fresh", "/api/cards")).data.cards.find((c) => c.id === who.boss.id).records, ["draft", "seal"]);
  assert.deepEqual((await post("fresh", `/api/cards/${who.boss.id}/desks`, { desks: ["news"] })).data.desks, ["news"]);
  assert.deepEqual((await set("fresh", [])).data.records, []);
  assert.equal(await theirs(), null, "with no permissions they no longer see private records");
  assert.deepEqual((await set("fresh", ["file"])).data.records, ["file"]);
  assert.equal((await records.prepare("SELECT COUNT(*) AS n FROM officials WHERE card_id = ?").bind(who.boss.id).first()).n, 1);
  // Not under a PIN chosen after a reset.
  await cards.prepare("UPDATE pins SET epoch = 'after-a-reset' WHERE card_id = ?").bind(who.boss.id).run();
  assert.equal(await theirs(), null);
  assert.deepEqual((await get("fresh", "/api/cards")).data.cards.find((c) => c.id === who.boss.id).records, []);

  // A Founder of Government Records, and an official who still signs in with a code, are managed there.
  await records.prepare("UPDATE officials SET role = 'Founder' WHERE card_id = ?").bind(who.boss.id).run();
  assert.equal((await set("fresh", [])).status, 409);
  await records.prepare("INSERT INTO officials (id, name, role, code, code_hash, created, updated) VALUES ('o1', 'test ADULT', 'Official', 'x', 'x', 0, 0)").run();
  const twin = await post("fresh", `/api/cards/${who.adult.id}/records`, { perms: ["draft"] });
  assert.deepEqual([twin.status, /one-time link/.test(twin.data.error)], [409, true]);
});

test("Founders see the contact details members agreed to share, and pass them on only to Founders", async () => {
  const save = (name, details) => homePost("/api/me/contact", details, who[name].home);
  const listed = async (as) => (await get(as, "/api/contacts")).data.contacts.map((c) => c.name);
  const review = (code) => post("admin", "/cards/api/admin/review", { code, decision: "approve", anyway: true });
  for (const [name, code, dob] of [["ivy", "31", "1990-01-01"], ["kid", "32", "2012-01-01"], ["gus", "33", "1970-01-01"], ["zoe", "34", "2011-01-01"], ["plain", "35", "1990-01-01"]]) {
    await signIn(name, `40000000000${code}`, dob, ["gus", "zoe"].includes(name) ? "pending" : "approved");
  }
  for (const code of ["33", "34"]) assert.equal((await review(`40000000000${code}`)).status, 200);

  // Nothing is listed until its owner agrees, and only for admins.
  assert.deepEqual(await listed("fresh"), []);
  const ivy = { email: "ivy@example.com", phone: "555 010 0300", other: "Evenings" };
  assert.equal((await save("ivy", { ...ivy, share: true })).status, 200);
  assert.equal((await save("kid", { email: "", phone: "555 010 0400", other: "", share: true })).status, 200);
  assert.equal((await get(null, "/api/contacts")).status, 403);
  assert.equal((await get("ivy", "/api/contacts")).status, 403);
  assert.equal((await get("plain", "/api/contacts")).status, 403);
  const { contacts, founders } = (await get("fresh", "/api/contacts")).data;
  assert.deepEqual(contacts.map((c) => [c.name, c.email, c.confirmed, c.phone, c.other]), [["Test ivy", ivy.email, true, ivy.phone, ivy.other]]);
  assert.ok(!("dob" in contacts[0]) && !("epoch" in contacts[0]));
  assert.deepEqual(founders.map((f) => f.name), ["Test adult", "Test gus"]); // "adult" was made an admin above
  // Under-18s only for a Founder under 18. The admin sign-in counts as an adult.
  assert.deepEqual(await listed("admin"), ["Test ivy"]);
  assert.deepEqual(await listed("zoe"), ["Test ivy", "Test kid"]);
  assert.deepEqual((await get("zoe", "/api/contacts")).data.founders.map((f) => f.name), ["Test adult", "Test fresh", "Test gus"]);
  const inCards = (await get("fresh", "/api/cards")).data.cards.filter((c) => c.contact).map((c) => c.name);
  assert.deepEqual(inCards, ["Test ivy"]);

  // Passing them on: a link in Mail, without the details themselves.
  const pass = async (from, to, id) => {
    const f = new FormData();
    f.set("body", "");
    f.append("contact", id);
    const q = new Request("http://x", { method: "POST", body: f });
    return call(from, "POST", `/api/chats/${await chatWith(from, to)}/send`, new Uint8Array(await q.arrayBuffer()), { "Content-Type": q.headers.get("Content-Type") });
  };
  assert.equal((await pass("fresh", "gus", who.ivy.id)).status, 201);
  const got = (await get("gus", `/api/chats/${await chatWith("gus", "fresh")}`)).data.messages.at(-1);
  assert.deepEqual(got.contacts, [{ id: who.ivy.id, name: "Test ivy" }]);
  assert.ok(!JSON.stringify(got).includes(ivy.phone));
  assert.equal((await pass("fresh", "plain", who.ivy.id)).status, 403, "not to a member");
  assert.equal((await pass("plain", "gus", who.ivy.id)).status, 403, "not by a member");
  assert.equal((await pass("fresh", "gus", who.kid.id)).status, 404, "an adult can't pass on what they can't see");
  assert.equal((await pass("zoe", "gus", who.kid.id)).status, 403, "nor be given it");

  // Turning it off, or a PIN reset, takes it back from everyone.
  await save("ivy", { ...ivy, share: false });
  assert.deepEqual(await listed("gus"), []);
  assert.equal((await pass("fresh", "gus", who.ivy.id)).status, 404);
  await save("ivy", { ...ivy, share: true });
  assert.deepEqual(await listed("gus"), ["Test ivy"]);
  await cards.prepare("UPDATE pins SET epoch = 'after-a-reset' WHERE card_id = ?").bind(who.ivy.id).run();
  assert.deepEqual(await listed("gus"), []);
});

test("a member's links reach only them, by the same rules as Mail, and the number only if they agree", async () => {
  await signIn("lee", "4000000000121", "1990-01-01");
  await signIn("max", "4000000000122", "1990-01-01");
  await signIn("tia", "4000000000123", "2012-05-05");
  await signIn("tom", "4000000000124", "2013-05-05");
  await signIn("pat", "4000000000125", "1990-01-01", "pending");
  const homeGet = async (as, path) => { const r = await mf.dispatchFetch(HOME + path, { headers: as ? { Cookie: who[as].home } : {} }); return { status: r.status, data: await r.json() }; };
  const change = async (as, body) => { const r = await homePost("/api/me/links", body, who[as].home); return { status: r.status, data: await r.json() }; };
  const links = async (as) => (await homeGet(as, "/api/me/links")).data.links;
  const token = (url) => url.split("/").at(-1);
  const phone = (as, link) => get(as, `/api/links/${link}`);

  assert.equal((await homeGet(null, "/api/me/links")).status, 401);
  assert.equal((await homeGet("pat", "/api/me/links")).status, 403);
  const lee = await links("lee");
  assert.match(lee.mail, /^https:\/\/mail\.capgov\.workers\.dev\/to\/[\w-]{16}$/);
  assert.deepEqual(await links("lee"), lee, "the same links every time");
  assert.deepEqual((await get("lee", "/api/links")).data.links, { mail: lee.mail, text: null });
  const link = token(lee.mail), text = token(lee.text);

  // The mail link opens the conversation that finding them by name opens.
  assert.equal((await post(null, "/api/chats", { link })).status, 401);
  assert.equal((await post("pat", "/api/chats", { link })).status, 403);
  assert.equal((await post("lee", "/api/chats", { link })).status, 409);
  assert.equal((await post("max", "/api/chats", { link: "x".repeat(16) })).status, 404);
  assert.equal((await post("max", "/api/chats", { link: null })).status, 404);
  const { id } = (await post("max", "/api/chats", { link })).data;
  assert.equal(id, await chatWith("max", "lee"));
  // An adult can't start with someone under 18, link or not, and isn't told why.
  const tia = token((await links("tia")).mail), tiaText = token((await links("tia")).text);
  const refused = await post("max", "/api/chats", { link: tia });
  assert.deepEqual([refused.status, refused.data], [404, (await post("max", "/api/chats", { link: "x".repeat(16) })).data]);
  assert.equal((await post("tom", "/api/chats", { link: tia })).status, 201);

  // The text link: off until they have a number and agree.
  assert.equal((await change("lee", { texts: true })).status, 400);
  for (const as of ["lee", "tia"]) await homePost("/api/me/contact", { email: "", phone: "+1 (555) 010-0200", other: "" }, who[as].home);
  assert.equal((await phone("max", text)).status, 404);
  assert.equal((await change("lee", { texts: true })).data.links.texts, true);
  assert.deepEqual((await phone("max", text)).data, { to: { name: "Test lee", phone: "+1 (555) 010-0200" } });
  assert.ok((await get("lee", "/api/links")).data.links.text.endsWith(`/text/${text}`));
  assert.equal((await phone("max", link)).status, 404, "the mail link doesn't give the number");
  assert.equal((await post("max", "/api/chats", { link: text })).data.id, id, "the text link opens Mail too");
  assert.equal((await phone(null, text)).status, 401);
  assert.equal((await phone("pat", text)).status, 403);
  await change("tia", { texts: true });
  assert.equal((await phone("max", tiaText)).status, 404, "a number under 18 isn't shown to an adult");
  assert.equal((await phone("tom", tiaText)).status, 200);
  // Not even to an adult who handles reported mail, who may write to anyone.
  await db.prepare("INSERT INTO staff (card_id, epoch, desks, added) VALUES (?, ?, 'mail', 0)").bind(who.max.id, who.max.epoch).run();
  assert.equal((await post("max", "/api/chats", { link: tia })).status, 201);
  assert.equal((await phone("max", tiaText)).status, 404);

  await change("lee", { texts: false });
  assert.equal((await phone("max", text)).status, 404);
  await change("lee", { texts: true });
  await homePost("/api/me/contact", { email: "lee@example.com", phone: "", other: "" }, who.lee.home);
  await homePost("/api/me/contact", { email: "lee@example.com", phone: "555 010 0300", other: "" }, who.lee.home);
  assert.equal((await phone("max", text)).status, 404, "a new number needs a new yes");

  // New links, a PIN reset and a card that is no longer approved end the old ones.
  const renewed = token((await change("lee", { renew: true })).data.links.mail);
  assert.notEqual(renewed, link);
  assert.equal((await post("max", "/api/chats", { link })).status, 404);
  assert.equal((await post("max", "/api/chats", { link: renewed })).status, 200);
  await cards.prepare("UPDATE cards SET status = 'rejected' WHERE card_id = ?").bind(who.lee.id).run();
  assert.equal((await post("max", "/api/chats", { link: renewed })).status, 404);
  await cards.prepare("UPDATE pins SET epoch = 'after-a-reset' WHERE card_id = ?").bind(who.tia.id).run();
  assert.equal((await post("tom", "/api/chats", { link: tia })).status, 404);
  assert.equal((await phone("tom", tiaText)).status, 404);
});

test("the short address opens Mail, and the links on it", async () => {
  const { default: mail } = await import("../../information/mail/worker.js");
  const to = (path) => mail.fetch(new Request(`https://mail.capgov.workers.dev${path}`)).headers.get("Location");
  assert.equal(to("/"), `${INFORMATION}/#mail`);
  assert.equal(to("/to/abcDEF123_-xyz00"), `${INFORMATION}/#to-abcDEF123_-xyz00`);
  assert.equal(to("/text/abcDEF123_-xyz00/"), `${INFORMATION}/#text-abcDEF123_-xyz00`);
  assert.equal(to("/to/no#way"), `${INFORMATION}/#mail`);
});
