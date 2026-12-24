// cards.capgov.workers.dev: the CAP member card designer.
//
// Serves the single-page app (inlined at build time by scripts/build-web.mjs) and a JSON API:
//   POST /api/login          {code, pin?, newPin?, emailCode?, sendCode?} -> member or master token; needPin / needNewPin / needCode first
//   POST /api/me/pin         {current, next}         -> change your own PIN
//   POST /api/cards          card fields, photo, pin, email -> anyone can create a card with an unused number; the emailed code signs in
//   POST /api/sso            {pass, verifier}        -> signed in with a pass from Home ("Sign in with CAP")
//   POST /api/logout                                 -> ends a sign-in carried over from Home, on every site
//   GET  /api/me                                     -> the signed-in card (member) or {role: master}
//   GET  /api/me/photo                               -> the signed-in card's photo
//   POST /api/me/photo       {photo}                 -> add or change your own photo
//   POST /api/photo-link     {token}                 -> signed in with the personal link in a photo reminder email
//   POST /api/admin/cards    {q?, rank?, status?}    -> search every card (master)
//   POST /api/admin/review   {code, decision, anyway?} -> approve or reject a card (master)
//   POST /api/admin/lookup   {codes}                 -> these cards, those that still exist (master)
//   POST /api/admin/photo    {code}                  -> one card's photo (master)
//   POST /api/admin/save     {original_code?, email?, ...} -> create or change a card (master)
//   POST /api/admin/delete   {code}                  -> delete a card (master)
//   POST /api/admin/reset-pin {code}                 -> forget a member's PIN; they choose a new one (master)
//   POST /api/admin/pin      {current, next}         -> change the master PIN (master)
// Member numbers never travel in URLs. Photos are base64 JPEG strings, checked from their first
// few KB and then passed through untouched, so the Worker stays inside the Free plan's 10 ms of CPU.

import { WorkerEntrypoint } from "cloudflare:workers";
import { checkPin, hashPin, MEMBER_PIN_MIN_LENGTH, PIN_MAX_LENGTH, PIN_MIN_LENGTH, safeEqual, signToken, verifyToken, type Session } from "./auth";
import { CARD_STATUSES, isEmail, nameKey, PHOTO_MAX_BYTES, photoHeadProblem, searchKey, validateFields, type CardFields, type CardRecord, type CardStatus } from "./shared/card";
import { utcToday } from "./shared/dates";
import { RANK_KEYS } from "./shared/ranks";
import { APP_CSS, APP_JS, ASSET_HASH, FAVICON_SVG, INDEX_HTML } from "./generated/assets";

export interface Env {
  DB: D1Database;
  /** The master member number (secret). */
  ADMIN_CODE: string;
  /** Random key that signs sign-in tokens (secret). */
  SESSION_KEY: string;
  /** Home's Sso entrypoint (home/src/worker.js), where members sign in once for every CAP site. */
  /** Once set, such as "https://information.capgov.workers.dev/cards/", these pages open there instead. */
  MOVED_TO?: string;
  HOME?: {
    redeem(site: string, pass: string, verifier: string): Promise<{ ref: string; card_id: string } | null>;
    check(site: string, ref: string): Promise<{ card_id: string; master?: undefined; admin?: true } | { master: true } | null>;
    end(site: string, ref: string): Promise<void>;
    /** Emails a new member: a link and a code to sign in with, or with `pin` the starter PIN of a card the master made. */
    welcome(m: { card_id: string; code: string; name: string; email: string; pin?: string }): Promise<Emailed>;
    sendCode(cardId: string): Promise<Emailed>;
    verifyCode(cardId: string, code: string): Promise<boolean>;
    emailState(cardId: string): Promise<"confirmed" | "waiting" | "none">;
    forget(cardId: string): Promise<void>;
    /** Gives an approved founder's card the admin tools on every site. */
    trustFounder(cardId: string): Promise<boolean>;
  };
}

type Emailed = "sent" | "limit" | "failed";

/** Who is signed in. `tag` is null for a sign-in carried over from Home, which checks the PIN itself. */
type Who = { role: "member"; id: string; tag: string | null } | { role: "master"; pinVer: number };

export const LIMITS = {
  /** Wrong member numbers / PINs per address per window. */
  failWindowMs: 15 * 60 * 1000,
  maxFails: 10,
  /** Wrong PINs per card per window, from all addresses together. */
  maxPinFails: 5,
  /** Cards one address may create per 24 hours, and all public visitors together per UTC day. */
  madeWindowMs: 24 * 3600 * 1000,
  maxMade: 20,
  maxMadeGlobal: 300,
  /** Photo bytes (base64) all public cards together may add per UTC day. */
  maxMadeBytes: 40_000_000,
  /**
   * Public cards stop once the database is this big, well under the Free plan's 500 MB, so sign-ins
   * (which record every try) and the master's edits and deletes keep working.
   */
  publicDbBytes: 400_000_000,
  maxBodyBytes: 2_000_000,
  /** Cards returned by one master search. */
  listLimit: 1000,
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "geolocation=(), microphone=(), payment=()",
};

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    // A browser takes the fragment along, so personal photo links keep working.
    if (env.MOVED_TO && (pathname === "/" || pathname === "/index.html")) return Response.redirect(env.MOVED_TO, 302);
    return respond(request, env);
  },
} satisfies ExportedHandler<Env>;

/**
 * The same pages and API for the Bureau of Information, which shows them under /cards/ (a service binding with
 * entrypoint "Bureau"; it can't be reached from the internet). The Bureau names its sign-in in X-Cap-Ref; Home says
 * whose it is. A page that signed in here by itself, with a number and PIN, sends its own token, which goes first.
 */
export class Bureau extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const headers = new Headers(request.headers);
    const ref = headers.get("X-Cap-Ref");
    headers.delete("X-Cap-Ref");
    if (ref && this.env.SESSION_KEY && !(await tokenOf(request, this.env))) headers.set("Authorization", `Bearer ${await signToken({ role: "bureau", ref }, this.env.SESSION_KEY)}`);
    return respond(new Request(request, { headers }), this.env);
  }
}

