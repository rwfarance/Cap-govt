// cards.capgov.workers.dev: the CAP member card designer.
//
// Serves the single-page app (inlined at build time by scripts/build-web.mjs) and a JSON API:
//   POST /api/login          {code, pin?}            -> member or master token
//   POST /api/cards          card fields + photo     -> anyone can create a card with an unused number
//   GET  /api/me                                     -> the signed-in card (member) or {role: master}
//   GET  /api/me/photo                               -> the signed-in card's photo
//   GET  /api/admin/cards                            -> every card (master)
//   POST /api/admin/photo    {code}                  -> one card's photo (master)
//   POST /api/admin/save     {original_code?, ...}   -> create or change a card (master)
//   POST /api/admin/delete   {code}                  -> delete a card (master)
//   POST /api/admin/pin      {current, next}         -> change the master PIN (master)
// Member numbers never travel in URLs. Photos are base64 JPEG strings, passed through untouched,
// so the Worker stays well inside the Free plan's 10 ms of CPU per request.

import { checkPin, hashPin, PIN_MAX_LENGTH, PIN_MIN_LENGTH, safeEqual, signToken, verifyToken, type Session } from "./auth";
import { isJpeg, PHOTO_MAX_BYTES, validateFields, type CardFields, type CardRecord } from "./shared/card";
import { utcToday } from "./shared/dates";
import { APP_CSS, APP_JS, ASSET_HASH, FAVICON_SVG, INDEX_HTML } from "./generated/assets";

export interface Env {
  DB: D1Database;
  /** The master member number (secret). */
  ADMIN_CODE: string;
  /** Random key that signs sign-in tokens (secret). */
  SESSION_KEY: string;
}

export const LIMITS = {
  failWindowMs: 15 * 60 * 1000,
  maxFails: 10,
  madeWindowMs: 24 * 3600 * 1000,
  maxMade: 20,
  maxBodyBytes: 2_000_000,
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

  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const key = `${method} ${path}`;
  switch (key) {
    case "POST /api/login":
      return login(env, ip, await body(request));
    case "POST /api/cards":
      return createCard(env, ip, await body(request));
    case "GET /api/me":
      return me(env, await session(request, env));
    case "GET /api/me/photo":
      return myPhoto(env, await session(request, env));
    case "GET /api/admin/cards":
      await master(request, env);
      return listCards(env);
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
      return changePin(env, ip, await body(request));
    default:
      throw new HttpError(404, "Not found.");
  }
}

// ---------- sign-in ----------

async function login(env: Env, ip: string, input: Record<string, unknown>): Promise<Response> {
  await checkFails(env, ip);
  const code = digitsOnly(input.code);
  if (code.length !== 13) throw new HttpError(400, "Enter the 13-digit member number.");

  if (safeEqual(code, env.ADMIN_CODE)) {
    const pin = typeof input.pin === "string" ? input.pin : "";
    if (!pin) return json({ needPin: true });
    const stored = await getMeta(env, "pin");
    if (!stored) throw new HttpError(503, "The master PIN hasn't been set up.");
    if (!(await checkPin(pin, stored))) {
      await recordFail(env, ip);
      throw new HttpError(401, "That PIN isn't right.");
    }
    const pinVer = await getPinVer(env);
    return json({ role: "master", token: await signToken({ role: "master", pinVer }, env.SESSION_KEY) });
  }

  const card = await getCard(env, code);
  if (!card) {
    await recordFail(env, ip);
    throw new HttpError(404, "No card has that number. Check the 13 digits.");
  }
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

async function createCard(env: Env, ip: string, input: Record<string, unknown>): Promise<Response> {
  await checkFails(env, ip);
  const since = Date.now() - LIMITS.madeWindowMs;
  const made = await env.DB.prepare("SELECT COUNT(*) AS n FROM made WHERE ip = ? AND at > ?").bind(ip, since).first<{ n: number }>();
  if ((made?.n ?? 0) >= LIMITS.maxMade) throw new HttpError(429, "You've made a lot of cards today. Please try again tomorrow.");

  const fields = checkFields(input);
  const photo = checkPhoto(input.photo);
  if (safeEqual(fields.code, env.ADMIN_CODE)) {
    await recordFail(env, ip);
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
    await recordFail(env, ip);
    throw takenError();
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO made (ip, at) VALUES (?, ?)").bind(ip, now),
    env.DB.prepare("DELETE FROM made WHERE at < ?").bind(now - LIMITS.madeWindowMs),
  ]);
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

async function listCards(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT code, full_name, rank, dob, registered, renewed, photo IS NOT NULL AS has_photo, created, updated
     FROM cards ORDER BY full_name COLLATE NOCASE, code LIMIT 5000`,
  ).run<CardRow>();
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
  const res = await env.DB.prepare(`UPDATE cards SET ${sets.join(", ")} WHERE code = ?`)
    .bind(...args, original)
    .run();
  if (!res.meta.changes) throw new HttpError(404, "That card no longer exists.");
  return json({ card: await getCard(env, fields.code) });
}

async function adminDelete(env: Env, input: Record<string, unknown>): Promise<Response> {
  const code = digitsOnly(input.code);
  const res = await env.DB.prepare("DELETE FROM cards WHERE code = ?").bind(code).run();
  if (!res.meta.changes) throw new HttpError(404, "That card no longer exists.");
  return json({ deleted: code });
}

async function changePin(env: Env, ip: string, input: Record<string, unknown>): Promise<Response> {
  await checkFails(env, ip);
  const current = typeof input.current === "string" ? input.current : "";
  const next = typeof input.next === "string" ? input.next : "";
  const stored = await getMeta(env, "pin");
  if (!stored || !(await checkPin(current, stored))) {
    await recordFail(env, ip);
    throw new HttpError(401, "Your current PIN isn't right.", { fields: { current: "That PIN isn't right." } });
  }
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
  const row = await env.DB.prepare(
    `SELECT code, full_name, rank, dob, registered, renewed, photo IS NOT NULL AS has_photo, created, updated
     FROM cards WHERE code = ?`,
  )
    .bind(code)
    .first<CardRow>();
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

async function checkFails(env: Env, ip: string): Promise<void> {
  const since = Date.now() - LIMITS.failWindowMs;
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM fails WHERE ip = ? AND at > ?").bind(ip, since).first<{ n: number }>();
  if ((row?.n ?? 0) >= LIMITS.maxFails) throw new HttpError(429, "Too many wrong tries. Please wait 15 minutes and try again.");
}

async function recordFail(env: Env, ip: string): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO fails (ip, at) VALUES (?, ?)").bind(ip, now),
    env.DB.prepare("DELETE FROM fails WHERE at < ?").bind(now - 24 * 3600 * 1000),
  ]);
}

// ---------- input helpers ----------

function checkFields(input: Record<string, unknown>): CardFields {
  const res = validateFields(input, utcToday());
  if (!res.ok) throw new HttpError(400, "Please fix the highlighted fields.", { fields: res.errors });
  return res.fields;
}

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** A base64 JPEG no bigger than PHOTO_MAX_BYTES, checked without decoding all of it. */
function checkPhoto(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const bad = new HttpError(400, "The photo must be a JPEG under 1 MB.", { fields: { photo: "Choose another photo." } });
  if (typeof v !== "string" || v.length % 4 !== 0 || v.length > Math.ceil(PHOTO_MAX_BYTES / 3) * 4 || !B64_RE.test(v)) throw bad;
  const head = Uint8Array.from(atob(v.slice(0, 8)), (c) => c.charCodeAt(0));
  if (!isJpeg(head)) throw bad;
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
