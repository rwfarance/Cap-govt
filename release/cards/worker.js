var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/worker.ts
import { WorkerEntrypoint } from "cloudflare:workers";

// src/auth.ts
var enc = new TextEncoder();
var dec = new TextDecoder();
function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
__name(b64url, "b64url");
function fromB64url(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
__name(fromB64url, "fromB64url");
function safeEqual(a, b) {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
__name(safeEqual, "safeEqual");
async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
__name(hmacKey, "hmacKey");
var MEMBER_TTL_S = 12 * 3600;
var MASTER_TTL_S = 8 * 3600;
async function signToken(session2, secret, nowMs = Date.now()) {
  const ttl = session2.role === "master" ? MASTER_TTL_S : MEMBER_TTL_S;
  const body2 = session2.role === "master" ? { r: "a", v: session2.pinVer, exp: Math.floor(nowMs / 1e3) + ttl } : session2.role === "cap" || session2.role === "bureau" ? { r: session2.role === "cap" ? "h" : "b", h: session2.ref, exp: Math.floor(nowMs / 1e3) + ttl } : { r: "m", i: session2.id, t: session2.tag, exp: Math.floor(nowMs / 1e3) + ttl };
  const payload = b64url(enc.encode(JSON.stringify(body2)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`v1.${payload}`)));
  return `v1.${payload}.${b64url(sig)}`;
}
__name(signToken, "signToken");
async function verifyToken(token, secret, nowMs = Date.now()) {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  let sig;
  try {
    sig = fromB64url(parts[2]);
  } catch {
    return null;
  }
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), sig, enc.encode(`v1.${parts[1]}`));
  if (!ok) return null;
  let body2;
  try {
    body2 = JSON.parse(dec.decode(fromB64url(parts[1])));
  } catch {
    return null;
  }
  if (typeof body2.exp !== "number" || body2.exp * 1e3 <= nowMs) return null;
  if (body2.r === "a" && typeof body2.v === "number") return { role: "master", pinVer: body2.v };
  if (body2.r === "h" && typeof body2.h === "string" && body2.h) return { role: "cap", ref: body2.h };
  if (body2.r === "b" && typeof body2.h === "string" && body2.h) return { role: "bureau", ref: body2.h };
  if (body2.r === "m" && typeof body2.i === "string" && body2.i && typeof body2.t === "string" && body2.t) return { role: "member", id: body2.i, tag: body2.t };
  return null;
}
__name(verifyToken, "verifyToken");
var PIN_ITERATIONS = 5e3;
var PIN_MIN_LENGTH = 12;
var PIN_MAX_LENGTH = 128;
var MEMBER_PIN_MIN_LENGTH = 8;
async function pbkdf2(pin, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}
__name(pbkdf2, "pbkdf2");
async function hashPin(pin, iterations = PIN_ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(pin, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${b64url(salt)}$${b64url(hash)}`;
}
__name(hashPin, "hashPin");
async function checkPin(pin, stored) {
  const [alg, iter, salt, hash] = stored.split("$");
  if (alg !== "pbkdf2-sha256" || !iter || !salt || !hash) return false;
  const iterations = Number(iter);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1e6) return false;
  const got = await pbkdf2(pin.slice(0, PIN_MAX_LENGTH), fromB64url(salt), iterations);
  return safeEqual(b64url(got), hash);
}
__name(checkPin, "checkPin");

// src/shared/dates.ts
function daysInMonth(y, m) {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}
__name(daysInMonth, "daysInMonth");
function isLeap(y) {
  return y % 4 === 0 && y % 100 !== 0 || y % 400 === 0;
}
__name(isLeap, "isLeap");
function parseYmd(s) {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return { y, m: mo, d };
}
__name(parseYmd, "parseYmd");
function compareYmd(a, b) {
  return a.y - b.y || a.m - b.m || a.d - b.d;
}
__name(compareYmd, "compareYmd");
function utcToday(now = /* @__PURE__ */ new Date()) {
  return { y: now.getUTCFullYear(), m: now.getUTCMonth() + 1, d: now.getUTCDate() };
}
__name(utcToday, "utcToday");

// src/shared/jpeg.ts
var SOS = 218;
var EOI = 217;
function isFrameMarker(m) {
  return m >= 192 && m <= 207 && m !== 196 && m !== 200 && m !== 204;
}
__name(isFrameMarker, "isFrameMarker");
function isExif(b, i, end) {
  return i + 10 <= end && b[i + 4] === 69 && b[i + 5] === 120 && b[i + 6] === 105 && b[i + 7] === 102 && b[i + 8] === 0;
}
__name(isExif, "isExif");
function tiffOrientation(b, start, end) {
  if (end - start < 8) return -1;
  const le = b[start] === 73 && b[start + 1] === 73;
  const be = b[start] === 77 && b[start + 1] === 77;
  if (!le && !be) return -1;
  const u16 = /* @__PURE__ */ __name((o) => le ? b[o] | b[o + 1] << 8 : b[o] << 8 | b[o + 1], "u16");
  const u32 = /* @__PURE__ */ __name((o) => le ? (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0 : (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0, "u32");
  if (u16(start + 2) !== 42) return -1;
  const ifd = start + u32(start + 4);
  if (ifd < start + 8 || ifd + 2 > end) return -1;
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) return -1;
    if (u16(e) === 274) return u16(e + 2) === 3 ? u16(e + 8) : -1;
  }
  return 0;
}
__name(tiffOrientation, "tiffOrientation");
function readJpegFrame(bytes) {
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) return null;
  let i = 2;
  let frame = null;
  let orientation = null;
  let dqt = false;
  let dht = false;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 255) return null;
    const marker = bytes[i + 1];
    if (marker === 255) {
      i++;
      continue;
    }
    if (marker === 1 || marker >= 208 && marker <= 215) {
      i += 2;
      continue;
    }
    if (marker === EOI) return null;
    if (marker === SOS) {
      if (!frame) return null;
      return { ...frame, orientation: orientation ?? 0, tables: dqt && dht };
    }
    const len = bytes[i + 2] << 8 | bytes[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > bytes.length) return null;
    if (marker === 219) dqt = true;
    else if (marker === 196) dht = true;
    else if (marker === 225 && orientation === null && isExif(bytes, i, end)) orientation = tiffOrientation(bytes, i + 10, end);
    else if (isFrameMarker(marker)) {
      if (frame || len < 8) return null;
      frame = {
        marker,
        precision: bytes[i + 4],
        height: bytes[i + 5] << 8 | bytes[i + 6],
        width: bytes[i + 7] << 8 | bytes[i + 8],
        components: bytes[i + 9]
      };
    }
    i = end;
  }
  return null;
}
__name(readJpegFrame, "readJpegFrame");
function isPrintableFrame(f) {
  return !!f && (f.marker === 192 || f.marker === 193 || f.marker === 194) && f.precision === 8 && (f.components === 1 || f.components === 3) && f.width > 0 && f.height > 0 && f.tables && (f.orientation === 0 || f.orientation === 1);
}
__name(isPrintableFrame, "isPrintableFrame");

// src/shared/metrics.ts
var CP1252_HIGH = /* @__PURE__ */ new Map([
  [8364, 128],
  [8218, 130],
  [402, 131],
  [8222, 132],
  [8230, 133],
  [8224, 134],
  [8225, 135],
  [710, 136],
  [8240, 137],
  [352, 138],
  [8249, 139],
  [338, 140],
  [381, 142],
  [8216, 145],
  [8217, 146],
  [8220, 147],
  [8221, 148],
  [8226, 149],
  [8211, 150],
  [8212, 151],
  [732, 152],
  [8482, 153],
  [353, 154],
  [8250, 155],
  [339, 156],
  [382, 158],
  [376, 159]
]);
function winAnsiByte(ch) {
  const cp = ch.codePointAt(0);
  if (cp === void 0 || ch.length !== (cp > 65535 ? 2 : 1)) return null;
  if (cp >= 32 && cp <= 126) return cp;
  if (cp >= 160 && cp <= 255) return cp;
  return CP1252_HIGH.get(cp) ?? null;
}
__name(winAnsiByte, "winAnsiByte");
function isWinAnsi(text2) {
  for (const ch of text2) if (winAnsiByte(ch) === null) return false;
  return true;
}
__name(isWinAnsi, "isWinAnsi");

// src/shared/ranks.ts
var RANKS = [
  { key: "founder", tier: "I", title: "Founder", summary: "Establishes the registry and sets its founding charter.", dot: "#fbbf24" },
  { key: "governor", tier: "II", title: "Governor", summary: "Directs the registry's affairs and its executive offices.", dot: "#059669" },
  { key: "chancellor", tier: "III", title: "Chancellor", summary: "Oversees the chartered schools and academies.", dot: "#0284c7" },
  { key: "magistrate", tier: "IV", title: "Magistrate", summary: "Settles disputes and interprets the charter.", dot: "#6366f1" },
  { key: "bureau-director", tier: "V", title: "Bureau Director", summary: "Heads a bureaucracy and the clerks within it.", dot: "#0d9488" },
  { key: "treasurer", tier: "VI", title: "Treasurer", summary: "Guards the cash reserve and levies assessments.", dot: "#ca8a04" },
  { key: "registrar", tier: "VII", title: "Registrar", summary: "Keeps the ledger of records and memberships.", dot: "#f43f5e" },
  { key: "archivist", tier: "VIII", title: "Archivist", summary: "Curates the vault's documents and sealed records.", dot: "#78716c" },
  { key: "schoolmaster", tier: "IX", title: "Schoolmaster", summary: "Runs a chartered school on the registry's behalf.", dot: "#0891b2" },
  { key: "chartered-member", tier: "X", title: "Chartered Member", summary: "Represents a recognized organization or guild.", dot: "#8b5cf6" },
  { key: "citizen", tier: "XI", title: "Citizen", summary: "A full member of the registry in good standing.", dot: "#94a3b8" },
  { key: "resident", tier: "XII", title: "Resident", summary: "Newly enrolled; standing pending charter review.", dot: "#d4d4d8" }
];
var RANK_KEYS = RANKS.map((r) => r.key);

// src/shared/card.ts
var CARD_STATUSES = ["pending", "approved", "rejected"];
var CODE_RE = /^\d{13}$/;
var NAME_MAX = 60;
var PHOTO_MAX_BYTES = 25e4;
var PHOTO_ASPECT = 46.0512 / 59.04;
var PHOTO_PX = { w: 624, h: 800 };
function isEmail(v) {
  return v.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(v);
}
__name(isEmail, "isEmail");
function cleanName(name) {
  return name.normalize("NFC").replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
}
__name(cleanName, "cleanName");
function searchKey(s) {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[\s\u00ad\u2010-\u2015-]/g, "");
}
__name(searchKey, "searchKey");
function nameKey(name) {
  return searchKey(name) || "-";
}
__name(nameKey, "nameKey");
function validateFields(input, today) {
  const errors = {};
  const code = typeof input.code === "string" ? input.code.trim() : "";
  if (!CODE_RE.test(code)) errors.code = "Enter exactly 13 digits.";
  const full_name = typeof input.full_name === "string" ? cleanName(input.full_name) : "";
  if (!full_name) errors.full_name = "Enter the name to print on the card.";
  else if (full_name.length > NAME_MAX) errors.full_name = `Keep the name to ${NAME_MAX} characters.`;
  else if (!isWinAnsi(full_name)) errors.full_name = "Use Latin letters (accents are fine); emoji and other scripts can't be printed.";
  const rank = typeof input.rank === "string" ? input.rank : "";
  if (!RANK_KEYS.includes(rank)) errors.rank = "Choose a rank.";
  const dob = parseYmd(input.dob);
  if (!dob) errors.dob = "Enter a date of birth.";
  else if (dob.y < 1900) errors.dob = "Enter a date after 1900.";
  else if (compareYmd(dob, addDay(today)) > 0) errors.dob = "The date of birth can't be in the future.";
  const registered = parseYmd(input.registered);
  if (!registered) errors.registered = "Enter the registration date.";
  else if (registered.y < 1900 || registered.y > 2100) errors.registered = "Enter a date between 1900 and 2100.";
  else if (dob && compareYmd(registered, dob) < 0) errors.registered = "Registration can't be before the date of birth.";
  let renewed = null;
  if (input.renewed !== void 0 && input.renewed !== null && input.renewed !== "") {
    renewed = parseYmd(input.renewed);
    if (!renewed) errors.renewed = "Enter a valid renewal date or leave it empty.";
    else if (renewed.y > 2100) errors.renewed = "Enter a date before 2100.";
    else if (registered && compareYmd(renewed, registered) < 0) errors.renewed = "Renewal can't be before registration.";
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    fields: {
      code,
      full_name,
      rank,
      dob: input.dob,
      registered: input.registered,
      renewed: renewed ? input.renewed : null
    }
  };
}
__name(validateFields, "validateFields");
function addDay(v) {
  const t = new Date(Date.UTC(v.y, v.m - 1, v.d + 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
__name(addDay, "addDay");
function photoHeadProblem(head) {
  const frame = readJpegFrame(head);
  if (frame && frame.orientation > 1) return "The photo carries a rotation the printer would ignore. Choose the picture again on this page.";
  if (!isPrintableFrame(frame)) return "The photo must be a JPEG made by this page.";
  if (frame.width !== PHOTO_PX.w || frame.height !== PHOTO_PX.h) return `The photo must be ${PHOTO_PX.w} x ${PHOTO_PX.h} pixels.`;
  return null;
}
__name(photoHeadProblem, "photoHeadProblem");

// src/generated/assets.ts
var ASSET_HASH = "402e87fc29f3";
var INDEX_HTML = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>CAP Cards</title>\n<meta name="description" content="Design, open and print CAP member cards.">\n<meta name="robots" content="noindex, nofollow">\n<meta name="theme-color" content="#102a5c">\n<link rel="icon" href="favicon.svg" type="image/svg+xml">\n<link rel="preconnect" href="https://fonts.googleapis.com">\n<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Arimo:wght@400;700&amp;family=Cousine:wght@700&amp;family=Tinos:wght@700&amp;display=swap">\n<link rel="stylesheet" href="app.402e87fc29f3.css">\n<script type="module" src="app.402e87fc29f3.js"><\/script>\n</head>\n<body>\n<a class="skip" href="#app">Skip to content</a>\n<header class="top">\n  <div class="wrap top-row">\n    <a class="brand" href="./">\n      <svg class="seal" aria-hidden="true" viewBox="0 0 64 64" width="40" height="40"><circle cx="32" cy="32" r="31" fill="#0b1f47"/><circle cx="32" cy="32" r="27" fill="none" stroke="#d6aa3a" stroke-width="2.4"/><circle cx="32" cy="32" r="21.5" fill="none" stroke="#d6aa3a" stroke-width="1" stroke-dasharray="1.6 2.4"/><polygon fill="#d6aa3a" points="32.00,19.00 35.00,27.87 44.36,27.98 36.85,33.58 39.64,42.52 32.00,37.10 24.36,42.52 27.15,33.58 19.64,27.98 29.00,27.87"/></svg>\n      <span class="brand-text"><span class="brand-name">Cap Government</span> <span class="brand-sub">CAP Cards</span></span>\n    </a>\n    <nav class="top-nav" aria-label="Other sites">\n      <a class="top-link" href="https://home.capgov.workers.dev/">Home</a>\n      <a class="top-link" href="https://cap-records.capgov.workers.dev/">Records Office</a>\n      <button id="signout" class="btn ghost" type="button" hidden>Sign out</button>\n    </nav>\n  </div>\n</header>\n<main id="app" class="wrap" tabindex="-1">\n  <noscript><p class="panel">This page needs JavaScript to design and print cards.</p></noscript>\n</main>\n<footer class="foot">\n  <p class="wrap">Cap Government \xB7 Member cards are 3.375 \xD7 2.125 in (CR80). Print at 100%.</p>\n</footer>\n</body>\n</html>\n';
var APP_JS = 'var Hn=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];function qt(e,t){return[31,Bn(e)?29:28,31,30,31,30,31,31,30,31,30,31][t-1]}function Bn(e){return e%4===0&&e%100!==0||e%400===0}function V(e){if(typeof e!="string")return null;let t=/^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(e);if(!t)return null;let n=Number(t[1]),r=Number(t[2]),s=Number(t[3]);return r<1||r>12||s<1||s>qt(n,r)?null:{y:n,m:r,d:s}}function Jt(e){return`${String(e.y).padStart(4,"0")}-${String(e.m).padStart(2,"0")}-${String(e.d).padStart(2,"0")}`}function Dn(e,t){let n=e.y*12+(e.m-1)+t,r=Math.floor(n/12),s=n%12+1;return{y:r,m:s,d:Math.min(e.d,qt(r,s))}}function fe(e){return`${Hn[e.m-1]} ${e.d}, ${e.y}`}function nt(e,t){return e.y-t.y||e.m-t.m||e.d-t.d}function Kt(e,t){let n=t.y-e.y;return(t.m<e.m||t.m===e.m&&t.d<e.d)&&(n-=1),n}var Un=6;function Fe(e,t){return Dn(t??e,Un)}function Je(e=new Date){return{y:e.getFullYear(),m:e.getMonth()+1,d:e.getDate()}}function jn(e){return e>=192&&e<=207&&e!==196&&e!==200&&e!==204}function Yn(e,t,n){return t+10<=n&&e[t+4]===69&&e[t+5]===120&&e[t+6]===105&&e[t+7]===102&&e[t+8]===0}function Wn(e,t,n){if(n-t<8)return-1;let r=e[t]===73&&e[t+1]===73,s=e[t]===77&&e[t+1]===77;if(!r&&!s)return-1;let a=d=>r?e[d]|e[d+1]<<8:e[d]<<8|e[d+1],c=d=>r?(e[d]|e[d+1]<<8|e[d+2]<<16|e[d+3]<<24)>>>0:(e[d]<<24|e[d+1]<<16|e[d+2]<<8|e[d+3])>>>0;if(a(t+2)!==42)return-1;let l=t+c(t+4);if(l<t+8||l+2>n)return-1;let i=a(l);for(let d=0;d<i;d++){let f=l+2+d*12;if(f+12>n)return-1;if(a(f)===274)return a(f+2)===3?a(f+8):-1}return 0}function rt(e){if(e.length<4||e[0]!==255||e[1]!==216)return null;let t=2,n=null,r=null,s=!1,a=!1;for(;t+4<=e.length;){if(e[t]!==255)return null;let c=e[t+1];if(c===255){t++;continue}if(c===1||c>=208&&c<=215){t+=2;continue}if(c===217)return null;if(c===218)return n?{...n,orientation:r??0,tables:s&&a}:null;let l=e[t+2]<<8|e[t+3],i=t+2+l;if(l<2||i>e.length)return null;if(c===219)s=!0;else if(c===196)a=!0;else if(c===225&&r===null&&Yn(e,t,i))r=Wn(e,t+10,i);else if(jn(c)){if(n||l<8)return null;n={marker:c,precision:e[t+4],height:e[t+5]<<8|e[t+6],width:e[t+7]<<8|e[t+8],components:e[t+9]}}t=i}return null}function ot(e){return!!e&&(e.marker===192||e.marker===193||e.marker===194)&&e.precision===8&&(e.components===1||e.components===3)&&e.width>0&&e.height>0&&e.tables&&(e.orientation===0||e.orientation===1)}function Xt(e){if(e.length<4||e[0]!==255||e[1]!==216)return e;let t=[[0,2]],n=!1,r=2;for(;r+4<=e.length;){if(e[r]!==255)return e;let s=e[r+1];if(s===255){r++;continue}if(s===1||s>=208&&s<=215){t.push([r,r+2]),r+=2;continue}if(s===217)return e;if(s===218){if(!n)return e;t.push([r,e.length]);let c=new Uint8Array(t.reduce((i,[d,f])=>i+f-d,0)),l=0;for(let[i,d]of t)c.set(e.subarray(i,d),l),l+=d-i;return c}let a=r+2+(e[r+2]<<8|e[r+3]);if(a<r+4||a>e.length)return e;s===225||s===237?n=!0:t.push([r,a]),r=a}return e}var Zt={H:[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,761,556,0,222,556,333,1e3,556,556,333,1e3,667,333,1e3,0,611,0,0,222,222,333,333,350,556,1e3,333,1e3,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1e3,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500],HB:[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,761,556,0,278,556,500,1e3,556,556,333,1e3,667,333,1e3,0,611,0,0,278,278,500,500,350,556,1e3,333,1e3,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1e3,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556],CB:[600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,761,600,0,600,600,600,600,600,600,600,600,600,600,600,0,600,0,0,600,600,600,600,600,600,600,600,600,600,600,600,0,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600,600]},zn=new Map([[8364,128],[8218,130],[402,131],[8222,132],[8230,133],[8224,134],[8225,135],[710,136],[8240,137],[352,138],[8249,139],[338,140],[381,142],[8216,145],[8217,146],[8220,147],[8221,148],[8226,149],[8211,150],[8212,151],[732,152],[8482,153],[353,154],[8250,155],[339,156],[382,158],[376,159]]);function at(e){let t=e.codePointAt(0);return t===void 0||e.length!==(t>65535?2:1)?null:t>=32&&t<=126||t>=160&&t<=255?t:zn.get(t)??null}function Vt(e){for(let t of e)if(at(t)===null)return!1;return!0}function kt(e,t){let n=at(t)??63;return Zt[e][n-32]||Zt[e][31]}function _e(e,t,n,r=0){let s=0;for(let a of n)s+=kt(e,a)*t/1e3+r;return s}var he=[{key:"founder",tier:"I",title:"Founder",summary:"Establishes the registry and sets its founding charter.",dot:"#fbbf24"},{key:"governor",tier:"II",title:"Governor",summary:"Directs the registry\'s affairs and its executive offices.",dot:"#059669"},{key:"chancellor",tier:"III",title:"Chancellor",summary:"Oversees the chartered schools and academies.",dot:"#0284c7"},{key:"magistrate",tier:"IV",title:"Magistrate",summary:"Settles disputes and interprets the charter.",dot:"#6366f1"},{key:"bureau-director",tier:"V",title:"Bureau Director",summary:"Heads a bureaucracy and the clerks within it.",dot:"#0d9488"},{key:"treasurer",tier:"VI",title:"Treasurer",summary:"Guards the cash reserve and levies assessments.",dot:"#ca8a04"},{key:"registrar",tier:"VII",title:"Registrar",summary:"Keeps the ledger of records and memberships.",dot:"#f43f5e"},{key:"archivist",tier:"VIII",title:"Archivist",summary:"Curates the vault\'s documents and sealed records.",dot:"#78716c"},{key:"schoolmaster",tier:"IX",title:"Schoolmaster",summary:"Runs a chartered school on the registry\'s behalf.",dot:"#0891b2"},{key:"chartered-member",tier:"X",title:"Chartered Member",summary:"Represents a recognized organization or guild.",dot:"#8b5cf6"},{key:"citizen",tier:"XI",title:"Citizen",summary:"A full member of the registry in good standing.",dot:"#94a3b8"},{key:"resident",tier:"XII",title:"Resident",summary:"Newly enrolled; standing pending charter review.",dot:"#d4d4d8"}],Qt=he.map(e=>e.key);function ge(e){return he.find(t=>t.key===e)??he[he.length-1]}var it=/^\\d{13}$/,st=60,en=25e4,Sr=46.0512/59.04,le={w:624,h:800};function tn(e){return e.length<=254&&/^[A-Za-z0-9.!#$%&\'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$/.test(e)}function ct(e){return e.normalize("NFC").replace(/\\u00ad/g,"").replace(/\\s+/g," ").trim()}function nn(e,t){let n={},r=typeof e.code=="string"?e.code.trim():"";it.test(r)||(n.code="Enter exactly 13 digits.");let s=typeof e.full_name=="string"?ct(e.full_name):"";s?s.length>st?n.full_name=`Keep the name to ${st} characters.`:Vt(s)||(n.full_name="Use Latin letters (accents are fine); emoji and other scripts can\'t be printed."):n.full_name="Enter the name to print on the card.";let a=typeof e.rank=="string"?e.rank:"";Qt.includes(a)||(n.rank="Choose a rank.");let c=V(e.dob);c?c.y<1900?n.dob="Enter a date after 1900.":nt(c,Gn(t))>0&&(n.dob="The date of birth can\'t be in the future."):n.dob="Enter a date of birth.";let l=V(e.registered);l?l.y<1900||l.y>2100?n.registered="Enter a date between 1900 and 2100.":c&&nt(l,c)<0&&(n.registered="Registration can\'t be before the date of birth."):n.registered="Enter the registration date.";let i=null;return e.renewed!==void 0&&e.renewed!==null&&e.renewed!==""&&(i=V(e.renewed),i?i.y>2100?n.renewed="Enter a date before 2100.":l&&nt(i,l)<0&&(n.renewed="Renewal can\'t be before registration."):n.renewed="Enter a valid renewal date or leave it empty."),Object.keys(n).length?{ok:!1,errors:n}:{ok:!0,fields:{code:r,full_name:s,rank:a,dob:e.dob,registered:e.registered,renewed:i?e.renewed:null}}}function Gn(e){let t=new Date(Date.UTC(e.y,e.m-1,e.d+1));return{y:t.getUTCFullYear(),m:t.getUTCMonth()+1,d:t.getUTCDate()}}function Pt(e,t){let n=V(e.dob),r=V(e.registered),s=V(e.renewed),a=n?Kt(n,t):NaN;return{code:e.code,name:e.full_name,rank:ge(e.rank),dob:n?fe(n):"",age:Number.isFinite(a)&&a>=0?`${a} ${a===1?"year":"years"}`:"",issued:r?fe(r):"",expires:r?fe(Fe(r,s)):""}}var qn=["212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212","112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131","311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321","112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121","313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111","314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114","122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212","124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113","114311","411113","411311","113141","114131","311141","411131","211412","211214","211232","2331112"];function rn(e){if(!/^\\d+$/.test(e))throw new Error("Code 128: digits only");let t=[105],n=0;for(;n+1<e.length;n+=2)t.push(Number(e.slice(n,n+2)));n<e.length&&(t.push(100),t.push(e.charCodeAt(n)-32));let r=t[0];for(let c=1;c<t.length;c++)r+=t[c]*c;t.push(r%103),t.push(106);let s=[],a=0;for(let c of t){let l=qn[c];for(let i=0;i<l.length;i++){let d=l.charCodeAt(i)-48;i%2===0&&s.push([a,d]),a+=d}}return{values:t,bars:s,modules:a}}var Tt=[[192,184.5],[218,58.5],[68.5,137.5],[385.5,227],[213.5,395.5]],an=26.7,Jn=13.7,sn="#00ff00",lt=2.25,cn=lt*Jn/an,ln=(lt+cn)/2,dn=lt-cn,on=lt/an,Kn=Tt.map(([e,t])=>[(e-Tt[0][0])*on,-(t-Tt[0][1])*on]),Xn=[[82,65],[153,65],[221,83]];function un(){return Xn.flatMap(([e,t])=>Kn.map(([n,r])=>[e+n,t+r]))}var G=243,Q=153,ut=9,I={bg:"#2f4d42",deco:"#3d5b4f",muted:"#a9b8af",line:"#5a7267",pill:"#2a4439",white:"#ffffff",bar:"#111111",placeholder:"#3a5a4e"},Ne=12.24,St=230.76,He=68.3712,Rt=11.5,Vn=7,dt={x:137.988,y:7.2,w:92.772,h:27.36,r:2.16},Qn=10.08,er=21.6;function mt(e,t){let n=[];if(n.push({t:"rect",x:0,y:0,w:G,h:Q,fill:I.bg}),n.push({t:"circle",cx:221.4,cy:149.4,r:44.64,stroke:I.deco,lw:.6}),n.push({t:"circle",cx:221.4,cy:149.4,r:28.8,stroke:I.deco,lw:.6}),t.eurion)for(let[p,b]of un())n.push({t:"circle",cx:p,cy:b,r:ln,stroke:sn,lw:dn});n.push(be(Ne,133.56,"CAP MEMBER CARD","H",6.2,1.5,I.muted)),n.push({t:"path",stroke:I.white,lw:.8,d:[["M",226.08,139.32],["L",230.76,137.376],["L",230.76,133.38],["C",230.76,130.68,226.08,128.52,226.08,128.52],["C",226.08,128.52,221.4,130.68,221.4,133.38],["L",221.4,137.376],["Z"]]}),n.push({t:"path",stroke:I.white,lw:.8,d:[["M",224.0208,133.92],["L",225.612,132.3],["L",228.3264,135.54]]});let r={x:12.24,y:63.72,w:46.0512,h:59.04,r:4.32};t.hasPhoto?n.push({t:"photo",...r}):(n.push({t:"rrect",...r,fill:I.placeholder}),n.push({t:"circle",cx:35.2656,cy:99,r:6.5,stroke:I.muted,lw:.8}),n.push({t:"path",stroke:I.muted,lw:.8,d:[["M",23.5,78],["C",23.5,86.5,28.5,90,35.2656,90],["C",42,90,47,86.5,47,78]]})),n.push({t:"rrect",...r,stroke:I.line,lw:.8});let s=St-He,a=Rt,c=e.name,l=_e("HB",Rt,c);if(l>s){a=Math.max(Vn,Math.floor(Rt*s/l*1e3)/1e3);let p=[...c];for(;p.length>1&&_e("HB",a,c)>s+1e-6;){for(p.splice(p[p.length-1]==="\\u2026"?-2:-1,2,"\\u2026");p.length>1&&p[p.length-2]===" ";)p.splice(-2,1);c=p.join("")}}n.push(be(He,111.24,c,"HB",a,0,I.white));let i=`${e.rank.title.toUpperCase()}  \\xB7  TIER ${e.rank.tier}`,d=12.24+_e("HB",5.6,i,1.1)+6.48;n.push({t:"rrect",x:He,y:90.36,w:d,h:12.24,r:6.12,fill:I.pill,stroke:I.line,lw:.7}),n.push({t:"circle",cx:He+7.2,cy:96.48,r:2.016,fill:e.rank.dot}),n.push(be(He+12.24,95.04,i,"HB",5.6,1.1,I.white)),n.push(be(He,80.28,"ACCESS CARD \\xB7 PRESENT AT ANY CAP OFFICE","H",4.6,.8,I.muted)),n.push({t:"path",stroke:I.line,lw:.5,d:[["M",Ne,56.16],["L",St,56.16]]});let f=(St-Ne)/4;if([["DATE OF BIRTH",e.dob],["AGE",e.age],["ISSUED",e.issued],["EXPIRES",e.expires]].forEach(([p,b],$)=>{let k=Ne+$*f;n.push(be(k,46.8,p,"H",4.6,.9,I.muted)),n.push(be(k,37.44,b,"H",7.2,0,I.white))}),n.push(be(Ne,21.6,"UNIQUE MEMBER NUMBER","H",4.6,.9,I.muted)),n.push(be(Ne,10.08,e.code,"CB",9.5,1.6,I.white)),n.push({t:"rrect",...dt,fill:I.white}),t.eurion)for(let p of n)p.t==="text"&&(p.halo=I.bg);if(/^\\d+$/.test(e.code)){let p=rn(e.code),b=dt.w/(p.modules+20),$=dt.x+(dt.w-p.modules*b)/2;for(let[k,T]of p.bars)n.push({t:"rect",x:$+k*b,y:Qn,w:T*b,h:er,fill:I.bar})}return n}function be(e,t,n,r,s,a,c){return{t:"text",x:e,y:t,text:n,font:r,size:s,tc:a,fill:c}}var mn=.5522847498;function ye(e,t,n,r,s){let a=s*(1-mn);return[["M",e+s,t],["L",e+n-s,t],["C",e+n-a,t,e+n,t+a,e+n,t+s],["L",e+n,t+r-s],["C",e+n,t+r-a,e+n-a,t+r,e+n-s,t+r],["L",e+s,t+r],["C",e+a,t+r,e,t+r-a,e,t+r-s],["L",e,t+s],["C",e,t+a,e+a,t,e+s,t],["Z"]]}function pn(e,t,n){let r=n*mn;return[["M",e+n,t],["C",e+n,t+r,e+r,t+n,e,t+n],["C",e-r,t+n,e-n,t+r,e-n,t],["C",e-n,t-r,e-r,t-n,e,t-n],["C",e+r,t-n,e+n,t-r,e+n,t],["Z"]]}var ft=612,At=792,tr={x:(ft-G)/2,y:531},nr="Print at 100% / Actual size (no scaling). Card is 3.375 x 2.125 in (CR80).",rr="Print at 100% / Actual size (no scaling). Cards are 3.375 x 2.125 in (CR80). Cut on the marks.",oe={cols:2,rows:4,gap:18},fn=(ft-(oe.cols*G+(oe.cols-1)*oe.gap))/2,hn=At-(At-(oe.rows*Q+(oe.rows-1)*oe.gap))/2,or={H:"F1",HB:"F2",CB:"F3"},It=1.1;async function gn(e,t){let n=new pt("CAP Member Card - Print Sheet"),{x:r,y:s}=tr,a=vn(n,e,t,r,s);return a+=yn([r,r+G],[s,s+Q],r,r+G,s,s+Q),a+=wn(nr,s-25.2),n.addPage(a),n.build()}async function bn(e,t){let n=new pt("CAP Member Cards - Print Sheets"),r=oe.cols*oe.rows;for(let s=0;s<Math.max(e.length,1);s+=r){let a=e.slice(s,s+r),c="",l=new Set,i=new Set;if(a.forEach((d,f)=>{let m=f%oe.cols,p=Math.floor(f/oe.cols),b=fn+m*(G+oe.gap),$=hn-Q-p*(Q+oe.gap);c+=vn(n,d,t,b,$),l.add(b).add(b+G),i.add($).add($+Q)}),a.length){let d=fn,f=Math.max(...l),m=hn,p=Math.min(...i);c+=yn([...l],[...i],d,f,p,m)}c+=wn(rr,24),n.addPage(c)}return n.build()}function yn(e,t,n,r,s,a){let c=`0 0 0 RG\n.4 w\n`;for(let l of e)c+=`n ${g(l)} ${g(s-4.32)} m ${g(l)} ${g(s-14.4)} l S\n`,c+=`n ${g(l)} ${g(a+4.32)} m ${g(l)} ${g(a+14.4)} l S\n`;for(let l of t)c+=`n ${g(n-4.32)} ${g(l)} m ${g(n-14.4)} ${g(l)} l S\n`,c+=`n ${g(r+4.32)} ${g(l)} m ${g(r+14.4)} ${g(l)} l S\n`;return c}function wn(e,t){let n=_e("H",7,e);return`.4 .4 .4 rg\nBT /F1 7 Tf 0 Tc 1 0 0 1 ${g((ft-n)/2)} ${g(t)} Tm (${Lt(e)}) Tj ET\n`}function vn(e,t,n,r,s){let a=t.photo;a&&!ot(rt(a))&&(n.onBadPhoto?.(t.face.code),a=null),t={...t,photo:a};let c=mt(t.face,{eurion:n.eurion,hasPhoto:!!t.photo}),l=`q\n1 0 0 1 ${g(r)} ${g(s)} cm\n`;l+=`n ${Ke(ye(0,0,G,Q,ut))} W n\n`;for(let i of c)l+=ar(e,i,t.photo);return l+=`Q\n`,l}function ar(e,t,n){switch(t.t){case"rect":return`${Xe(t.fill)} rg\nn ${g(t.x)} ${g(t.y)} ${g(t.w)} ${g(t.h)} re f\n`;case"rrect":return $t(Ke(ye(t.x,t.y,t.w,t.h,t.r)),t.fill,t.stroke,t.lw);case"circle":return $t(Ke(pn(t.cx,t.cy,t.r)),t.fill,t.stroke,t.lw);case"path":return $t(Ke(t.d),void 0,t.stroke,t.lw);case"text":{let r=`/${or[t.font]} ${g(t.size)} Tf ${g(t.tc)} Tc 1 0 0 1 ${g(t.x)} ${g(t.y)} Tm (${Lt(t.text)}) Tj`;return`${t.halo?`q ${Xe(t.halo)} RG ${g(It)} w 1 j BT 1 Tr ${r} ET Q\n`:""}${Xe(t.fill)} rg\nBT 0 Tr ${r} ET\n`}case"photo":{if(!n)return"";let r=e.image(n),s=Math.max(t.w/r.width,t.h/r.height),a=r.width*s,c=r.height*s,l=t.x+(t.w-a)/2,i=t.y+(t.h-c)/2;return`q\nn ${Ke(ye(t.x,t.y,t.w,t.h,t.r))} W n\nq ${g(a)} 0 0 ${g(c)} ${g(l)} ${g(i)} cm /${r.name} Do Q\nQ\n`}}}function $t(e,t,n,r){let s="";return t&&(s+=`${Xe(t)} rg\n`),n&&(s+=`${Xe(n)} RG\n${g(r??1)} w\n`),`${s}n ${e} ${t&&n?"B":t?"f":"S"}\n`}function Ke(e){return e.map(t=>{switch(t[0]){case"M":return`${g(t[1])} ${g(t[2])} m`;case"L":return`${g(t[1])} ${g(t[2])} l`;case"C":return`${g(t[1])} ${g(t[2])} ${g(t[3])} ${g(t[4])} ${g(t[5])} ${g(t[6])} c`;case"Z":return"h"}}).join(" ")}function g(e){let t=Math.round(e*1e4)/1e4;return Object.is(t,-0)||t===0?"0":String(t)}function Xe(e){let t=e.replace("#","");return[0,2,4].map(r=>parseInt(t.slice(r,r+2),16)/255).map(g).join(" ")}function Lt(e){let t="";for(let n of e){let r=at(n)??63;r===40||r===41||r===92?t+="\\\\"+String.fromCharCode(r):r<32||r>126?t+="\\\\"+r.toString(8).padStart(3,"0"):t+=String.fromCharCode(r)}return t}function sr(e){let t=rt(e);if(!ot(t))throw new Error("This photo can\'t be printed (it must be an 8-bit RGB or greyscale JPEG).");return{width:t.width,height:t.height,components:t.components}}var we=new TextEncoder,pt=class{objects=[];pages=[];images=new Map;pending=[];pageContent=new Map;pagesId;fontIds;infoId;constructor(t){this.pagesId=this.reserve(),this.infoId=this.add(`<< /Title (${Lt(t)}) /Producer (CAP Cards) /Creator (cards.capgov.workers.dev) >>`),this.fontIds=["Helvetica","Helvetica-Bold","Courier-Bold"].map(n=>this.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${n} /Encoding /WinAnsiEncoding >>`))}image(t){let n=this.images.get(t);if(n)return n;let r=sr(t),s=r.components===1?"/DeviceGray":"/DeviceRGB",a=this.addStream(`/Type /XObject /Subtype /Image /Width ${r.width} /Height ${r.height} /ColorSpace ${s} /BitsPerComponent 8 /Filter /DCTDecode`,t),c={name:`Im${this.images.size+1}`,id:a,width:r.width,height:r.height};return this.images.set(t,c),c}addPage(t){let n=this.reserve();this.pending.push({id:n,content:t});let r=this.reserve();this.pages.push(r),this.pageContent.set(r,n)}async build(){for(let{id:m,content:p}of this.pending){let b=we.encode(p),$=await ir(b);$?this.setStream(m,"/Filter /FlateDecode",$):this.setStream(m,"",b)}let t=[...this.images.values()].map(m=>`/${m.name} ${m.id} 0 R`).join(" "),n=`<< /Font << /F1 ${this.fontIds[0]} 0 R /F2 ${this.fontIds[1]} 0 R /F3 ${this.fontIds[2]} 0 R >>`+(t?` /XObject << ${t} >>`:"")+" /ProcSet [/PDF /Text /ImageB /ImageC] >>";for(let m of this.pages)this.set(m,`<< /Type /Page /Parent ${this.pagesId} 0 R /MediaBox [0 0 ${ft} ${At}] /Resources ${n} /Contents ${this.pageContent.get(m)} 0 R >>`);this.set(this.pagesId,`<< /Type /Pages /Kids [${this.pages.map(m=>`${m} 0 R`).join(" ")}] /Count ${this.pages.length} >>`);let r=this.add(`<< /Type /Catalog /Pages ${this.pagesId} 0 R >>`),s=[we.encode(`%PDF-1.4\n`),new Uint8Array([37,226,227,207,211,10])],a=s.reduce((m,p)=>m+p.length,0),c=[];this.objects.forEach((m,p)=>{c.push(a);let b=we.encode(`${p+1} 0 obj\n`),$=we.encode(`\nendobj\n`);for(let k of[b,...m,$])s.push(k),a+=k.length});let l=`xref\n0 ${this.objects.length+1}\n0000000000 65535 f \n`+c.map(m=>`${String(m).padStart(10,"0")} 00000 n \n`).join("")+`trailer\n<< /Size ${this.objects.length+1} /Root ${r} 0 R /Info ${this.infoId} 0 R >>\nstartxref\n${a}\n%%EOF\n`;s.push(we.encode(l));let i=s.reduce((m,p)=>m+p.length,0),d=new Uint8Array(i),f=0;for(let m of s)d.set(m,f),f+=m.length;return d}reserve(){return this.objects.push([]),this.objects.length}add(t){let n=this.reserve();return this.set(n,t),n}set(t,n){this.objects[t-1]=[we.encode(n)]}addStream(t,n){let r=this.reserve();return this.setStream(r,t,n),r}setStream(t,n,r){this.objects[t-1]=[we.encode(`<< ${n} /Length ${r.length} >>\nstream\n`),r,we.encode(`\nendstream`)]}};async function ir(e){if(typeof CompressionStream>"u")return null;let t=new Blob([e]).stream().pipeThrough(new CompressionStream("deflate"));return new Uint8Array(await new Response(t).arrayBuffer())}var Mt="cap-cards-token",J=class extends Error{constructor(n,r,s={},a=!1){super(r);this.status=n;this.fields=s;this.unconfirmed=a}status;fields;unconfirmed};function Re(){try{return sessionStorage.getItem(Mt)}catch{return null}}function de(e){try{e?sessionStorage.setItem(Mt,e):sessionStorage.removeItem(Mt)}catch{}}async function B(e,t,n){let r={},s=Re();s&&(r.Authorization=`Bearer ${s}`),n!==void 0&&(r["Content-Type"]="application/json");let a;try{a=await fetch(t.slice(1),{method:e,headers:r,body:n===void 0?void 0:JSON.stringify(n)})}catch{throw new J(0,"Can\'t reach the card office. Check your connection and try again.")}let c={};try{c=await a.json()}catch{}if(!a.ok)throw new J(a.status,typeof c.error=="string"?c.error:"Something went wrong.",c.fields??{},c.unconfirmed===!0);return c}var L={login:(e,t)=>B("POST","/api/login",t?{code:e,pin:t}:{code:e}),loginNewPin:(e,t)=>B("POST","/api/login",{code:e,newPin:t}),verify:(e,t,n)=>B("POST","/api/login",{code:e,pin:t,emailCode:n}),sendCode:(e,t)=>B("POST","/api/login",{code:e,pin:t,sendCode:!0}),sso:(e,t)=>B("POST","/api/sso",{pass:e,verifier:t}),logout:()=>B("POST","/api/logout",{}),me:()=>B("GET","/api/me"),myPhoto:()=>B("GET","/api/me/photo"),create:(e,t,n,r)=>B("POST","/api/cards",{...e,photo:t,pin:n,email:r}),photoLink:e=>B("POST","/api/photo-link",{token:e}),setMyPhoto:e=>B("POST","/api/me/photo",{photo:e}),changeMyPin:(e,t)=>B("POST","/api/me/pin",{current:e,next:t}),resetPin:e=>B("POST","/api/admin/reset-pin",{code:e}),allCards:(e="",t="",n="")=>B("POST","/api/admin/cards",{q:e,rank:t,status:n}),review:(e,t,n=!1)=>B("POST","/api/admin/review",{code:e,decision:t,anyway:n}),lookup:e=>B("POST","/api/admin/lookup",{codes:e}),photoOf:e=>B("POST","/api/admin/photo",{code:e}),save:(e,t,n,r)=>B("POST","/api/admin/save",{...t,original_code:e,photo:n,email:r}),remove:e=>B("POST","/api/admin/delete",{code:e}),changePin:(e,t)=>B("POST","/api/admin/pin",{current:e,next:t})};var Cn={H:\'400 SIZEpx Arimo, "Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif\',HB:\'700 SIZEpx Arimo, "Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif\',CB:\'700 SIZEpx Cousine, "Courier New", Courier, "Liberation Mono", monospace\'},xn=null;function Ft(){return xn??=Promise.race([Promise.all([document.fonts.load("400 12px Arimo"),document.fonts.load("700 12px Arimo"),document.fonts.load("700 12px Cousine")]).then(()=>{}),new Promise(e=>setTimeout(e,3e3))]).catch(()=>{}),xn}function Be(e){return e==="pending"?"NOT APPROVED YET":e==="rejected"?"NOT APPROVED":void 0}function En(e,t,n,r,s){let a=e.getContext("2d");if(!a)return;let c=e.width/G,l=i=>Q-i;a.setTransform(1,0,0,1,0,0),a.clearRect(0,0,e.width,e.height),a.setTransform(c,0,0,c,0,0),a.save(),ht(a,ye(0,0,G,Q,ut),l),a.clip();for(let i of mt(t,{eurion:r,hasPhoto:!!n}))switch(i.t){case"rect":a.fillStyle=i.fill,a.fillRect(i.x,l(i.y+i.h),i.w,i.h);break;case"rrect":ht(a,ye(i.x,i.y,i.w,i.h,i.r),l),Ot(a,i.fill,i.stroke,i.lw);break;case"circle":a.beginPath(),a.arc(i.cx,l(i.cy),i.r,0,Math.PI*2),Ot(a,i.fill,i.stroke,i.lw);break;case"path":ht(a,i.d,l),Ot(a,void 0,i.stroke,i.lw);break;case"text":{a.font=Cn[i.font].replace("SIZE",String(i.size)),a.textBaseline="alphabetic";let d=[],f=i.x;for(let m of i.text)d.push([m,f]),f+=kt(i.font,m)*i.size/1e3+i.tc;if(i.halo){a.save(),a.strokeStyle=i.halo,a.lineWidth=It,a.lineJoin="round";for(let[m,p]of d)a.strokeText(m,p,l(i.y));a.restore()}a.fillStyle=i.fill;for(let[m,p]of d)a.fillText(m,p,l(i.y));break}case"photo":{if(!n)break;let d="naturalWidth"in n?n.naturalWidth:n.width,f="naturalHeight"in n?n.naturalHeight:n.height;if(!d||!f)break;a.save(),ht(a,ye(i.x,i.y,i.w,i.h,i.r),l),a.clip();let m=Math.max(i.w/d,i.h/f),p=d*m,b=f*m;a.drawImage(n,i.x+(i.w-p)/2,l(i.y+i.h)+(i.h-b)/2,p,b),a.restore();break}}s&&cr(a,s),a.restore()}function cr(e,t){e.save(),e.translate(G/2,Q/2),e.rotate(-.32),e.fillStyle="rgba(164, 39, 28, 0.88)",e.fillRect(-G,-13,G*2,26),e.fillStyle="#ffffff",e.font=Cn.HB.replace("SIZE","13"),e.textAlign="center",e.textBaseline="middle",e.fillText(t,0,1),e.restore()}function ht(e,t,n){e.beginPath();for(let r of t)r[0]==="M"?e.moveTo(r[1],n(r[2])):r[0]==="L"?e.lineTo(r[1],n(r[2])):r[0]==="C"?e.bezierCurveTo(r[1],n(r[2]),r[3],n(r[4]),r[5],n(r[6])):e.closePath()}function Ot(e,t,n,r){t&&(e.fillStyle=t,e.fill()),n&&(e.strokeStyle=n,e.lineWidth=r??1,e.lineJoin="miter",e.lineCap="butt",e.stroke())}function kn(e,t=3){let n=e.clientWidth||G*2,r=Math.min(window.devicePixelRatio||1,t),s=Math.round(n*r),a=Math.round(s*Q/G);(e.width!==s||e.height!==a)&&(e.width=s,e.height=a)}var ue={zoom:1,x:0,y:0};async function gt(e){if(e.type!=="image/svg+xml")try{(await createImageBitmap(e)).close()}catch{throw new Error("That picture can\'t be opened, or the file is incomplete. Choose another.")}return new Promise((t,n)=>{let r=URL.createObjectURL(e),s=new Image,a=()=>{URL.revokeObjectURL(r),n(new Error("That file isn\'t a picture this browser can open."))};s.onload=()=>{s.decode().then(()=>{t(s),setTimeout(()=>URL.revokeObjectURL(r),1e3)},a)},s.onerror=a,s.src=r})}function Ze(e,t,n=document.createElement("canvas")){n.width=le.w,n.height=le.h;let r=n.getContext("2d"),s=e.naturalWidth,a=e.naturalHeight,c=Math.max(le.w/s,le.h/a)*t.zoom,l=s*c,i=a*c,d=(le.w-l)*((1+t.x)/2),f=(le.h-i)*((1+t.y)/2);return r.fillStyle="#ffffff",r.fillRect(0,0,le.w,le.h),r.imageSmoothingQuality="high",r.drawImage(e,d,f,l,i),n}async function _t(e){for(let t of[.9,.82,.72,.6,.5]){let n=await new Promise(s=>e.toBlob(s,"image/jpeg",t));if(!n)break;let r=Xt(new Uint8Array(await n.arrayBuffer()));if(r.length<=en)return lr(r)}throw new Error("Couldn\'t make a small enough photo. Try another picture.")}function lr(e){let t="";for(let n=0;n<e.length;n+=32768)t+=String.fromCharCode(...e.subarray(n,n+32768));return btoa(t)}function Nt(e){let t=atob(e),n=new Uint8Array(t.length);for(let r=0;r<t.length;r++)n[r]=t.charCodeAt(r);return n}function o(e,t={},...n){let r=document.createElement(e);for(let[s,a]of Object.entries(t))a==null||a===!1||(typeof a=="function"?r.addEventListener(s.replace(/^on/,""),a):s==="class"?r.className=String(a):s==="style"?r.style.cssText=String(a):a===!0?r.setAttribute(s,""):r.setAttribute(s,String(a)));for(let s of n)s!=null&&s!==!1&&r.append(s);return r}var yt=document.getElementById("app"),Rn=document.getElementById("signout");function $e(...e){et?.(),et=null,yt.replaceChildren(...e);let t=yt.querySelector("h1");t&&(t.setAttribute("tabindex","-1"),t.focus({preventScroll:!0})),window.scrollTo(0,0)}var et=null;function pe(){let e=o("p",{class:"status",role:"status","aria-live":"polite"});return Bt.add(e),e}var Bt=new WeakSet,Ve=new Map;function x(e,t,n="info"){let r=(a,c)=>{e.classList.toggle("error",c==="error"),e.textContent=a};if(e.isConnected&&!Bt.has(e))return Ve.delete(e),r(t,n);let s=Ve.has(e);Ve.set(e,[t,n]),!s&&requestAnimationFrame(()=>setTimeout(()=>{let a=Ve.get(e);Ve.delete(e),Bt.delete(e),a&&r(...a)},100))}async function ae(e,t){if(e.getAttribute("aria-disabled")!=="true"){e.setAttribute("aria-disabled","true");try{await t()}finally{e.removeAttribute("aria-disabled")}}}var Y=null,A=0,C=0,wt="",je=new Map;function We(){Rn.hidden=!Y}function U(e,t,n=!1,r){A++;let s=r?{v:e,k:r}:{v:e};n?history.replaceState(s,"","./"):history.pushState(s,"","./"),De(t)}function De(e){let t=n=>{console.error(n);let r=o("button",{type:"button",class:"btn primary",onclick:()=>history.back()},"Go back");$e(o("div",{class:"panel"},o("h1",{},"Something went wrong"),o("p",{},n instanceof Error?n.message:"Please try again."),o("div",{class:"actions"},r)))};try{let n=e();n instanceof Promise&&n.catch(t)}catch(n){t(n)}}function $n(e){if(!Y&&Re())return void zt();let t=e?.v??"home";if(t==="design")return De(()=>ve(D.public??{mode:"public"}));if(t==="edit"&&Y?.role==="master"){let n=e?.k==="new"?D.masterNew:e?.k?D.masterEdit.get(e.k):void 0;if(n)return De(()=>ve(n))}if((t==="master"||t==="edit")&&Y?.role==="master"){let n=wt;return wt="",De(()=>vt(n))}if(t==="card"&&Y?.role==="member"&&Y.card)return De(()=>ze(Y.card));De(()=>Et())}window.addEventListener("popstate",e=>{e.state===null&&location.hash||(A++,$n(e.state))});document.querySelector("a.skip")?.addEventListener("click",e=>{e.preventDefault(),yt.focus()});function tt(e){e===C&&setTimeout(()=>{e===C&&jt()},1500)}var bt=null;function Ut(){D.masterNew=void 0,D.masterEdit.clear(),wt=""}function jt(){Re()&&L.logout().catch(()=>{}),de(null),Y=null,C++,je.clear(),D.public=void 0,Ut(),We(),U("home",()=>Et(),!0)}Rn.addEventListener("click",jt);function Pn(){let e=[],t=new Uint8Array(32);for(;e.length<13;){crypto.getRandomValues(t);for(let n of t)n<250&&e.length<13&&e.push(n%10)}return e.join("")}function Tn(){return Jt(Je())}function Ye(e){return{code:e.code,full_name:e.full_name,rank:e.rank,dob:e.dob,registered:e.registered,renewed:e.renewed}}async function xt(e){return e?gt(new Blob([Nt(e)],{type:"image/jpeg"})):null}function An(e,t){let n=URL.createObjectURL(new Blob([e],{type:"application/pdf"})),r=o("a",{href:n,download:t});document.body.append(r),r.click(),r.remove(),setTimeout(()=>URL.revokeObjectURL(n),6e4)}function In(e,t){return{face:Pt(e,Je()),photo:t}}async function Ln(e){if(!e)return{bytes:null,bad:!1};let t=Nt(e);try{return(await createImageBitmap(new Blob([t],{type:"image/jpeg"}))).close(),{bytes:t,bad:!1}}catch{return{bytes:null,bad:!0}}}async function dr(e,t,n,r=()=>!1){let s=new Array(e.length),a=0,c=null,l=async()=>{for(;a<e.length&&!c&&!r();){let i=a++;try{s[i]=await n(e[i],i)}catch(d){c??={error:d}}}};if(await Promise.all(Array.from({length:Math.min(t,e.length)},l)),c)throw c.error;return s}function Ue(e){if(!e.has_photo)return Promise.resolve(null);let t=`${e.code}:${e.updated}`,n=je.get(t);return n||(n=L.photoOf(e.code).then(r=>r.photo),n.catch(()=>je.delete(t)),je.set(t,n)),n}function Ct(e,t=3){let n=o("canvas",{class:"card-canvas",role:"img","aria-label":e}),r=null,s=0,a=()=>{s=0,!(!r||!n.isConnected)&&(kn(n,t),En(n,Pt(r[0],Je()),r[1],r[2],r[3]))},c=()=>{s||(s=requestAnimationFrame(a))},l=(d,f,m,p)=>{r=[d,f,m,p],n.setAttribute("aria-label",`${e}: ${d.full_name||"no name yet"}, ${ge(d.rank).title}, member number ${d.code}${p?`, ${p.toLowerCase()}`:""}`),c()},i=new ResizeObserver(c);return i.observe(n),Ft().then(c),{el:n,draw:l,dispose:()=>i.disconnect()}}function Mn(e,t=!1){let n=o("input",{type:"checkbox",id:`eu-${Math.random().toString(36).slice(2)}`});return n.checked=t,n.addEventListener("change",()=>e(n.checked)),o("label",{class:"toggle",for:n.id},n," Show the EURion pattern")}function ur(e,t,n){let r=(c,l)=>ae(l,async()=>{let i=C;x(n,"Making the PDF\\u2026");try{let d=e(),f=await Ln(await t()),m=f.bad,p=await gn(In(d,f.bytes),{eurion:c,onBadPhoto:()=>m=!0});if(i!==C)return;An(p,`CAP-card-${d.code}${c?"-eurion":""}.pdf`),x(n,m?"PDF downloaded, but the photo couldn\'t be printed, so the frame is empty. Upload a new photo with Edit.":"PDF downloaded. Print it at 100% (Actual size).",m?"error":"info")}catch(d){i===C&&x(n,d instanceof Error?d.message:"Couldn\'t make the PDF.","error")}}),s=o("button",{type:"button",class:"btn primary small"},"Letter PDF, with EURion"),a=o("button",{type:"button",class:"btn small"},"Letter PDF, no EURion");return s.addEventListener("click",()=>r(!0,s)),a.addEventListener("click",()=>r(!1,a)),o("div",{class:"actions"},s,a)}function Et(e="",t=""){let n=pe();t&&x(n,t,"error");let r=o("button",{type:"button",class:"btn primary"},"Sign in with CAP");r.addEventListener("click",()=>ae(r,Wt));let s=o("input",{id:"open-code",name:"code",inputmode:"numeric",autocomplete:"off",maxlength:20,required:!0,"aria-describedby":"open-code-hint",value:e,class:"mono"}),a=o("input",{id:"open-pin",name:"pin",type:"password",autocomplete:"current-password",maxlength:128}),c=o("div",{class:"field",hidden:!0},o("label",{for:"open-pin"},"PIN or password"),a,o("p",{class:"hint"},"Enter the PIN or password for this number. Forgot it? Ask the Founder\'s office to reset it.")),l=o("input",{id:"open-new-pin",type:"password",autocomplete:"new-password",maxlength:128,"aria-describedby":"open-new-pin-hint"}),i=o("input",{id:"open-new-pin-again",type:"password",autocomplete:"new-password",maxlength:128}),d=o("div",{hidden:!0},o("div",{class:"field"},o("label",{for:"open-new-pin"},"Choose a PIN or password"),l,o("p",{class:"hint",id:"open-new-pin-hint"},Yt)),o("div",{class:"field"},o("label",{for:"open-new-pin-again"},"Enter it again"),i)),f="";s.addEventListener("input",()=>{(!c.hidden||!d.hidden)&&s.value.replace(/[\\s-]/g,"")!==f&&(c.hidden=d.hidden=!0,a.value=l.value=i.value="")});let m=o("button",{type:"submit",class:"btn"},"Open"),p=o("form",{class:"panel",novalidate:!0},o("h2",{},"Open my card"),o("p",{},"Sign in once and use every CAP site."),o("div",{class:"actions"},r),o("p",{class:"hint"},"Or open only this site with your member number:"),o("div",{class:"field"},o("label",{for:"open-code"},"Your 13-digit member number"),s,o("p",{id:"open-code-hint",class:"hint"},"It\'s printed under the barcode on your card.")),c,d,o("div",{class:"actions"},m),n);p.addEventListener("submit",k=>{k.preventDefault(),ae(m,async()=>{let T=s.value.replace(/[\\s-]/g,"");if(!it.test(T)){x(n,"Enter all 13 digits of the member number.","error"),s.setAttribute("aria-invalid","true"),s.focus();return}if(s.removeAttribute("aria-invalid"),!d.hidden){let v=Fn(l.value,i.value);if(v){x(n,v,"error"),l.focus();return}}x(n,"Checking\\u2026");let P=A;try{let v=d.hidden?await L.login(T,c.hidden?void 0:a.value):await L.loginNewPin(T,l.value);if(P!==A)return;if("needPin"in v){f=T,d.hidden=!0,c.hidden=!1,x(n,"Enter your PIN or password."),a.focus();return}if("needNewPin"in v){f=T,c.hidden=!0,d.hidden=!1,x(n,"This card has no PIN yet. Choose one to open it."),l.focus();return}if("needCode"in v){let N=d.hidden?a.value:l.value;return U("verify",()=>On(T,N,""))}de(v.token),C++,je.clear(),Ut(),v.role==="master"?(Y={role:"master"},We(),U("master",()=>vt())):(Y={role:"member",card:v.card},We(),U("card",()=>ze(v.card)))}catch(v){if(P!==A)return;x(n,v instanceof J?v.message:"Something went wrong.","error"),c.hidden||a.select()}})});let b=o("section",{class:"panel"},o("h2",{},"Make a new card"),o("p",{},"Add a photo, name, rank and dates and pick a member number. The Founder\'s office prints the finished cards."),o("div",{class:"actions"},o("button",{type:"button",class:"btn",onclick:()=>U("design",()=>ve(D.public??{mode:"public"}))},"Design a card"))),$=Y?.role==="member"&&Y.card?o("p",{class:"notice"},`You\'re signed in to ${Y.card.full_name}\'s card. `,o("button",{type:"button",class:"linklike",onclick:()=>U("card",()=>ze(Y.card))},"Open it")):Y?.role==="master"?o("p",{class:"notice"},"You\'re signed in as the master. ",o("button",{type:"button",class:"linklike",onclick:()=>U("master",()=>vt())},"Open all cards")):null;$e(o("div",{class:"home"},o("h1",{},"CAP member cards"),o("p",{class:"lede"},"Credit-card size (CR80) member cards with a scannable barcode. Open yours with your 13-digit member number."),$,o("div",{class:"home-grid"},p,b)))}var D={masterEdit:new Map},me=e=>`${e.code}:${e.updated}`;async function ve(e){let t=A,n=e.mode==="master-edit"&&e.card,r=()=>e.mode==="public"?D.public:e.mode==="master-new"?D.masterNew:D.masterEdit.get(me(e.card)),s=h=>{e.mode==="public"?D.public=h:e.mode==="master-new"?D.masterNew=h:h?D.masterEdit.set(me(e.card),h):D.masterEdit.delete(me(e.card))},a=e.draft?.fields??(n?Ye(e.card):{code:Pn(),full_name:"",rank:"resident",dob:"",registered:Tn(),renewed:null}),c=null,l=e.draft?.photoBroken??!1;if(e.draft)c=e.draft.sourceImg;else if(e.photo){try{c=await xt(e.photo)}catch{l=!0}if(t!==A)return}let i=e.draft?{...e.draft.crop}:{...ue},d=e.draft?.photoChanged??!1,f=e.draft?.eurion??!1,m=0,p=document.createElement("canvas"),b=e.mode==="public"?Be("pending"):n?Be(e.card.status):void 0,$=Ct("Card preview"),k=pe(),T={},P=(h,F,_,H,Le)=>{let Me=o("p",{class:"field-error",id:`${h}-error`,hidden:!0});T[h]=Me,_.id=`f-${h}`;let Oe=[H?`${h}-hint`:"",Le?.id??"",`${h}-error`].filter(Boolean).join(" ");return _.setAttribute("aria-describedby",Oe),o("div",{class:"field"},o("label",{for:`f-${h}`},F),_,H?o("p",{class:"hint",id:`${h}-hint`},H):null,Le,Me)},v=o("input",{name:"full_name",maxlength:st,autocomplete:"off",value:a.full_name,required:!0}),N=o("select",{name:"rank"},...he.map(h=>o("option",{value:h.key},`${h.title} \\xB7 Tier ${h.tier}`)));N.value=a.rank;let xe=o("p",{class:"hint",id:"rank-desc"}),ce=()=>xe.textContent=ge(N.value).summary;N.addEventListener("change",ce),ce();let Ce=o("input",{name:"dob",type:"date",min:"1900-01-01",max:Tn(),value:a.dob,required:!0}),Ee=o("input",{name:"registered",type:"date",min:"1900-01-01",max:"2100-12-31",value:a.registered,required:!0}),ke=o("input",{name:"renewed",type:"date",min:"1900-01-01",max:"2100-12-31",value:a.renewed??""}),K=o("input",{name:"code",inputmode:"numeric",autocomplete:"off",maxlength:20,value:a.code,required:!0,class:"mono"});K.addEventListener("input",()=>{let h=K.value.replace(/\\D/g,"").slice(0,13);h!==K.value&&(K.value=h)});let Ge=o("button",{type:"button",class:"btn small"},"Generate");Ge.addEventListener("click",()=>{K.value=Pn(),O()});let u=o("p",{class:"hint",id:"expires-note"}),w=o("input",{type:"file",accept:"image/*",name:"photo"}),y=o("input",{type:"range",min:1,max:3,step:.01,value:i.zoom}),S=o("input",{type:"range",min:-1,max:1,step:.01,value:i.x}),E=o("input",{type:"range",min:-1,max:1,step:.01,value:i.y}),W=o("button",{type:"button",class:"btn small"},"Remove photo"),M=o("div",{class:"sliders"},o("label",{},"Zoom",y),o("label",{},"Left / right",S),o("label",{},"Up / down",E)),ee=()=>{M.hidden=!c,W.hidden=!c&&!l},z=()=>{i={zoom:Number(y.value),x:Number(S.value),y:Number(E.value)},d=!0,O()};for(let h of[y,S,E])h.addEventListener("input",z);w.addEventListener("change",async()=>{let h=w.files?.[0],F=++m;if(h){if(te("photo",""),!h.type.startsWith("image/"))return te("photo","Choose a picture file (JPEG, PNG, HEIC\\u2026).");if(h.size>25*1024*1024)return te("photo","That picture is over 25 MB. Choose a smaller one.");try{let _=await gt(h);if(F!==m)return;c=_,l=!1,y.value="1",S.value="0",E.value="0",i={...ue},d=!0,ee(),O()}catch(_){F===m&&te("photo",_ instanceof Error?_.message:"Couldn\'t open that picture.")}}}),W.addEventListener("click",()=>{m++,c=null,l=!1,te("photo",""),d=!0,w.value="",w.focus(),ee(),O()});let q=o("p",{class:"field-error",id:"photo-error",hidden:!0});T.photo=q,w.id="f-photo",w.setAttribute("aria-describedby","photo-hint photo-error");let Ae=o("div",{class:"field"},o("label",{for:"f-photo"},"Photo"),w,o("p",{class:"hint",id:"photo-hint"},"A head-and-shoulders picture works best. You can zoom and move it to fit the frame."),M,W,q);function te(h,F){let _=T[h];if(!_)return;_.textContent=F,_.hidden=!F;let H=document.getElementById(`f-${h}`);H&&(F?H.setAttribute("aria-invalid","true"):H.removeAttribute("aria-invalid"))}let X=()=>({code:K.value,full_name:v.value,rank:N.value,dob:Ce.value,registered:Ee.value,renewed:ke.value||null});function O(){let h=X(),F=V(h.registered);if(F){let H=Fe(F,V(h.renewed));u.textContent=`Expires ${fe(H)}: 6 months after ${h.renewed?"the renewal date":"registration"}.`}else u.textContent="";let _=c?Ze(c,i,p):null;$.draw({...h,full_name:ct(h.full_name)},_,f,b),s({...e,draft:{fields:h,sourceImg:c,crop:i,eurion:f,photoChanged:d,photoBroken:l}})}for(let h of[v,N,Ce,Ee,ke,K])h.addEventListener("input",O);let j=o("input",{type:"password",autocomplete:"new-password",maxlength:128,required:!0}),ne=o("input",{id:"f-pin-again",type:"password",autocomplete:"new-password",maxlength:128,required:!0}),re=o("input",{type:"email",autocomplete:e.mode==="public"?"email":"off",maxlength:254,required:e.mode==="public"}),se=o("button",{type:"submit",class:"btn primary"},n?"Save changes":"Save card"),Ie=o("button",{type:"button",class:"btn"},"Cancel");Ie.addEventListener("click",()=>{s(void 0),history.back()});let R=o("p",{class:"field-error",id:"code-error",hidden:!0});T.code=R,K.id="f-code",K.setAttribute("aria-describedby","code-hint code-error");let ie=o("form",{class:"panel designer-form",novalidate:!0},Ae,P("full_name","Full name",v,"As it should be printed."),P("rank","Rank",N,void 0,xe),P("dob","Date of birth",Ce),P("registered","Registration date",Ee,"Printed as ISSUED."),P("renewed","Renewed on (optional)",ke,void 0,u),o("div",{class:"field"},o("label",{for:"f-code"},"Member number (13 digits)"),o("div",{class:"row"},K,Ge),o("p",{class:"hint",id:"code-hint"},"This is the barcode. You\'ll use it with your PIN or password to open the card."),R),...e.mode==="public"?[P("pin","Choose a PIN or password",j,Yt),o("div",{class:"field"},o("label",{for:"f-pin-again"},"Enter it again"),ne)]:[],...e.mode==="public"?[P("email","Email",re,"We\'ll email you a link and a code to sign in with. If you\'re under 18, ask a parent or guardian first.")]:e.mode==="master-new"?[P("email","Member\'s email (optional)",re,"They\'re sent their member number and a starter PIN. Without it, whoever signs in first with the number chooses the PIN.")]:[],o("div",{class:"actions"},se,Ie),k);ie.addEventListener("submit",h=>{h.preventDefault(),ae(se,async()=>{for(let Z of Object.keys(T))te(Z,"");let F=nn(X(),Je()),_=e.mode==="public"?Fn(j.value,ne.value):"",H=re.value.trim(),Le=n||!H&&e.mode!=="public"||tn(H)?"":"Enter an email address like name@example.com.";if(!F.ok||_||Le)return Pe({...F.ok?{}:F.errors,..._?{pin:_}:{},...Le?{email:Le}:{}});x(k,"Saving\\u2026");let Me=A,Oe=C;try{let Z;if((!n||d)&&(Z=c?await _t(Ze(c,i,p)):null),e.mode==="public"){let qe=await L.create(F.fields,Z??null,j.value,H);if(s(void 0),Oe!==C)return;U("verify",()=>On(qe.card.code,j.value,H),Me===A)}else{let qe=await L.save(n?e.card.code:null,F.fields,n?Z:Z??null,n||!H?void 0:H);if(s(void 0),Oe!==C)return;let Nn=qe.emailed===void 0?"":qe.emailed?` Their sign-in email was sent to ${H}.`:" The sign-in email couldn\'t be sent, so the card has no PIN. Ask them to sign in now and choose one.",Gt=`Saved ${qe.card.full_name}\'s card.${Nn}`;Me===A?(wt=Gt,history.back()):bt?.notify(Gt)}}catch(Z){if(Me!==A||Oe!==C)return;Z instanceof J?(Object.keys(Z.fields).length&&Pe(Z.fields),x(k,Z.message,"error"),Z.status===401&&tt(Oe)):x(k,Z instanceof Error?Z.message:"Couldn\'t save the card.","error")}})});function Pe(h){let F=null;for(let[_,H]of Object.entries(h))H&&(te(_,H),F??=_);F&&document.getElementById(`f-${F}`)?.focus(),x(k,"Please fix the highlighted fields.","error")}let Te=e.mode==="public"?"Design a card":n?`Edit ${e.card.full_name}\'s card`:"New card",Se=h=>{r()&&h.preventDefault()};$e(o("div",{class:"designer"},o("h1",{},Te),o("div",{class:"designer-grid"},ie,o("aside",{class:"preview"},o("h2",{class:"sr-only"},"Preview"),$.el,Mn(h=>{f=h,O()},f),o("p",{class:"hint"},"This is how the card prints: 3.375 \\xD7 2.125 in."))))),window.addEventListener("beforeunload",Se),et=()=>{window.removeEventListener("beforeunload",Se),$.dispose()},ee(),l&&te("photo","The saved photo can\'t be opened. Choose a new picture, or press Remove photo."),$.draw({...a,full_name:ct(a.full_name)},c?Ze(c,i,p):null,f,b),e.draft?O():s(void 0);for(let h of[v,N,Ce,Ee,ke,K,w])h.addEventListener("change",O)}function On(e,t,n){let r=pe(),s=o("input",{id:"email-code",inputmode:"numeric",autocomplete:"one-time-code",maxlength:12,required:!0,class:"mono","aria-describedby":"email-code-hint"}),a=o("button",{type:"submit",class:"btn primary"},"Sign in"),c=o("button",{type:"button",class:"btn"},"Email me a new code"),l=(d,f,m)=>ae(d,async()=>{x(r,f);let p=A;try{let b=await m();if(p!==A)return;if("needCode"in b)return x(r,"Sent. Check your inbox and your spam folder."),s.focus();if(!("role"in b)||b.role!=="member")return U("home",()=>Et(e));de(b.token),C++,je.clear(),Ut(),Y={role:"member",card:b.card},We(),U("card",()=>ze(b.card,void 0,"new"),!0)}catch(b){if(p!==A)return;x(r,b instanceof J?b.message:"Something went wrong.","error"),s.select()}});c.addEventListener("click",()=>{l(c,"Sending\\u2026",()=>L.sendCode(e,t))});let i=o("form",{class:"panel verify",novalidate:!0},o("h1",{},"Check your email"),o("p",{},n?`We sent an email to ${n}. Open its link to sign in, or type the code here.`:"Open the link in the email we sent when this card was made, or type its code here."),o("p",{},"Your member number is ",o("strong",{class:"mono",id:"verify-number"},e),". Write it down: you\'ll sign in with it and your PIN or password."),o("div",{class:"field"},o("label",{for:"email-code"},"6-digit code"),s,o("p",{class:"hint",id:"email-code-hint"},"The code and the link work for 1 hour. If you don\'t see the email, look in your spam folder.")),o("div",{class:"actions"},a,c),r);i.addEventListener("submit",d=>{d.preventDefault();let f=s.value.replace(/\\D/g,"");if(f.length!==6)return x(r,"Enter the 6 digits.","error"),s.focus();l(a,"Checking\\u2026",()=>L.verify(e,t,f))}),$e(i),s.focus()}function mr(e,t){let n=pe(),r=o("input",{type:"file",accept:"image/*",id:"my-photo","aria-describedby":"my-photo-hint"}),s=(k,T)=>o("input",{type:"range",min:k,max:k===1?3:1,step:.01,value:T}),a=s(1,ue.zoom),c=s(-1,ue.x),l=s(-1,ue.y),i=o("div",{class:"sliders",hidden:!0},o("label",{},"Zoom",a),o("label",{},"Left / right",c),o("label",{},"Up / down",l)),d=o("button",{type:"button",class:"btn primary",hidden:!0},"Save photo"),f=document.createElement("canvas"),m=null,p=0,b=()=>Ze(m,{zoom:Number(a.value),x:Number(c.value),y:Number(l.value)},f),$=()=>{i.hidden=d.hidden=!m,t(m?b():null)};for(let k of[a,c,l])k.addEventListener("input",$);return r.addEventListener("change",async()=>{let k=r.files?.[0],T=++p;if(m=null,x(n,""),k)try{if(!k.type.startsWith("image/"))throw new Error("Choose a picture file (JPEG, PNG, HEIC\\u2026).");if(k.size>25*1024*1024)throw new Error("That picture is over 25 MB. Choose a smaller one.");let P=await gt(k);if(T!==p)return;m=P,a.value=String(ue.zoom),c.value=String(ue.x),l.value=String(ue.y)}catch(P){if(T!==p)return;x(n,P instanceof Error?P.message:"Couldn\'t open that picture.","error")}$()}),d.addEventListener("click",()=>ae(d,async()=>{if(!m)return;let k=A,T=C;x(n,"Saving\\u2026");try{let P=await _t(b()),{card:v}=await L.setMyPhoto(P);if(T!==C)return;Y={role:"member",card:v},k===A&&U("card",()=>ze(v,P,"Your photo is on your card."),!0)}catch(P){if(k!==A||T!==C)return;x(n,P instanceof Error?P.message:"Couldn\'t save the photo.","error"),P instanceof J&&P.status===401&&tt(T)}})),o("div",{class:"field photo-panel"},o("label",{for:"my-photo"},e?"Change your photo":"Add your photo"),o("p",{class:"hint",id:"my-photo-hint"},`${e?"":"Your card has no photo yet. "}A head-and-shoulders picture works best. Check how it looks on the card, then press Save photo.`),r,i,d,n)}async function ze(e,t,n="",r=!1){let s=pe(),a=Ye(e),c=Ct("Your card"),l=!1,i=null,d=null,f=Be(e.status),m=()=>c.draw(a,d??i,l,f),p=Fe(V(e.registered),V(e.renewed)),b=e.status==="pending"?"Waiting for approval. The Founder\'s office checks every new card. It isn\'t valid until it\'s approved.":e.status==="rejected"?"This card wasn\'t approved. Ask the Founder\'s office.":"",$=n==="new"?`Card saved. Write down your member number, ${e.code}, and remember your PIN or password: you\'ll need both to open the card again.`:n,k=$||b?o("p",{class:`notice${e.status==="rejected"?" notice-error":""}`,id:"saved-note"},[$,b].filter(Boolean).join(" ")):null,T=o("h1",{},`${e.full_name}\'s card`);if(k&&T.setAttribute("aria-describedby","saved-note"),$e(o("div",{class:"mycard"},T,k,o("div",{class:"card-view"},o("div",{class:"preview"},c.el,Mn(v=>{l=v,m()})),o("section",{class:"panel"},o("h2",{},"Card details"),mr(e.has_photo,v=>{d=v,m()}),o("p",{},"Printed cards are made by the Founder\'s office. Give them your member number to get yours printed."),s,o("dl",{class:"facts"},o("dt",{},"Member number"),o("dd",{class:"mono"},e.code),o("dt",{},"Rank"),o("dd",{},`${ge(e.rank).title} \\xB7 Tier ${ge(e.rank).tier}`),o("dt",{},"Expires"),o("dd",{},fe(p))),o("p",{class:"hint"},"To change anything else on this card, ask the Founder\'s office. Keep your PIN or password private."),_n({summary:"Set a password or change your PIN",min:8,hint:Yt,change:L.changeMyPin}))))),et=c.dispose,m(),r){let v=document.getElementById("my-photo");v.focus({preventScroll:!0}),v.closest(".photo-panel").scrollIntoView({block:"center"})}let P=C;try{let v=t!==void 0?t:e.has_photo?(await L.myPhoto()).photo:null;i=await xt(v),m()}catch(v){if(P!==C)return;x(s,v instanceof J?v.message:"Couldn\'t load the photo.","error"),v instanceof J&&v.status===401&&tt(P)}}function pr(e){let t=Ct("Card"),n=Ye(e),r=Be(e.status),s=pe(),a=o("button",{type:"button",class:"btn"},"Close"),c=o("dialog",{class:"card-dialog","aria-labelledby":"card-dialog-h"},o("h2",{id:"card-dialog-h"},`${e.full_name}\'s card`),t.el,s,a);a.addEventListener("click",()=>c.close()),c.addEventListener("click",l=>{l.target===c&&c.close()}),c.addEventListener("close",()=>{t.dispose(),c.remove()}),yt.append(c),c.showModal(),t.draw(n,null,!1,r),Ue(e).then(l=>xt(l)).then(l=>l&&t.draw(n,l,!1,r)).catch(()=>c.isConnected&&x(s,"Couldn\'t load the photo. Close this and try again.","error"))}async function vt(e=""){let t=pe(),n=o("ul",{class:"card-list","aria-label":"All cards",tabindex:"-1"}),r=o("input",{type:"search",id:"m-search",placeholder:"Name or number",autocomplete:"off"}),s=o("select",{id:"m-rank"},o("option",{value:""},"All ranks"),...he.map(u=>o("option",{value:u.key},u.title))),a=o("select",{id:"m-status"},o("option",{value:""},"All"),o("option",{value:"pending"},"Waiting for approval"),o("option",{value:"approved"},"Approved"),o("option",{value:"rejected"},"Rejected")),c=o("p",{class:"hint","aria-live":"polite"}),l=o("button",{type:"button",class:"waiting-pill",hidden:!0});l.addEventListener("click",()=>{clearTimeout(xe),r.value="",s.value="",a.value="pending",a.focus(),N()});let i={cards:[],matched:0,truncated:!1,rank_counts:{},status_counts:{pending:0,approved:0,rejected:0}},d=new Map,f=new IntersectionObserver(u=>{for(let w of u){if(!w.isIntersecting)continue;let y=[...d.values()].find(S=>S.li===w.target);y&&!y.drawn&&m(y),f.unobserve(w.target)}}),m=u=>{u.drawn=!0;let w=Ye(u.card),y=Be(u.card.status);u.preview.draw(w,null,!1,y),u.card.has_photo&&Ue(u.card).then(S=>xt(S)).then(S=>S&&u.preview.draw(w,S,!1,y)).catch(()=>{})},p=he.map(u=>{let w=o("span",{class:"rank-count"}),y=o("button",{type:"button",class:"rank-tile","aria-pressed":"false"},o("span",{class:"rank-tier"},`Tier ${u.tier}`,o("span",{class:"dot",style:`background:${u.dot}`,"aria-hidden":"true"})),o("span",{class:"rank-title"},u.title),o("span",{class:"rank-summary"},u.summary),w);return y.addEventListener("click",()=>{s.value=s.value===u.key?"":u.key,N()}),{r:u,btn:y,countEl:w}}),b=o("ul",{class:"rank-grid","aria-label":"Ranks"},...p.map(u=>o("li",{},u.btn))),$=()=>{for(let u of p){let w=i.rank_counts[u.r.key]??0;u.countEl.textContent=`${w} member${w===1?"":"s"}`,u.btn.setAttribute("aria-pressed",String(s.value===u.r.key))}},k=(u,w)=>{let y=S=>{let E=o("button",{type:"button",class:S==="approve"?"btn small primary":"btn small danger"},S==="approve"?"Approve":"Reject");return E.addEventListener("click",()=>ae(E,async()=>{if(S==="reject"&&!confirm(`Reject ${u.full_name}\'s card (${u.code})? It stays on the list as rejected until you delete it.`))return;let W=C;try{let M=await L.review(u.code,S).catch(q=>{if(!(q instanceof J&&q.unconfirmed))throw q;return confirm(`${u.full_name} hasn\'t confirmed their email yet. Approve the card anyway?`)?L.review(u.code,S,!0):null});if(!M)return;let ee=D.masterEdit.get(me(u));if(ee&&(D.masterEdit.delete(me(u)),D.masterEdit.set(me(M.card),{...ee,card:M.card})),!n.isConnected||W!==C)return;x(t,`${S==="approve"?"Approved":"Rejected"} ${M.card.full_name}\'s card.`),await N(),(d.get(me(M.card))?.li.querySelector(".actions button")??n).focus()}catch(M){n.isConnected&&ce(M,w,W)}})),E};return u.status==="pending"?[y("approve"),y("reject")]:[y("approve")]},T=u=>{let w=`${u.code}:${u.updated}`,y=d.get(w);if(y)return y;let S=Ct("Card",1),E=pe(),W=Ye(u),M=Fe(V(u.registered),V(u.renewed)),ee=o("button",{type:"button",class:"btn small"},"Edit");ee.addEventListener("click",()=>ae(ee,async()=>{let O=A,j=C,ne=me(u);try{let re=D.masterEdit.get(ne),se=re?null:await Ue(u);if(O!==A)return;U("edit",()=>ve(re??{mode:"master-edit",card:u,photo:se}),!1,ne)}catch(re){O===A&&ce(re,E,j)}}));let z=o("button",{type:"button",class:"btn small danger"},"Delete");z.addEventListener("click",()=>ae(z,async()=>{if(!confirm(`Delete ${u.full_name}\'s card (${u.code})? This can\'t be undone.`))return;let O=C;try{if(v++,await L.remove(u.code),!n.isConnected)return;D.masterEdit.delete(w);let j=i.cards.findIndex(se=>se.code===u.code);i.cards=i.cards.filter(se=>se.code!==u.code),i.matched--,u.status==="approved"&&(i.rank_counts[u.rank]=Math.max(0,(i.rank_counts[u.rank]??1)-1)),i.status_counts[u.status]=Math.max(0,i.status_counts[u.status]-1),d.get(w)?.preview.dispose(),d.delete(w),P(),x(t,`Deleted ${u.full_name}\'s card.`);let ne=i.cards[Math.min(j,i.cards.length-1)];((ne?d.get(`${ne.code}:${ne.updated}`)?.li.querySelector(".actions button"):null)??n).focus(),N()}catch(j){if(!n.isConnected)return;ce(j,E,O),N()}}));let q=o("button",{type:"button",class:"btn small"},"Reset PIN");q.addEventListener("click",()=>ae(q,async()=>{if(!confirm(`Reset the PIN on ${u.full_name}\'s card (${u.code})? They\'re signed out, and whoever signs in next with this number chooses the new PIN.`))return;let O=C;try{await L.resetPin(u.code),n.isConnected&&x(E,"PIN reset. Ask them to sign in now and choose a new one.")}catch(j){n.isConnected&&ce(j,E,O)}}));let Ae=o("button",{type:"button",class:"card-open","aria-label":`Open ${u.full_name}\'s card`},S.el);Ae.addEventListener("click",()=>pr(u));let te=o("li",{class:"card-item"},Ae,o("div",{class:"card-meta"},o("p",{class:"name"},u.full_name,u.status==="approved"?null:o("span",{class:`badge badge-${u.status}`},u.status==="pending"?"Waiting for approval":"Rejected")),o("p",{class:"hint"},o("span",{class:"mono"},u.code),` \\xB7 ${ge(u.rank).title} \\xB7 expires ${fe(M)}`)),o("div",{class:"actions"},...u.status==="approved"?[]:k(u,E),ee,u.status==="approved"?ur(()=>W,()=>Ue(u),E):null,q,z),E),X={li:te,card:u,drawn:!1,preview:S};return d.set(w,X),f.observe(te),X},P=()=>{let u=i.cards.map(E=>T(E).li),w=Array.from(n.children);if(u.length!==w.length||u.some((E,W)=>E!==w[W])){let E=document.activeElement,W=E instanceof HTMLElement&&E!==n&&n.contains(E);n.replaceChildren(...u),W&&document.activeElement!==E&&(E.isConnected?E:n).focus({preventScroll:!0})}let y=i.cards.length;c.textContent=i.truncated?`Showing the first ${y.toLocaleString()} of ${i.matched.toLocaleString()} matching cards. Search to narrow it down.`:`${y} card${y===1?"":"s"}${r.value.trim()||s.value||a.value?" match":""}`;for(let[E,W]of[[Ee,!0],[ke,!1]]){let M=i.truncated?`Download the first ${y.toLocaleString()}`:"Download all";E.textContent=`${M}, ${W?"with":"no"} EURion`}let S=i.status_counts.pending;l.hidden=!S||a.value==="pending",l.textContent=`${S.toLocaleString()} waiting for approval`,$()},v=0,N=async()=>{let u=++v,w=C;try{let y=await L.allCards(r.value.trim(),s.value,a.value);if(u!==v||w!==C)return;i=y,P()}catch(y){u===v&&ce(y,t,w)}},xe=0;r.addEventListener("input",()=>{clearTimeout(xe),xe=window.setTimeout(N,250)}),s.addEventListener("change",()=>{N()}),a.addEventListener("change",()=>{N()});let ce=(u,w,y)=>{y===C&&(x(w,u instanceof Error?u.message:"Something went wrong.","error"),u instanceof J&&u.status===401&&tt(y))},Ce=u=>{let w=o("button",{type:"button",class:u?"btn primary":"btn"},u?"Download all, with EURion":"Download all, no EURion");return w.addEventListener("click",()=>ae(w,async()=>{let y=i.cards.filter(z=>z.status==="approved"),S=i.cards.length-y.length,E=i.truncated?i.matched-i.cards.length:0;if(!y.length)return x(t,S?"None of these cards is approved yet, so there\'s nothing to print.":"No cards to download.","error");let W=C,M=()=>W!==C||!t.isConnected,ee=async z=>{try{return await Ln(await Ue(z))}catch(q){if(q instanceof J&&q.status===404)return null;throw q}};try{let z=0;x(t,`Getting photos\\u2026 0 of ${y.length}`);let q=await dr(y,6,async R=>{let ie=await ee(R);return z++,!M()&&(z%5===0||z===y.length)&&x(t,`Getting photos\\u2026 ${z} of ${y.length}`),ie},M);if(M())return;let Ae=await L.lookup(y.map(R=>R.code));if(M())return;let te=new Map(Ae.cards.map(R=>[R.code,R])),X=[],O=[],j=[];for(let[R,ie]of y.entries()){let Pe=te.get(ie.code);if(Pe&&Pe.status!=="approved"){j.push(Pe);continue}let Te=Pe,Se=q[R]??null;Te&&Se&&Te.updated!==ie.updated&&(Se=await ee(Te)),!Te||!Se?O.push(ie):X.push({card:Te,photo:Se})}if(M())return;let ne=O.map(R=>R.full_name).join(", ");if(!X.length){let R=[O.length?`${ne} no longer found (deleted, or given a new number)`:"",j.length?`${j.map(ie=>ie.full_name).join(", ")} no longer approved`:""].filter(Boolean);return x(t,`No cards to download: ${R.join("; ")}.`,"error")}x(t,"Making the PDF\\u2026");let re=new Set(X.filter(R=>R.photo.bad).map(R=>R.card.code)),se=await bn(X.map(R=>In(Ye(R.card),R.photo.bytes)),{eurion:u,onBadPhoto:R=>re.add(R)});if(M())return;An(se,`CAP-cards-${X.length}${u?"-eurion":""}.pdf`);let Ie=X.filter(R=>re.has(R.card.code)).map(R=>R.card.full_name);x(t,`Downloaded ${X.length.toLocaleString()} card${X.length===1?"":"s"}, 8 per page.`+(E?` ${E.toLocaleString()} more matching card${E===1?" isn\'t":"s aren\'t"} in it: search or pick a rank to print the rest.`:"")+(S+j.length?` Left out because not approved: ${(S+j.length).toLocaleString()}.`:"")+(O.length?` No longer found (deleted, or given a new number), so left out: ${ne}.`:"")+(Ie.length?` These photos couldn\'t be printed, so their frames are empty: ${Ie.join(", ")}.`:""),Ie.length||O.length||E?"error":"info")}catch(z){M()||ce(z,t,W)}})),w},Ee=Ce(!0),ke=Ce(!1),K=o("button",{type:"button",class:"btn primary"},"New card");K.addEventListener("click",()=>U("edit",()=>ve(D.masterNew??{mode:"master-new"}),!1,"new")),$e(o("div",{class:"master"},o("h1",{},"All cards"),o("div",{class:"toolbar panel"},o("div",{class:"field"},o("label",{for:"m-search"},"Search"),r),o("div",{class:"field"},o("label",{for:"m-rank"},"Rank"),s),o("div",{class:"field"},o("label",{for:"m-status"},"Status"),a),o("div",{class:"actions"},K,Ee,ke),l,c,t),n,o("details",{class:"panel ranks-panel",open:!0},o("summary",{},"Ranks"),b),_n({summary:"Change the master PIN",min:12,hint:"At least 12 characters. Mixing letters, numbers and dashes is good.",change:L.changePin})));let Ge={notify(u){x(t,u),N()}};bt=Ge,et=()=>{bt===Ge&&(bt=null),clearTimeout(xe),f.disconnect();for(let u of d.values())u.preview.dispose()},e&&x(t,e),await N()}var Yt="At least 8 characters. Letters, numbers and dashes are all fine.";function Fn(e,t){return e.length<8?"Use at least 8 characters.":e===t?"":"The two don\'t match."}function _n(e){let t=pe(),n=o("input",{id:"pin-current",type:"password",autocomplete:"current-password",maxlength:128,required:!0}),r=o("input",{id:"pin-next",type:"password",autocomplete:"new-password",minlength:e.min,maxlength:128,required:!0,"aria-describedby":"pin-next-hint"}),s=o("input",{id:"pin-again",type:"password",autocomplete:"new-password",maxlength:128,required:!0}),a=o("button",{type:"submit",class:"btn primary"},"Save"),c=o("form",{novalidate:!0},o("div",{class:"field"},o("label",{for:"pin-current"},"Current PIN or password"),n),o("div",{class:"field"},o("label",{for:"pin-next"},"New PIN or password"),r,o("p",{class:"hint",id:"pin-next-hint"},e.hint)),o("div",{class:"field"},o("label",{for:"pin-again"},"Enter it again"),s),o("div",{class:"actions"},a),t);return c.addEventListener("submit",l=>{l.preventDefault(),ae(a,async()=>{if(r.value.length<e.min)return x(t,`Use at least ${e.min} characters.`,"error");if(r.value!==s.value)return x(t,"The two don\'t match.","error");let i=C;try{let{token:d}=await e.change(n.value,r.value);if(i!==C)return;de(d),c.reset(),x(t,"Saved. Use the new one next time.")}catch(d){if(i!==C)return;x(t,d instanceof Error?d.message:"Couldn\'t save it.","error"),d instanceof J&&d.status===401&&!d.fields.current&&tt(i)}})}),o("details",{class:"panel pin-panel"},o("summary",{},e.summary),c)}var fr="https://home.capgov.workers.dev/",Dt="cap-cards-verifier",Qe=location.pathname.startsWith("/cards/"),Sn="cap-cards-open";async function Wt(){if(Qe)return location.assign("/#enter-cards");let e=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,""),n=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(e)))].map(r=>r.toString(16).padStart(2,"0")).join("");sessionStorage.setItem(Dt,e),location.assign(`${fr}#to=cards&c=${n}`)}async function hr(){let e=new URLSearchParams(location.hash.slice(1)),t=e.get("pass");if(!t&&!e.has("cap"))return"";if(history.replaceState(history.state,"","./"),!t)return Re()||await Wt(),"";try{let n=sessionStorage.getItem(Dt)??"";sessionStorage.removeItem(Dt);let r=await L.sso(t,n);return de(r.token),C++,""}catch(n){return n instanceof Error?n.message:"Couldn\'t sign you in. Please try again."}}async function gr(e){history.replaceState(history.state,"","./");try{let t=await L.photoLink(e);return de(t.token),C++,""}catch(t){return t instanceof Error?t.message:"Couldn\'t open that link. Please try again."}}var Ht=null;function zt(){return Ht??=br().finally(()=>Ht=null),Ht}async function br(){Ft(),Qe&&!Re()&&de("bureau");let e=Qe?sessionStorage.getItem(Sn):null;sessionStorage.removeItem(Sn);let t=new URLSearchParams(location.hash.slice(1)).get("photo"),n=new URLSearchParams(location.hash.slice(1)).has("cap"),r=t?await gr(t):await hr();if(Re()){let s=C,a=A;try{let c=await L.me();return s!==C?void 0:(Y=c.role==="master"?{role:"master"}:{role:"member",card:c.card},We(),a!==A?$n(history.state):c.role==="master"?(U("master",()=>vt(),!0),e?await yr(e):void 0):U("card",()=>ze(c.card,void 0,"",!!t&&!r),!0))}catch(c){if(s!==C)return;if(c instanceof J&&(c.status===401||c.status===403)){if(de(null),Qe&&n)return await Wt()}else{let l=o("button",{type:"button",class:"btn primary",onclick:()=>{zt()}},"Try again"),i=o("button",{type:"button",class:"btn",onclick:jt},"Use a different number");$e(o("div",{class:"panel"},o("h1",{},"Can\'t reach the card office"),o("p",{},c instanceof Error?c.message:"Please try again."),o("div",{class:"actions"},l,i)));return}}}We(),U("home",()=>Et("",r),!0),e==="design"&&U("design",()=>ve({mode:"public"}))}async function yr(e){if(!it.test(e))return U("edit",()=>ve({mode:"master-new"}),!1,"new");let t=A,[n]=(await L.lookup([e])).cards,r=n?.has_photo?await Ue(n):null;n&&t===A&&U("edit",()=>ve({mode:"master-edit",card:n,photo:r}),!1,me(n))}Qe&&(document.querySelector(".brand-sub").textContent="Bureau of Information",document.querySelector(".brand").href="/",document.querySelector(".top-nav").prepend(o("a",{class:"top-link",href:"/"},"Bureau")));zt();\n';
var APP_CSS = ':root{color-scheme:light dark;--bg: #f4f1e8;--panel: #ffffff;--soft: #faf8f2;--ink: #17203a;--mute: #586178;--line: #ddd6c5;--field-line: #857d6d;--navy: #102a5c;--gold: #d6aa3a;--pri: #1d4593;--pri-ink: #ffffff;--info-bg: #e9eefa;--info-line: #b9c8e8;--warn: #6b4e00;--warn-bg: #fbefd9;--warn-line: #e7c96b;--bad: #b3261e;--bad-bg: #fbe4e1;--bad-line: #e3b4ae;--focus: #0b57d0;--shadow: 0 1px 2px rgb(16 42 92 / .06), 0 6px 24px rgb(16 42 92 / .07);--serif: Tinos, "Times New Roman", Times, serif;--radius: 14px}@media(prefers-color-scheme:dark){:root{--bg: #0a1430;--panel: #12224a;--soft: #0f1d40;--ink: #e7ecf6;--mute: #a9b4cb;--line: #2b3d6b;--field-line: #6f82b3;--pri: #8db0ff;--pri-ink: #0a1430;--info-bg: #1a2f63;--info-line: #3a5291;--warn: #f3bd5c;--warn-bg: #3a2c10;--warn-line: #7a5d22;--bad: #ff9a90;--bad-bg: #431b1b;--bad-line: #7d3a36;--focus: #ffd84d;--shadow: 0 1px 2px rgb(0 0 0 / .3), 0 8px 28px rgb(0 0 0 / .25)}}*{box-sizing:border-box}[hidden]{display:none!important}html{-webkit-text-size-adjust:100%}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 Arimo,Helvetica Neue,Helvetica,Arial,sans-serif;min-height:100vh;display:flex;flex-direction:column}.wrap{width:100%;max-width:1180px;margin:0 auto;padding:0 max(16px,4vw)}main.wrap{flex:1;padding-top:28px;padding-bottom:40px;outline:none}h1,h2{font-family:var(--serif)}h1{font-size:clamp(1.875rem,4.2vw,2.75rem);line-height:1.2;margin:0 0 8px;outline:none;overflow-wrap:anywhere}h2{font-size:1.5rem;line-height:1.2;margin:0 0 12px}p{margin:0 0 12px}.lede{color:var(--mute);margin-bottom:24px;max-width:60ch}.mono,input.mono{font-family:Cousine,Courier New,monospace;letter-spacing:.06em}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}.skip{position:absolute;left:-999px;top:8px;background:var(--panel);color:var(--ink);padding:8px 12px;border-radius:8px;z-index:10}.skip:focus{left:8px}:focus-visible{outline:3px solid var(--focus);outline-offset:2px}h1[tabindex="-1"]:focus-visible{outline:none}.top{background:var(--navy);color:#fff;border-bottom:3px solid var(--gold)}.top-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:68px}.brand{display:inline-flex;align-items:center;gap:12px;color:inherit;text-decoration:none}.brand svg{flex:none}.brand-text{display:flex;flex-direction:column;line-height:1.1}.brand-name{font-family:var(--serif);font-weight:700;font-size:21px;letter-spacing:.01em}.brand-sub{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#d9c48a}@media(max-width:520px){.brand-name{font-size:18px}}.top :focus-visible{outline-color:#ffd84d}.top-nav{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:4px 16px}.top-link{display:inline-flex;align-items:center;min-height:44px;color:inherit;font-weight:700;text-underline-offset:4px}@media(max-width:520px){.top-row{flex-wrap:wrap;gap:0 12px;padding-block:10px 4px}.top-nav{width:100%;justify-content:flex-start}.top-nav .btn{margin-left:auto}}.top-link:hover{text-decoration-thickness:2px}.foot{border-top:1px solid var(--line);color:var(--mute);font-size:14px}.foot p{margin-block:0;padding-block:18px}.verify{max-width:560px}.panel{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);padding:20px}.field{display:flex;flex-direction:column;gap:6px;margin-bottom:16px}.field>label,.sliders label{font-weight:700;font-size:.95rem}input:not([type=checkbox]):not([type=range]):not([type=file]),select{font:inherit;color:inherit;background:var(--soft);border:1px solid var(--field-line);border-radius:8px;padding:10px 12px;min-height:44px;width:100%}input[type=file]{font:inherit;max-width:100%}input[aria-invalid=true],select[aria-invalid=true]{border-color:var(--bad);box-shadow:0 0 0 1px var(--bad)}.hint{color:var(--mute);font-size:.88rem;margin:0}.field-error{color:var(--bad);font-size:.9rem;font-weight:700;margin:0}.row{display:flex;flex-wrap:wrap;gap:8px;align-items:stretch}.row input{flex:1 1 15ch}.sliders{display:grid;gap:8px}.sliders label{display:grid;grid-template-columns:7.5em 1fr;align-items:center;gap:10px;font-weight:400}.sliders input{width:100%;accent-color:var(--pri)}.toggle{display:inline-flex;align-items:center;gap:8px;margin:12px 0 6px;font-weight:700;cursor:pointer}.toggle input{width:20px;height:20px;accent-color:var(--pri)}.btn{font:inherit;font-weight:700;display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 16px;border-radius:8px;cursor:pointer;border:1px solid var(--field-line);background:var(--panel);color:var(--ink)}.btn:hover{background:var(--info-bg)}.btn.primary{background:var(--pri);border-color:var(--pri);color:var(--pri-ink)}.btn.primary:hover{filter:brightness(1.08)}.btn.small{min-height:40px;padding:6px 12px;font-size:.92rem}.btn.danger{border-color:var(--bad);color:var(--bad)}.btn.danger:hover{background:var(--bad-bg)}.btn.ghost{background:transparent;color:#fff;border-color:#ffffff73}.btn.ghost:hover{background:#ffffff14}.btn:disabled,.btn[aria-disabled=true]{opacity:.6;cursor:progress}.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.status{min-height:1.5em;margin:12px 0 0;font-size:.95rem}.status.error{color:var(--bad);font-weight:700}.status:empty{margin:0;min-height:0}.notice{background:var(--info-bg);border:1px solid var(--info-line);border-radius:10px;padding:10px 14px;margin:0 0 16px}.notice-error{background:var(--bad-bg);border-color:var(--bad-line);color:var(--bad)}.badge{display:inline-block;margin-left:8px;padding:1px 8px;border-radius:999px;font-size:.78rem;font-weight:700;vertical-align:middle}.badge-pending{background:var(--warn-bg);color:var(--warn);border:1px solid var(--warn-line)}.badge-rejected{background:var(--bad-bg);color:var(--bad);border:1px solid var(--bad-line)}.waiting-pill{font:inherit;font-weight:700;justify-self:start;align-self:start;min-height:40px;padding:6px 14px;border-radius:999px;cursor:pointer;background:var(--warn-bg);color:var(--warn);border:1px solid var(--warn-line)}.waiting-pill:hover{border-color:currentColor}.linklike{font:inherit;color:var(--pri);background:none;border:0;padding:0;text-decoration:underline;cursor:pointer;font-weight:700;min-height:24px}.home-grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));align-items:start}.card-canvas{display:block;width:100%;aspect-ratio:243 / 153;filter:drop-shadow(0 10px 18px rgba(24,36,31,.22))}.card-open{display:block;width:100%;padding:0;border:0;border-radius:12px;background:none;cursor:zoom-in}.card-dialog{width:min(94vw,760px,calc((100vh - 190px) * 243 / 153));min-width:min(94vw,300px);padding:0;border:0;background:none;color:inherit;overflow:visible}.card-dialog::backdrop{background:#060e22d6}.card-dialog h2{color:#fff;overflow-wrap:anywhere}.card-dialog .btn{margin-top:16px}.card-dialog .status.error{color:#ffc9c3}.designer-grid{display:grid;gap:20px;grid-template-columns:minmax(0,1fr)}.designer .preview{order:-1}@media(min-width:880px){.designer-grid{grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);align-items:start}.designer .preview{order:0;position:sticky;top:16px}}.card-view{display:grid;gap:20px;grid-template-columns:minmax(0,1fr);align-items:start}@media(min-width:880px){.card-view{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)}}.facts{display:grid;grid-template-columns:auto 1fr;gap:4px 16px;margin:16px 0}.facts dt{color:var(--mute)}.facts dd{margin:0;font-weight:700}.toolbar{display:grid;gap:0 16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));align-items:end;margin-bottom:16px}.toolbar .actions,.toolbar .hint,.toolbar .status,.toolbar .waiting-pill{grid-column:1 / -1}.toolbar .actions{margin-bottom:8px}.card-list{list-style:none;padding:0;margin:0 0 20px;display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr))}.card-item{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:14px;display:flex;flex-direction:column;gap:10px}.card-item .name{font-weight:700;margin:0;overflow-wrap:anywhere}.card-item .actions .actions{display:contents}.ranks-panel{margin-bottom:16px}.ranks-panel summary,.pin-panel summary{cursor:pointer;font-weight:700;min-height:32px}.rank-grid{list-style:none;padding:0;margin:16px 0 0;display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr))}.rank-tile{width:100%;height:100%;text-align:left;font:inherit;color:inherit;cursor:pointer;display:flex;flex-direction:column;gap:6px;padding:16px;border-radius:12px;background:var(--panel);border:1px solid var(--line)}.rank-tile:hover{border-color:var(--pri)}.rank-tile[aria-pressed=true]{border-color:var(--pri);box-shadow:0 0 0 2px var(--pri)}.rank-tier{display:flex;justify-content:space-between;align-items:center;font-size:.78rem;letter-spacing:.2em;text-transform:uppercase;color:var(--mute)}.rank-tier .dot{width:10px;height:10px;border-radius:50%}.rank-title{font-size:1.15rem;font-weight:700}.rank-summary{color:var(--mute);font-size:.92rem}.rank-count{font-size:.9rem}.pin-panel summary{cursor:pointer;font-weight:700;min-height:32px}.pin-panel form{margin-top:16px;max-width:420px}@media(prefers-reduced-motion:no-preference){.btn{transition:background-color .15s ease}}\n';
var FAVICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="31" fill="#102a5c"/><circle cx="32" cy="32" r="27" fill="none" stroke="#d6aa3a" stroke-width="2.4"/><circle cx="32" cy="32" r="21.5" fill="none" stroke="#d6aa3a" stroke-width="1" stroke-dasharray="1.6 2.4"/><polygon fill="#d6aa3a" points="32.00,19.00 35.00,27.87 44.36,27.98 36.85,33.58 39.64,42.52 32.00,37.10 24.36,42.52 27.15,33.58 19.64,27.98 29.00,27.87"/></svg>';

// src/worker.ts
var LIMITS = {
  /** Wrong member numbers / PINs per address per window. */
  failWindowMs: 15 * 60 * 1e3,
  maxFails: 10,
  /** Wrong PINs per card per window, from all addresses together. */
  maxPinFails: 5,
  /** Cards one address may create per 24 hours, and all public visitors together per UTC day. */
  madeWindowMs: 24 * 3600 * 1e3,
  maxMade: 20,
  maxMadeGlobal: 300,
  /** Photo bytes (base64) all public cards together may add per UTC day. */
  maxMadeBytes: 4e7,
  /**
   * Public cards stop once the database is this big, well under the Free plan's 500 MB, so sign-ins
   * (which record every try) and the master's edits and deletes keep working.
   */
  publicDbBytes: 4e8,
  maxBodyBytes: 2e6,
  /** Cards returned by one master search. */
  listLimit: 1e3
};
var HttpError = class extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
  status;
  extra;
  static {
    __name(this, "HttpError");
  }
};
var SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "geolocation=(), microphone=(), payment=()"
};
var CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join("; ");
var worker_default = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (env.MOVED_TO && (pathname === "/" || pathname === "/index.html")) return Response.redirect(env.MOVED_TO, 302);
    return respond(request, env);
  }
};
var Bureau = class extends WorkerEntrypoint {
  static {
    __name(this, "Bureau");
  }
  async fetch(request) {
    const headers = new Headers(request.headers);
    const ref = headers.get("X-Cap-Ref");
    headers.delete("X-Cap-Ref");
    if (ref && this.env.SESSION_KEY && !await tokenOf(request, this.env)) headers.set("Authorization", `Bearer ${await signToken({ role: "bureau", ref }, this.env.SESSION_KEY)}`);
    return respond(new Request(request, { headers }), this.env);
  }
};
async function respond(request, env) {
  try {
    return await route(request, env);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message, ...err.extra }, err.status);
    console.error("Unhandled error", err instanceof Error ? err.stack : err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}
