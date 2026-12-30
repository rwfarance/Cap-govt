// information.capgov.workers.dev: the Bureau of Information, with the Department of Mail and the Department of
// Distribution of Information.
//
//   GET  /api/me                      -> who is signed in, and what they may do here
//   POST /api/sso {pass, verifier}    -> back from Home, signed in (home/README.md)
//   POST /api/logout                  -> signs out of every CAP site
//   GET  /api/posts?desk=&before=     -> news (anyone) or newsletters (approved members), newest first
//   POST /api/posts, /api/posts/:id, /api/posts/:id/delete   -> officials of that desk
//   GET  /api/events?from=&to=, /api/events/:id.ics; POST /api/events, /api/events/:id, /api/events/:id/delete
//   GET  /api/people?q=               -> members to write to, by name; never their contact details
//   GET  /api/records?q=              -> the public documents of Government Records (anyone), the private ones too for the
//                                        master login; POST /api/records/:id {private, seen} -> it makes one public or private
//   GET  /api/chats, /api/chats/:id   -> the member's conversations
//   POST /api/chats {to} or {link}    -> opens the conversation with that member, or with the owner of a mail link
//   GET  /api/links, /api/links/:link -> the member's own links to give out; the name and number behind a text link
//   POST /api/chats/:id/send (form: body, record, contact, file), /block, /report
//   GET  /api/files/:id               -> a document from a conversation
//   GET  /api/cards, /api/cards/:id/photo; POST /api/cards/:id/desks, /records, /admin -> every card and what its owner may do, for admins only
//   GET  /api/contacts              -> the contact details members share with the Founders, for admins only
//        /cards/...                 -> CAP Cards itself, shown here with this site's sign-in
//   GET  /api/reports, /api/reports/:id; POST /api/reports/:id/close -> officials of the Department of Mail

import { seal, sealJson, unseal, unsealJson } from "./seal.js";
import HTML from "./index.html";
import JS from "./app.js.txt";
import CSS from "./app.css.txt";
import FAVICON from "./favicon.svg.txt";

const ASSET_HASH = "__ASSET_HASH__";
const SITE = "information";
const COOKIE = "__Host-cap_information";
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const DAY_MS = 24 * 3600e3;
const LIMITS = {
  bodyBytes: 40_000, title: 120, post: 10_000, details: 2000, place: 120, page: 20,
  message: 4000, reason: 1000, chatsPerDay: 20, messagesPerDay: 300, people: 20,
  files: 4, fileBytes: 5 * 2 ** 20, uploadPerDay: 30 * 2 ** 20, uploadTotal: 300 * 2 ** 20,
};
const CHUNK = 2 ** 20; // D1 rows hold at most 2 MB
const RECORDS = "https://cap-records.capgov.workers.dev";
/** The documents that can be sent, by the end of their name. */
const FILE_TYPES = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  txt: "text/plain", csv: "text/csv", rtf: "application/rtf", doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pages: "application/vnd.apple.pages", numbers: "application/vnd.apple.numbers", key: "application/vnd.apple.keynote",
};

const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "Permissions-Policy": "geolocation=(), microphone=(), camera=(), payment=()",
};
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

class HttpError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message, fields: err.fields }, err.status);
      console.error("Unhandled error", err instanceof Error ? err.stack : err);
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  },
};

