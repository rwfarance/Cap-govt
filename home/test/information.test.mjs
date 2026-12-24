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
