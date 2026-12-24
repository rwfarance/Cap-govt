// Home and the real Cards and Records Workers, joined as they are live, in Miniflare. `probe` stands in for another
// CAP site: it reaches Home's Sso entrypoint through a service binding.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { Miniflare } from "miniflare";

const at = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(at(p), "utf8");
export const HOME = "https://home.capgov.workers.dev";
export const CARDS = "https://cards.capgov.workers.dev";
export const RECORDS = "https://cap-records.capgov.workers.dev";
export const INFORMATION = "https://information.capgov.workers.dev";
export const RECOVERY = "test-recovery-key-0001"; // made up
export const MASTER = "5550100200300"; // made up
export const MASTER_PIN = "test-master-pin-001";

/** A pretend Gmail. Keeps every email it takes, and refuses recipients that start with "bounce". */
async function mailServer() {
  const mails = [];
  const server = createServer((socket) => {
    let seen = "", data = false, to = "", signedIn = false;
    const say = (line) => socket.write(`${line}\r\n`);
    say("220 test");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      seen += chunk;
      for (let i; (i = seen.indexOf(data ? "\r\n.\r\n" : "\r\n")) >= 0; ) {
        const got = seen.slice(0, i);
        seen = seen.slice(i + (data ? 5 : 2));
        if (data) {
          const [head, body] = got.split("\r\n\r\n");
          mails.push({ to, head, subject: /^Subject: (.*)$/m.exec(head)[1].trim(), body: Buffer.from(body, "base64").toString().replace(/\r\n/g, "\n") });
          data = false, say("250 taken");
        } else if (got.startsWith("EHLO")) say("250-test\r\n250 AUTH PLAIN");
        else if (got.startsWith("AUTH PLAIN ")) {
          signedIn = Buffer.from(got.slice(11), "base64").toString() === "\0office@example.com\0abcdefghijklmnop";
          say(signedIn ? "235 ok" : "535 no");
        } else if (got.startsWith("MAIL FROM:")) say(signedIn ? "250 ok" : "530 no");
        else if (got.startsWith("RCPT TO:")) (to = /<(.*)>/.exec(got)[1]), say(to.startsWith("bounce") ? "550 no such user" : "250 ok");
        else if (got === "DATA") (data = true), say("354 go on");
        else if (got === "QUIT") say("221 bye"), socket.end();
        else say("500 what");
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  server.unref();
  return { mails, port: server.address().port };
}

export async function start(extra = {}) {
  const { mails, port } = await mailServer();
  const cards = at("../../cards/");
  execFileSync("npm", ["run", "bundle"], { cwd: cards, stdio: "pipe" }); // needs `npm ci` in cards/
  execFileSync("node", ["build.mjs"], { cwd: at("../../records/"), stdio: "pipe" });
  execFileSync("node", ["build.mjs"], { cwd: at("../../information/"), stdio: "pipe" });
  const compatibilityDate = "2026-08-06"; // live is 2026-12-01; this is the newest that Miniflare 4 runs
  const mf = new Miniflare({
    ...extra,
    workers: [
      {
        name: "home",
        compatibilityDate,
        modules: [
          ...["worker.js", "smtp.js"].map((path) => ({ type: "ESModule", path, contents: read(`../dist/${path}`) })),
          ...["index.html", "app.js.txt", "app.css.txt", "favicon.svg.txt"].map((path) => ({ type: "Text", path, contents: read(`../dist/${path}`) })),
        ],
        d1Databases: { DB: "home", CARDS_DB: "cards" },
        serviceBindings: { CARDS: "cards" },
        bindings: { GMAIL_USER: "office@example.com", GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop", SMTP: { hostname: "127.0.0.1", port, secureTransport: "off" } },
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
        name: "information",
        compatibilityDate,
        modules: [
          ...["worker.js", "seal.js"].map((path) => ({ type: "ESModule", path, contents: read(`../../information/dist/${path}`) })),
          ...["index.html", "app.js.txt", "app.css.txt", "favicon.svg.txt"].map((path) => ({ type: "Text", path, contents: read(`../../information/dist/${path}`) })),
        ],
        d1Databases: { DB: "information", CARDS_DB: "cards" },
        bindings: { MAIL_KEY: Buffer.alloc(32, 7).toString("base64") },
        serviceBindings: { HOME: { name: "home", entrypoint: "Sso" }, RECORDS: "records", RECORDS_DESK: { name: "records", entrypoint: "Bureau" }, CARDS: { name: "cards", entrypoint: "Bureau" } },
        routes: ["information.capgov.workers.dev/*"],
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
  const information = await mf.getD1Database("DB", "information");
  await migrate(information, "../../information/migrations/");
  const { hashPin } = await import("./pin.mjs");
  await cardsDb.prepare("INSERT INTO meta (k, v) VALUES ('pin', ?), ('pin_ver', '1')").bind(await hashPin(MASTER_PIN)).run();
  /** Makes a card and types the emailed code, as its maker does. Returns the sign-in on Cards. */
  const makeCard = async (fields, headers = {}) => {
    const post = (path, body) => mf.dispatchFetch(CARDS + path, { method: "POST", headers, body: JSON.stringify(body) });
    const made = await post("/api/cards", fields);
    if (made.status !== 201) return made;
    const emailCode = /code: (\d{6})/.exec(mails.findLast((m) => m.to === fields.email && m.body.includes(fields.code)).body)[1];
    const r = await post("/api/login", { code: fields.code, pin: fields.pin, emailCode });
    return new Response(r.body, { status: r.status === 200 ? 201 : r.status, headers: Object.fromEntries(r.headers) });
  };
  return { mf, mails, makeCard, information, home, cards: cardsDb, records: await mf.getD1Database("DB", "records") };
}