async function respond(request: Request, env: Env): Promise<Response> {
  try {
    return await route(request, env);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message, ...err.extra }, err.status);
    console.error("Unhandled error", err instanceof Error ? err.stack : err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (!path.startsWith("/api/")) {
    if (method !== "GET" && method !== "HEAD") return text("Method not allowed", 405);
    switch (path) {
      case "/":
      case "/index.html":
        return asset(request, INDEX_HTML, "text/html; charset=utf-8", { "Content-Security-Policy": CSP });
      case `/app.${ASSET_HASH}.js`:
        return asset(request, APP_JS, "text/javascript; charset=utf-8", {}, true);
      case `/app.${ASSET_HASH}.css`:
        return asset(request, APP_CSS, "text/css; charset=utf-8", {}, true);
      case "/favicon.svg":
        return asset(request, FAVICON_SVG, "image/svg+xml", {});
      case "/robots.txt":
        return asset(request, "User-agent: *\nDisallow: /\n", "text/plain; charset=utf-8", {});
      default:
        return text("Not found", 404);
    }
  }

  if (!env.ADMIN_CODE || !env.SESSION_KEY) throw new HttpError(503, "The site isn't set up yet.");

  if (method === "POST") {
    // Same-origin only: browsers send Origin on POST; refuse other sites' pages.
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) throw new HttpError(403, "Requests from other sites aren't allowed.");
  }

  const key = rateKey(request.headers.get("CF-Connecting-IP") ?? "local");
  switch (`${method} ${path}`) {
    case "POST /api/login":
      return login(env, key, await body(request));
    case "POST /api/cards":
      return createCard(env, key, await body(request));
    case "POST /api/sso":
      return capSignIn(env, key, await body(request));
    case "POST /api/photo-link":
      return photoLinkSignIn(env, key, await body(request));
    case "POST /api/logout":
      return logout(request, env);
    case "GET /api/me":
      return me(env, await session(request, env));
    case "POST /api/me/pin":
      return changeMyPin(env, key, await session(request, env), await body(request));
    case "GET /api/me/photo":
      return myPhoto(env, await session(request, env));
    case "POST /api/me/photo":
      return setMyPhoto(env, key, await session(request, env), await body(request));
    case "POST /api/admin/cards":
      await master(request, env);
      return listCards(env, await body(request));
    case "POST /api/admin/review":
      await master(request, env);
      return reviewCard(env, await body(request));
    case "POST /api/admin/lookup":
      await master(request, env);
      return lookupCards(env, await body(request));
    case "POST /api/admin/photo":
      await master(request, env);
      return adminPhoto(env, await body(request));
    case "POST /api/admin/save":
      await master(request, env);
      return adminSave(env, await body(request));
    case "POST /api/admin/delete":
      await master(request, env);
      return adminDelete(env, await body(request));
    case "POST /api/admin/reset-pin":
      await master(request, env);
      return resetPin(env, await body(request));
    case "POST /api/admin/pin":
      await master(request, env);
      return changePin(env, key, await body(request));
    default:
      throw new HttpError(404, "Not found.");
  }
}

// ---------- rate limits ----------

/**
 * The key rate limits are counted under: the full address for IPv4, the /64 network for IPv6
 * (one home or server gets a whole /64, so per-address counting would let it rotate freely).
 */
export function rateKey(ip: string): string {
  const addr = ip.trim().toLowerCase();
  if (!addr.includes(":")) return addr;
  const [head = "", tail = ""] = addr.split("::", 2);
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const last = t.length ? t[t.length - 1]! : h[h.length - 1] ?? "";
  if (last.includes(".")) return last; // IPv4-mapped (::ffff:1.2.3.4)
  const zeros = addr.includes("::") ? Array(Math.max(0, 8 - h.length - t.length)).fill("0") : [];
  const groups = [...h, ...zeros, ...t].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, ""));
  return `${groups.join(":")}::/64`;
}

/** A recorded try; `release()` removes it (a success doesn't count against the limit). */
interface Attempt {
  release(): Promise<void>;
  /** The database's size after the try was recorded (D1 reports it on every statement). */
  dbBytes: number;
}

/**
 * Records a try, but only while `key` has fewer than `max` in the window, in one statement inside
 * one D1 transaction: parallel requests can't all slip under the limit, and a refused try writes
 * nothing and reads at most `max` index entries. If the try can't be recorded (database full,
 * quota used up) nothing is checked: fail closed. Returns null when refused.
 */
async function recordTry(env: Env, table: "fails" | "made" | "pin_fails", key: string, windowMs: number, max: number): Promise<Attempt | null> {
  const col = table === "pin_fails" ? "card_id" : "ip";
  const now = Date.now();
  let rows: D1Result[];
  try {
    rows = await env.DB.batch([
      env.DB.prepare(`DELETE FROM ${table} WHERE at < ?`).bind(now - Math.max(windowMs, 24 * 3600 * 1000)),
      env.DB.prepare(
        `INSERT INTO ${table} (${col}, at) SELECT ?1, ?2
         WHERE (SELECT COUNT(*) FROM (SELECT 1 FROM ${table} WHERE ${col} = ?1 AND at > ?3 LIMIT ?4)) < ?4
         RETURNING rowid AS id`,
      ).bind(key, now, now - windowMs, max),
    ]);
  } catch (err) {
    console.error(`Couldn't record a try in ${table}`, err instanceof Error ? err.message : err);
    throw new HttpError(503, "The card office is busy. Please try again later.");
  }
  const inserted = rows[1]!.results[0] as { id: number } | undefined;
  if (!inserted) return null;
  return {
    dbBytes: Number(rows[1]!.meta?.size_after) || 0,
    async release() {
      await env.DB.prepare(`DELETE FROM ${table} WHERE rowid = ?`).bind(inserted.id).run();
    },
  };
}

/**
 * Every sign-in, PIN change and card creation is a try: it counts until it succeeds. Once an
 * address has 10 in 15 minutes it is refused here, before anything else is read or written.
 */
async function guardedTry(env: Env, key: string): Promise<Attempt> {
  const attempt = await recordTry(env, "fails", key, LIMITS.failWindowMs, LIMITS.maxFails);
  if (!attempt) throw new HttpError(429, "Too many wrong tries. Please wait 15 minutes and try again.");
  return attempt;
}

/**
 * Books one public card (or none, for a photo sent later) and its photo bytes against today's totals (one row per UTC day), only if
 * both stay within their caps: one statement, one row read. Returns how to give them back, or null.
 */
