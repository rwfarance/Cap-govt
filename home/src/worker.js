// home.capgov.workers.dev: the Cap Government portal, and the one place people sign in.
//
//   POST /api/login        {code, pin?, newPin?, emailCode?, sendCode?} -> signed in, or needPin / needNewPin / needCode first
//   POST /api/logout                             -> ends the sign-in here and on every site it was carried to
//   GET  /api/me, /api/me/photo                  -> the signed-in card, and the list of sites
//   GET, POST /api/me/contact                  -> the member's own contact details; the Founders see them only if the member agrees
//   GET, POST /api/me/links                    -> the links a member gives out so that others can write to them
//   POST /api/me/confirm                      -> sends the member's confirmation email again
//   POST /api/verify       {token}               -> signed in, with the link emailed to a new member
//   POST /api/confirm-email {token}              -> confirms the email the link was sent to; no sign-in needed
//   POST /api/pass         {site, challenge}     -> where to send a member to be signed in on another CAP site
//   /api/admin/...                               -> the site list and everybody's accounts (master)
//
// Codes and PINs are always checked by the Cards Worker, which owns them. Other CAP Workers use the `Sso`
// entrypoint below through a service binding; it can't be reached from the internet.

import { WorkerEntrypoint } from "cloudflare:workers";
import { sendMail } from "./smtp.js";
import HTML from "./index.html";
import JS from "./app.js.txt";
import CSS from "./app.css.txt";
import FAVICON from "./favicon.svg.txt";

const ASSET_HASH = "__ASSET_HASH__";
const LIMITS = { failWindowMs: 15 * 60e3, maxFails: 10, maxBodyBytes: 20_000, maxLinks: 60, accountsLimit: 1000, emailsPerAddress: 3, emailsPerCard: 5, emailsPerDay: 100 };
const NEW_MS = 14 * 24 * 3600e3;
const MEMBER_S = 12 * 3600;
const MASTER_S = 8 * 3600;
const PASS_MS = 60e3;
const DAY_MS = 24 * 3600e3;
const CONFIRM_MS = 7 * DAY_MS;
const VERIFY_MS = 3600e3;
const COOKIE = "cap_home";
const CODE_RE = /^\d{13}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** The sites a sign-in can be carried to, and the only addresses a pass is ever sent to. */
const SITES = {
  cards: { name: "CAP Cards", origin: "https://cards.capgov.workers.dev" },
  // `admins`: told when a member is an admin, though the master login isn't carried here.
  records: { name: "Government Records", origin: "https://cap-records.capgov.workers.dev", admins: true },
  // `master`: the master login can be carried here too. Only for a site that keeps everyone else out of what it opens.
  information: { name: "Bureau of Information", origin: "https://information.capgov.workers.dev", master: true },
};
const RANKS = ["founder", "governor", "chancellor", "magistrate", "bureau-director", "treasurer", "registrar", "archivist", "schoolmaster", "chartered-member", "citizen", "resident"];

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
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message, ...err.extra }, err.status);
      console.error("Unhandled error", err instanceof Error ? err.stack : err);
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  },
};

/** For the other CAP Workers (service binding with entrypoint "Sso"). */
export class Sso extends WorkerEntrypoint {
  /** Trades a pass for a sign-in: {ref, ...who}, or null if it was used, expired or meant for another site or browser. */
  async redeem(site, pass, verifier) {
    if (!TOKEN_RE.test(pass ?? "") || !TOKEN_RE.test(verifier ?? "")) return null;
    const now = Date.now();
    const row = await this.env.DB.prepare(
      "UPDATE grants SET used = ?1 WHERE pass = ?2 AND site = ?3 AND challenge = ?4 AND used IS NULL AND pass_until > ?1 RETURNING ref",
    )
      .bind(now, await sha256(pass), site, await sha256(verifier))
      .first();
    const who = row && (await this.check(site, row.ref));
    return who ? { ref: row.ref, ...who } : null;
  }

  /** Who a carried-over sign-in belongs to, or null once it has ended. Ask on every request.
   *  `status` is pending, approved or rejected: give powers to approved cards only.
   *  `pin_epoch` changes when the PIN is reset (not when the member changes it): powers given before a reset must be given again. */
  async check(site, ref) {
    if (!TOKEN_RE.test(ref ?? "")) return null;
    const s = await this.env.DB.prepare(
      "SELECT s.* FROM grants g JOIN sessions s ON s.id = g.session WHERE g.ref = ? AND g.site = ? AND g.used IS NOT NULL AND s.until > ?",
    )
      .bind(ref, site, Date.now())
      .first();
    // The master login has no card. Sites that take it get only {master, until}.
    if (s?.role === "master") return SITES[site]?.master && s.pin_ver === (await masterPinVer(this.env)) ? { master: true, until: s.until } : null;
    const card = s && (await sessionCard(this.env, s));
    if (!card) return null;
    // `admin`: a founder's card, which also opens what the master login opens. Said only to the sites that act on it.
    const admin = !!(SITES[site]?.master || SITES[site]?.admins) && (await isAdmin(this.env, s.card_id, card));
    return { card_id: s.card_id, code: card.code, full_name: card.full_name, rank: card.rank, status: card.status, pin_epoch: card.pin_epoch, until: s.until, ...(admin ? { admin } : {}) };
  }

  /** Gives an approved founder's card the admin tools, under the PIN it has now. False if it isn't one or has no PIN.
   *  Call it only for something an admin just did: approving the card, giving it the rank, or vouching for it. */
  async trustFounder(card_id) {
    return makeAdmin(this.env, String(card_id), await this.env.CARDS_DB.prepare("SELECT c.rank, c.status, p.epoch AS pin_epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ?").bind(String(card_id)).first());
  }