__name(respond, "respond");
async function route(request, env) {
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
__name(route, "route");
function rateKey(ip) {
  const addr = ip.trim().toLowerCase();
  if (!addr.includes(":")) return addr;
  const [head = "", tail = ""] = addr.split("::", 2);
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const last = t.length ? t[t.length - 1] : h[h.length - 1] ?? "";
  if (last.includes(".")) return last;
  const zeros = addr.includes("::") ? Array(Math.max(0, 8 - h.length - t.length)).fill("0") : [];
  const groups = [...h, ...zeros, ...t].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, ""));
  return `${groups.join(":")}::/64`;
}
__name(rateKey, "rateKey");
async function recordTry(env, table, key, windowMs, max) {
  const col = table === "pin_fails" ? "card_id" : "ip";
  const now = Date.now();
  let rows;
  try {
    rows = await env.DB.batch([
      env.DB.prepare(`DELETE FROM ${table} WHERE at < ?`).bind(now - Math.max(windowMs, 24 * 3600 * 1e3)),
      env.DB.prepare(
        `INSERT INTO ${table} (${col}, at) SELECT ?1, ?2
         WHERE (SELECT COUNT(*) FROM (SELECT 1 FROM ${table} WHERE ${col} = ?1 AND at > ?3 LIMIT ?4)) < ?4
         RETURNING rowid AS id`
      ).bind(key, now, now - windowMs, max)
    ]);
  } catch (err) {
    console.error(`Couldn't record a try in ${table}`, err instanceof Error ? err.message : err);
    throw new HttpError(503, "The card office is busy. Please try again later.");
  }
  const inserted = rows[1].results[0];
  if (!inserted) return null;
  return {
    dbBytes: Number(rows[1].meta?.size_after) || 0,
    async release() {
      await env.DB.prepare(`DELETE FROM ${table} WHERE rowid = ?`).bind(inserted.id).run();
    }
  };
}
__name(recordTry, "recordTry");
async function guardedTry(env, key) {
  const attempt = await recordTry(env, "fails", key, LIMITS.failWindowMs, LIMITS.maxFails);
  if (!attempt) throw new HttpError(429, "Too many wrong tries. Please wait 15 minutes and try again.");
  return attempt;
}
__name(guardedTry, "guardedTry");
async function bookToday(env, bytes, cards = 1) {
  const day = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const [, booked] = await env.DB.batch([
    env.DB.prepare("DELETE FROM daily WHERE day < ?").bind(day),
    env.DB.prepare(
      `INSERT INTO daily (day, cards, bytes) VALUES (?1, ?5, ?2)
       ON CONFLICT (day) DO UPDATE SET cards = cards + ?5, bytes = bytes + excluded.bytes
       WHERE cards + ?5 <= ?3 AND bytes + excluded.bytes <= ?4
       RETURNING cards`
    ).bind(day, bytes, LIMITS.maxMadeGlobal, LIMITS.maxMadeBytes, cards)
  ]);
  if (!booked.results.length) return null;
  return async () => {
    await env.DB.prepare("UPDATE daily SET cards = max(cards - ?, 0), bytes = max(bytes - ?, 0) WHERE day = ?").bind(cards, bytes, day).run();
  };
}
__name(bookToday, "bookToday");
async function login(env, key, input) {
  const code = digitsOnly(input.code);
  if (code.length !== 13) throw new HttpError(400, "Enter the 13-digit member number.");
  const attempt = await guardedTry(env, key);
  if (safeEqual(code, env.ADMIN_CODE)) {
    const pin = typeof input.pin === "string" ? input.pin : "";
    if (!pin) {
      await attempt.release();
      return json({ needPin: true });
    }
    const stored2 = await getMeta(env, "pin");
    if (!stored2) throw new HttpError(503, "The master PIN hasn't been set up.");
    if (!await checkPin(pin, stored2)) throw new HttpError(401, "That PIN isn't right.");
    await attempt.release();
    const pinVer = await getPinVer(env);
    return json({ role: "master", token: await signToken({ role: "master", pinVer }, env.SESSION_KEY) });
  }
  const card = await getCard(env, code);
  if (!card) throw new HttpError(404, "No card has that number. Check the 13 digits.");
  const { id, pin: stored, unverified } = await cardPin(env, code);
  const given = typeof input.pin === "string" ? input.pin : "";
  if (!stored) {
    if (input.newPin === void 0) {
      await attempt.release();
      return json({ needNewPin: true });
    }
    const tag = await firstPin(env, id, checkNewPin(input.newPin, code, "newPin"));
    const wait2 = tag && unverified ? await emailGate(env, id, input) : null;
    await attempt.release();
    if (wait2) return wait2;
    if (!tag) throw new HttpError(409, "A PIN was just chosen for this card. Enter that PIN.", { needPin: true });
    return json({ role: "member", token: await signToken({ role: "member", id, tag }, env.SESSION_KEY), card });
  }
  if (!given) {
    await attempt.release();
    return json({ needPin: true });
  }
  await checkMemberPin(env, id, given, stored.hash);
  const wait = unverified ? await emailGate(env, id, input) : null;
  await attempt.release();
  if (wait) return wait;
  return json({ role: "member", token: await signToken({ role: "member", id, tag: stored.tag }, env.SESSION_KEY), card });
}
__name(login, "login");
async function emailGate(env, id, input) {
  if (!env.HOME) throw new HttpError(503, "Sign-in isn't set up yet.");
  if (typeof input.emailCode === "string" && input.emailCode) {
    if (!await env.HOME.verifyCode(id, digitsOnly(input.emailCode))) {
      const msg = "That code isn't right or has run out. Check it, or get a new one.";
      throw new HttpError(401, msg, { needCode: true, fields: { emailCode: msg } });
    }
    await env.DB.prepare("UPDATE cards SET unverified = 0 WHERE card_id = ?").bind(id).run();
    return null;
  }
  if (input.sendCode === true) emailedOrThrow(await env.HOME.sendCode(id), { needCode: true });
  return json({ needCode: true, sent: input.sendCode === true });
}
__name(emailGate, "emailGate");
function emailedOrThrow(result, extra = {}) {
  if (result === "limit") throw new HttpError(429, "That's all the emails we can send today. Please try again tomorrow.", extra);
  if (result !== "sent") throw new HttpError(502, "We couldn't send an email to that address. Check it and try again.", extra);
}
__name(emailedOrThrow, "emailedOrThrow");
async function cardPin(env, code) {
  const read = /* @__PURE__ */ __name(() => env.DB.prepare("SELECT c.card_id, c.unverified, p.hash, p.tag FROM cards c LEFT JOIN pins p ON p.card_id = c.card_id WHERE c.code = ?").bind(code).first(), "read");
  let row = await read();
  if (row && !row.card_id) {
    await env.DB.prepare("UPDATE cards SET card_id = ? WHERE code = ? AND card_id IS NULL").bind(randomId(), code).run();
    row = await read();
  }
  if (!row?.card_id) throw new HttpError(404, "No card has that number. Check the 13 digits.");
  return { id: row.card_id, pin: row.hash && row.tag ? { hash: row.hash, tag: row.tag } : null, unverified: !!row.unverified };
}
__name(cardPin, "cardPin");
async function firstPin(env, id, pin) {
  const tag = randomId();
  const row = await env.DB.prepare(
    `INSERT INTO pins (card_id, hash, tag, updated) SELECT ?1, ?2, ?3, ?4
     WHERE EXISTS (SELECT 1 FROM cards WHERE card_id = ?1) ON CONFLICT (card_id) DO NOTHING RETURNING tag`
  ).bind(id, await hashPin(pin), tag, Date.now()).first();
  return row ? tag : null;
}
__name(firstPin, "firstPin");
async function checkMemberPin(env, id, pin, hash, field = "pin") {
  const attempt = await recordTry(env, "pin_fails", id, LIMITS.failWindowMs, LIMITS.maxPinFails);
  if (!attempt) throw new HttpError(429, "Too many wrong tries for this card. Please wait 15 minutes and try again.");
  if (!await checkPin(pin, hash)) throw new HttpError(401, "That PIN or password isn't right.", { fields: { [field]: "That PIN or password isn't right." } });
  await attempt.release();
}
__name(checkMemberPin, "checkMemberPin");
var COMMON = /^(pass-?word|passw0rd|qwerty(uiop)?|letmein|iloveyou|welcome|abcd*|admin)[\d!.]*$/i;
function checkNewPin(v, code, field) {
  const pin = typeof v === "string" ? v : "";
  const problem = pin.length < MEMBER_PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH ? `Choose a PIN or password of ${MEMBER_PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} characters.` : digitsOnly(pin) && code.includes(digitsOnly(pin)) ? "Choose one that isn't part of your member number." : /^(.)\1*$/.test(pin) || "01234567890123456789".includes(pin) || "98765432109876543210".includes(pin) || COMMON.test(pin) ? "That is too easy to guess. Choose another." : "";
  if (problem) throw new HttpError(400, problem, { fields: { [field]: problem } });
  return pin;
}
__name(checkNewPin, "checkNewPin");
function starterPin(code) {
  for (; ; ) {
    const pin = [...crypto.getRandomValues(new Uint8Array(32))].filter((b) => b < 250).slice(0, 8).map((b) => b % 10).join("");
    try {
      return checkNewPin(pin, code, "pin");
    } catch {
    }
  }
}
__name(starterPin, "starterPin");
async function changeMyPin(env, key, s, input) {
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
  const row = await env.DB.prepare("UPDATE pins SET hash = ?, tag = ?, updated = ? WHERE card_id = ? AND tag = ? RETURNING tag").bind(await hashPin(next), tag, Date.now(), s.id, stored.tag).first();
  if (!row) throw new HttpError(401, "Your PIN was changed somewhere else. Please sign in again.");
  return json({ token: await signToken({ role: "member", id: s.id, tag }, env.SESSION_KEY) });
}
__name(changeMyPin, "changeMyPin");
async function resetPin(env, input) {
  const code = digitsOnly(input.code);
  const { id } = await cardPin(env, code);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM pins WHERE card_id = ?").bind(id),
    env.DB.prepare("UPDATE cards SET unverified = 0 WHERE card_id = ?").bind(id),
    // the email goes too, so the master vouches instead
    env.DB.prepare("DELETE FROM pin_fails WHERE card_id = ?").bind(id)
  ]);
  await forget(env, id);
  return json({ reset: code });
}
__name(resetPin, "resetPin");
function randomId() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(randomId, "randomId");
async function sessionCard(env, s) {
  const cols = CARD_COLUMNS.split(", ").map((c) => `c.${c}`).join(", ");
  const row = await env.DB.prepare(`SELECT ${cols} FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ?1 AND (?2 IS NULL OR p.tag = ?2)`).bind(s.id, s.tag).first();
  if (!row) throw new HttpError(401, "Your sign-in has ended. Please enter your member number again.");
  return toRecord(row);
}
__name(sessionCard, "sessionCard");
async function capSignIn(env, key, input) {
  if (!env.HOME) throw new HttpError(503, "Sign in with CAP isn't set up yet.");
  const attempt = await guardedTry(env, key);
  const got = await env.HOME.redeem("cards", String(input.pass ?? ""), String(input.verifier ?? ""));
  if (!got) throw new HttpError(401, "That sign-in link has run out. Press Sign in with CAP again.");
  await attempt.release();
  const card = await sessionCard(env, { id: got.card_id, tag: null });
  return json({ role: "member", token: await signToken({ role: "cap", ref: got.ref }, env.SESSION_KEY), card });
}
__name(capSignIn, "capSignIn");
async function logout(request, env) {
  const s = await tokenOf(request, env);
  if (s?.role === "cap" || s?.role === "bureau") await env.HOME?.end(SITE[s.role], s.ref);
  return json({ ok: true });
}
__name(logout, "logout");
var SITE = { cap: "cards", bureau: "information" };
async function tokenOf(request, env) {
  const auth = request.headers.get("Authorization") ?? "";
  return auth.startsWith("Bearer ") ? verifyToken(auth.slice(7), env.SESSION_KEY) : null;
}
__name(tokenOf, "tokenOf");
async function session(request, env) {
  const s = await tokenOf(request, env);
  if (!s) throw new HttpError(401, "Please enter your member number again.");
  if (s.role === "cap" || s.role === "bureau") {
    const who = await env.HOME?.check(SITE[s.role], s.ref);
    if (!who) throw new HttpError(401, "Your CAP sign-in has ended. Please sign in again.");
    if (who.master) return { role: "master", pinVer: await getPinVer(env) };
    return { role: "member", id: who.card_id, tag: null };
  }
  if (s.role === "master" && s.pinVer !== await getPinVer(env)) {
    throw new HttpError(401, "The master PIN was changed. Please sign in again.");
  }
  return s;
}
__name(session, "session");
async function master(request, env) {
  const s = await session(request, env);
  if (s.role !== "master") throw new HttpError(403, "Only the master login can do that.");
}
__name(master, "master");
async function me(env, s) {
  if (s.role === "master") return json({ role: "master" });
  return json({ role: "member", card: await sessionCard(env, s) });
}
__name(me, "me");
async function myPhoto(env, s) {
  if (s.role !== "member") throw new HttpError(400, "Use the card list to see photos.");
  return json({ photo: await getPhoto(env, (await sessionCard(env, s)).code) });
}
__name(myPhoto, "myPhoto");
async function photoLinkSignIn(env, key, input) {
  const attempt = await guardedTry(env, key);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(input.token ?? ""))));
  const hash = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  const row = await env.DB.prepare("SELECT l.card_id, p.tag FROM photo_links l JOIN pins p ON p.card_id = l.card_id AND p.epoch = l.epoch WHERE l.hash = ? AND l.until > ?").bind(hash, Date.now()).first();
  if (!row) throw new HttpError(401, "That photo link has run out. Sign in with your member number to change your photo.");
  const who = { role: "member", id: row.card_id, tag: row.tag };
  const card = await sessionCard(env, who);
  await attempt.release();
  return json({ role: "member", token: await signToken(who, env.SESSION_KEY), card });
}
__name(photoLinkSignIn, "photoLinkSignIn");
async function setMyPhoto(env, key, s, input) {
  if (s.role !== "member") throw new HttpError(400, "Use Edit in the card list to change photos.");
  await sessionCard(env, s);
  const photo = checkPhoto(input.photo);
  if (!photo) throw new HttpError(400, "Choose a photo first.", { fields: { photo: "Choose a photo first." } });
  const made = await recordTry(env, "made", key, LIMITS.madeWindowMs, LIMITS.maxMade);
  if (!made) throw new HttpError(429, "You've changed photos a lot today. Please try again tomorrow.");
  if (made.dbBytes > LIMITS.publicDbBytes) throw new HttpError(507, "The card office is full. Please tell the Founder's office.");
  if (!await bookToday(env, photo.length, 0)) throw new HttpError(429, "The card office has taken all the photos it can today. Please try again tomorrow.");
  await env.DB.batch([
    env.DB.prepare("UPDATE cards SET has_photo = 1, updated = ? WHERE card_id = ?").bind(Date.now(), s.id),
    env.DB.prepare(
      `INSERT INTO photos (code, photo) SELECT code, ?2 FROM cards WHERE card_id = ?1
       ON CONFLICT (code) DO UPDATE SET photo = excluded.photo`
    ).bind(s.id, photo)
  ]);
  return json({ card: await sessionCard(env, s) });
}
__name(setMyPhoto, "setMyPhoto");
async function createCard(env, key, input) {
  const fields = checkFields(input);
  const photo = checkPhoto(input.photo);
  const pin = checkNewPin(input.pin, fields.code, "pin");
  const email = checkEmail(input.email);
  if (!email) throw emailError("Enter your email address.");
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
  const giveBack = /* @__PURE__ */ __name(() => Promise.allSettled([made.release(), unbook()]), "giveBack");
  if (safeEqual(fields.code, env.ADMIN_CODE)) {
    await giveBack();
    throw takenError();
  }
  let created;
  try {
    created = await insertCard(env, fields, photo, "pending", pin);
  } catch (err) {
    await Promise.allSettled([giveBack(), fail.release()]);
    throw err;
  }
  if (!created) {
    await giveBack();
    throw takenError();
  }
  const emailed = await welcome(env, { card_id: created.id, code: fields.code, name: fields.full_name, email });
  if (emailed !== "sent") {
    await removeCard(env, fields.code, created.id);
    await giveBack();
    emailedOrThrow(emailed, emailed === "failed" ? { fields: { email: "We couldn't send an email here. Check the address." } } : {});
  }
  await fail.release();
  return json({ needCode: true, card: await getCard(env, fields.code) }, 201);
}
__name(createCard, "createCard");
async function insertCard(env, fields, photo, status, pin) {
  const now = Date.now();
  const id = randomId();
  const tag = randomId();
  const statements = [
    env.DB.prepare(
      `INSERT INTO cards (code, full_name, name_key, rank, dob, registered, renewed, has_photo, status, created, updated, card_id, unverified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO NOTHING RETURNING code`
    ).bind(fields.code, fields.full_name, nameKey(fields.full_name), fields.rank, fields.dob, fields.registered, fields.renewed, photo ? 1 : 0, status, now, now, id, status === "pending" ? 1 : 0)
    // only the public page makes pending cards
  ];
  if (photo) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO photos (code, photo) SELECT ?1, ?2 WHERE changes() = 1
         ON CONFLICT (code) DO UPDATE SET photo = excluded.photo`
      ).bind(fields.code, photo)
    );
  }
  if (pin !== void 0) {
    statements.push(
      env.DB.prepare("INSERT INTO pins (card_id, hash, tag, updated) SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM cards WHERE card_id = ?1)").bind(id, await hashPin(pin), tag, now)
    );
  }
  const [card] = await env.DB.batch(statements);
  return card.results.length > 0 ? { id, tag } : null;
}
__name(insertCard, "insertCard");
async function removeCard(env, code, id) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM photos WHERE code = ?1 AND EXISTS (SELECT 1 FROM cards WHERE code = ?1 AND card_id = ?2)").bind(code, id),
    env.DB.prepare("DELETE FROM pins WHERE card_id = ?").bind(id),
    env.DB.prepare("DELETE FROM cards WHERE card_id = ?").bind(id)
  ]);
}
__name(removeCard, "removeCard");
async function welcome(env, m) {
  try {
    return await env.HOME?.welcome(m) ?? "failed";
  } catch (err) {
    console.error("Couldn't email a new member", err instanceof Error ? err.message : err);
    return "failed";
  }
}
__name(welcome, "welcome");
async function forget(env, id) {
  try {
    if (id) await env.HOME?.forget(id);
  } catch (err) {
    console.error("Couldn't erase a card's contact details", err instanceof Error ? err.message : err);
  }
}
__name(forget, "forget");
function takenError() {
  return new HttpError(409, "That member number is already taken. Press Generate for a new one.", {
    fields: { code: "That number is already taken." }
  });
}
__name(takenError, "takenError");
var CARD_COLUMNS = "code, full_name, rank, dob, registered, renewed, status, has_photo, created, updated";
async function listCards(env, input) {
  await keyUnkeyedNames(env);
  const q = typeof input.q === "string" ? searchKey(input.q.slice(0, 120)).slice(0, 60) : "";
  const rank = typeof input.rank === "string" && RANK_KEYS.includes(input.rank) ? input.rank : "";
  const status = !("status" in input) ? "approved" : typeof input.status === "string" && CARD_STATUSES.includes(input.status) ? input.status : "";
  const where = `(?1 = '' OR rank = ?1) AND (?2 = '' OR instr(name_key, ?2) > 0 OR instr(code, ?2) > 0) AND (?3 = '' OR status = ?3)`;
  const [list, total, ranks, statuses] = await env.DB.batch([
    env.DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE ${where} ORDER BY full_name COLLATE NOCASE, code LIMIT ?4`).bind(rank, q, status, LIMITS.listLimit),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM cards WHERE ${where}`).bind(rank, q, status),
    env.DB.prepare("SELECT rank, COUNT(*) AS n FROM cards WHERE status = 'approved' GROUP BY rank"),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM cards GROUP BY status")
  ]);
  const cards = list.results.map(toRecord);
  const matched = total.results[0].n;
  const rankCounts = {};
  for (const r of ranks.results) rankCounts[r.rank] = r.n;
  const statusCounts = { pending: 0, approved: 0, rejected: 0 };
  for (const r of statuses.results) statusCounts[r.status] = r.n;
  return json({ cards, matched, truncated: matched > cards.length, rank_counts: rankCounts, status_counts: statusCounts });
}
__name(listCards, "listCards");
async function keyUnkeyedNames(env) {
  const { results } = await env.DB.prepare("SELECT code, full_name FROM cards WHERE name_key = '' LIMIT 200").all();
  if (!results.length) return;
  await env.DB.batch(results.map((r) => env.DB.prepare("UPDATE cards SET name_key = ? WHERE code = ? AND name_key = ''").bind(nameKey(r.full_name), r.code)));
}
__name(keyUnkeyedNames, "keyUnkeyedNames");
async function reviewCard(env, input) {
  const code = digitsOnly(input.code);
  const decision = input.decision;
  if (!/^\d{13}$/.test(code) || decision !== "approve" && decision !== "reject") throw new HttpError(400, "Bad request.");
  const status = decision === "approve" ? "approved" : "rejected";
  if (status === "approved" && input.anyway !== true) {
    const { card_id } = await env.DB.prepare("SELECT card_id FROM cards WHERE code = ?").bind(code).first() ?? {};
    const state = card_id ? await env.HOME?.emailState(card_id).catch(() => void 0) : void 0;
    if (state === "waiting" || state === "none") throw new HttpError(409, "This member hasn't confirmed their email yet.", { unconfirmed: true });
  }
  const res = await env.DB.prepare("UPDATE cards SET status = ?1, updated = ?2, unverified = CASE WHEN ?1 = 'approved' THEN 0 ELSE unverified END WHERE code = ?3 RETURNING code").bind(status, Date.now(), code).all();
  if (!res.results.length) throw new HttpError(404, "That card no longer exists.");
  return json({ card: await getCard(env, code) });
}
__name(reviewCard, "reviewCard");
async function lookupCards(env, input) {
  const codes = input.codes;
  if (!Array.isArray(codes) || codes.length > LIMITS.listLimit || !codes.every((c) => typeof c === "string" && /^\d{13}$/.test(c))) {
    throw new HttpError(400, "Bad request.");
  }
  const { results } = await env.DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE code IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(codes)).all();
  return json({ cards: results.map(toRecord) });
}
__name(lookupCards, "lookupCards");
async function adminPhoto(env, input) {
  const code = digitsOnly(input.code);
  return json({ photo: await getPhoto(env, code) });
}
__name(adminPhoto, "adminPhoto");
async function adminSave(env, input) {
  const fields = checkFields(input);
  const original = input.original_code === void 0 || input.original_code === null ? null : digitsOnly(input.original_code);
  const photo = input.photo === void 0 ? void 0 : input.photo === null ? null : checkPhoto(input.photo);
  const now = Date.now();
  if (original === null) {
    const email = checkEmail(input.email);
    const pin = email ? starterPin(fields.code) : void 0;
    const made = await insertCard(env, fields, photo ?? null, "approved", pin);
    if (!made) throw takenError();
    if (!email) return json({ card: await getCard(env, fields.code) }, 201);
    const emailed = await welcome(env, { card_id: made.id, code: fields.code, name: fields.full_name, email, pin }) === "sent";
    if (!emailed) await env.DB.prepare("DELETE FROM pins WHERE card_id = ? AND tag = ?").bind(made.id, made.tag).run();
    return json({ card: await getCard(env, fields.code), emailed }, 201);
  }
  if (!await getCard(env, original)) throw new HttpError(404, "That card no longer exists.");
  if (fields.code !== original && await getCard(env, fields.code)) throw takenError();
  const sets = ["code = ?", "full_name = ?", "name_key = ?", "rank = ?", "dob = ?", "registered = ?", "renewed = ?", "updated = ?"];
  const args = [fields.code, fields.full_name, nameKey(fields.full_name), fields.rank, fields.dob, fields.registered, fields.renewed, now];
  if (photo !== void 0) {
    sets.push("has_photo = ?");
    args.push(photo ? 1 : 0);
  }
  const marker = `save:${crypto.randomUUID()}`;
  const ours = "EXISTS (SELECT 1 FROM meta WHERE k = ?2)";
  const statements = [
    env.DB.prepare(`UPDATE cards SET ${sets.join(", ")} WHERE code = ? RETURNING code`).bind(...args, original),
    env.DB.prepare("INSERT INTO meta (k, v) SELECT ?, '1' WHERE changes() = 1").bind(marker)
  ];
  if (photo === null) statements.push(env.DB.prepare(`DELETE FROM photos WHERE code IN (?1, ?3) AND ${ours}`).bind(fields.code, marker, original));
  else {
    if (fields.code !== original) {
      statements.push(env.DB.prepare(`DELETE FROM photos WHERE code = ?1 AND ${ours}`).bind(fields.code, marker));
      statements.push(env.DB.prepare(`UPDATE photos SET code = ?1 WHERE code = ?3 AND ${ours}`).bind(fields.code, marker, original));
    }
    if (photo) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO photos (code, photo) SELECT ?1, ?3 WHERE ${ours}
           ON CONFLICT (code) DO UPDATE SET photo = excluded.photo`
        ).bind(fields.code, marker, photo)
      );
    }
  }
  statements.push(env.DB.prepare("DELETE FROM meta WHERE k = ?").bind(marker));
  let updated = 0;
  try {
    const [res] = await env.DB.batch(statements);
    updated = res.results.length;
  } catch (err) {
    if (err instanceof Error && /UNIQUE|PRIMARY KEY/i.test(err.message)) throw takenError();
    throw err;
  }
  if (!updated) throw new HttpError(404, "That card no longer exists.");
  return json({ card: await getCard(env, fields.code) });
}
__name(adminSave, "adminSave");
async function adminDelete(env, input) {
  const code = digitsOnly(input.code);
  const theirs = "card_id = (SELECT card_id FROM cards WHERE code = ?)";
  const [, , res] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM pins WHERE ${theirs}`).bind(code),
    env.DB.prepare(`DELETE FROM pin_fails WHERE ${theirs}`).bind(code),
    env.DB.prepare("DELETE FROM cards WHERE code = ? RETURNING card_id").bind(code),
    env.DB.prepare("DELETE FROM photos WHERE code = ?").bind(code)
  ]);
  if (!res.results.length) throw new HttpError(404, "That card no longer exists.");
  await forget(env, res.results[0].card_id);
  return json({ deleted: code });
}
__name(adminDelete, "adminDelete");
async function changePin(env, key, input) {
  const current = typeof input.current === "string" ? input.current : "";
  const next = typeof input.next === "string" ? input.next : "";
  if (next.length < PIN_MIN_LENGTH || next.length > PIN_MAX_LENGTH) {
    throw new HttpError(400, `The new PIN needs ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} characters.`, {
      fields: { next: `Use at least ${PIN_MIN_LENGTH} characters.` }
    });
  }
  if (digitsOnly(next) === env.ADMIN_CODE || next === current) {
    throw new HttpError(400, "Choose a PIN that isn't your member number or your current PIN.", {
      fields: { next: "Choose a different PIN." }
    });
  }
  const attempt = await guardedTry(env, key);
  const stored = await getMeta(env, "pin");
  if (!stored || !await checkPin(current, stored)) {
    throw new HttpError(401, "Your current PIN isn't right.", { fields: { current: "That PIN isn't right." } });
  }
  await attempt.release();
  const pinVer = await getPinVer(env) + 1;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO meta (k, v) VALUES ('pin', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(await hashPin(next)),
    env.DB.prepare("INSERT INTO meta (k, v) VALUES ('pin_ver', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(String(pinVer))
  ]);
  return json({ token: await signToken({ role: "master", pinVer }, env.SESSION_KEY) });
}
__name(changePin, "changePin");
function toRecord(r) {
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
    updated: r.updated
  };
}
__name(toRecord, "toRecord");
async function getCard(env, code) {
  if (!/^\d{13}$/.test(code)) return null;
  const row = await env.DB.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE code = ?`).bind(code).first();
  return row ? toRecord(row) : null;
}
__name(getCard, "getCard");
async function getPhoto(env, code) {
  if (!/^\d{13}$/.test(code)) throw new HttpError(404, "That card no longer exists.");
  const row = await env.DB.prepare("SELECT c.has_photo, p.photo FROM cards c LEFT JOIN photos p ON p.code = c.code WHERE c.code = ?").bind(code).first();
  if (!row) throw new HttpError(404, "That card no longer exists.");
  return row.has_photo ? row.photo : null;
}
__name(getPhoto, "getPhoto");
async function getMeta(env, k) {
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?").bind(k).first();
  return row?.v ?? null;
}
__name(getMeta, "getMeta");
async function getPinVer(env) {
  return Number(await getMeta(env, "pin_ver")) || 1;
}
__name(getPinVer, "getPinVer");
function checkFields(input) {
  const res = validateFields(input, utcToday());
  if (!res.ok) throw new HttpError(400, "Please fix the highlighted fields.", { fields: res.errors });
  return res.fields;
}
__name(checkFields, "checkFields");
var emailError = /* @__PURE__ */ __name((msg) => new HttpError(400, "Please fix the highlighted fields.", { fields: { email: msg } }), "emailError");
function checkEmail(v) {
  const email = typeof v === "string" ? v.trim() : "";
  if (email && !isEmail(email)) throw emailError("Enter an email address like name@example.com.");
  return email;
}
__name(checkEmail, "checkEmail");
var B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
var HEAD_B64_CHARS = 16 * 1024 * 4 / 3;
function checkPhoto(v) {
  if (v === void 0 || v === null || v === "") return null;
  const bad = /* @__PURE__ */ __name((msg) => new HttpError(400, msg, { fields: { photo: msg } }), "bad");
  if (typeof v !== "string" || v.length % 4 !== 0 || !B64_RE.test(v)) throw bad("Choose another photo.");
  if (v.length > Math.ceil(PHOTO_MAX_BYTES / 3) * 4) throw bad("The photo is too big. Choose another picture.");
  const headB64 = v.slice(0, Math.floor(HEAD_B64_CHARS / 4) * 4);
  const head = Uint8Array.from(atob(headB64), (c) => c.charCodeAt(0));
  const problem = photoHeadProblem(head);
  if (problem) throw bad(problem);
  const tail = atob(v.slice(-8));
  if (tail.charCodeAt(tail.length - 2) !== 255 || tail.charCodeAt(tail.length - 1) !== 217) throw bad("The photo is incomplete. Choose the picture again.");
  return v;
}
__name(checkPhoto, "checkPhoto");
function digitsOnly(v) {
  return typeof v === "string" || typeof v === "number" ? String(v).replace(/[\s-]/g, "") : "";
}
__name(digitsOnly, "digitsOnly");
async function body(request) {
  const len = Number(request.headers.get("Content-Length") ?? 0);
  if (len > LIMITS.maxBodyBytes) throw new HttpError(413, "That's too big to upload.");
  const raw = await request.text();
  if (raw.length > LIMITS.maxBodyBytes) throw new HttpError(413, "That's too big to upload.");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Bad request.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "Bad request.");
  return data;
}
__name(body, "body");
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
__name(json, "json");
function text(s, status) {
  return new Response(s, { status, headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
}
__name(text, "text");
function asset(request, content, type, extra, immutable = false) {
  const etag = `"${ASSET_HASH}"`;
  const headers = {
    ...SECURITY_HEADERS,
    ...extra,
    "Content-Type": type,
    ETag: etag,
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache"
  };
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : content, { headers });
}
__name(asset, "asset");
export {
  Bureau,
  LIMITS,
  worker_default as default,
  rateKey
};
//# sourceMappingURL=worker.js.map