async function route(request, env) {
  const url = new URL(request.url);
  const { pathname: path } = url;
  const { method } = request;
  if (path === "/cards" || path.startsWith("/cards/")) return cardsSite(request, env, url);
  if (!path.startsWith("/api/")) {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed.");
    switch (path) {
      case "/":
        return asset(HTML, "text/html; charset=utf-8", { "Content-Security-Policy": CSP, "Cache-Control": "no-cache" });
      case `/app.${ASSET_HASH}.js`:
        return asset(JS, "text/javascript; charset=utf-8");
      case `/app.${ASSET_HASH}.css`:
        return asset(CSS, "text/css; charset=utf-8");
      case "/favicon.svg":
        return asset(FAVICON, "image/svg+xml", { "Cache-Control": "public, max-age=86400" });
      case "/robots.txt":
        return asset("User-agent: *\nDisallow: /\n", "text/plain; charset=utf-8", { "Cache-Control": "public, max-age=86400" });
      default:
        return new Response("Not found", { status: 404, headers: SECURITY });
    }
  }
  if (method === "POST" && request.headers.get("Origin") !== url.origin) throw new HttpError(403, "Requests from other sites aren't allowed.");

  const [, , what, id, action] = path.split("/");
  switch (`${method} ${what}${id ? "/:id" : ""}${action ? `/${action}` : ""}`) {
    case "GET me":
      return json(await me(env, await identify(request, env)));
    case "POST sso":
      return sso(env, await body(request));
    case "POST logout": {
      const ref = cookieOf(request);
      if (ref) await env.HOME.end(SITE, ref);
      return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
    }
    case "GET posts":
      return listPosts(env, await identify(request, env), url.searchParams);
    case "POST posts":
      return addPost(env, await identify(request, env), await body(request));
    case "POST posts/:id":
      return editPost(env, await identify(request, env), id, await body(request));
    case "POST posts/:id/delete":
      return deletePost(env, await identify(request, env), id);
    case "GET events":
      return listEvents(env, await identify(request, env), url.searchParams);
    case "GET events/:id":
      return calendarFile(env, await identify(request, env), id.replace(/\.ics$/, ""));
    case "POST events":
    case "POST events/:id":
      return saveEvent(env, await identify(request, env), id, await body(request));
    case "POST events/:id/delete":
      return deleteEvent(env, await identify(request, env), id);
    case "GET people":
      return people(env, cardholder(await identify(request, env)), url.searchParams.get("q") ?? "");
    case "GET records":
      return json({ records: await findRecords(env, url.searchParams.get("q") ?? "", (await identify(request, env))?.admin ? cookieOf(request) : null) });
    case "POST records/:id":
      master(await identify(request, env));
      return setPrivate(env, cookieOf(request), decodeURIComponent(id), await body(request));
    case "GET chats":
      return listChats(env, cardholder(await identify(request, env)));
    case "POST chats":
      return startChat(env, cardholder(await identify(request, env)), await body(request));
    case "GET links":
      cardholder(await identify(request, env));
      return json({ links: await env.HOME.myLinks(SITE, cookieOf(request)) });
    case "GET links/:id": {
      cardholder(await identify(request, env));
      const to = await env.HOME.linkPhone(SITE, cookieOf(request), id);
      if (!to) throw new HttpError(404, DEAD_LINK);
      return json({ to });
    }
    case "GET chats/:id":
      return openChat(env, cardholder(await identify(request, env)), id);
    case "POST chats/:id/send":
      return send(env, cardholder(await identify(request, env)), id, request, cookieOf(request));
    case "POST chats/:id/block":
      return block(env, cardholder(await identify(request, env)), id, await body(request));
    case "POST chats/:id/report":
      return report(env, cardholder(await identify(request, env)), id, await body(request));
    case "GET files/:id":
      return download(env, cardholder(await identify(request, env)), id);
    case "GET contacts":
      master(await identify(request, env));
      return json(await contacts(env, cookieOf(request)));
    case "GET cards":
      master(await identify(request, env));
      return listCards(env, cookieOf(request));
    case "GET cards/:id/photo":
      master(await identify(request, env));
      return photo(env, id);
    case "POST cards/:id/desks":
      master(await identify(request, env));
      return setDesks(env, id, await body(request));
    case "POST cards/:id/records": {
      master(await identify(request, env));
      const { status, error, perms } = await env.RECORDS_DESK.setPerms(cookieOf(request), id, (await body(request)).perms);
      if (error) throw new HttpError(status, error);
      return json({ records: perms });
    }
    case "POST cards/:id/admin":
      master(await identify(request, env));
      if (!(await env.HOME.trustFounder(id))) throw new HttpError(409, "Only an approved founder who has chosen a PIN can be an admin.");
      return json({ admin: true });
    case "GET reports":
      return listReports(env, official(await identify(request, env), "mail"));
    case "GET reports/:id":
      return openReport(env, official(await identify(request, env), "mail"), id);
    case "POST reports/:id/close":
      return closeReport(env, official(await identify(request, env), "mail"), id);
    default:
      throw new HttpError(404, "Not found.");
  }
}

// ---------- who is asking ----------

/** Home is asked on every request, so signing out anywhere or a PIN reset counts at once. Null when signed out. */
async function identify(request, env) {
  const ref = cookieOf(request);
  const who = ref ? await env.HOME.check(SITE, ref) : null;
  if (!who) return null;
  // The master login, which Home carries only here. It has no card, so it can't write or read mail; it can do the rest.
  if (who.master) return { master: true, admin: true, card_id: null, epoch: null, name: "Founder's office", approved: true, desks: ALL_DESKS };
  const approved = who.status === "approved" && !!who.pin_epoch;
  // Powers come from this table alone. A card's rank gives none: anyone can choose any rank.
  const row = approved ? await env.DB.prepare("SELECT desks FROM staff WHERE card_id = ? AND epoch = ?").bind(who.card_id, who.pin_epoch).first() : null;
  const given = row ? row.desks.split(",").filter(Boolean) : [];
  // A member whose card Home has made an admin: every desk, and mail of their own. Being an admin doesn't lift the rule about under-18s.
  return { card_id: who.card_id, epoch: who.pin_epoch, name: who.full_name, approved, admin: !!who.admin && approved, desks: who.admin && approved ? ALL_DESKS : given, writesToAll: given.includes("mail") };
}

function member(who) {
  if (!who) throw new HttpError(401, "Sign in with CAP first.");
  if (!who.approved) throw new HttpError(403, "This opens once the Founder's office approves your card.");
  return who;
}

/** A member with a card of their own, which mail needs. */
function cardholder(who) {
  if (member(who).master) throw new HttpError(403, "The admin sign-in has no card. Sign in with your own card to use mail.");
  return who;
}

function master(who) {
  if (!who?.admin) throw new HttpError(403, "Only the admin sign-in can open the cards.");
  return who;
}

function official(who, desk) {
  if (!member(who).desks.includes(desk)) throw new HttpError(403, "Only an official of that department can do that.");
  return who;
}

async function me(env, who) {
  if (!who) return { me: null };
  const out = { name: who.name, approved: who.approved, admin: !!who.admin, card: !who.master, desks: who.desks, newMail: 0, newIssues: 0, reports: 0 };
  if (who.approved) {
    const [mail, issues, reports] = await env.DB.batch([
      env.DB.prepare("SELECT COALESCE(SUM(unread), 0) AS n FROM parties WHERE card_id = ? AND epoch = ?").bind(who.card_id, who.epoch),
      env.DB.prepare("SELECT COUNT(*) AS n FROM posts WHERE desk = 'distribution' AND created > COALESCE((SELECT at FROM seen WHERE card_id = ?), 0)").bind(who.card_id),
      env.DB.prepare(`SELECT COUNT(*) AS n FROM reports r WHERE closed IS NULL AND ${NOT_IN_IT}`).bind(who.card_id),
    ]);
    out.newMail = mail.results[0].n;
    if (!who.master) out.newIssues = issues.results[0].n;
    if (who.desks.includes("mail")) out.reports = reports.results[0].n;
  }
  return { me: out };
}