  /** The cards given the admin tools and the PIN epoch it was done under. They count only while the card is an approved founder's. */
  async admins() {
    return (await this.env.DB.prepare("SELECT card_id, epoch FROM admins").all()).results;
  }

  /** For the Founders: the contact details of the members who agreed to it, and the other Founders they can be passed on to.
   *  Null unless the sign-in is an admin's. A `young` contact (under 18) is there only for a Founder who is under 18 too,
   *  as in the Bureau's mail; pass one on only to a Founder who is `young` as well. */
  async sharedContacts(site, ref) {
    const who = SITES[site]?.master ? await this.check(site, ref) : null;
    if (!who?.master && !who?.admin) return null;
    const [rows, admins] = await this.env.DB.batch([
      this.env.DB.prepare("SELECT card_id, epoch, email, phone, other, updated, confirmed FROM contacts WHERE shared IS NOT NULL"),
      this.env.DB.prepare("SELECT card_id, epoch FROM admins"),
    ]);
    const ids = [...new Set([who.card_id, ...rows.results.map((r) => r.card_id), ...admins.results.map((a) => a.card_id)].filter(Boolean))];
    const { results } = await this.env.CARDS_DB.prepare(
      `SELECT c.card_id AS id, c.full_name AS name, c.rank, c.dob, p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id
       WHERE c.status = 'approved' AND c.unverified = 0 AND c.card_id IN (SELECT value FROM json_each(?)) ORDER BY c.full_name COLLATE NOCASE`,
    ).bind(JSON.stringify(ids)).all();
    const born = adultBorn();
    const cards = results.map(({ dob, ...c }) => ({ ...c, young: dob > born }));
    // The master login says nothing about age, so it counts as an adult.
    const seesYoung = cards.some((c) => c.id === who.card_id && c.young);
    const mine = new Map(rows.results.map((r) => [`${r.card_id} ${r.epoch}`, r]));
    const trusted = new Set(admins.results.map((a) => `${a.card_id} ${a.epoch}`));
    const seen = cards.filter((c) => c.id !== who.card_id && (seesYoung || !c.young));
    return {
      contacts: seen.flatMap(({ epoch, ...c }) => {
        const r = mine.get(`${c.id} ${epoch}`);
        return r ? [{ ...c, email: r.email, confirmed: !!r.confirmed, phone: r.phone, other: r.other, updated: r.updated }] : [];
      }),
      founders: seen.filter((c) => c.rank === "founder" && trusted.has(`${c.id} ${c.epoch}`)).map(({ id, name, young }) => ({ id, name, young })),
    };
  }

  /** The links of the member signed in here: {mail, text}. `text` is null while they don't take texts. */
  async myLinks(site, ref) {
    const who = await this.check(site, ref);
    if (who?.status !== "approved" || !who.pin_epoch) return null;
    const { mail, text, texts, phone } = await readLinks(this.env, who);
    return { mail, text: texts && phone ? text : null };
  }

  /** Whose mail or text link this is, as a card_id, or null if it was replaced or its owner's PIN was reset. It says nothing about
   *  who may write to them: the site that asks keeps its own rule about members under 18. */
  async linkOwner(token) {
    return (await linkOwner(this.env, token))?.card_id ?? null;
  }

  /** The name and phone number behind a text link, for an approved member. Null unless its owner agreed to it.
   *  The number of someone under 18 is given only to members under 18. */
  async linkPhone(site, ref, token) {
    const who = await this.check(site, ref);
    const owner = who?.status === "approved" && who.pin_epoch ? await linkOwner(this.env, token) : null;
    if (!owner?.texts || !owner.for_text) return null; // the mail link never gives the number
    const row = await this.env.DB.prepare("SELECT phone FROM contacts WHERE card_id = ? AND epoch = ?").bind(owner.card_id, owner.epoch).first();
    if (!row?.phone) return null;
    if (owner.dob > adultBorn()) {
      const me = await this.env.CARDS_DB.prepare("SELECT dob FROM cards WHERE card_id = ?").bind(who.card_id).first();
      if (!me || me.dob <= adultBorn()) return null;
    }
    return { name: owner.name, phone: row.phone };
  }

  /** Cards calls this for a new card: saves the email as the member's contact and emails them. A card made on the
   *  public page gets a link and a code that sign its maker in; one the master made (`pin` given) gets its starter PIN
   *  and a link that only confirms the address. Returns "sent", "limit" or "failed". */
  async welcome({ card_id, code, name, email, pin }) {
    const p = await this.env.CARDS_DB.prepare("SELECT epoch FROM pins WHERE card_id = ?").bind(card_id).first();
    if (!p?.epoch || emailProblem(email)) return "failed";
    await writeContact(this.env, { card_id, pin_epoch: p.epoch }, { email, phone: "", other: "" });
    return pin ? sendLink(this.env, card_id, email, starterText({ code, name, pin })) : sendLink(this.env, card_id, email, verifyText(code), true);
  }

  /** Emails a new link and code to a member who can't sign in until they use one. */
  async sendCode(card_id) {
    const c = await this.env.DB.prepare("SELECT email FROM contacts WHERE card_id = ?").bind(card_id).first();
    const card = await this.env.CARDS_DB.prepare("SELECT code FROM cards WHERE card_id = ?").bind(card_id).first();
    return c?.email && card ? sendLink(this.env, card_id, c.email, verifyText(card.code), true) : "failed";
  }

  /** Whether this is the 6-digit code last emailed for the card. It works once; five wrong ones end it. */
  async verifyCode(card_id, code) {
    const now = Date.now();
    const row = await this.env.DB.prepare("UPDATE contacts SET tries = tries + 1 WHERE card_id = ? AND code IS NOT NULL AND token_until > ? AND tries < 5 RETURNING code").bind(card_id, now).first();
    if (!row || row.code !== (await sha256(`${card_id}:${code}`))) return false;
    const done = await this.env.DB.prepare("UPDATE contacts SET confirmed = COALESCE(confirmed, ?), code = NULL WHERE card_id = ? AND code = ? RETURNING card_id").bind(now, card_id, row.code).first();
    return !!done;
  }

