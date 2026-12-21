// Runs the Home Worker in Miniflare against the real Cards schema (cards/migrations), so a change to
// the Cards tables that Home can't read fails here.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";

const at = (p) => new URL(p, import.meta.url);
const src = (f) => readFileSync(at(`../src/${f}`), "utf8");
const CODE = "1234567890123";
const ORIGIN = "https://home.test";
let mf;

before(async () => {
  mf = new Miniflare({
    compatibilityDate: "2026-08-06", // live is 2026-12-01; this is the newest that Miniflare 4 runs
    modules: [
      { type: "ESModule", path: "worker.js", contents: src("worker.js") },
      ...["index.html", "app.js.txt", "app.css.txt", "favicon.svg.txt"].map((path) => ({ type: "Text", path, contents: src(path) })),
    ],
    d1Databases: { DB: "home", CARDS_DB: "cards" },
    bindings: { SESSION_KEY: "test-key-not-secret" },
    serviceBindings: { CARDS: () => Response.json({ error: "No card" }, { status: 404 }) },
  });
  const run = async (db, sql) => {
    for (const s of sql.replace(/--.*$/gm, "").split(";")) if (s.trim()) await db.prepare(s).run();
  };
  await run(await mf.getD1Database("DB"), readFileSync(at("../schema.sql"), "utf8"));
  const cards = await mf.getD1Database("CARDS_DB");
  const dir = at("../../cards/migrations/");
  for (const f of readdirSync(dir).sort()) await run(cards, readFileSync(new URL(f, dir), "utf8"));
  await cards.prepare("INSERT INTO cards (code, full_name, name_key, rank, dob, registered, has_photo, created, updated) VALUES (?, 'Test Person', 'testperson', 'citizen', '2000-01-01', '2026-12-01', 1, 1, 1)").bind(CODE).run();
  await cards.prepare("INSERT INTO photos (code, photo) VALUES (?, ?)").bind(CODE, btoa("jpeg-bytes")).run();
});
after(() => mf?.dispose());

const login = (code) => mf.dispatchFetch(`${ORIGIN}/api/login`, { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ code }) });

test("a member signs in, sees their card and their photo", async () => {
  const res = await login(CODE);
  assert.equal(res.status, 200, await res.clone().text());
  const headers = { Cookie: res.headers.get("Set-Cookie").split(";")[0] };
  const me = await (await mf.dispatchFetch(`${ORIGIN}/api/me`, { headers })).json();
  assert.equal(me.card.full_name, "Test Person");
  assert.equal(me.card.has_photo, true);
  const photo = await mf.dispatchFetch(`${ORIGIN}/api/me/photo`, { headers });
  assert.equal(photo.status, 200);
  assert.equal(await photo.text(), "jpeg-bytes");
});

test("an unknown code is refused", async () => {
  assert.equal((await login("9999999999999")).status, 404);
});

test("the accounts list needs the master login", async () => {
  assert.equal((await mf.dispatchFetch(`${ORIGIN}/api/admin/accounts`)).status, 401);
});
