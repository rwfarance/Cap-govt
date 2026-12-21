// cards.capgov.workers.dev: the CAP member card designer.
//
// Serves the single-page app (inlined at build time by scripts/build-web.mjs) and a JSON API:
//   POST /api/login          {code, pin?}            -> member or master token
//   POST /api/cards          card fields + photo     -> anyone can create a card with an unused number
//   GET  /api/me                                     -> the signed-in card (member) or {role: master}
//   GET  /api/me/photo                               -> the signed-in card's photo
//   POST /api/admin/cards    {q?, rank?}             -> search every card (master)
//   POST /api/admin/photo    {code}                  -> one card's photo (master)
//   POST /api/admin/save     {original_code?, ...}   -> create or change a card (master)
//   POST /api/admin/delete   {code}                  -> delete a card (master)
//   POST /api/admin/pin      {current, next}         -> change the master PIN (master)
// Member numbers never travel in URLs. Photos are base64 JPEG strings, checked from their first
// few KB and then passed through untouched, so the Worker stays inside the Free plan's 10 ms of CPU.

import { checkPin, hashPin, PIN_MAX_LENGTH, PIN_MIN_LENGTH, safeEqual, signToken, verifyToken, type Session } from "./auth";
import { PHOTO_MAX_BYTES, photoHeadProblem, validateFields, type CardFields, type CardRecord } from "./shared/card";
import { utcToday } from "./shared/dates";
import { RANK_KEYS } from "./shared/ranks";
import { APP_CSS, APP_JS, ASSET_HASH, FAVICON_SVG, INDEX_HTML } from "./generated/assets";

export interface Env {
  DB: D1Database;
  /** The master member number (secret). */
  ADMIN_CODE: string;
  /** Random key that signs sign-in tokens (secret). */
  SESSION_KEY: string;
}

export const LIMITS = {
  /** Wrong member numbers / PINs per address per window. */
  failWindowMs: 15 * 60 * 1000,
  maxFails: 10,
  /** Cards one address may create per day, and all public visitors together. */
  madeWindowMs: 24 * 3600 * 1000,
  maxMade: 20,
  maxMadeGlobal: 300,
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
    try {
      return await route(request, env);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message, ...err.extra }, err.status);
      console.error("Unhandled error", err instanceof Error ? err.stack : err);
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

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
    case "GET /api/me":
      return me(env, await session(request, env));
    case "GET /api/me/photo":
      return myPhoto(env, await session(request, env));
    case "POST /api/admin/cards":
      await master(request, env);
      return listCards(env, await body(request));
    case "POST /api/admin/photo":
      await master(request, env);
      return adminPhoto(env, await body(request));
    case "POST /api/admin/save":
      await master(request, env);
      return adminSave(env, await body(request));
    case "POST /api/admin/delete":
      await master(request, env);
      return adminDelete(env, await body(request));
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

/** One recorded try: `count` (this address) and `total` (everyone) include it; `release()` removes it. */
interface Attempt {
  count: number;
  total: number;
  release(): Promise<void>;
}

/**
 * Records a try before anything is checked, and counts the tries in the window, in one D1
 * transaction. Parallel requests therefore can't all slip under the limit, and if the try can't
 * be recorded (database full, daily write quota used up) nothing is checked: fail closed.
 */
async function recordTry(env: Env, table: "fails" | "made", key: string, windowMs: number): Promise<Attempt> {
  const now = Date.now();
  let rows: D1Result[];
  try {
    rows = await env.DB.batch([
      env.DB.prepare(`INSERT INTO ${table} (ip, at) VALUES (?, ?) RETURNING rowid AS id`).bind(key, now),
      env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ip = ? AND at > ?`).bind(key, now - windowMs),
      env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE at > ?`).bind(now - windowMs),
      env.DB.prepare(`DELETE FROM ${table} WHERE at < ?`).bind(now - Math.max(windowMs, 24 * 3600 * 1000)),
    ]);
  } catch (err) {
    console.error(`Couldn't record a try in ${table}`, err instanceof Error ? err.message : err);
    throw new HttpError(503, "The card office is busy. Please try again later.");
  }
  const id = (rows[0]!.results[0] as { id: number }).id;
  const count = (rows[1]!.results[0] as { n: number }).n;
  const total = (rows[2]!.results[0] as { n: number }).n;
  return {
    count,
    total,
    async release() {
      await env.DB.prepare(`DELETE FROM ${table} WHERE rowid = ?`).bind(id).run();
    },
  };
}