  /** "confirmed", "waiting", or "none" without an email. Never the address itself. */
  async emailState(card_id) {
    const row = await this.env.DB.prepare("SELECT email, confirmed FROM contacts WHERE card_id = ?").bind(card_id).first();
    return !row?.email ? "none" : row.confirmed ? "confirmed" : "waiting";
  }

  /** The card was deleted or its PIN reset: erases the contact details and the links that go with them. */
  async forget(card_id) {
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM contacts WHERE card_id = ?").bind(card_id),
      this.env.DB.prepare("DELETE FROM contact_links WHERE card_id = ?").bind(card_id),
      this.env.DB.prepare("DELETE FROM emails_sent WHERE card_id = ?").bind(card_id),
    ]);
  }

  /** Signs out everywhere. */
  async end(site, ref) {
    const g = await this.env.DB.prepare("SELECT session FROM grants WHERE ref = ? AND site = ?").bind(String(ref), site).first();
    if (g) await endSession(this.env, g.session);
  }
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (!path.startsWith("/api/")) {
    if (method !== "GET" && method !== "HEAD") return text("Method not allowed", 405);
    switch (path) {
      case "/":
      case "/index.html":
        return asset(request, HTML, "text/html; charset=utf-8", { "Content-Security-Policy": CSP });
      case `/app.${ASSET_HASH}.js`:
        return asset(request, JS, "text/javascript; charset=utf-8", {}, true);
      case `/app.${ASSET_HASH}.css`:
        return asset(request, CSS, "text/css; charset=utf-8", {}, true);
      case "/favicon.svg":
        return asset(request, FAVICON, "image/svg+xml", {});
      case "/robots.txt":
        return asset(request, "User-agent: *\nDisallow: /\n", "text/plain; charset=utf-8", {});
      default:
        return text("Not found", 404);
    }
  }
  if (!env.DB || !env.CARDS_DB || !env.CARDS) throw new HttpError(503, "The site isn't set up yet.");
  if (method === "POST") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) throw new HttpError(403, "Requests from other sites aren't allowed.");
  }
  switch (`${method} ${path}`) {
    case "POST /api/login":
      return login(request, env, await body(request));
    case "POST /api/logout": {
      const token = cookieOf(request);
      if (token) await endSession(env, await sha256(token));
      return json({ ok: true }, 200, { "Set-Cookie": clearCookie() });
    }
    case "GET /api/me":
      return me(request, env);
    case "GET /api/me/photo": {
      const s = await session(request, env);
      if (s.role !== "member") throw new HttpError(404, "No photo.");
      return photo(env, s.card.code);
    }
    case "GET /api/me/contact":
      return json({ contact: await readContact(env, await member(request, env)) });
    case "POST /api/me/contact":
      return saveContact(env, await member(request, env), await body(request));
    case "GET /api/me/links":
      return json({ links: await readLinks(env, approved(await member(request, env))) });
    case "POST /api/me/links":
      return saveLinks(env, approved(await member(request, env)), await body(request));
    case "POST /api/me/confirm":
      return confirmAgain(env, await member(request, env));
    case "POST /api/verify":
      return verifyLink(request, env, await body(request));
    case "POST /api/confirm-email":
      return confirmEmail(env, await body(request));
    case "POST /api/password":
      return changePassword(request, env, await body(request));
    case "POST /api/pass":
      return makePass(env, await session(request, env), await body(request));
    case "GET /api/admin/accounts":
      await master(request, env);
      return accounts(env, url.searchParams);
    case "GET /api/admin/photo":
      await master(request, env);
      return photo(env, digits(url.searchParams.get("code")));
    case "POST /api/admin/links":
      await master(request, env);
      return addLink(env, await body(request));
    case "POST /api/admin/links/update":
      await master(request, env);
      return updateLink(env, await body(request));
    case "POST /api/admin/links/delete":
      await master(request, env);
      return deleteLink(env, await body(request));
    case "POST /api/admin/links/move":
      await master(request, env);
      return moveLink(env, await body(request));
    default:
      throw new HttpError(404, "Not found.");
  }
}

// ---------- signing in ----------

async function login(request, env, input) {
  const code = digits(input.code);
  if (!CODE_RE.test(code)) throw new HttpError(400, "Enter all 13 digits of your code.");
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  const attempt = await recordTry(env, rateKey(ip || "local"));
  const ask = { code };
  if (typeof input.pin === "string" && input.pin) ask.pin = input.pin.slice(0, 129);
  if (typeof input.newPin === "string") ask.newPin = input.newPin.slice(0, 129);
  if (typeof input.emailCode === "string") ask.emailCode = input.emailCode.slice(0, 20);
  if (input.sendCode === true) ask.sendCode = true;
  const { status, data } = await askCards(env, ip, "/api/login", ask);
  if (status === 200 && (data.needPin || data.needNewPin)) {
    await attempt.release();
    return json(data.needPin ? { needPin: true } : { needNewPin: true });
  }
  if (status === 200 && data.needCode) {
    await attempt.release();
    return json({ needCode: true, sent: data.sent === true });
  }
  if (status === 200 && data.role) {
    const who = tokenBody(data.token);
    if (data.role === "master" && Number.isInteger(who?.v)) {
      await attempt.release();
      const own = tokenBody(data.member);
      if (own?.i && own?.t && (await makeAdmin(env, own.i, await sessionCard(env, { card_id: own.i, tag: own.t })))) return startSession(env, request, { role: "member", card_id: own.i, tag: own.t }, MASTER_S);
      return startSession(env, request, { role: "master", pin_ver: who.v }, MASTER_S);
    }
    if (data.role === "member" && who?.i && who?.t) {
      await attempt.release();
      await dropOldContacts(env);
      return startSession(env, request, { role: "member", card_id: who.i, tag: who.t }, MEMBER_S);
    }
  }
  if (status === 404) throw new HttpError(404, "No account has that code. Check the 13 digits.", { fields: { code: "No account has that code." } });
  // A refused new PIN isn't a wrong guess.
  if (status === 400) await attempt.release();
  if ([400, 401, 409, 429, 502].includes(status) && typeof data.error === "string") {
    throw new HttpError(status, data.error, { fields: data.fields ?? {}, ...(data.needPin ? { needPin: true } : {}), ...(data.needCode ? { needCode: true } : {}) });
  }
  await attempt.release();
  throw new HttpError(503, "Sign-in is busy. Please try again in a moment.");
}