async function sso(env, input) {
  const who = await env.HOME.redeem(SITE, String(input.pass ?? ""), String(input.verifier ?? ""));
  if (!who) throw new HttpError(401, "That sign-in has run out. Please sign in again.");
  const seconds = Math.max(0, Math.floor((who.until - Date.now()) / 1000));
  return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=${who.ref}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict` });
}

// ---------- news and newsletters ----------

const DESKS = ["news", "distribution"];
const ALL_DESKS = [...DESKS, "mail"];
const deskOf = (v) => {
  if (!DESKS.includes(v)) throw new HttpError(400, "Unknown department.");
  return v;
};
const POST_COLUMNS = "id, desk, title, body, pinned, by_name, created, updated";

/** Newest first. The first page also starts with the pinned ones, and marks newsletters as seen. */
async function listPosts(env, who, q) {
  const desk = deskOf(q.get("desk"));
  if (desk === "distribution") member(who);
  const before = Number(q.get("before")) || null;
  const find = (where, ...args) => env.DB.prepare(`SELECT ${POST_COLUMNS} FROM posts WHERE desk = ? AND ${where}`).bind(desk, ...args).all();
  const rows = (await find("pinned = 0 AND created < ? ORDER BY created DESC LIMIT ?", before ?? Number.MAX_SAFE_INTEGER, LIMITS.page + 1)).results;
  const pinned = before ? [] : (await find("pinned = 1 ORDER BY created DESC")).results;
  let seen = null;
  if (desk === "distribution" && !before && !who.master) {
    seen = (await env.DB.prepare("SELECT at FROM seen WHERE card_id = ?").bind(who.card_id).first())?.at ?? 0;
    await env.DB.prepare("INSERT INTO seen (card_id, at) VALUES (?, ?) ON CONFLICT (card_id) DO UPDATE SET at = excluded.at").bind(who.card_id, Date.now()).run();
  }
  const posts = [...pinned, ...rows.slice(0, LIMITS.page)].map((p) => ({ ...p, pinned: !!p.pinned, fresh: seen !== null && p.created > seen }));
  return json({ posts, more: rows.length > LIMITS.page });
}

function cleanPost(input) {
  return { ...clean(input, { title: ["Give it a title.", LIMITS.title], body: ["Write something first.", LIMITS.post] }), pinned: input.pinned === true ? 1 : 0 };
}

async function addPost(env, who, input) {
  const desk = deskOf(input.desk);
  official(who, desk);
  const p = cleanPost(input);
  const row = await env.DB.prepare(`INSERT INTO posts (id, desk, title, body, pinned, by_name, by_card, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${POST_COLUMNS}`)
    .bind(newId(), desk, p.title, p.body, p.pinned, who.name, who.card_id ?? "master", Date.now())
    .first();
  return json({ post: { ...row, pinned: !!row.pinned } }, 201);
}

async function postFor(env, who, id) {
  member(who);
  const post = await env.DB.prepare("SELECT desk FROM posts WHERE id = ?").bind(id).first();
  if (!post) throw new HttpError(404, "That post is gone.");
  official(who, post.desk);
}

async function editPost(env, who, id, input) {
  await postFor(env, who, id);
  const p = cleanPost(input);
  await env.DB.prepare("UPDATE posts SET title = ?, body = ?, pinned = ?, updated = ? WHERE id = ?").bind(p.title, p.body, p.pinned, Date.now(), id).run();
  return json({ ok: true });
}

async function deletePost(env, who, id) {
  await postFor(env, who, id);
  await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

// ---------- the calendar ----------
// Dates and times are Arizona's, which is 7 hours behind UTC all year.

const KINDS = ["meeting", "vote", "deadline", "event"];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v) => typeof v === "string" && DAY_RE.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v;
const EVENT_COLUMNS = "id, kind, title, day, time, place, details, open";
const eventOut = (e) => ({ ...e, open: !!e.open });

/** From one day to another, both included. `from` alone gives the next few. */
async function listEvents(env, who, q) {
  const from = q.get("from"), to = q.get("to") ?? "9999-12-31";
  if (!isDay(from) || !isDay(to)) throw new HttpError(400, "Choose a date.");
  const { results } = await env.DB.prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE day BETWEEN ? AND ? AND (open = 1 OR ?) ORDER BY day, time LIMIT ?`)
    .bind(from, to, who?.approved ? 1 : 0, q.get("to") ? 300 : 4)
    .all();
  return json({ events: results.map(eventOut) });
}