async function bookToday(env: Env, bytes: number, cards = 1): Promise<(() => Promise<void>) | null> {
  const day = new Date().toISOString().slice(0, 10);
  const [, booked] = await env.DB.batch([
    env.DB.prepare("DELETE FROM daily WHERE day < ?").bind(day),
    env.DB.prepare(
      `INSERT INTO daily (day, cards, bytes) VALUES (?1, ?5, ?2)
       ON CONFLICT (day) DO UPDATE SET cards = cards + ?5, bytes = bytes + excluded.bytes
       WHERE cards + ?5 <= ?3 AND bytes + excluded.bytes <= ?4
       RETURNING cards`,
    ).bind(day, bytes, LIMITS.maxMadeGlobal, LIMITS.maxMadeBytes, cards),
  ]);
  if (!booked!.results.length) return null;
  return async () => {
    await env.DB.prepare("UPDATE daily SET cards = max(cards - ?, 0), bytes = max(bytes - ?, 0) WHERE day = ?").bind(cards, bytes, day).run();
  };
}

// ---------- sign-in ----------

async function login(env: Env, key: string, input: Record<string, unknown>): Promise<Response> {
  const code = digitsOnly(input.code);
  if (code.length !== 13) throw new HttpError(400, "Enter the 13-digit member number.");
  const attempt = await guardedTry(env, key);

  if (safeEqual(code, env.ADMIN_CODE)) {
    const pin = typeof input.pin === "string" ? input.pin : "";
    if (!pin) {
      await attempt.release();
      return json({ needPin: true });
    }
    const stored = await getMeta(env, "pin");
    if (!stored) throw new HttpError(503, "The master PIN hasn't been set up.");
    if (!(await checkPin(pin, stored))) throw new HttpError(401, "That PIN isn't right.");
    await attempt.release();
    const pinVer = await getPinVer(env);
    return json({ role: "master", token: await signToken({ role: "master", pinVer }, env.SESSION_KEY), ...(await masterCard(env, pin)) });
  }

  const card = await getCard(env, code);
  if (!card) throw new HttpError(404, "No card has that number. Check the 13 digits.");
  const { id, pin: stored, unverified } = await cardPin(env, code);
  const given = typeof input.pin === "string" ? input.pin : "";
  if (!stored) {
    // No PIN yet (an older card, or the master reset it): whoever has the number chooses one now.
    if (input.newPin === undefined) {
      await attempt.release();
      return json({ needNewPin: true });
    }
    const tag = await firstPin(env, id, checkNewPin(input.newPin, code, "newPin"));
    const wait = tag && unverified ? await emailGate(env, id, input) : null;
    await attempt.release();
    if (wait) return wait;
    if (!tag) throw new HttpError(409, "A PIN was just chosen for this card. Enter that PIN.", { needPin: true });
    return json({ role: "member", token: await signToken({ role: "member", id, tag }, env.SESSION_KEY), card });
  }
  if (!given) {
    await attempt.release();
    return json({ needPin: true });
  }
  await checkMemberPin(env, id, given, stored.hash);
  const wait = unverified ? await emailGate(env, id, input) : null; // a wrong code throws, and stays counted
  await attempt.release();
  if (wait) return wait;
  return json({ role: "member", token: await signToken({ role: "member", id, tag: stored.tag }, env.SESSION_KEY), card });
}

/** The right PIN isn't enough until the card's maker has shown the email is theirs: returns what to ask for, or null
 *  once they have. */
async function emailGate(env: Env, id: string, input: Record<string, unknown>): Promise<Response | null> {
  if (!env.HOME) throw new HttpError(503, "Sign-in isn't set up yet.");
  if (typeof input.emailCode === "string" && input.emailCode) {
    if (!(await env.HOME.verifyCode(id, digitsOnly(input.emailCode)))) {
      const msg = "That code isn't right or has run out. Check it, or get a new one.";
      throw new HttpError(401, msg, { needCode: true, fields: { emailCode: msg } });
    }
    await env.DB.prepare("UPDATE cards SET unverified = 0 WHERE card_id = ?").bind(id).run();
    return null;
  }
  if (input.sendCode === true) emailedOrThrow(await env.HOME.sendCode(id), { needCode: true });
  return json({ needCode: true, sent: input.sendCode === true });
}

function emailedOrThrow(result: Emailed, extra: Record<string, unknown> = {}): void {
  if (result === "limit") throw new HttpError(429, "That's all the emails we can send today. Please try again tomorrow.", extra);
  if (result !== "sent") throw new HttpError(502, "We couldn't send an email to that address. Check it and try again.", extra);
}

// ---------- members' PINs ----------

/** A card's permanent id (given now if an older Worker made the card) and its PIN, if one is chosen. */
async function cardPin(env: Env, code: string): Promise<{ id: string; pin: { hash: string; tag: string } | null; unverified: boolean }> {
  const read = () =>
    env.DB.prepare("SELECT c.card_id, c.unverified, p.hash, p.tag FROM cards c LEFT JOIN pins p ON p.card_id = c.card_id WHERE c.code = ?")
      .bind(code)
      .first<{ card_id: string | null; unverified: number; hash: string | null; tag: string | null }>();
  let row = await read();
  if (row && !row.card_id) {
    await env.DB.prepare("UPDATE cards SET card_id = ? WHERE code = ? AND card_id IS NULL").bind(randomId(), code).run();
    row = await read();
  }
  if (!row?.card_id) throw new HttpError(404, "No card has that number. Check the 13 digits.");
  return { id: row.card_id, pin: row.hash && row.tag ? { hash: row.hash, tag: row.tag } : null, unverified: !!row.unverified };
}

/** Stores a card's first PIN. Returns null, changing nothing, if one was chosen meanwhile. */
async function firstPin(env: Env, id: string, pin: string): Promise<string | null> {
  const tag = randomId();
  const row = await env.DB.prepare(
    `INSERT INTO pins (card_id, hash, tag, updated) SELECT ?1, ?2, ?3, ?4
     WHERE EXISTS (SELECT 1 FROM cards WHERE card_id = ?1) ON CONFLICT (card_id) DO NOTHING RETURNING tag`,
  )
    .bind(id, await hashPin(pin), tag, Date.now())
    .first();
  return row ? tag : null;
}

/** The master number can also be the number of a member's card. That card then belongs to the master login and has the
 *  same PIN: `member` is its sign-in, for Home, which opens the card and the admin tools together. */
async function masterCard(env: Env, pin: string): Promise<{ member?: string }> {
  if ((await getCard(env, env.ADMIN_CODE))?.status !== "approved") return {};
  const { id, pin: stored } = await cardPin(env, env.ADMIN_CODE);
  const tag = stored?.tag ?? (await firstPin(env, id, pin)) ?? (await cardPin(env, env.ADMIN_CODE)).pin?.tag;
  return tag ? { member: await signToken({ role: "member", id, tag }, env.SESSION_KEY) } : {};
}