/** Sets the member's password (or a new PIN: Cards keeps one secret per card, of 8 to 128 characters).
 *  This sign-in goes on, here and on the sites it was carried to. Every other one ends. */
async function changePassword(request, env, input) {
  const s = await session(request, env);
  if (s.role !== "member") throw new HttpError(403, "Change the master PIN on CAP Cards.");
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  const text = (v) => (typeof v === "string" ? v.slice(0, 129) : "");
  const current = text(input.current), next = text(input.next);
  if (!current) throw new HttpError(400, "Enter your current PIN or password.", { fields: { current: "Enter your current PIN or password." } });
  const attempt = await recordTry(env, rateKey(ip || "local"));
  const signedIn = await askCards(env, ip, "/api/login", { code: s.card.code, pin: current });
  const res = signedIn.status === 200 && signedIn.data.token
    ? await askCards(env, ip, signedIn.data.role === "master" ? "/api/admin/pin" : "/api/me/pin", { current, next }, signedIn.data.token)
    : signedIn;
  const tag = res.status === 200 && res.data.token ? tokenBody(res.data.member ?? res.data.token)?.t : null;
  if (tag && res !== signedIn) {
    await attempt.release();
    await env.DB.prepare("UPDATE sessions SET tag = ? WHERE id = ?").bind(tag, s.id).run();
    return json({ ok: true });
  }
  if (res.status !== 401) await attempt.release();
  if ([400, 401, 429].includes(res.status) && typeof res.data.error === "string") {
    const { pin, ...fields } = res.data.fields ?? {};
    throw new HttpError(res.status, res.data.error, { fields: pin ? { ...fields, current: pin } : fields });
  }
  throw new HttpError(503, "That couldn't be saved right now. Please try again in a moment.");
}

async function askCards(env, ip, path, ask, token) {
  try {
    const headers = { "Content-Type": "application/json" };
    if (ip) headers["CF-Connecting-IP"] = ip;
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await env.CARDS.fetch(`${SITES.cards.origin}${path}`, { method: "POST", headers, body: JSON.stringify(ask) });
    const data = await res.json();
    return { status: res.status, data: data && typeof data === "object" ? data : {} };
  } catch (err) {
    console.error("The card office didn't answer", err instanceof Error ? err.message : err);
    return { status: 503, data: {} };
  }
}

/** What a Cards token says (cards/src/auth.ts). It came straight from Cards, so its signature needn't be checked. */
function tokenBody(token) {
  try {
    const b = atob(String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(b);
  } catch {
    return null;
  }
}

async function startSession(env, request, s, seconds) {
  const token = randomToken();
  const now = Date.now();
  const old = cookieOf(request);
  if (old) await endSession(env, await sha256(old));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM grants WHERE session IN (SELECT id FROM sessions WHERE until < ?)").bind(now),
    env.DB.prepare("DELETE FROM sessions WHERE until < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (id, role, card_id, tag, pin_ver, created, until) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
      await sha256(token), s.role, s.card_id ?? null, s.tag ?? null, s.pin_ver ?? null, now, now + seconds * 1000,
    ),
  ]);
  return json({ role: s.role }, 200, { "Set-Cookie": `${COOKIE}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict` });
}

async function endSession(env, id) {
  await env.DB.batch([env.DB.prepare("DELETE FROM grants WHERE session = ?").bind(id), env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id)]);
}

/** The signed-in session: {id, role} plus `card` for a member. */
async function session(request, env) {
  const token = cookieOf(request);
  const s = token ? await env.DB.prepare("SELECT * FROM sessions WHERE id = ? AND until > ?").bind(await sha256(token), Date.now()).first() : null;
  if (!s) throw new HttpError(401, "Your sign-in has ended. Please sign in again.");
  if (s.role === "master") {
    if (s.pin_ver !== (await masterPinVer(env))) throw new HttpError(401, "The master PIN was changed. Please sign in again.");
    return s;
  }
  const card = await sessionCard(env, s);
  if (!card) throw new HttpError(401, "Your sign-in has ended. Please sign in again.");
  return { ...s, card: toCard(card), pin_epoch: card.pin_epoch, admin: await isAdmin(env, s.card_id, card) };
}

/** Gives a founder's card the admin tools under its present PIN. False if it isn't an approved founder's card with a PIN. */
async function makeAdmin(env, card_id, card) {
  if (card?.rank !== "founder" || card.status !== "approved" || !card.pin_epoch) return false;
  await env.DB.prepare("INSERT INTO admins (card_id, epoch, added) VALUES (?1, ?2, ?3) ON CONFLICT (card_id) DO UPDATE SET epoch = ?2, added = ?3 WHERE epoch != ?2").bind(card_id, card.pin_epoch, Date.now()).run();
  return true;
}

/** Whether a member's card also opens what the master login opens: an approved founder's card, listed in `admins`. The rank
 *  alone isn't enough: anyone can choose it for a new card, and after a PIN reset whoever has the number chooses the PIN. */