async function saveEvent(env, who, id, input) {
  official(who, "news");
  const v = clean(input, { title: ["Give it a title.", LIMITS.title], place: ["", LIMITS.place], details: ["", LIMITS.details] });
  const fields = {};
  if (!KINDS.includes(input.kind)) fields.kind = "Choose what it is.";
  if (!isDay(input.day)) fields.day = "Choose a date.";
  const time = input.time || "";
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fields.time = "Choose a time, or leave it empty.";
  if (Object.keys(fields).length) throw new HttpError(400, "Please fix the highlighted fields.", fields);
  const now = Date.now();
  const values = [input.kind, v.title, input.day, time, v.place, v.details, input.open === true ? 1 : 0, now];
  if (!id) {
    id = newId();
    await env.DB.prepare("INSERT INTO events (kind, title, day, time, place, details, open, updated, id, by_card, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(...values, id, who.card_id ?? "master", now).run();
  } else {
    const done = await env.DB.prepare("UPDATE events SET kind = ?, title = ?, day = ?, time = ?, place = ?, details = ?, open = ?, updated = ? WHERE id = ?").bind(...values, id).run();
    if (!done.meta.changes) throw new HttpError(404, "That date is gone.");
  }
  return json({ id });
}

async function deleteEvent(env, who, id) {
  official(who, "news");
  await env.DB.prepare("DELETE FROM events WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

/** One date as a file that iPhone, Google, Outlook and other calendars can add. */
async function calendarFile(env, who, id) {
  const e = await env.DB.prepare("SELECT * FROM events WHERE id = ? AND (open = 1 OR ?)").bind(id, who?.approved ? 1 : 0).first();
  if (!e) throw new HttpError(404, "That date is gone.");
  const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, "");
  const esc = (t) => t.replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
  const start = Date.parse(`${e.day}T${e.time || "00:00"}:00-07:00`);
  const next = new Date(Date.parse(`${e.day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Cap Government//Bureau of Information//EN", "BEGIN:VEVENT",
    `UID:${e.id}@information.capgov.workers.dev`, `DTSTAMP:${stamp(e.updated)}`,
    ...(e.time ? [`DTSTART:${stamp(start)}`, `DTEND:${stamp(start + 3600e3)}`] : [`DTSTART;VALUE=DATE:${e.day.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${next.replace(/-/g, "")}`]),
    `SUMMARY:${esc(e.title)}`, ...(e.place ? [`LOCATION:${esc(e.place)}`] : []), ...(e.details ? [`DESCRIPTION:${esc(e.details)}`] : []),
    "END:VEVENT", "END:VCALENDAR",
  ];
  // Lines longer than 75 bytes go on in the next one, after a space. 18 characters are at most 72 bytes.
  const fold = (l) => (new TextEncoder().encode(l).length <= 75 ? l : [...l].reduce((a, c, i) => a + (i && i % 18 === 0 ? "\r\n " : "") + c, ""));
  return new Response(lines.map(fold).join("\r\n") + "\r\n", { headers: { ...SECURITY, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="cap-calendar.ics"', "Cache-Control": "no-store" } });
}

// ---------- finding members ----------

/** The day someone turning 18 today was born. */
const adultBorn = () => {
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  return `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
};
const REACHABLE = "c.status = 'approved' AND c.unverified = 0";
const like = (q) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

/** Many members are under 18. An adult can't find one or write to one first, but can answer. Officials of the
 *  Department of Mail can write to anyone. */
async function mayWriteToAll(env, who) {
  if (who.writesToAll) return true;
  const me = await env.CARDS_DB.prepare("SELECT dob FROM cards WHERE card_id = ?").bind(who.card_id).first();
  return !!me && me.dob > adultBorn();
}

/** By name. Shows only the name and rank, and never why someone isn't in the list. */
async function people(env, who, q) {
  const name = q.normalize("NFC").trim().slice(0, 60);
  if (name.length < 2) return json({ people: [] });
  const { results } = await env.CARDS_DB.prepare(
    `SELECT c.card_id AS id, c.full_name AS name, c.rank FROM cards c JOIN pins p ON p.card_id = c.card_id
     WHERE ${REACHABLE} AND c.card_id != ?1 AND c.full_name LIKE ?2 ESCAPE '\\' AND (?3 OR c.dob <= ?4) ORDER BY c.full_name COLLATE NOCASE LIMIT ?5`,
  )
    .bind(who.card_id, like(name), (await mayWriteToAll(env, who)) ? 1 : 0, adultBorn(), LIMITS.people)
    .all();
  return json({ people: results });
}

// ---------- conversations ----------

const NOT_HERE = "That conversation isn't here.";
/** One answer for every reason, so that a link never tells an adult that its owner is under 18. */
const DEAD_LINK = "This link doesn't work with your card. Ask the person who gave it to you for a new one, or find them by name in Mail.";

/** The conversation, if `who` is in it with the card's current PIN epoch: {id, me, them}. */
async function chatFor(env, who, id) {
  const { results } = await env.DB.prepare("SELECT * FROM parties WHERE chat = ?").bind(id).all();
  const me = results.find((p) => p.card_id === who.card_id && p.epoch === who.epoch);
  if (!me) throw new HttpError(404, NOT_HERE);
  return { id, me, them: results.find((p) => p !== me) };
}

async function listChats(env, who) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.updated, me.unread, them.name FROM parties me JOIN chats c ON c.id = me.chat JOIN parties them ON them.chat = c.id AND them.card_id != me.card_id
     WHERE me.card_id = ? AND me.epoch = ? AND EXISTS (SELECT 1 FROM messages WHERE chat = c.id) ORDER BY c.updated DESC LIMIT 200`,
  )
    .bind(who.card_id, who.epoch)
    .all();
  return json({ chats: results });
}

/** Opens the conversation with a member, and starts it if there is none. A link only says who: the same rules hold. */
async function startChat(env, who, input) {
  const linked = input.link !== undefined;
  const missing = () => new HttpError(404, linked ? DEAD_LINK : "That member can't be found.");
  const to = linked ? await env.HOME.linkOwner(String(input.link)) : String(input.to ?? "");
  if (!to) throw missing();
  if (linked && to === who.card_id) throw new HttpError(409, "This is your own link. Give it to someone else, and it will open a message to you.");
  const them = await env.CARDS_DB.prepare(`SELECT c.card_id, c.full_name, c.dob, p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ? AND ${REACHABLE}`).bind(to).first();
  if (!them || to === who.card_id) throw missing();
  const pair = [`${who.card_id}:${who.epoch}`, `${to}:${them.epoch}`].sort().join("|");
  const find = () => env.DB.prepare("SELECT id FROM chats WHERE pair = ?").bind(pair).first();
  const old = await find();
  if (old) return json(old);
  if (them.dob > adultBorn() && !(await mayWriteToAll(env, who))) throw missing();
  const id = newId(), now = Date.now();
  const party = (card, epoch, name) => env.DB.prepare("INSERT INTO parties (chat, card_id, epoch, name) SELECT id, ?, ?, ? FROM chats WHERE id = ?").bind(card, epoch, name, id);
  const [made] = await env.DB.batch([
    env.DB.prepare("INSERT INTO chats (id, pair, created, updated) SELECT ?1, ?2, ?3, ?3 WHERE (SELECT COUNT(*) FROM started WHERE card_id = ?4 AND at > ?5) < ?6 ON CONFLICT (pair) DO NOTHING").bind(id, pair, now, who.card_id, now - DAY_MS, LIMITS.chatsPerDay),
    party(who.card_id, who.epoch, who.name),
    party(to, them.epoch, them.full_name),
    env.DB.prepare("INSERT INTO started (card_id, at) SELECT ?, ? FROM chats WHERE id = ?").bind(who.card_id, now, id),
    env.DB.prepare("DELETE FROM started WHERE at < ?").bind(now - DAY_MS),
  ]);
  if (made.meta.changes) return json({ id }, 201);
  const other = await find(); // both opened it at the same moment
  if (other) return json(other);
  throw new HttpError(429, "That's all the new conversations you can start today. Please try again tomorrow.");
}

async function readMessages(env, id, myCard) {
  const { results } = await env.DB.prepare("SELECT m.id, m.by_card, p.name, m.sealed, m.created FROM messages m JOIN parties p ON p.chat = m.chat AND p.card_id = m.by_card WHERE m.chat = ? ORDER BY m.created DESC, m.rowid DESC LIMIT 200").bind(id).all();
  return Promise.all(
    results.reverse().map(async (m) => ({ id: m.id, mine: m.by_card === myCard, name: m.name, created: m.created, ...(await unsealJson(env, `message:${id}:${m.id}`, m.sealed)) })),
  );
}

async function openChat(env, who, id) {
  const { me, them } = await chatFor(env, who, id);
  const messages = await readMessages(env, id, who.card_id);
  if (me.unread) await env.DB.prepare("UPDATE parties SET unread = MAX(0, unread - ?) WHERE chat = ? AND card_id = ?").bind(me.unread, id, who.card_id).run();
  const blocked = !!(await env.DB.prepare("SELECT 1 FROM blocks WHERE card_id = ? AND other = ?").bind(who.card_id, them.card_id).first());
  return json({ chat: { id, name: them.name, blocked }, messages });
}

async function send(env, who, id, request, ref) {
  const { them } = await chatFor(env, who, id);
  const raw = await readUpTo(request, LIMITS.files * LIMITS.fileBytes + 100_000, "Those documents are too big. Each one can be 5 MB.");
  let form;
  try {
    form = await new Response(raw, { headers: { "Content-Type": request.headers.get("Content-Type") ?? "" } }).formData();
  } catch {
    throw new HttpError(400, "That request couldn't be read.");
  }
  const text = String(form.get("body") ?? "").normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (text.length > LIMITS.message) throw new HttpError(400, "Please fix the highlighted fields.", { body: `Keep this to ${LIMITS.message.toLocaleString("en-US")} characters.` });
  const uploads = form.getAll("file").filter((f) => typeof f !== "string" && f.size);
  const wanted = [...new Set(form.getAll("record").map(String))];
  const people = [...new Set(form.getAll("contact").map(String))];
  if (!text && !uploads.length && !wanted.length && !people.length) throw new HttpError(400, "Please fix the highlighted fields.", { body: "Write something or add a document." });
  if (uploads.length + wanted.length + people.length > LIMITS.files) throw new HttpError(400, `Send up to ${LIMITS.files} documents at a time.`);
  for (const f of uploads) {
    if (f.size > LIMITS.fileBytes) throw new HttpError(413, `"${f.name}" is too big. Each document can be 5 MB.`);
    if (!typeOf(f.name)) throw new HttpError(415, `"${f.name}" can't be sent. Send a PDF, picture, text, Word, Excel, PowerPoint, Pages, Numbers or Keynote file.`);
  }
  const all = wanted.length ? await publicRecords(env) : [];
  const records = wanted.map((r) => all.find((x) => x.id === r)).map((r) => r && { id: r.id, name: r.name });
  if (records.includes(undefined)) throw new HttpError(404, "One of those records is no longer public.");

  const shared = people.length ? await passOn(env, master(who) && ref, them, people) : [];

  const pin = await env.CARDS_DB.prepare(`SELECT p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ? AND ${REACHABLE}`).bind(them.card_id).first();
  const stopped = await env.DB.prepare("SELECT card_id FROM blocks WHERE (card_id = ?1 AND other = ?2) OR (card_id = ?2 AND other = ?1)").bind(who.card_id, them.card_id).all();
  if (stopped.results.some((b) => b.card_id === who.card_id)) throw new HttpError(403, `You blocked ${them.name}. Unblock them to write.`);
  if (pin?.epoch !== them.epoch || stopped.results.length) throw new HttpError(403, `${them.name} isn't taking messages here right now.`);

  const now = Date.now();
  const size = uploads.reduce((n, f) => n + f.size, 0);
  if (size) {
    const used = await env.DB.prepare("SELECT COALESCE(SUM(size), 0) AS total, COALESCE(SUM(CASE WHEN by_card = ? AND created > ? THEN size END), 0) AS mine FROM files").bind(who.card_id, now - DAY_MS).first();
    if (used.mine + size > LIMITS.uploadPerDay) throw new HttpError(429, "That's all the documents you can send today. Please try again tomorrow.");
    if (used.total + size > LIMITS.uploadTotal) throw new HttpError(507, "There's no room for more documents right now. Please tell the Bureau.");
  }
  const message = newId();
  const files = uploads.map((f) => ({ id: newId(), name: f.name.slice(-150), size: f.size }));
  const sealed = await sealJson(env, `message:${id}:${message}`, { text, files, records, contacts: shared });
  const there = "SELECT 1 FROM messages WHERE id = ?"; // the rest goes in only if the message did
  const [made] = await env.DB.batch([
    env.DB.prepare("INSERT INTO messages (id, chat, by_card, sealed, created) SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM messages WHERE by_card = ?3 AND created > ?6) < ?7").bind(message, id, who.card_id, sealed, now, now - DAY_MS, LIMITS.messagesPerDay),
    env.DB.prepare(`UPDATE chats SET updated = ? WHERE id = ? AND EXISTS (${there})`).bind(now, id, message),
    env.DB.prepare(`UPDATE parties SET unread = unread + 1 WHERE chat = ? AND card_id = ? AND EXISTS (${there})`).bind(id, them.card_id, message),
  ]);
  if (!made.meta.changes) throw new HttpError(429, "That's all you can send today. Please try again tomorrow.");
  try {
    for (const [i, f] of files.entries()) {
      const bytes = new Uint8Array(await uploads[i].arrayBuffer());
      const n = Math.ceil(bytes.length / CHUNK);
      for (let s = 0; s < n; s++) {
        await env.DB.prepare("INSERT INTO file_chunks (file, seq, data) VALUES (?, ?, ?)").bind(f.id, s, await seal(env, `file:${f.id}:${s}`, bytes.subarray(s * CHUNK, (s + 1) * CHUNK))).run();
      }
      await env.DB.prepare("INSERT INTO files (id, chat, message, by_card, size, chunks, created) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(f.id, id, message, who.card_id, f.size, n, now).run();
    }
  } catch (err) {
    // A message must not promise a document that isn't there.
    await env.DB.batch([
      ...files.flatMap((f) => [env.DB.prepare("DELETE FROM file_chunks WHERE file = ?").bind(f.id), env.DB.prepare("DELETE FROM files WHERE id = ?").bind(f.id)]),
      env.DB.prepare("DELETE FROM messages WHERE id = ?").bind(message),
      env.DB.prepare("UPDATE parties SET unread = MAX(0, unread - 1) WHERE chat = ? AND card_id = ?").bind(id, them.card_id),
    ]);
    throw err;
  }
  return json({ ok: true }, 201);
}

const typeOf = (name) => {
  const end = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  return end && Object.hasOwn(FILE_TYPES, end) ? FILE_TYPES[end] : null;
};

/** For the two members of the conversation, and for officials while it is reported. */
async function download(env, who, id) {
  const f = await env.DB.prepare("SELECT * FROM files WHERE id = ?").bind(id).first();
  if (!f) throw new HttpError(404, "That document isn't here.");
  try {
    await chatFor(env, who, f.chat);
  } catch (err) {
    const open = who.desks.includes("mail") && (await env.DB.prepare(`SELECT 1 FROM reports r WHERE chat = ? AND closed IS NULL AND ${NOT_IN_IT}`).bind(f.chat, who.card_id).first());
    if (!open) throw err;
  }
  const m = await env.DB.prepare("SELECT sealed FROM messages WHERE id = ?").bind(f.message).first();
  const { name } = (await unsealJson(env, `message:${f.chat}:${f.message}`, m.sealed)).files.find((x) => x.id === id);
  let seq = 0;
  const stream = new ReadableStream({
    async pull(c) {
      if (seq === f.chunks) return c.close();
      const row = await env.DB.prepare("SELECT data FROM file_chunks WHERE file = ? AND seq = ?").bind(id, seq).first();
      c.enqueue(await unseal(env, `file:${id}:${seq++}`, row.data));
    },
  });
  // Always saved, never opened as a page of this site.
  const plain = name.replace(/[^\w. -]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return new Response(stream, { headers: { ...SECURITY, "Content-Type": typeOf(name) ?? "application/octet-stream", "Content-Security-Policy": "sandbox; default-src 'none'", "Content-Disposition": `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`, "Cache-Control": "private, no-store" } });
}

async function block(env, who, id, input) {
  const { them } = await chatFor(env, who, id);
  const sql = input.blocked === true ? "INSERT OR IGNORE INTO blocks (card_id, other) VALUES (?, ?)" : "DELETE FROM blocks WHERE card_id = ? AND other = ?";
  await env.DB.prepare(sql).bind(who.card_id, them.card_id).run();
  return json({ ok: true });
}

// ---------- reports ----------

/** An official never deals with a report about a conversation they are in. */
const NOT_IN_IT = "NOT EXISTS (SELECT 1 FROM parties p WHERE p.chat = r.chat AND p.card_id = ?)";

async function report(env, who, id, input) {
  await chatFor(env, who, id);
  const { reason } = clean(input, { reason: ["Say what's wrong.", LIMITS.reason] });
  const done = await env.DB.prepare("INSERT INTO reports (id, chat, by_card, reason, created) SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM reports WHERE chat = ?2 AND by_card = ?3 AND closed IS NULL)").bind(newId(), id, who.card_id, reason, Date.now()).run();
  if (!done.meta.changes) throw new HttpError(409, "You already reported this conversation. The Department of Mail is looking at it.");
  return json({ ok: true }, 201);
}

const REPORT = `SELECT r.id, r.chat, r.reason, r.created, by.name AS by_name, about.name AS about FROM reports r
  JOIN parties by ON by.chat = r.chat AND by.card_id = r.by_card JOIN parties about ON about.chat = r.chat AND about.card_id != r.by_card
  WHERE r.closed IS NULL AND ${NOT_IN_IT}`;

async function listReports(env, who) {
  const { results } = await env.DB.prepare(`${REPORT} ORDER BY r.created`).bind(who.card_id).all();
  return json({ reports: results.map(({ chat, ...r }) => r) });
}

async function openReport(env, who, id) {
  const r = await env.DB.prepare(`${REPORT} AND r.id = ?`).bind(who.card_id, id).first();
  if (!r) throw new HttpError(404, "That report isn't here.");
  const { chat, ...out } = r;
  return json({ report: out, messages: await readMessages(env, chat, null) });
}

async function closeReport(env, who, id) {
  const done = await env.DB.prepare(`UPDATE reports AS r SET closed = ? WHERE id = ? AND closed IS NULL AND ${NOT_IN_IT}`).bind(Date.now(), id, who.card_id).run();
  if (!done.meta.changes) throw new HttpError(404, "That report isn't here.");
  return json({ ok: true });
}

// ---------- contact details, for the Founders ----------
// Home keeps them (home/README.md) and returns only those whose owner agreed. Nothing is copied here: a message passes on
// a name and a link, and the details are asked for again when it's opened, so a member who changes their mind is obeyed.

async function contacts(env, ref) {
  const found = await env.HOME.sharedContacts(SITE, ref);
  if (!found) throw new HttpError(403, "Only Founders can see contact details.");
  return found;
}

/** The members `people` as {id, name}, once it's certain that both this Founder and `them` may see their details. */
async function passOn(env, ref, them, people) {
  const { contacts: seen, founders } = await contacts(env, ref);
  const to = founders.find((f) => f.id === them.card_id);
  if (!to) throw new HttpError(403, "Contact details can be shared only with another Founder.");
  return people.map((id) => {
    const c = seen.find((x) => x.id === id);
    if (!c) throw new HttpError(404, "That member no longer shares their contact details.");
    if (c.young && !to.young) throw new HttpError(403, `${c.name} is under 18, so only a Founder under 18 can see their details.`);
    return { id: c.id, name: c.name };
  });
}

// ---------- Government Records ----------

/** What anyone can see on Government Records: asked without a sign-in, so officials-only records never come back. */
async function publicRecords(env) {
  const res = await env.RECORDS.fetch(`${RECORDS}/api/col/docs`);
  if (!res.ok) throw new HttpError(503, "Government Records didn't answer. Please try again.");
  return tidy((await res.json()).docs.map(({ id, data }) => ({ ...data, id }))).map(({ id, name, num, kind, date }) => ({ id, name, num, kind, date }));
}

/** Every record, for the master login. Government Records asks Home itself whether this sign-in is the master login. */
async function everyRecord(env, ref) {
  const docs = await env.RECORDS_DESK.docs(ref);
  if (!docs) throw new HttpError(403, "Sign in again as the admin.");
  return tidy(docs);
}

const tidy = (docs) =>
  docs
    .map((d) => ({ id: d.id, name: String(d.name || d.title || d.id).slice(0, 200), num: String(d.num || ""), kind: String(d.kind || ""), date: String(d.date || ""), private: !!d.private, fixed: !!d.fixed, updated: d.updated }))
    .filter((r) => r.kind !== "Template")
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

async function setPrivate(env, ref, id, input) {
  const { status, error } = await env.RECORDS_DESK.setPrivate(ref, id, input.private, input.seen);
  if (error) throw new HttpError(status, error);
  return json({ record: (await everyRecord(env, ref)).find((r) => r.id === id) });
}

async function findRecords(env, q, admin) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (admin ? await everyRecord(env, admin) : await publicRecords(env)).filter((r) => words.every((w) => `${r.name} ${r.num} ${r.kind}`.toLowerCase().includes(w))).slice(0, 200);
}

// ---------- CAP Cards, under /cards/ ----------

/** Cards answers as it does at its own address, except that it asks Home about the sign-in used here. */
function cardsSite(request, env, url) {
  if (url.pathname === "/cards") return Response.redirect(`${url.origin}/cards/`, 302);
  if (request.method !== "GET" && request.method !== "HEAD" && request.headers.get("Origin") !== url.origin) throw new HttpError(403, "Requests from other sites aren't allowed.");
  const headers = new Headers(request.headers);
  for (const h of ["Origin", "Cookie", "X-Cap-Ref"]) headers.delete(h);
  const ref = cookieOf(request);
  if (ref) headers.set("X-Cap-Ref", ref);
  return env.CARDS.fetch(new Request(`https://cards.capgov.workers.dev${url.pathname.slice(6)}`, { method: request.method, headers, body: request.body, redirect: "manual" }));
}

// ---------- the card database ----------
// Everything on every card, birth dates and member numbers included, so only for the master login. The page changes cards through /cards/api/admin.

async function listCards(env, ref) {
  const [cards, staff, officials, admins, shared] = await Promise.all([
    env.CARDS_DB.prepare(
      `SELECT c.card_id AS id, c.code, c.full_name AS name, c.rank, c.dob, c.registered, c.renewed, c.status, c.has_photo AS photo, c.updated, p.epoch
       FROM cards c LEFT JOIN pins p ON p.card_id = c.card_id ORDER BY c.full_name COLLATE NOCASE, c.code LIMIT 2000`,
    ).all(),
    env.DB.prepare("SELECT card_id, epoch, desks FROM staff").all(),
    env.RECORDS_DESK.officials(ref),
    env.HOME.admins(),
    env.HOME.sharedContacts(SITE, ref),
  ]);
  const reachable = new Set(shared?.contacts.map((c) => c.id));
  const inRecords = new Map((officials ?? []).map((o) => [`${o.card_id}:${o.epoch}`, o.founder ? "founder" : o.perms]));
  const trusted = new Set(admins.map((a) => `${a.card_id}:${a.epoch}`));
  const desks = new Map(staff.results.map((r) => [`${r.card_id}:${r.epoch}`, r.desks.split(",").filter(Boolean)]));
  // `ready`: approved, with a PIN, so it can be given permissions. `records`: what they may do in Government Records.
  // `admin`: a founder with every power on every site. `contact`: this Founder can see how to contact them.
  return json({ cards: cards.results.map(({ epoch, ...c }) => ({ ...c, photo: !!c.photo, ready: c.status === "approved" && !!epoch, desks: desks.get(`${c.id}:${epoch}`) ?? [], records: inRecords.get(`${c.id}:${epoch}`) ?? [], admin: c.rank === "founder" && c.status === "approved" && trusted.has(`${c.id}:${epoch}`), contact: reachable.has(c.id) })) });
}

async function photo(env, id) {
  const row = await env.CARDS_DB.prepare("SELECT p.photo FROM cards c JOIN photos p ON p.code = c.code WHERE c.card_id = ?").bind(id).first();
  if (!row) throw new HttpError(404, "No photo.");
  return new Response(Uint8Array.from(atob(row.photo), (c) => c.charCodeAt(0)), { headers: { ...SECURITY, "Content-Type": "image/jpeg", "Cache-Control": "private, no-store" } });
}

/** Makes the card's owner an official of these desks, or of none. */
async function setDesks(env, id, input) {
  const desks = ALL_DESKS.filter((d) => Array.isArray(input.desks) && input.desks.includes(d));
  const card = await env.CARDS_DB.prepare("SELECT p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ? AND c.status = 'approved'").bind(id).first();
  if (desks.length && !card) throw new HttpError(409, "Approve this card first, and have its owner choose a PIN.");
  if (desks.length) await env.DB.prepare("INSERT INTO staff (card_id, epoch, desks, added) VALUES (?, ?, ?, ?) ON CONFLICT (card_id) DO UPDATE SET epoch = excluded.epoch, desks = excluded.desks, added = excluded.added").bind(id, card.epoch, desks.join(","), Date.now()).run();
  else await env.DB.prepare("DELETE FROM staff WHERE card_id = ?").bind(id).run();
  return json({ desks });
}

// ---------- helpers ----------

/** Trims the named texts and checks their length. `rules`: {field: [message when empty, or "" if it may be, longest]}. */
function clean(input, rules) {
  const out = {};
  const fields = {};
  for (const [k, [empty, max]] of Object.entries(rules)) {
    const v = typeof input[k] === "string" ? input[k].normalize("NFC").replace(/\r\n?/g, "\n").trim() : "";
    if (!v) empty && (fields[k] = empty);
    else if (v.length > max) fields[k] = `Keep this to ${max.toLocaleString("en-US")} characters.`;
    out[k] = v;
  }
  if (Object.keys(fields).length) throw new HttpError(400, "Please fix the highlighted fields.", fields);
  return out;
}

/** The request's body. Stops reading as soon as it is over the limit. */
async function readUpTo(request, max, message) {
  const parts = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.length;
    if (size > max) throw new HttpError(413, message);
    parts.push(part);
  }
  return new Blob(parts);
}

async function body(request) {
  const raw = await readUpTo(request, LIMITS.bodyBytes, "That's too long.");
  try {
    const v = JSON.parse(await raw.text());
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    /* answered below */
  }
  throw new HttpError(400, "That request couldn't be read.");
}

function cookieOf(request) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]*)`).exec(request.headers.get("Cookie") ?? "");
  return m && TOKEN_RE.test(m[1]) ? m[1] : null;
}

const newId = () => crypto.randomUUID();
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY, ...headers } });
const asset = (text, type, headers = {}) => new Response(text, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable", ...SECURITY, ...headers } });