/** Checks a member's PIN. The try is counted against the card first, so parallel guesses can't slip past. */
async function checkMemberPin(env: Env, id: string, pin: string, hash: string, field = "pin"): Promise<void> {
  const attempt = await recordTry(env, "pin_fails", id, LIMITS.failWindowMs, LIMITS.maxPinFails);
  if (!attempt) throw new HttpError(429, "Too many wrong tries for this card. Please wait 15 minutes and try again.");
  if (!(await checkPin(pin, hash))) throw new HttpError(401, "That PIN or password isn't right.", { fields: { [field]: "That PIN or password isn't right." } });
  await attempt.release();
}

/** The passwords tried first by anyone guessing. */
const COMMON = /^(pass-?word|passw0rd|qwerty(uiop)?|letmein|iloveyou|welcome|abcd*|admin)[\d!.]*$/i;

/** A member's secret is one string of 8 to 128 characters: a PIN or a password, as they like. */
function checkNewPin(v: unknown, code: string, field: string): string {
  const pin = typeof v === "string" ? v : "";
  const problem =
    pin.length < MEMBER_PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH
      ? `Choose a PIN or password of ${MEMBER_PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} characters.`
      : digitsOnly(pin) && code.includes(digitsOnly(pin))
        ? "Choose one that isn't part of your member number."
        : /^(.)\1*$/.test(pin) || "01234567890123456789".includes(pin) || "98765432109876543210".includes(pin) || COMMON.test(pin)
          ? "That is too easy to guess. Choose another."
          : "";
  if (problem) throw new HttpError(400, problem, { fields: { [field]: problem } });
  return pin;
}

/** Eight random digits that pass the same checks as a PIN someone chooses. */
function starterPin(code: string): string {
  for (;;) {
    const pin = [...crypto.getRandomValues(new Uint8Array(32))].filter((b) => b < 250).slice(0, 8).map((b) => b % 10).join("");
    try {
      return checkNewPin(pin, code, "pin");
    } catch {
      /* too easy to guess: draw again */
    }
  }
}

async function changeMyPin(env: Env, key: string, s: Who, input: Record<string, unknown>): Promise<Response> {
  if (s.role !== "member") throw new HttpError(400, "Change the master PIN from the master view.");
  const card = await sessionCard(env, s);
  const next = checkNewPin(input.next, card.code, "next");
  const current = typeof input.current === "string" ? input.current : "";
  if (next === current) throw new HttpError(400, "Choose one that isn't your current one.", { fields: { next: "Choose a different one." } });
  const attempt = await guardedTry(env, key);
  const { pin: stored } = await cardPin(env, card.code);
  if (!stored) throw new HttpError(401, "Your PIN was reset. Please sign in again.");
  await checkMemberPin(env, s.id, current, stored.hash, "current");
  await attempt.release();
  const tag = randomId();
  // Only over the PIN just checked, so a reset or another change at the same moment wins.
  const row = await env.DB.prepare("UPDATE pins SET hash = ?, tag = ?, updated = ? WHERE card_id = ? AND tag = ? RETURNING tag")
    .bind(await hashPin(next), tag, Date.now(), s.id, stored.tag)
    .first();
  if (!row) throw new HttpError(401, "Your PIN was changed somewhere else. Please sign in again.");
  return json({ token: await signToken({ role: "member", id: s.id, tag }, env.SESSION_KEY) });
}

/** The master forgets a member's PIN: every session ends, and the next sign-in chooses a new one. */
async function resetPin(env: Env, input: Record<string, unknown>): Promise<Response> {
  const code = digitsOnly(input.code);
  const { id } = await cardPin(env, code);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM pins WHERE card_id = ?").bind(id),
    env.DB.prepare("UPDATE cards SET unverified = 0 WHERE card_id = ?").bind(id), // the email goes too, so the master vouches instead
    env.DB.prepare("DELETE FROM pin_fails WHERE card_id = ?").bind(id),
  ]);
  await forget(env, id);
  return json({ reset: code });
}

function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The signed-in member's card, while the card exists and its PIN is still the one they signed in with. */
async function sessionCard(env: Env, s: { id: string; tag: string | null }): Promise<CardRecord> {
  const cols = CARD_COLUMNS.split(", ").map((c) => `c.${c}`).join(", ");
  const row = await env.DB.prepare(`SELECT ${cols} FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ?1 AND (?2 IS NULL OR p.tag = ?2)`)
    .bind(s.id, s.tag)
    .first<CardRow>();
  if (!row) throw new HttpError(401, "Your sign-in has ended. Please enter your member number again.");
  return toRecord(row);
}

/** Signs in with the single-use pass Home sent this browser back with. */
async function capSignIn(env: Env, key: string, input: Record<string, unknown>): Promise<Response> {
  if (!env.HOME) throw new HttpError(503, "Sign in with CAP isn't set up yet.");
  const attempt = await guardedTry(env, key);
  const got = await env.HOME.redeem("cards", String(input.pass ?? ""), String(input.verifier ?? ""));
  if (!got) throw new HttpError(401, "That sign-in link has run out. Press Sign in with CAP again.");
  await attempt.release();
  const card = await sessionCard(env, { id: got.card_id, tag: null });
  return json({ role: "member", token: await signToken({ role: "cap", ref: got.ref }, env.SESSION_KEY), card });
}

async function logout(request: Request, env: Env): Promise<Response> {
  const s = await tokenOf(request, env);
  if (s?.role === "cap" || s?.role === "bureau") await env.HOME?.end(SITE[s.role], s.ref);
  return json({ ok: true });
}

/** What Home calls the site a sign-in was carried to. */
const SITE = { cap: "cards", bureau: "information" } as const;

async function tokenOf(request: Request, env: Env): Promise<Session | null> {
  const auth = request.headers.get("Authorization") ?? "";
  return auth.startsWith("Bearer ") ? verifyToken(auth.slice(7), env.SESSION_KEY) : null;
}

async function session(request: Request, env: Env): Promise<Who> {
  const s = await tokenOf(request, env);
  if (!s) throw new HttpError(401, "Please enter your member number again.");
  if (s.role === "cap" || s.role === "bureau") {
    const who = await env.HOME?.check(SITE[s.role], s.ref);
    if (!who) throw new HttpError(401, "Your CAP sign-in has ended. Please sign in again.");
    // A member whose card Home has made an admin gets the same card list.
    if (who.master || who.admin) return { role: "master", pinVer: await getPinVer(env) };
    return { role: "member", id: who.card_id, tag: null };
  }
  if (s.role === "master" && s.pinVer !== (await getPinVer(env))) {
    throw new HttpError(401, "The master PIN was changed. Please sign in again.");
  }
  return s;
}