async function isAdmin(env, card_id, { rank, status, pin_epoch }) {
  return rank === "founder" && status === "approved" && !!pin_epoch && !!(await env.DB.prepare("SELECT 1 FROM admins WHERE card_id = ? AND epoch = ?").bind(card_id, pin_epoch).first());
}

async function member(request, env) {
  const s = await session(request, env);
  if (s.role !== "member") throw new HttpError(403, "Only a member can do that. Sign in with your own code.");
  return s;
}

async function master(request, env) {
  const s = await session(request, env);
  if (s.role !== "master" && !s.admin) throw new HttpError(403, "Only the master login can do that.");
}

async function masterPinVer(env) {
  const row = await env.CARDS_DB.prepare("SELECT v FROM meta WHERE k = 'pin_ver'").first();
  return Number(row?.v) || 1;
}

const CARD_COLUMNS = "c.code, c.full_name, c.rank, c.dob, c.registered, c.renewed, c.status, c.has_photo, c.created, c.updated";
const toCard = ({ pin_epoch, ...r }) => ({ ...r, has_photo: !!r.has_photo });

/** The card a member session opens, while it exists and its PIN is still the one that was used. */
async function sessionCard(env, s) {
  return env.CARDS_DB.prepare(`SELECT ${CARD_COLUMNS}, p.epoch AS pin_epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ? AND p.tag = ?`).bind(s.card_id, s.tag).first();
}

async function me(request, env) {
  let s;
  try {
    s = await session(request, env);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 401) throw err;
    const had = !!cookieOf(request);
    return json({ role: null, message: had ? err.message : "" }, 200, had ? { "Set-Cookie": clearCookie() } : {});
  }
  const links = await listLinks(env);
  const now = Date.now();
  if (s.role === "member") {
    const { email, confirmed } = await readContact(env, s);
    return json({ role: "member", card: s.card, links, now, unconfirmed: email && !confirmed ? email : "", ...(s.admin ? { admin: true } : {}) });
  }
  const n = await env.CARDS_DB.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(created > ?), 0) AS recent FROM cards").bind(now - NEW_MS).first();
  return json({ role: "master", links, now, stats: { total: n.total, recent: n.recent } });
}

// ---------- carrying a sign-in to another site ----------