async function guardedTry(env: Env, key: string): Promise<Attempt> {
  const attempt = await recordTry(env, "fails", key, LIMITS.failWindowMs);
  if (attempt.count > LIMITS.maxFails) throw new HttpError(429, "Too many wrong tries. Please wait 15 minutes and try again.");
  return attempt;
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
    return json({ role: "master", token: await signToken({ role: "master", pinVer }, env.SESSION_KEY) });
  }

  const card = await getCard(env, code);
  if (!card) throw new HttpError(404, "No card has that number. Check the 13 digits.");
  await attempt.release();
  return json({ role: "member", token: await signToken({ role: "member", code }, env.SESSION_KEY), card });
}

async function session(request: Request, env: Env): Promise<Session> {
  const auth = request.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const s = token ? await verifyToken(token, env.SESSION_KEY) : null;
  if (!s) throw new HttpError(401, "Please enter your member number again.");
  if (s.role === "master" && s.pinVer !== (await getPinVer(env))) {
    throw new HttpError(401, "The master PIN was changed. Please sign in again.");
  }
  return s;
}

async function master(request: Request, env: Env): Promise<void> {
  const s = await session(request, env);
  if (s.role !== "master") throw new HttpError(403, "Only the master login can do that.");
}

async function me(env: Env, s: Session): Promise<Response> {
  if (s.role === "master") return json({ role: "master" });
  const card = await getCard(env, s.code);
  if (!card) throw new HttpError(401, "This card no longer exists. Please enter your member number again.");
  return json({ role: "member", card });
}

async function myPhoto(env: Env, s: Session): Promise<Response> {
  if (s.role !== "member") throw new HttpError(400, "Use the card list to see photos.");
  return json({ photo: await getPhoto(env, s.code) });
}

// ---------- public create ----------

async function createCard(env: Env, key: string, input: Record<string, unknown>): Promise<Response> {
  const fields = checkFields(input);
  const photo = checkPhoto(input.photo);

  // A "taken" answer tells whether a number exists, so every try counts until it succeeds.
  const fail = await guardedTry(env, key);
  const made = await recordTry(env, "made", key, LIMITS.madeWindowMs);
  if (made.count > LIMITS.maxMade || made.total > LIMITS.maxMadeGlobal) {
    await Promise.all([made.release(), fail.release()]);
    throw new HttpError(
      429,
      made.count > LIMITS.maxMade
        ? "You've made a lot of cards today. Please try again tomorrow."
        : "The card office has made all the cards it can today. Please try again tomorrow.",
    );
  }

  if (safeEqual(fields.code, env.ADMIN_CODE)) {
    await made.release();
    throw takenError();
  }
  const now = Date.now();
  const res = await env.DB.prepare(
    `INSERT INTO cards (code, full_name, rank, dob, registered, renewed, photo, created, updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO NOTHING`,
  )
    .bind(fields.code, fields.full_name, fields.rank, fields.dob, fields.registered, fields.renewed, photo ?? null, now, now)
    .run();
  if (!res.meta.changes) {
    await made.release();
    throw takenError();
  }
  await fail.release();
  const card = (await getCard(env, fields.code))!;
  const token = await signToken({ role: "member", code: fields.code }, env.SESSION_KEY);
  return json({ role: "member", token, card }, 201);
}

function takenError(): HttpError {
  return new HttpError(409, "That member number is already taken. Press Generate for a new one.", {
    fields: { code: "That number is already taken." },
  });
}

// ---------- master ----------

const CARD_COLUMNS = "code, full_name, rank, dob, registered, renewed, photo IS NOT NULL AS has_photo, created, updated";