async function master(request: Request, env: Env): Promise<void> {
  const s = await session(request, env);
  if (s.role !== "master") throw new HttpError(403, "Only the master login can do that.");
}

async function me(env: Env, s: Who): Promise<Response> {
  if (s.role === "master") return json({ role: "master" });
  return json({ role: "member", card: await sessionCard(env, s) });
}

async function myPhoto(env: Env, s: Who): Promise<Response> {
  if (s.role !== "member") throw new HttpError(400, "Use the card list to see photos.");
  return json({ photo: await getPhoto(env, (await sessionCard(env, s)).code) });
}

/** Signs in with the personal link from a photo reminder email. It works until it expires or the PIN is reset. */
async function photoLinkSignIn(env: Env, key: string, input: Record<string, unknown>): Promise<Response> {
  const attempt = await guardedTry(env, key);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(input.token ?? ""))));
  const hash = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  const row = await env.DB.prepare("SELECT l.card_id, p.tag FROM photo_links l JOIN pins p ON p.card_id = l.card_id AND p.epoch = l.epoch WHERE l.hash = ? AND l.until > ?")
    .bind(hash, Date.now())
    .first<{ card_id: string; tag: string }>();
  if (!row) throw new HttpError(401, "That photo link has run out. Sign in with your member number to change your photo.");
  const who = { role: "member" as const, id: row.card_id, tag: row.tag };
  const card = await sessionCard(env, who);
  await attempt.release();
  return json({ role: "member", token: await signToken(who, env.SESSION_KEY), card });
}

/** A member adds or replaces the photo on their own card. Nothing else about the card changes. */
async function setMyPhoto(env: Env, key: string, s: Who, input: Record<string, unknown>): Promise<Response> {
  if (s.role !== "member") throw new HttpError(400, "Use Edit in the card list to change photos.");
  await sessionCard(env, s);
  const photo = checkPhoto(input.photo);
  if (!photo) throw new HttpError(400, "Choose a photo first.", { fields: { photo: "Choose a photo first." } });
  // Counted with the cards made from this address, so nobody can use up the day's photo budget alone.
  const made = await recordTry(env, "made", key, LIMITS.madeWindowMs, LIMITS.maxMade);
  if (!made) throw new HttpError(429, "You've changed photos a lot today. Please try again tomorrow.");
  if (made.dbBytes > LIMITS.publicDbBytes) throw new HttpError(507, "The card office is full. Please tell the Founder's office.");
  if (!(await bookToday(env, photo.length, 0))) throw new HttpError(429, "The card office has taken all the photos it can today. Please try again tomorrow.");
  // One transaction. The card is found by its permanent id, so a renumbered or deleted card is never mixed up.
  await env.DB.batch([
    env.DB.prepare("UPDATE cards SET has_photo = 1, updated = ? WHERE card_id = ?").bind(Date.now(), s.id),
    env.DB.prepare(
      `INSERT INTO photos (code, photo) SELECT code, ?2 FROM cards WHERE card_id = ?1
       ON CONFLICT (code) DO UPDATE SET photo = excluded.photo`,
    ).bind(s.id, photo),
  ]);
  return json({ card: await sessionCard(env, s) });
}

// ---------- public create ----------

async function createCard(env: Env, key: string, input: Record<string, unknown>): Promise<Response> {
  const fields = checkFields(input);
  const photo = checkPhoto(input.photo);
  const pin = checkNewPin(input.pin, fields.code, "pin");
  const email = checkEmail(input.email);
  if (!email) throw emailError("Enter your email address.");

  // Every refusal below keeps this try counted, so an address that keeps retrying is soon refused
  // by guardedTry alone, which writes nothing. Only a created card gives the try back.
  const fail = await guardedTry(env, key);
  if (fail.dbBytes > LIMITS.publicDbBytes) {
    console.error(`Public card refused: the database is ${fail.dbBytes} bytes`);
    throw new HttpError(507, "The card office is full. Please ask the Founder's office to make your card.");
  }
  const made = await recordTry(env, "made", key, LIMITS.madeWindowMs, LIMITS.maxMade);
  if (!made) throw new HttpError(429, "You've made a lot of cards today. Please try again tomorrow.");
  const unbook = await bookToday(env, photo?.length ?? 0);
  if (!unbook) {
    await made.release();
    throw new HttpError(429, "The card office has made all the cards it can today. Please try again tomorrow.");
  }
  const giveBack = () => Promise.allSettled([made.release(), unbook()]);

  if (safeEqual(fields.code, env.ADMIN_CODE)) {
    await giveBack();
    throw takenError();
  }
  let created: { id: string; tag: string } | null;
  try {
    created = await insertCard(env, fields, photo, "pending", pin); // waits for the master's approval
  } catch (err) {
    // Not the visitor's fault (database full, quota): don't count it against them.
    await Promise.allSettled([giveBack(), fail.release()]);
    throw err;
  }
  if (!created) {
    await giveBack();
    throw takenError();
  }
  const emailed = await welcome(env, { card_id: created.id, code: fields.code, name: fields.full_name, email });
  if (emailed !== "sent") {
    // Without the email nobody could ever open the card. This try stays counted.
    await removeCard(env, fields.code, created.id);
    await giveBack();
    emailedOrThrow(emailed, emailed === "failed" ? { fields: { email: "We couldn't send an email here. Check the address." } } : {});
  }
  await fail.release();
  return json({ needCode: true, card: await getCard(env, fields.code) }, 201);
}

/**
 * Inserts a new card and its photo in one transaction, so a card never exists without the photo
 * it says it has (even if the visitor disconnects mid-request), and with its PIN if one was chosen.
 * Returns the card's id and PIN tag, or null if the number is
 * taken; then nothing is written. changes() is the card INSERT's row count: 0 when it was taken.
 */