async function makePass(env, s, input) {
  const site = Object.hasOwn(SITES, input.site) ? input.site : null;
  if (!site || !/^[0-9a-f]{64}$/.test(input.challenge ?? "")) throw new HttpError(400, "That sign-in request isn't valid. Go back and try again.");
  if (s.role !== "member" && !SITES[site].master) throw new HttpError(403, `The master login works only here. Sign in to ${SITES[site].name} on its own page.`);
  const pass = randomToken();
  await env.DB.prepare("INSERT INTO grants (ref, pass, session, site, challenge, pass_until) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(randomToken(), await sha256(pass), s.id, site, input.challenge, Date.now() + PASS_MS)
    .run();
  // In the fragment, which browsers never send to a server, so the pass stays out of request logs.
  return json({ url: `${SITES[site].origin}/#pass=${pass}` });
}

// ---------- contact details ----------
// Private to the member until they agree to share them with the Founders (`shared`), which Sso.sharedContacts returns, or
// to show the phone number to people with their text link (`contact_links.texts`), which Sso.linkPhone does. Nothing else does. (The office can see the address of an email it sent in its Gmail.)

/** The day someone turning 18 today was born, in Arizona. */
const adultBorn = () => {
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  return `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
};

async function readContact(env, s) {
  const row = await env.DB.prepare("SELECT email, phone, other, updated, confirmed, shared FROM contacts WHERE card_id = ? AND epoch = ?").bind(s.card_id, s.pin_epoch).first();
  return row ?? { email: "", phone: "", other: "", updated: null, confirmed: null, shared: null };
}

async function saveContact(env, s, input) {
  const clean = (v) => (typeof v === "string" ? v.normalize("NFC").trim() : "");
  const email = clean(input.email);
  const phone = clean(input.phone);
  const other = clean(input.other);
  const fields = {};
  if (email && emailProblem(email)) fields.email = emailProblem(email);
  const n = phone.replace(/\D/g, "").length;
  if (phone && (phone.length > 30 || !/^[+\d\s().-]+$/.test(phone) || n < 7 || n > 15)) fields.phone = "Enter a phone number with 7 to 15 digits.";
  if (other.length > 300) fields.other = "Keep this to 300 characters.";
  if (Object.keys(fields).length) throw new HttpError(400, "Please fix the highlighted fields.", { fields });
  const old = await readContact(env, s);
  if (!email && !phone && !other) {
    await env.DB.prepare("DELETE FROM contacts WHERE card_id = ?").bind(s.card_id).run();
  } else {
    // A page from before there was a choice sends none, which changes nothing.
    const shared = input.share === undefined ? old.shared : input.share === true ? (old.shared ?? Date.now()) : null;
    await writeContact(env, s, { email, phone, other, shared });
  }
  // Without a number the text link is off, and a number added later isn't shown until they agree again.
  if (!phone) await env.DB.prepare("UPDATE contact_links SET texts = NULL WHERE card_id = ?").bind(s.card_id).run();
  const changed = email && email !== old.email;
  const emailed = changed ? await sendLink(env, s.card_id, email, confirmText) : undefined;
  return json({ contact: await readContact(env, s), emailed });
}

/** Saves the details. A different email, or details from before a PIN reset, must be confirmed (again). */
async function writeContact(env, s, { email, phone, other, shared = null }) {
  const same = "contacts.email = excluded.email AND contacts.epoch = excluded.epoch";
  const keep = (c) => `${c} = CASE WHEN ${same} THEN contacts.${c} END`;
  await env.DB.prepare(
    `INSERT INTO contacts (card_id, epoch, email, phone, other, updated, shared) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (card_id) DO UPDATE SET epoch = excluded.epoch, email = excluded.email, phone = excluded.phone, other = excluded.other,
       updated = excluded.updated, shared = excluded.shared, ${keep("confirmed")}, ${keep("token")}, ${keep("token_until")}, ${keep("code")}`,
  )
    .bind(s.card_id, s.pin_epoch, email, phone, other, Date.now(), shared)
    .run();
}

// ---------- contact links ----------
// A member gives these out. Opening one needs a sign-in, so a link that gets around shows nothing by itself. The Bureau's
// mail opens them, through Sso.linkOwner and Sso.linkPhone.

const LINK_RE = /^[A-Za-z0-9_-]{16}$/;
const linkToken = () => randomToken().slice(0, 16);
const LINKS_URL = "https://mail.capgov.workers.dev";

function approved(s) {
  if (s.card.status !== "approved" || !s.pin_epoch) throw new HttpError(403, "Your links open once the Founder's office approves your card.");
  return s;
}

/** The member's links, made the first time they are asked for or after a PIN reset. */
async function readLinks(env, s) {
  await env.DB.prepare(
    `INSERT INTO contact_links (card_id, epoch, token, text_token, created) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (card_id) DO UPDATE SET epoch = excluded.epoch, token = excluded.token, text_token = excluded.text_token, texts = NULL, created = excluded.created WHERE contact_links.epoch != excluded.epoch`,
  ).bind(s.card_id, s.pin_epoch, linkToken(), linkToken(), Date.now()).run();
  const row = await env.DB.prepare("SELECT token, text_token, texts FROM contact_links WHERE card_id = ?").bind(s.card_id).first();
  const { phone } = await readContact(env, s);
  return { mail: `${LINKS_URL}/to/${row.token}`, text: `${LINKS_URL}/text/${row.text_token}`, texts: !!row.texts, phone: !!phone };
}

/** {texts} turns the text link on or off; {renew: true} replaces both links. */
async function saveLinks(env, s, input) {
  const now = await readLinks(env, s);
  if (input.texts === true && !now.phone) throw new HttpError(400, "Add your phone number on the Information tab first.");
  if (typeof input.texts === "boolean") await env.DB.prepare("UPDATE contact_links SET texts = ? WHERE card_id = ?").bind(input.texts ? Date.now() : null, s.card_id).run();
  if (input.renew === true) await env.DB.prepare("UPDATE contact_links SET token = ?, text_token = ?, created = ? WHERE card_id = ?").bind(linkToken(), linkToken(), Date.now(), s.card_id).run();
  return json({ links: await readLinks(env, s) });
}

async function linkOwner(env, token) {
  const row = LINK_RE.test(token ?? "") ? await env.DB.prepare("SELECT card_id, epoch, texts, text_token = ?1 AS for_text FROM contact_links WHERE token = ?1 OR text_token = ?1").bind(token).first() : null;
  const card = row && (await env.CARDS_DB.prepare("SELECT c.full_name AS name, c.dob FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ? AND p.epoch = ? AND c.status = 'approved' AND c.unverified = 0").bind(row.card_id, row.epoch).first());
  return card ? { ...row, ...card } : null;
}

// ---------- emails ----------
// Sent at once from the Cap Government Gmail (smtp.js). Nothing is sent later or by itself: one email per new
// account, and another only when somebody asks for it.

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const emailProblem = (v) => (typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v) ? "" : "Enter an email address like name@example.com.");
const HOME_URL = "https://home.capgov.workers.dev/";
const signature = ["", "If you didn't ask for this, ignore this email.", "", "CAP Government"];

/** Anyone can type any name and address into the public form, so this email doesn't repeat the name. */
const verifyText = (member) => (link, code) => ({
  subject: `${code} is your CAP Government code`,
  body: ["Hello,", "", "Open this link to finish making your CAP account and sign in:", link, "", `Or type this code: ${code}`, "", "Both work for 1 hour. Don't share them.", "", `Your 13-digit member number is ${member}. Next time, sign in with it and the PIN or password you chose.`, ...signature].join("\n"),
});
/** For a card the office made. */
const starterText = ({ code, name, pin }) => (link) => ({
  subject: "Your CAP Government sign-in",
  body: [`Hello ${name},`, "", "Here is your sign-in for CAP Government:", `Code: ${code}`, `Starter PIN: ${pin}`, "", `Sign in at ${HOME_URL}, then open "Set a password" to choose your own. Please don't share this email.`, "", "Confirm your email address here (the link works for 7 days):", link, ...signature].join("\n"),
});
const confirmText = (link) => ({
  subject: "Confirm your email for CAP Government",
  body: ["Hello,", "", "Confirm your email address for your CAP Government account here:", link, "", "The link works for 7 days.", ...signature].join("\n"),
});

/** Emails a new link, which replaces the last one. With `signin` the link signs the member in, and so does a code.
 *  The public form can name any address, so each address, each card and each day has a limit.
 *  Returns "sent", "limit" or "failed". */