/** Search by name (spaces and hyphens ignored) or number, optionally one rank; plus counts per rank. */
async function listCards(env: Env, input: Record<string, unknown>): Promise<Response> {
  const q = typeof input.q === "string" ? input.q.toLowerCase().replace(/[\s-]/g, "").slice(0, 60) : "";
  const rank = typeof input.rank === "string" && RANK_KEYS.includes(input.rank) ? input.rank : "";
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const where = `(?1 = '' OR rank = ?1) AND (?2 = '' OR replace(replace(lower(full_name), ' ', ''), '-', '') LIKE ?3 ESCAPE '\\' OR code LIKE ?3 ESCAPE '\\')`;
  const [list, total, ranks] = await env.DB.batch([
    env.DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE ${where} ORDER BY full_name COLLATE NOCASE, code LIMIT ?4`).bind(rank, q, like, LIMITS.listLimit),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM cards WHERE ${where}`).bind(rank, q, like),
    env.DB.prepare("SELECT rank, COUNT(*) AS n FROM cards GROUP BY rank"),
  ]);
  const cards = (list!.results as unknown as CardRow[]).map(toRecord);
  const matched = (total!.results[0] as { n: number }).n;
  const rankCounts: Record<string, number> = {};
  for (const r of ranks!.results as Array<{ rank: string; n: number }>) rankCounts[r.rank] = r.n;
  return json({ cards, matched, truncated: matched > cards.length, rank_counts: rankCounts });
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
    const res = await env.DB.prepare(
      `INSERT INTO cards (code, full_name, rank, dob, registered, renewed, photo, created, updated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO NOTHING`,
    )
      .bind(fields.code, fields.full_name, fields.rank, fields.dob, fields.registered, fields.renewed, photo ?? null, now, now)
      .run();
    if (!res.meta.changes) throw takenError();
    return json({ card: await getCard(env, fields.code) }, 201);
  }

  if (!(await getCard(env, original))) throw new HttpError(404, "That card no longer exists.");
  if (fields.code !== original && (await getCard(env, fields.code))) throw takenError();
  const sets = ["code = ?", "full_name = ?", "rank = ?", "dob = ?", "registered = ?", "renewed = ?", "updated = ?"];
  const args: unknown[] = [fields.code, fields.full_name, fields.rank, fields.dob, fields.registered, fields.renewed, now];
  if (photo !== undefined) {
    sets.push("photo = ?");
    args.push(photo);
  }
  let changes = 0;
  try {
    const res = await env.DB.prepare(`UPDATE cards SET ${sets.join(", ")} WHERE code = ?`)
      .bind(...args, original)
      .run();
    changes = res.meta.changes;
  } catch (err) {
    // Another save took the new number between the check above and this update.
    if (err instanceof Error && /UNIQUE|PRIMARY KEY/i.test(err.message)) throw takenError();
    throw err;
  }
  if (!changes) throw new HttpError(404, "That card no longer exists.");
  return json({ card: await getCard(env, fields.code) });
}

async function adminDelete(env: Env, input: Record<string, unknown>): Promise<Response> {
  const code = digitsOnly(input.code);
  const res = await env.DB.prepare("DELETE FROM cards WHERE code = ?").bind(code).run();
  if (!res.meta.changes) throw new HttpError(404, "That card no longer exists.");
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
  await env.DB.batch([
    env.DB.prepare("INSERT INTO meta (k, v) VALUES ('pin', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(await hashPin(next)),
    env.DB.prepare("INSERT INTO meta (k, v) VALUES ('pin_ver', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(String(pinVer)),
  ]);
  return json({ token: await signToken({ role: "master", pinVer }, env.SESSION_KEY) });
}

// ---------- data helpers ----------

interface CardRow {
  code: string;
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
  const row = await env.DB.prepare("SELECT photo FROM cards WHERE code = ?").bind(code).first<{ photo: string | null }>();
  if (!row) throw new HttpError(404, "That card no longer exists.");
  return row.photo;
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

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** 16 KB of decoded header is plenty to reach a JPEG's frame header. */
const HEAD_B64_CHARS = (16 * 1024 * 4) / 3;

/**
 * A base64 JPEG of the kind the page makes: no bigger than PHOTO_MAX_BYTES, 624 x 800, printable.
 * Only the first 16 KB are decoded, so this costs next to no CPU.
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
