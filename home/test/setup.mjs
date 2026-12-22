// Home and the real Cards and Records Workers, joined as they are live, in Miniflare. `probe` stands in for another
// CAP site: it reaches Home's Sso entrypoint through a service binding.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { Miniflare } from "miniflare";

const at = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(at(p), "utf8");
export const HOME = "https://home.capgov.workers.dev";
export const CARDS = "https://cards.capgov.workers.dev";
export const RECORDS = "https://cap-records.capgov.workers.dev";
export const RECOVERY = "test-recovery-key-0001"; // made up
export const MASTER = "5550100200300"; // made up
export const MASTER_PIN = "test-master-pin-001";

export async function start(extra = {}) {
  const cards = at("../../cards/");
  execFileSync("npm", ["run", "bundle"], { cwd: cards, stdio: "pipe" }); // needs `npm ci` in cards/
  execFileSync("node", ["build.mjs"], { cwd: at("../../records/"), stdio: "pipe" });
  const compatibilityDate = "2026-08-06"; // live is 2026-12-01; this is the newest that Miniflare 4 runs
  const mf = new Miniflare({
    ...extra,
    workers: [
      {
        name: "home",
        compatibilityDate,
        modules: [
          { type: "ESModule", path: "worker.js", contents: read("../dist/worker.js") },
          ...["index.html", "app.js.txt", "app.css.txt", "favicon.svg.txt"].map((path) => ({ type: "Text", path, contents: read(`../dist/${path}`) })),
        ],
        d1Databases: { DB: "home", CARDS_DB: "cards" },
        serviceBindings: { CARDS: "cards" },
        routes: ["home.capgov.workers.dev/*"],
      },
      {
        name: "cards",
        compatibilityDate,
        modules: [{ type: "ESModule", path: "worker.js", contents: read("../../cards/dist/worker.js") }],
        d1Databases: { DB: "cards" },
        bindings: { ADMIN_CODE: MASTER, SESSION_KEY: "test-key-not-secret" },
        serviceBindings: { HOME: { name: "home", entrypoint: "Sso" } },
        routes: ["cards.capgov.workers.dev/*"],
      },
      {
        name: "records",
        compatibilityDate,
        modules: [
          ...["worker.js", "a4.js"].map((path) => ({ type: "ESModule", path, contents: read(`../../records/dist/${path}`) })),
          ...["index.html", "shim.txt", "a4.txt", "a4worker.txt", "lib-pdf.txt", "lib-pdf-lib.txt", "lib-pdf-worker.txt"].map((path) => ({ type: "Text", path, contents: read(`../../records/dist/${path}`) })),
        ],
        d1Databases: { DB: "records", CARDS_DB: "cards" },
        bindings: { SESSION_KEY: "test-records-key-not-secret", EDITOR_PASSCODE: RECOVERY },
        serviceBindings: { HOME: { name: "home", entrypoint: "Sso" } },
        routes: ["cap-records.capgov.workers.dev/*"],
      },
      {
        name: "probe",
        compatibilityDate,
        modules: [{ type: "ESModule", path: "p.js", contents: "export default { async fetch(r, env) { const [m, ...a] = await r.json(); return Response.json((await env.SSO[m](...a)) ?? null); } }" }],
        serviceBindings: { SSO: { name: "home", entrypoint: "Sso" } },
        routes: ["probe.test/*"],
      },
    ],
  });
  const migrate = async (db, dir) => {
    for (const f of readdirSync(at(dir)).sort()) {
      for (const s of read(dir + f).replace(/--.*$/gm, "").split(/;(?!\s*END\b)/)) if (s.trim()) await db.prepare(s).run();
    }
  };
  const home = await mf.getD1Database("DB", "home");
  const cardsDb = await mf.getD1Database("DB", "cards");
  await migrate(home, "../migrations/");
  await migrate(cardsDb, "../../cards/migrations/");
  const { hashPin } = await import("./pin.mjs");
  await cardsDb.prepare("INSERT INTO meta (k, v) VALUES ('pin', ?), ('pin_ver', '1')").bind(await hashPin(MASTER_PIN)).run();
  return { mf, home, cards: cardsDb, records: await mf.getD1Database("DB", "records") };
}