async function sendLink(env, card_id, email, write, signin = false) {
  const id = randomToken(), token = randomToken();
  const code = signin ? String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, "0") : null;
  const now = Date.now();
  const [, row] = await env.DB.batch([
    env.DB.prepare("DELETE FROM emails_sent WHERE created < ?").bind(now - DAY_MS),
    env.DB.prepare(
      `INSERT INTO emails_sent (id, card_id, email, created) SELECT ?1, ?2, ?3, ?4
       WHERE (SELECT COUNT(*) FROM emails_sent WHERE created > ?5 AND lower(email) = lower(?3)) < ?6
         AND (SELECT COUNT(*) FROM emails_sent WHERE created > ?5 AND card_id = ?2) < ?7
         AND (SELECT COUNT(*) FROM emails_sent WHERE created > ?5) < ?8 RETURNING id`,
    ).bind(id, card_id, email, now, now - DAY_MS, LIMITS.emailsPerAddress, LIMITS.emailsPerCard, LIMITS.emailsPerDay),
  ]);
  if (!row.results.length) return "limit";
  try {
    await sendMail(env, { to: email, ...write(`${HOME_URL}#${signin ? "verify" : "confirm"}=${token}`, code) });
  } catch (err) {
    // Still counted: a refused address is a try too.
    console.error("Couldn't send an email", err instanceof Error ? err.message : err);
    return "failed";
  }
  await env.DB.prepare("UPDATE contacts SET token = ?, token_until = ?, signin = ?, code = ?, tries = 0 WHERE card_id = ? AND email = ?")
    .bind(await sha256(token), now + (signin ? VERIFY_MS : CONFIRM_MS), signin ? 1 : 0, code && (await sha256(`${card_id}:${code}`)), card_id, email)
    .run();
  return "sent";
}

async function confirmAgain(env, s) {
  const { email, confirmed } = await readContact(env, s);
  if (!email) throw new HttpError(400, "Add your email on the Information tab first.");
  if (confirmed) return json({ confirmed: true });
  const result = await sendLink(env, s.card_id, email, confirmText);
  if (result === "limit") throw new HttpError(429, "That's all the emails we can send today. Please try again tomorrow.");
  if (result !== "sent") throw new HttpError(502, "We couldn't send the email. Check the address, or try again later.");
  return json({ sent: true });
}

async function confirmEmail(env, input) {
  const now = Date.now();
  const row = TOKEN_RE.test(input.token ?? "")
    ? await env.DB.prepare("UPDATE contacts SET confirmed = COALESCE(confirmed, ?1) WHERE token = ?2 AND token_until > ?1 AND signin = 0 RETURNING card_id").bind(now, await sha256(input.token)).first()
    : null;
  if (!row) throw new HttpError(404, "This link has run out or was replaced by a newer one. Sign in to get another.");
  return json({ ok: true });
}

/** Signs in with the link emailed to a new member. It can be opened more than once in its hour, because some mail
 *  services open links to check them before the member does. */
async function verifyLink(request, env, input) {
  const now = Date.now();
  const row = TOKEN_RE.test(input.token ?? "")
    ? await env.DB.prepare("UPDATE contacts SET confirmed = COALESCE(confirmed, ?1) WHERE token = ?2 AND token_until > ?1 AND signin = 1 RETURNING card_id, epoch").bind(now, await sha256(input.token)).first()
    : null;
  const pin = row && (await env.CARDS_DB.prepare("SELECT tag FROM pins WHERE card_id = ? AND epoch = ?").bind(row.card_id, row.epoch).first());
  if (!pin) throw new HttpError(404, "This link has run out or was replaced by a newer one. Sign in with your 13-digit code and PIN to get another.");
  await env.CARDS_DB.prepare("UPDATE cards SET unverified = 0 WHERE card_id = ?").bind(row.card_id).run();
  return startSession(env, request, { role: "member", card_id: row.card_id, tag: pin.tag }, MEMBER_S);
}

/** Cards are deleted and PINs reset on CAP Cards, which can't reach this table. So each member sign-in erases
 *  the details, among up to 50 picked at random, whose card is gone or whose PIN was reset. */
async function dropOldContacts(env) {
  try {
    const rows = (await env.DB.prepare("SELECT card_id, epoch FROM contacts ORDER BY RANDOM() LIMIT 50").all()).results;
    if (!rows.length) return;
    const pins = (await env.CARDS_DB.prepare(`SELECT card_id, epoch FROM pins WHERE card_id IN (${rows.map(() => "?").join(", ")})`).bind(...rows.map((r) => r.card_id)).all()).results;
    const live = new Set(pins.map((p) => `${p.card_id} ${p.epoch}`));
    const old = rows.filter((r) => !live.has(`${r.card_id} ${r.epoch}`));
    if (old.length) await env.DB.batch(old.map((r) => env.DB.prepare("DELETE FROM contacts WHERE card_id = ? AND epoch = ?").bind(r.card_id, r.epoch)));
  } catch (err) {
    console.error("Couldn't erase old contact details", err instanceof Error ? err.message : err); // signing in still works
  }
}

// ---------- photos and accounts ----------

async function photo(env, code) {
  const row = CODE_RE.test(code) ? await env.CARDS_DB.prepare("SELECT photo FROM photos WHERE code = ?").bind(code).first() : null;
  let bytes;
  try {
    bytes = Uint8Array.from(atob(row.photo), (c) => c.charCodeAt(0));
  } catch {
    throw new HttpError(404, "No photo.");
  }
  return new Response(bytes, { headers: { ...SECURITY, "Content-Type": "image/jpeg", "Cache-Control": "private, no-store" } });
}