async function insertCard(env: Env, fields: CardFields, photo: string | null, status: CardStatus, pin?: string): Promise<{ id: string; tag: string } | null> {
  const now = Date.now();
  const id = randomId();
  const tag = randomId();
  const statements = [
    env.DB.prepare(
      `INSERT INTO cards (code, full_name, name_key, rank, dob, registered, renewed, has_photo, status, created, updated, card_id, unverified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO NOTHING RETURNING code`,
    ).bind(fields.code, fields.full_name, nameKey(fields.full_name), fields.rank, fields.dob, fields.registered, fields.renewed, photo ? 1 : 0, status, now, now, id, status === "pending" ? 1 : 0), // only the public page makes pending cards
  ];
  if (photo) {
    // A photo row left by a card deleted outside the Worker is replaced.
    statements.push(
      env.DB.prepare(
        `INSERT INTO photos (code, photo) SELECT ?1, ?2 WHERE changes() = 1
         ON CONFLICT (code) DO UPDATE SET photo = excluded.photo`,
      ).bind(fields.code, photo),
    );
  }
  if (pin !== undefined) {
    statements.push(
      env.DB.prepare("INSERT INTO pins (card_id, hash, tag, updated) SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM cards WHERE card_id = ?1)").bind(id, await hashPin(pin), tag, now),
    );
  }
  const [card] = await env.DB.batch(statements);
  return card!.results.length > 0 ? { id, tag } : null;
}

/** Takes back a card just made. */
async function removeCard(env: Env, code: string, id: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM photos WHERE code = ?1 AND EXISTS (SELECT 1 FROM cards WHERE code = ?1 AND card_id = ?2)").bind(code, id),
    env.DB.prepare("DELETE FROM pins WHERE card_id = ?").bind(id),
    env.DB.prepare("DELETE FROM cards WHERE card_id = ?").bind(id),
  ]);
}

/** Asks Home to email a new member. */
async function welcome(env: Env, m: { card_id: string; code: string; name: string; email: string; pin?: string }): Promise<Emailed> {
  try {
    return (await env.HOME?.welcome(m)) ?? "failed";
  } catch (err) {
    console.error("Couldn't email a new member", err instanceof Error ? err.message : err);
    return "failed";
  }
}

/** Erases what Home keeps about a card. */
async function forget(env: Env, id: string | null | undefined): Promise<void> {
  try {
    if (id) await env.HOME?.forget(id);
  } catch (err) {
    console.error("Couldn't erase a card's contact details", err instanceof Error ? err.message : err); // Home also does it later
  }
}

function takenError(): HttpError {
  return new HttpError(409, "That member number is already taken. Press Generate for a new one.", {
    fields: { code: "That number is already taken." },
  });
}

// ---------- master ----------

const CARD_COLUMNS = "code, full_name, rank, dob, registered, renewed, status, has_photo, created, updated";

/**
 * Search by name (accents, case, spaces and hyphens ignored) or number, optionally one rank; plus
 * counts per rank. instr() rather than LIKE: no escaping, and no limit on the pattern's length
 * (D1 refuses LIKE patterns over 50 bytes).
 */
async function listCards(env: Env, input: Record<string, unknown>): Promise<Response> {
  await keyUnkeyedNames(env);
  const q = typeof input.q === "string" ? searchKey(input.q.slice(0, 120)).slice(0, 60) : "";
  const rank = typeof input.rank === "string" && RANK_KEYS.includes(input.rank) ? input.rank : "";
  // A page from before approval existed sends no `status` and would offer PDFs of every card it
  // lists: it gets approved cards only. The current page always sends one ("" = all).
  const status = !("status" in input)
    ? "approved"
    : typeof input.status === "string" && (CARD_STATUSES as readonly string[]).includes(input.status)
      ? input.status
      : "";
  const where = `(?1 = '' OR rank = ?1) AND (?2 = '' OR instr(name_key, ?2) > 0 OR instr(code, ?2) > 0) AND (?3 = '' OR status = ?3)`;
  const [list, total, ranks, statuses] = await env.DB.batch([
    env.DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE ${where} ORDER BY full_name COLLATE NOCASE, code LIMIT ?4`).bind(rank, q, status, LIMITS.listLimit),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM cards WHERE ${where}`).bind(rank, q, status),
    env.DB.prepare("SELECT rank, COUNT(*) AS n FROM cards WHERE status = 'approved' GROUP BY rank"),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM cards GROUP BY status"),
  ]);
  const cards = (list!.results as unknown as CardRow[]).map(toRecord);
  const matched = (total!.results[0] as { n: number }).n;
  const rankCounts: Record<string, number> = {};
  for (const r of ranks!.results as Array<{ rank: string; n: number }>) rankCounts[r.rank] = r.n;
  const statusCounts: Record<CardStatus, number> = { pending: 0, approved: 0, rejected: 0 };
  for (const r of statuses!.results as Array<{ status: CardStatus; n: number }>) statusCounts[r.status] = r.n;
  return json({ cards, matched, truncated: matched > cards.length, rank_counts: rankCounts, status_counts: statusCounts });
}

/**
 * Keys cards whose name_key is still '' (accented names from before migration 0002). Found through
 * a partial index, so this is nearly free.
 */
async function keyUnkeyedNames(env: Env): Promise<void> {
  const { results } = await env.DB.prepare("SELECT code, full_name FROM cards WHERE name_key = '' LIMIT 200").all<{ code: string; full_name: string }>();
  if (!results.length) return;
  await env.DB.batch(results.map((r) => env.DB.prepare("UPDATE cards SET name_key = ? WHERE code = ? AND name_key = ''").bind(nameKey(r.full_name), r.code)));
}

/** Approves or rejects a card (either way round: a rejected card can still be approved later). */
async function reviewCard(env: Env, input: Record<string, unknown>): Promise<Response> {
  const code = digitsOnly(input.code);
  const decision = input.decision;
  if (!/^\d{13}$/.test(code) || (decision !== "approve" && decision !== "reject")) throw new HttpError(400, "Bad request.");
  const status: CardStatus = decision === "approve" ? "approved" : "rejected";
  if (status === "approved" && input.anyway !== true) {
    const { card_id, rank } = (await env.DB.prepare("SELECT card_id, rank FROM cards WHERE code = ?").bind(code).first<{ card_id: string | null; rank: string }>()) ?? {};
    // If Home can't say, the master decides.
    const state = card_id ? await env.HOME?.emailState(card_id).catch(() => undefined) : undefined;
    const why = [
      ...(rank === "founder" ? ["This card says Founder, and founders get every admin tool. Approve it only if you know them."] : []),
      ...(state === "waiting" || state === "none" ? ["This member hasn't confirmed their email yet."] : []),
    ];
    if (why.length) throw new HttpError(409, why.join(" "), { unconfirmed: true });
  }
  const res = await env.DB.prepare("UPDATE cards SET status = ?1, updated = ?2, unverified = CASE WHEN ?1 = 'approved' THEN 0 ELSE unverified END WHERE code = ?3 RETURNING code").bind(status, Date.now(), code).all();
  if (!res.results.length) throw new HttpError(404, "That card no longer exists.");
  if (status === "approved") await trustFounder(env, code);
  return json({ card: await getCard(env, code) });
}

