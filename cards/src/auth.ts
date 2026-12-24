// Sign-in tokens and the master PIN hash. Everything uses Web Crypto, so it runs the same in
// the Worker, in Node (scripts/pin-hash.mjs) and in tests.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/** Compares two strings in time that depends only on their lengths. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** Who a token signs in: the holder of one card (with the PIN `tag` names), or the master, or a sign-in carried over from Home to this site (`cap`) or to the Bureau of Information (`bureau`). */
export type Session = { role: "member"; id: string; tag: string } | { role: "master"; pinVer: number } | { role: "cap"; ref: string } | { role: "bureau"; ref: string };

interface TokenBody {
  r: "m" | "a" | "h" | "b";
  h?: string;
  i?: string;
  t?: string;
  v?: number;
  exp: number; // unix seconds
}

export const MEMBER_TTL_S = 12 * 3600;
export const MASTER_TTL_S = 8 * 3600;

export async function signToken(session: Session, secret: string, nowMs = Date.now()): Promise<string> {
  const ttl = session.role === "master" ? MASTER_TTL_S : MEMBER_TTL_S;
  const body: TokenBody =
    session.role === "master"
      ? { r: "a", v: session.pinVer, exp: Math.floor(nowMs / 1000) + ttl }
      : session.role === "cap" || session.role === "bureau"
        ? { r: session.role === "cap" ? "h" : "b", h: session.ref, exp: Math.floor(nowMs / 1000) + ttl }
        : { r: "m", i: session.id, t: session.tag, exp: Math.floor(nowMs / 1000) + ttl };
  const payload = b64url(enc.encode(JSON.stringify(body)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`v1.${payload}`)));
  return `v1.${payload}.${b64url(sig)}`;
}

/** Checks the signature and expiry; the caller still checks the PIN version, or that the card and its PIN are unchanged. */
export async function verifyToken(token: string, secret: string, nowMs = Date.now()): Promise<Session | null> {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = fromB64url(parts[2]!);
  } catch {
    return null;
  }
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), sig, enc.encode(`v1.${parts[1]}`));
  if (!ok) return null;
  let body: TokenBody;
  try {
    body = JSON.parse(dec.decode(fromB64url(parts[1]!))) as TokenBody;
  } catch {
    return null;
  }
  if (typeof body.exp !== "number" || body.exp * 1000 <= nowMs) return null;
  if (body.r === "a" && typeof body.v === "number") return { role: "master", pinVer: body.v };
  if (body.r === "h" && typeof body.h === "string" && body.h) return { role: "cap", ref: body.h };
  if (body.r === "b" && typeof body.h === "string" && body.h) return { role: "bureau", ref: body.h };
  if (body.r === "m" && typeof body.i === "string" && body.i && typeof body.t === "string" && body.t) return { role: "member", id: body.i, tag: body.t };
  return null;
}

/**
 * PBKDF2 iterations for the master PIN. Kept low enough for the Workers Free plan's 10 ms CPU
 * limit; the PIN itself must be long (at least 12 characters) and guesses are rate-limited.
 */
export const PIN_ITERATIONS = 5000;
export const PIN_MIN_LENGTH = 12;
export const PIN_MAX_LENGTH = 128;
/** Members' own PINs. Shorter than the master's: wrong tries are also limited per card. */
export const MEMBER_PIN_MIN_LENGTH = 8;

async function pbkdf2(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** 'pbkdf2-sha256$<iterations>$<salt>$<hash>' with a random 16-byte salt. */
export async function hashPin(pin: string, iterations = PIN_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(pin, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${b64url(salt)}$${b64url(hash)}`;
}

export async function checkPin(pin: string, stored: string): Promise<boolean> {
  const [alg, iter, salt, hash] = stored.split("$");
  if (alg !== "pbkdf2-sha256" || !iter || !salt || !hash) return false;
  const iterations = Number(iter);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1_000_000) return false;
  const got = await pbkdf2(pin.slice(0, PIN_MAX_LENGTH), fromB64url(salt), iterations);
  return safeEqual(b64url(got), hash);
}