async function accounts(env, params) {
  const q = (params.get("q") ?? "").toLowerCase().replace(/[\s-]/g, "").slice(0, 60);
  const rank = RANKS.includes(params.get("rank")) ? params.get("rank") : "";
  const where = "(?1 = '' OR c.rank = ?1) AND (?2 = '' OR instr(replace(replace(lower(c.full_name), ' ', ''), '-', ''), ?2) > 0 OR instr(c.code, ?2) > 0)";
  const [list, matched, total] = await env.CARDS_DB.batch([
    env.CARDS_DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards c WHERE ${where} ORDER BY c.created DESC, c.full_name COLLATE NOCASE LIMIT ?3`).bind(rank, q, LIMITS.accountsLimit),
    env.CARDS_DB.prepare(`SELECT COUNT(*) AS n FROM cards c WHERE ${where}`).bind(rank, q),
    env.CARDS_DB.prepare("SELECT COUNT(*) AS n FROM cards"),
  ]);
  const n = matched.results[0].n;
  return json({ cards: list.results.map(toCard), matched: n, total: total.results[0].n, truncated: n > list.results.length, now: Date.now() });
}

// ---------- the list of sites ----------

async function listLinks(env) {
  return (await env.DB.prepare("SELECT id, name, url, blurb, pos, created, updated FROM links ORDER BY pos, created").all()).results;
}

function checkLink(input) {
  const clean = (v) => (typeof v === "string" ? v.normalize("NFC").replace(/\s+/g, " ").trim() : "");
  const fields = {};
  const name = clean(input.name);
  const blurb = clean(input.blurb);
  if (!name) fields.name = "Enter the site's name.";
  else if (name.length > 60) fields.name = "Keep the name to 60 characters.";
  if (blurb.length > 160) fields.blurb = "Keep the description to 160 characters.";
  let raw = typeof input.url === "string" ? input.url.trim() : "";
  if (raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
  let url = null;
  try {
    url = new URL(raw);
  } catch {
    /* reported below */
  }
  if (!raw) fields.url = "Enter the site's address.";
  else if (!url || url.protocol !== "https:" || !url.hostname.includes(".")) fields.url = "Enter a full https:// address.";
  else if (url.username || url.password) fields.url = "Leave sign-in details out of the address.";
  else if (url.href.length > 300) fields.url = "That address is too long.";
  if (Object.keys(fields).length) throw new HttpError(400, "Please fix the highlighted fields.", { fields });
  return { name, blurb, url: url.href };
}

const gone = () => new HttpError(404, "That site is no longer on the list.");
const idOf = (input) => (typeof input.id === "string" ? input.id : "");

async function addLink(env, input) {
  const l = checkLink(input);
  const { n, top } = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(MAX(pos), 0) AS top FROM links").first();
  if (n >= LIMITS.maxLinks) throw new HttpError(400, `The list holds up to ${LIMITS.maxLinks} sites. Remove one first.`);
  const id = randomToken().slice(0, 18);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO links (id, name, url, blurb, pos, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, l.name, l.url, l.blurb, top + 1, now, now).run();
  return json({ links: await listLinks(env), id }, 201);
}

async function updateLink(env, input) {
  const l = checkLink(input);
  const r = await env.DB.prepare("UPDATE links SET name = ?, url = ?, blurb = ?, updated = ? WHERE id = ?").bind(l.name, l.url, l.blurb, Date.now(), idOf(input)).run();
  if (!r.meta.changes) throw gone();
  return json({ links: await listLinks(env) });
}

async function deleteLink(env, input) {
  const r = await env.DB.prepare("DELETE FROM links WHERE id = ?").bind(idOf(input)).run();
  if (!r.meta.changes) throw gone();
  return json({ links: await listLinks(env) });
}

async function moveLink(env, input) {
  const links = await listLinks(env);
  const from = links.findIndex((l) => l.id === idOf(input));
  if (from < 0) throw gone();
  const to = from + (input.dir === -1 || input.dir === 1 ? input.dir : 0);
  if (to !== from && to >= 0 && to < links.length) {
    [links[from], links[to]] = [links[to], links[from]];
    await env.DB.batch(links.map((l, i) => env.DB.prepare("UPDATE links SET pos = ? WHERE id = ?").bind(i + 1, l.id)));
  }
  return json({ links: await listLinks(env) });
}

// ---------- helpers ----------

/** One address, or one IPv6 /64, for the wrong-try limit. */
function rateKey(ip) {
  const addr = ip.trim().toLowerCase();
  if (!addr.includes(":")) return addr;
  const [head = "", tail = ""] = addr.split("::", 2);
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const last = t.length ? t[t.length - 1] : (h[h.length - 1] ?? "");
  if (last.includes(".")) return last;
  const zeros = addr.includes("::") ? Array(Math.max(0, 8 - h.length - t.length)).fill("0") : [];
  return `${[...h, ...zeros, ...t].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Counts a try before anything is checked, so parallel guesses can't slip past; released when it wasn't a wrong one. */
async function recordTry(env, key) {
  const now = Date.now();
  let rows;
  try {
    rows = await env.DB.batch([
      env.DB.prepare("DELETE FROM fails WHERE at < ?").bind(now - 24 * 3600e3),
      env.DB.prepare("INSERT INTO fails (ip, at) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM fails WHERE ip = ?1 AND at > ?3) < ?4 RETURNING rowid AS id").bind(key, now, now - LIMITS.failWindowMs, LIMITS.maxFails),
    ]);
  } catch (err) {
    console.error("Couldn't record a sign-in try", err instanceof Error ? err.message : err);
    throw new HttpError(503, "Sign-in is busy. Please try again in a moment.");
  }
  const row = rows[1].results[0];
  if (!row) throw new HttpError(429, "Too many wrong tries. Please wait 15 minutes and try again.");
  return { release: () => env.DB.prepare("DELETE FROM fails WHERE rowid = ?").bind(row.id).run() };
}

async function sha256(s) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function cookieOf(request) {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return "";
}
const clearCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
const digits = (v) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/[\s-]/g, "") : "");

async function body(request) {
  if (Number(request.headers.get("Content-Length") ?? 0) > LIMITS.maxBodyBytes) throw new HttpError(413, "That's too big.");
  const raw = await request.text();
  if (raw.length > LIMITS.maxBodyBytes) throw new HttpError(413, "That's too big.");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Bad request.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "Bad request.");
  return data;
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...SECURITY, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}

function text(s, status) {
  return new Response(s, { status, headers: { ...SECURITY, "Content-Type": "text/plain; charset=utf-8" } });
}

function asset(request, content, type, extra, immutable = false) {
  const etag = `"${ASSET_HASH}"`;
  const headers = { ...SECURITY, ...extra, "Content-Type": type, ETag: etag, "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache" };
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : content, { headers });
}