/** An admin just approved this card or made it a founder's: a founder is an admin on every site. Home refuses any other
 *  card. If Home doesn't answer, an admin can still turn it on in the card database. */
async function trustFounder(env: Env, code: string): Promise<void> {
  const row = await env.DB.prepare("SELECT card_id FROM cards WHERE code = ? AND rank = 'founder'").bind(code).first<{ card_id: string | null }>();
  if (row?.card_id) await env.HOME?.trustFounder(row.card_id).catch((err: unknown) => console.error("A founder wasn't made an admin", err));
}

/** The cards with these numbers, as they are now; numbers no longer in use are simply absent. */
async function lookupCards(env: Env, input: Record<string, unknown>): Promise<Response> {
  const codes = input.codes;
  if (!Array.isArray(codes) || codes.length > LIMITS.listLimit || !codes.every((c) => typeof c === "string" && /^\d{13}$/.test(c))) {
    throw new HttpError(400, "Bad request.");
  }
  const { results } = await env.DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE code IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(codes))
    .all<CardRow>();
  return json({ cards: results.map(toRecord) });
}

async function adminPhoto(env: Env, input: Record<string, unknown>): Promise<Response> {
  const code = digitsOnly(input.code);
  return json({ photo: await getPhoto(env, code) });
}

async function adminSave(env: Env, input: Record<string, unknown>): Promise<Response> {
  const fields = checkFields(input);
  const original = input.original_code === undefined || input.original_code === null ? null : digitsOnly(input.original_code);
  // photo: undefined = keep the current one, null = remove it, string = new JPEG.
  const photo = input.photo === undefined ? undefined : input.photo === null ? null : checkPhoto(input.photo);
  const now = Date.now();

  if (original === null) {
    const email = checkEmail(input.email);
    const pin = email ? starterPin(fields.code) : undefined;
    const made = await insertCard(env, fields, photo ?? null, "approved", pin); // the master's own cards need no approval
    if (!made) throw takenError();
    if (!email) return json({ card: await getCard(env, fields.code) }, 201);
    const emailed = (await welcome(env, { card_id: made.id, code: fields.code, name: fields.full_name, email, pin })) === "sent";
    // Nobody was told the starter PIN, so let the member choose one instead.
    if (!emailed) await env.DB.prepare("DELETE FROM pins WHERE card_id = ? AND tag = ?").bind(made.id, made.tag).run();
    else await trustFounder(env, fields.code);
    return json({ card: await getCard(env, fields.code), emailed }, 201);
  }

  const before = await getCard(env, original);
  if (!before) throw new HttpError(404, "That card no longer exists.");
  if (fields.code !== original && (await getCard(env, fields.code))) throw takenError();
  const sets = ["code = ?", "full_name = ?", "name_key = ?", "rank = ?", "dob = ?", "registered = ?", "renewed = ?", "updated = ?"];
  const args: unknown[] = [fields.code, fields.full_name, nameKey(fields.full_name), fields.rank, fields.dob, fields.registered, fields.renewed, now];
  if (photo !== undefined) {
    sets.push("has_photo = ?");
    args.push(photo ? 1 : 0);
  }
  // One transaction: the card and its photo row move and change together. Right after the card
  // UPDATE, a marker row unique to this save is written only if the UPDATE changed a row; each
  // photo statement runs only if the marker is there. So a save that finds its card gone (say, the
  // same rename sent twice) never touches another card's photo. The marker is removed at the end.
  const marker = `save:${crypto.randomUUID()}`;
  const ours = "EXISTS (SELECT 1 FROM meta WHERE k = ?2)"; // ?1 new number, ?2 marker
  const statements = [
    env.DB.prepare(`UPDATE cards SET ${sets.join(", ")} WHERE code = ? RETURNING code`).bind(...args, original),
    env.DB.prepare("INSERT INTO meta (k, v) SELECT ?, '1' WHERE changes() = 1").bind(marker),
  ];
  if (photo === null) statements.push(env.DB.prepare(`DELETE FROM photos WHERE code IN (?1, ?3) AND ${ours}`).bind(fields.code, marker, original));
  else {
    if (fields.code !== original) {
      statements.push(env.DB.prepare(`DELETE FROM photos WHERE code = ?1 AND ${ours}`).bind(fields.code, marker)); // a leftover row
      statements.push(env.DB.prepare(`UPDATE photos SET code = ?1 WHERE code = ?3 AND ${ours}`).bind(fields.code, marker, original));
    }
    if (photo) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO photos (code, photo) SELECT ?1, ?3 WHERE ${ours}
           ON CONFLICT (code) DO UPDATE SET photo = excluded.photo`,
        ).bind(fields.code, marker, photo),
      );
    }
  }
  statements.push(env.DB.prepare("DELETE FROM meta WHERE k = ?").bind(marker));
  let updated = 0;
  try {
    const [res] = await env.DB.batch(statements);
    updated = res!.results.length;
  } catch (err) {
    // Another save took the new number between the check above and this update.
    if (err instanceof Error && /UNIQUE|PRIMARY KEY/i.test(err.message)) throw takenError();
    throw err;
  }
  if (!updated) throw new HttpError(404, "That card no longer exists.");
  if (before.rank !== "founder") await trustFounder(env, fields.code);
  return json({ card: await getCard(env, fields.code) });
}

async function adminDelete(env: Env, input: Record<string, unknown>): Promise<Response> {
  const code = digitsOnly(input.code);
  const theirs = "card_id = (SELECT card_id FROM cards WHERE code = ?)";
  const [, , res] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM pins WHERE ${theirs}`).bind(code),
    env.DB.prepare(`DELETE FROM pin_fails WHERE ${theirs}`).bind(code),
    env.DB.prepare("DELETE FROM cards WHERE code = ? RETURNING card_id").bind(code),
    env.DB.prepare("DELETE FROM photos WHERE code = ?").bind(code),
  ]);
  if (!res!.results.length) throw new HttpError(404, "That card no longer exists.");
  await forget(env, (res!.results[0] as { card_id: string | null }).card_id);
  return json({ deleted: code });
}

async function changePin(env: Env, key: string, input: Record<string, unknown>): Promise<Response> {
  const current = typeof input.current === "string" ? input.current : "";
  const next = typeof input.next === "string" ? input.next : "";
  if (next.length < PIN_MIN_LENGTH || next.length > PIN_MAX_LENGTH) {
    throw new HttpError(400, `The new PIN needs ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} characters.`, {
      fields: { next: `Use at least ${PIN_MIN_LENGTH} characters.` },
    });
  }
  if (digitsOnly(next) === env.ADMIN_CODE || next === current) {
    throw new HttpError(400, "Choose a PIN that isn't your member number or your current PIN.", {
      fields: { next: "Choose a different PIN." },
    });
  }
  const attempt = await guardedTry(env, key);
  const stored = await getMeta(env, "pin");
  if (!stored || !(await checkPin(current, stored))) {
    throw new HttpError(401, "Your current PIN isn't right.", { fields: { current: "That PIN isn't right." } });
  }
  await attempt.release();
  const pinVer = (await getPinVer(env)) + 1;
  const hash = await hashPin(next);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO meta (k, v) VALUES ('pin', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(hash),
    // The card with the master number has the same PIN; the new tag ends its sign-ins too.
    env.DB.prepare("UPDATE pins SET hash = ?, tag = ?, updated = ? WHERE card_id = (SELECT card_id FROM cards WHERE code = ?)").bind(hash, randomId(), Date.now(), env.ADMIN_CODE),
    env.DB.prepare("INSERT INTO meta (k, v) VALUES ('pin_ver', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(String(pinVer)),
  ]);
  return json({ token: await signToken({ role: "master", pinVer }, env.SESSION_KEY), ...(await masterCard(env, next)) });
}

// ---------- data helpers ----------

interface CardRow {
  code: string;
  status: CardStatus;
  full_name: string;
  rank: string;
  dob: string;
  registered: string;
  renewed: string | null;
  has_photo: number;
  created: number;
  updated: number;
}

function toRecord(r: CardRow): CardRecord {
  return {
    code: r.code,
    full_name: r.full_name,
    rank: r.rank,
    dob: r.dob,
    registered: r.registered,
    renewed: r.renewed,
    status: r.status,
    has_photo: !!r.has_photo,
    created: r.created,
    updated: r.updated,
  };
}

async function getCard(env: Env, code: string): Promise<CardRecord | null> {
  if (!/^\d{13}$/.test(code)) return null;
  const row = await env.DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE code = ?`).bind(code).first<CardRow>();
  return row ? toRecord(row) : null;
}

async function getPhoto(env: Env, code: string): Promise<string | null> {
  if (!/^\d{13}$/.test(code)) throw new HttpError(404, "That card no longer exists.");
  const row = await env.DB.prepare("SELECT c.has_photo, p.photo FROM cards c LEFT JOIN photos p ON p.code = c.code WHERE c.code = ?")
    .bind(code)
    .first<{ has_photo: number; photo: string | null }>();
  if (!row) throw new HttpError(404, "That card no longer exists.");
  return row.has_photo ? row.photo : null;
}

async function getMeta(env: Env, k: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?").bind(k).first<{ v: string }>();
  return row?.v ?? null;
}

async function getPinVer(env: Env): Promise<number> {
  return Number(await getMeta(env, "pin_ver")) || 1;
}

// ---------- input helpers ----------

function checkFields(input: Record<string, unknown>): CardFields {
  const res = validateFields(input, utcToday());
  if (!res.ok) throw new HttpError(400, "Please fix the highlighted fields.", { fields: res.errors });
  return res.fields;
}

const emailError = (msg: string) => new HttpError(400, "Please fix the highlighted fields.", { fields: { email: msg } });

/** The address, or "" when none is given. */
function checkEmail(v: unknown): string {
  const email = typeof v === "string" ? v.trim() : "";
  if (email && !isEmail(email)) throw emailError("Enter an email address like name@example.com.");
  return email;
}

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** 16 KB of decoded header is plenty to reach the first scan of a JPEG the page makes. */
const HEAD_B64_CHARS = (16 * 1024 * 4) / 3;

/**
 * A base64 JPEG of the kind the page makes: no bigger than PHOTO_MAX_BYTES, 624 x 800, printable,
 * complete. Only the first 16 KB and the last few bytes are decoded, so this costs next to no CPU.
 * (The image data in between isn't decoded; the page checks a photo decodes before printing it.)
 */
function checkPhoto(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const bad = (msg: string) => new HttpError(400, msg, { fields: { photo: msg } });
  if (typeof v !== "string" || v.length % 4 !== 0 || !B64_RE.test(v)) throw bad("Choose another photo.");
  if (v.length > Math.ceil(PHOTO_MAX_BYTES / 3) * 4) throw bad("The photo is too big. Choose another picture.");
  const headB64 = v.slice(0, Math.floor(HEAD_B64_CHARS / 4) * 4);
  const head = Uint8Array.from(atob(headB64), (c) => c.charCodeAt(0));
  const problem = photoHeadProblem(head);
  if (problem) throw bad(problem);
  // A whole image ends with the end-of-image marker; a cut-off upload would print an empty frame.
  const tail = atob(v.slice(-8));
  if (tail.charCodeAt(tail.length - 2) !== 0xff || tail.charCodeAt(tail.length - 1) !== 0xd9) throw bad("The photo is incomplete. Choose the picture again.");
  return v;
}

function digitsOnly(v: unknown): string {
  return typeof v === "string" || typeof v === "number" ? String(v).replace(/[\s-]/g, "") : "";
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const len = Number(request.headers.get("Content-Length") ?? 0);
  if (len > LIMITS.maxBodyBytes) throw new HttpError(413, "That's too big to upload.");
  const raw = await request.text();
  if (raw.length > LIMITS.maxBodyBytes) throw new HttpError(413, "That's too big to upload.");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Bad request.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "Bad request.");
  return data as Record<string, unknown>;
}

// ---------- responses ----------

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function text(s: string, status: number): Response {
  return new Response(s, { status, headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
}

function asset(request: Request, content: string, type: string, extra: Record<string, string>, immutable = false): Response {
  const etag = `"${ASSET_HASH}"`;
  const headers = {
    ...SECURITY_HEADERS,
    ...extra,
    "Content-Type": type,
    ETag: etag,
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  };
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : content, { headers });
}
