// Capital Government Records — Cloudflare Worker.
// Serves the page, its records (D1 table `records`) and its files (D1 tables `files` + `file_chunks`).
// Anyone can read, except records marked private, which only signed-in officials see. Each official signs in with their own code (D1 table `officials`); Founders see
// every code and set everyone's permissions. The secret EDITOR_PASSCODE is a Founder-level recovery key.
// Members can also sign in with CAP (home.capgov.workers.dev, through the HOME service binding). That gives
// the powers of an official only to the CAP card a Founder's one-time link connected to that official.
//
// The server, not the page, decides what a change may touch. Every record is checked against a fixed
// schema; each step in a record's life (drafting, sealing, notarizing, amending) may change only its
// own fields; and the server itself writes the seal, the history, the amendment snapshot and who did it.
import { WorkerEntrypoint } from 'cloudflare:workers';
import HTML from './index.html';
import SHIM from './shim.txt';
import PDFJS from './lib-pdf.txt';
import PDFJS_WORKER from './lib-pdf-worker.txt';
import PDFLIB from './lib-pdf-lib.txt';
import A4SRC from './a4.txt';
import A4WORKER from './a4worker.txt';
import { a4Key, A4REV } from './a4.js';

const COLS = new Set(['docs', 'notary', 'versions', 'config']);
const ID = /^[A-Za-z0-9_.~:@+-]{1,200}$/;
const HEX32 = /^[a-f0-9]{32}$/, HEX64 = /^[a-f0-9]{64}$/, YMD = /^\d{4}-\d{2}-\d{2}$/;
const PERMS = ['draft', 'file', 'seal', 'notarize', 'amend'];
const ROLES = ['Founder', 'Notary Public', 'Official'];
const PERM_NAMES = { draft: 'Draft documents', file: 'File PDFs', seal: 'Seal records', notarize: 'Notarize', amend: 'Open amendments' };
const TEMPLATES = ['Act', 'Act of Recognition', 'Agreement', 'Authorization', 'Charter', 'Law', 'Blank', 'Plain file'];
// Stored file types and the bytes each must start with: [offset, bytes].
const TYPES = { 'application/pdf': [[0, '%PDF-']], 'image/jpeg': [[0, '\xff\xd8\xff']], 'image/png': [[0, '\x89PNG\r\n\x1a\n']], 'image/webp': [[0, 'RIFF'], [8, 'WEBP']] };
const CHUNK = 1 << 20;            // 1 MiB per stored chunk
const MAX_FILE = 32 << 20;        // 32 MiB per upload
const MAX_DOC = 1 << 20;          // 1 MiB per stored record, history included
const CONTENT_MAX = 224 * 1024;   // what people write (the fields in CONTENT); the rest of MAX_DOC is room for the history
const UPLOAD_QUOTA = 100 << 20;   // bytes each official may upload per 24 hours
const LOCK_MS = 120e3;            // an editing lock lasts this long unless the editor renews it
const DAY = 86400;
const LOGIN_LIMIT = 10;           // wrong codes per address (IPv6: per /48) per hour; officials' own codes are never limited
const ONCE_MS = 7 * DAY * 1000;   // a one-time sign-in link works once, within this time
const ONCE_MAX = 20;              // unused one-time links per official at a time
const NEW_LIMIT = 30;             // new records (and Notary book lines) each official other than a Founder may start per 24 hours
const STORE_MAX = 16 << 20;       // all records together, history and earlier versions included: every visitor loads them
const FOLDERS_MAX = 200;           // folders on the Registry
const FULL = 'The records database is full. Delete drafts that are no longer needed, or ask the site\'s maintainer to raise the limit.';
const BUILD = '__BUILD__';        // changes with every release, so lists cached by browsers are fetched again
const CHANGED = 'This record changed while you were saving. Try again.';
const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
// build.mjs replaces the placeholder with the SHA-256 hashes of the page's two inline scripts.
const CSP = "default-src 'self'; script-src 'self' __SCRIPT_HASHES__; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const LIBS = {
  '/lib/pdfjs-3.11.174/pdf.min.js': PDFJS,
  '/lib/pdfjs-3.11.174/pdf.worker.min.js': PDFJS_WORKER,
  '/lib/pdf-lib-1.17.1/pdf-lib.min.js': PDFLIB,
};

class Bad extends Error { constructor(m, status = 400) { super(m); this.status = status; } }
const no = (m, status = 403) => { throw new Bad(m, status); };
const enc = new TextEncoder();
const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC, ...h } });
const bad = (error, status = 400) => json({ error }, status);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s));
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const same = (a, b) => { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const rand = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const normCode = c => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const codeHash = c => sha('cg-code:' + normCode(c));
const can = (me, p) => !!me && (me.founder || me.perms.includes(p));
function newCode() {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789', out = [];
  while (out.length < 16) for (const x of crypto.getRandomValues(new Uint8Array(32))) if (x < 248 && out.length < 16) out.push(A[x % 31]);
  return out.join('').match(/.{4}/g).join('-');
}

/* ---------- request bodies: size-capped, and JSON may not carry prototype keys ---------- */
async function readBody(req, max, tooBig = 'That is too large.') {
  if (+req.headers.get('content-length') > max) no(tooBig, 413);
  if (!req.body) return new Uint8Array(0);
  const rd = req.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    n += value.length;
    if (n > max) { await rd.cancel().catch(() => {}); no(tooBig, 413); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const BADKEY = new Set(['__proto__', 'constructor', 'prototype']);
async function readJSON(req, max) {
  const text = new TextDecoder().decode(await readBody(req, max));
  let v;
  try { v = JSON.parse(text, (k, x) => { if (BADKEY.has(k)) throw new Bad('That field name is not allowed.'); return x; }); }
  catch (e) { throw e instanceof Bad ? e : new Bad('The body must be JSON.'); }
  if (!isObj(v)) no('The body must be an object.', 400);
  return v;
}

/* ---------- the schema every stored record must fit ---------- */
const fail = (p, m) => no(`${p} ${m}`, 400);
const vstr = max => (v, p) => { if (typeof v !== 'string' || v.length > max) fail(p, `must be text of at most ${max} characters.`); };
const vint = (v, p) => { if (!Number.isSafeInteger(v) || v < 0) fail(p, 'must be a whole number.'); };
const vbool = (v, p) => { if (typeof v !== 'boolean') fail(p, 'must be true or false.'); };
const vdate = (v, p) => { if (v !== '' && !(typeof v === 'string' && YMD.test(v))) fail(p, 'must be a date (YYYY-MM-DD).'); };
const vurl = (v, p) => { if (v !== '' && !(typeof v === 'string' && v.length <= 2000 && /^https:\/\/[^\s"'<>]+$/i.test(v))) fail(p, 'must be an https:// link.'); };
const vhex32 = (v, p) => { if (typeof v !== 'string' || !HEX32.test(v)) fail(p, 'must be a stored file id.'); };
const vhex64 = (v, p) => { if (typeof v !== 'string' || !HEX64.test(v)) fail(p, 'must be a SHA-256 fingerprint.'); };
const vid = (v, p) => { if (v !== '' && !(typeof v === 'string' && ID.test(v))) fail(p, 'must be a record id.'); };
const vone = (...xs) => (v, p) => { if (!xs.includes(v)) fail(p, `must be one of: ${xs.join(', ')}.`); };
const vnull = f => (v, p) => { if (v !== null) f(v, p); };
const varr = (f, max) => (v, p) => { if (!Array.isArray(v) || v.length > max) fail(p, `must be a list of at most ${max}.`); v.forEach((x, i) => f(x, `${p}[${i}]`)); };
function vobj(v, shape, p, req = []) {
  if (!isObj(v)) fail(p, 'must be an object.');
  for (const k of Object.keys(v)) { if (!own(shape, k)) fail(`${p}.${k}`, 'is not a field the registry keeps.'); shape[k](v[k], `${p}.${k}`); }
  for (const k of req) if (!own(v, k)) fail(`${p}.${k}`, 'is missing.');
}
const vo = (shape, req) => (v, p) => vobj(v, shape, p, req);
const SIGNER = { cap: vstr(200), name: vstr(200), title: vstr(200), sig: vstr(200), sigDate: vdate };
// A filed PDF's name becomes the download name, so it must be a plain name ending in .pdf.
const vfname = (v, p) => { if (typeof v !== 'string' || v.length > 300 || !/^[^\\/:*?"<>|\x00-\x1f\x7f]+\.pdf$/i.test(v)) fail(p, 'must be a file name ending in .pdf.'); };
const FILE = { asset: vhex32, name: vfname, size: vint, sha: vhex64, thumb: vnull(vhex32), pages: vint, a4: vnull(vbool) };
const A4 = { asset: vhex32, sha: vhex64, pages: vint, size: vint, at: vint, v: vint, status: vstr(20), by: vstr(200), key: vhex64, disputed: vbool, rev: vint, settled: vint };
const NOTARY = { name: vstr(200), date: vdate, state: vstr(200), county: vstr(200), by: vstr(200) };
const SEAL = { hash: vhex64, file: vnull(vhex64), at: vint, by: vstr(200), v: vint };
const AMEND = { method: vone('formal', 'directive'), approvers: varr(vstr(200), 20), executor: vstr(200), reason: vstr(2000), at: vint, by: vstr(200) };
const DOC = {
  format: vone('drafted', 'file'), status: vone('draft', 'sealed', 'amending', 'template'),
  kind: vstr(80), name: vstr(300), title: vstr(2000), numLabel: vstr(80), num: vstr(80), lead: vstr(2000), date: vdate,
  summary: vstr(20000), body: vstr(200000), bold: vbool, hb: vbool, signers: varr(vo(SIGNER), 30),
  nb: vo({ on: vbool, state: vstr(200), county: vstr(200) }), drive: vurl,
  file: vnull(vo(FILE, ['asset', 'sha'])), a4: vnull(vo(A4, ['asset', 'sha', 'pages'])),
  notary: vnull(vo(NOTARY, ['name', 'date'])), seal: vnull(vo(SEAL, ['hash', 'v'])), amend: vnull(vo(AMEND, ['method'])),
  private: vbool,   // only signed-in officials may see it; changed only by setVisibility(), never by an ordinary save
  log: varr(vo({ at: vint, what: vstr(4000), by: vstr(200), file: vhex32 }, ['at', 'what']), 5000), created: vint, updated: vint,
};
const NOTE = { notary: vstr(200), doc: vstr(200), docId: vid, date: vdate, note: vstr(2000), created: vint, by: vstr(200) };
const CONFIG = { founders: varr(vstr(200), 10), notary: vstr(200), state: vstr(200), county: vstr(200), nbLink: vurl };

/* ---------- seal fingerprints (the page computes the same to check integrity) ---------- */
const meta = d => [d.kind || '', d.name || '', d.title || '', d.numLabel || '', d.num || '', d.lead || '', d.date || ''];
const canonDoc = d => JSON.stringify([...meta(d), d.summary || '', d.body || '', !!d.bold, !!d.hb, (d.signers || []).map(s => [s.cap || '', s.name || '', s.title || '', s.sig || '', s.sigDate || '']), [!!d.nb?.on, d.nb?.state || '', d.nb?.county || '']]);

/* ---------- tables ---------- */
let schemaReady = false;
async function schema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    'CREATE TABLE IF NOT EXISTS records (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (col, id))',
    'CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, chunks INTEGER NOT NULL, created INTEGER NOT NULL, sha TEXT)',
    'CREATE TABLE IF NOT EXISTS file_chunks (id TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, seq))',
    "CREATE TABLE IF NOT EXISTS officials (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', code TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE, perms TEXT NOT NULL DEFAULT '[]', active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, updated INTEGER NOT NULL, sess TEXT)",
    'CREATE TABLE IF NOT EXISTS login_fail (ip TEXT NOT NULL, at INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS login_fail_ip_at ON login_fail (ip, at)',
    'CREATE INDEX IF NOT EXISTS login_fail_at ON login_fail (at)',
    'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS locks (id TEXT PRIMARY KEY, who TEXT NOT NULL, tab TEXT NOT NULL, name TEXT NOT NULL, until INTEGER NOT NULL)',
    // What each official uploaded and started, kept apart from the files and records themselves, so deleting
    // something never gives back any of the day's allowance.
    'CREATE TABLE IF NOT EXISTS uploads (by TEXT NOT NULL, at INTEGER NOT NULL, size INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS uploads_by_at ON uploads (by, at)',
    'CREATE TABLE IF NOT EXISTS made (by TEXT NOT NULL, at INTEGER NOT NULL)',
    // One-time sign-in links: only the SHA-256 of each token is kept, with whom it signs in and until when.
    'CREATE TABLE IF NOT EXISTS link_tokens (hash TEXT PRIMARY KEY, official TEXT NOT NULL, created INTEGER NOT NULL, until INTEGER NOT NULL, used INTEGER, by TEXT NOT NULL)',
    'CREATE INDEX IF NOT EXISTS link_tokens_official ON link_tokens (official)',
    'CREATE INDEX IF NOT EXISTS made_by_at ON made (by, at)',
    // Folders on the Registry. Which folder a record is in is kept here and not in the record, so putting a sealed
    // record in a folder changes neither the record nor its fingerprint. `key` keeps two names from being alike.
    'CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, by TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS places (doc TEXT PRIMARY KEY, folder TEXT NOT NULL)',
    'CREATE INDEX IF NOT EXISTS places_folder ON places (folder)',
  ].map(s => env.DB.prepare(s)));
  // Tables made by earlier versions lack these columns.
  for (const [t, c, type] of [['officials', 'sess', 'TEXT'], ['files', 'sha', 'TEXT'], ['files', 'by', 'TEXT'], ['files', 'kept', 'INTEGER'], ['files', 'priv', 'INTEGER'],
    // The CAP card connected to an official: its permanent id, the PIN it was connected under, and the name on it.
    ['officials', 'card_id', 'TEXT'], ['officials', 'card_pin', 'TEXT'], ['officials', 'card_name', 'TEXT']]) {
    try { await env.DB.prepare(`SELECT ${c} FROM ${t} LIMIT 1`).all(); }
    catch { try { await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`).run(); } catch {} }
  }
  await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS officials_card ON officials (card_id)').run();   // one card, one official
  // Once: the running total of stored record text, and the uploads of the last day made before the ledger existed.
  const have = new Set((await env.DB.prepare("SELECT k FROM meta WHERE k IN ('bytes', 'uploads_seeded')").all()).results.map(r => r.k));
  if (!have.has('bytes')) await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) SELECT 'bytes', CAST(COALESCE(SUM(length(data)), 0) AS TEXT) FROM records").run();
  if (!have.has('uploads_seeded')) await env.DB.batch([
    env.DB.prepare("INSERT INTO uploads (by, at, size) SELECT by, created, size FROM files WHERE by IS NOT NULL AND created > ? AND NOT EXISTS (SELECT 1 FROM meta WHERE k = 'uploads_seeded')").bind(Date.now() - DAY * 1000),
    env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('uploads_seeded', '1')"),
  ]);
  schemaReady = true;
}

/* ---------- sessions ---------- */
// Cookie: v3.<official id>.<expiry>.<tag>.<HMAC>. The tag is the official's `sess`, which changes when
// they get a new code, are switched off or sign out, so every older cookie stops working. The recovery
// key's tag is an HMAC of the key and an epoch that sign-out moves on.
let hk = null, hkFor = null;
async function hmac(env, s) {
  if (hkFor !== env.SESSION_KEY) { hk = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); hkFor = env.SESSION_KEY; }
  return b64u(await crypto.subtle.sign('HMAC', hk, enc.encode(s)));
}
const RECOVERY = { id: 'recovery', name: 'Founder (recovery key)', role: 'Founder', title: '', active: true, founder: true, perms: PERMS };
// The recovery key is only limited per address, so it must be long: at least 12 letters and digits.
const recoveryOk = env => !!env.EDITOR_PASSCODE && normCode(env.EDITOR_PASSCODE).length >= 12;
async function recoveryTag(env) {
  const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'recovery_epoch'").first();
  return (await hmac(env, 'recovery:' + env.EDITOR_PASSCODE + ':' + (r?.v || '0'))).slice(0, 22);
}
function permsOf(o) {
  if (o.role === 'Founder') return [...PERMS];
  try { const p = JSON.parse(o.perms || '[]'); return Array.isArray(p) ? PERMS.filter(x => p.includes(x)) : []; } catch { return []; }
}
const view = (o, withCode) => {
  const v = { id: o.id, name: o.name, role: o.role, title: o.title || '', active: !!o.active, founder: o.role === 'Founder', perms: permsOf(o), created: o.created };
  if (withCode) { v.code = o.code; v.card = o.card_id ? o.card_name : null; }
  return v;
};
// Who is asking: the official they are signed in as, and, when they signed in with CAP, the member too.
async function identify(req, env) {
  const official = await codeSession(req, env);
  if (official) return { official, member: null };
  const cap = await capSession(req, env);
  if (!cap) return { official: null, member: null };
  const { who } = cap, member = { name: who.full_name, approved: who.status === 'approved', relink: false };
  const o = await env.DB.prepare('SELECT * FROM officials WHERE card_id = ?').bind(who.card_id).first();
  // A founder's CAP card is an admin on every site, so here it is a Founder too. Home says so only while that holds.
  if (who.admin && member.approved) return { official: { ...(o ? view(o) : { id: 'cap-' + who.card_id, name: who.full_name, title: '' }), role: 'Founder', active: true, founder: true, perms: [...PERMS], cap: true }, member };
  if (!o || !o.active || !member.approved) return { official: null, member };
  // After a PIN reset, whoever has the member number chooses the next PIN. So the card gives an official's
  // powers only under the PIN it was connected with, until a Founder's new one-time link connects it again.
  if (!who.pin_epoch || !same(o.card_pin || '', who.pin_epoch)) return { official: null, member: { ...member, relink: true } };
  return { official: { ...view(o), cap: true }, member };
}
const session = async (req, env) => (await identify(req, env)).official;
// Signed in with CAP: Home is asked every time, so signing out there or a changed PIN ends it here at once.
async function capSession(req, env) {
  const m = /(?:^|;\s*)__Host-cg_c=([\w-]{43})(?:;|$)/.exec(req.headers.get('cookie') || '');
  const who = m && env.HOME ? await env.HOME.check('records', m[1]) : null;
  return who ? { ref: m[1], who } : null;
}
async function codeSession(req, env) {
  if (!env.SESSION_KEY) return null;
  const m = /(?:^|;\s*)cg_s=([^;]+)/.exec(req.headers.get('cookie') || '');
  if (!m) return null;
  const t = m[1], i = t.lastIndexOf('.');
  if (i < 0) return null;
  const body = t.slice(0, i), [v, id, exp, tag] = body.split('.');
  if (v !== 'v3' || !id || !tag || !(+exp > Date.now() / 1000) || !same(t.slice(i + 1), await hmac(env, body))) return null;
  if (id === 'recovery') return recoveryOk(env) && same(tag, await recoveryTag(env)) ? RECOVERY : null;
  const o = await env.DB.prepare('SELECT * FROM officials WHERE id = ?').bind(id).first();
  return o && o.active && o.sess && same(tag, o.sess) ? view(o) : null;
}
const cookie = async (env, id, tag) => {
  const body = `v3.${id}.${Math.floor(Date.now() / 1000) + 30 * DAY}.${tag}`;
  return `cg_s=${body}.${await hmac(env, body)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * DAY}`;
};
const CLEAR = 'cg_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0';
const CLEAR_CAP = '__Host-cg_c=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0';
// Only one kind of sign-in is kept at a time, so each new one also clears the other's cookie.
const withCookies = (res, ...cookies) => { for (const c of cookies) res.headers.append('set-cookie', c); return res; };
function bucket(ip) {
  if (!ip.includes(':')) return ip;
  const [h, t] = ip.toLowerCase().split('::'), a = h ? h.split(':') : [], b = t ? t.split(':') : [];
  const g = t === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return g.slice(0, 3).map(x => x.replace(/^0+(?=.)/, '')).join(':') + '::/48';   // one site's whole delegation
}
// A session for official o. Officials who never signed in since sessions were added get their session tag
// first; it is read back only while the official is still the same (same code, still active).
async function signedIn(env, o, fail = 'That code is not right.') {
  if (!o.sess) {
    await env.DB.prepare('UPDATE officials SET sess = ? WHERE id = ? AND code_hash = ? AND sess IS NULL').bind(rand(), o.id, o.code_hash).run();
    o = await env.DB.prepare('SELECT * FROM officials WHERE id = ? AND code_hash = ? AND active = 1').bind(o.id, o.code_hash).first();
    if (!o?.sess) return bad(fail, 401);
  }
  return withCookies(json({ official: view(o) }), await cookie(env, o.id, o.sess), CLEAR_CAP);
}
async function login(req, env) {
  if (!env.SESSION_KEY) return bad('Sign-in is not set up yet.', 503);
  let code = '', link = false, once = '';
  try { const b = await readJSON(req, 2048); code = String(b.code || '').slice(0, 200); link = b.link === true; once = typeof b.once === 'string' && HEX32.test(b.once) ? b.once : ''; } catch {}
  // A one-time link: its token is used up, and the official read, in one transaction. So it signs someone in
  // only once, and the session it gives is the one from that moment: a new code or switching the official off
  // either comes first (and cancelled the link) or comes after (and ends this session too).
  const ONCE_FAIL = 'This one-time link has been used, has expired or was cancelled. Ask a Founder for a new one.';
  if (once) {
    const h = await sha('cg-once:' + once), now = Date.now();
    const r = await env.DB.batch([
      env.DB.prepare('UPDATE link_tokens SET used = ? WHERE hash = ? AND used IS NULL AND until > ? AND official IN (SELECT id FROM officials WHERE active = 1)').bind(now, h, now),
      // An official from before sessions were kept gets one here, in the same transaction.
      env.DB.prepare('UPDATE officials SET sess = ? WHERE sess IS NULL AND id = (SELECT official FROM link_tokens WHERE hash = ? AND used = ?)').bind(rand(), h, now),
      env.DB.prepare('SELECT o.* FROM link_tokens t JOIN officials o ON o.id = t.official WHERE t.hash = ? AND t.used = ? AND o.active = 1').bind(h, now),
    ]);
    if (r[0].meta.changes === 1 && r[2].results[0]?.sess) return signedIn(env, r[2].results[0], ONCE_FAIL);
    link = true;   // counted as a wrong link below
  }
  // Officials' codes are long and random, so they are always checked and never locked out.
  if (normCode(code).length >= 8) {
    const h = await codeHash(code);
    const o = await env.DB.prepare('SELECT * FROM officials WHERE code_hash = ? AND active = 1').bind(h).first();
    if (o) return signedIn(env, o);
  }
  // Anything else is counted as a wrong guess first, in one transaction, and only then compared with
  // the recovery key, so parallel guesses cannot slip past the limit.
  // Sign-ins from links are counted apart and are never compared with the recovery key, so wrong links (which a
  // page elsewhere could make a visitor open) never use up the allowance the recovery key needs.
  const ip = (link ? 'link:' : '') + bucket(req.headers.get('cf-connecting-ip') || 'unknown'), now = Date.now(), hour = now - 3600e3;
  // The insert happens only while this address is under its limit, and refused attempts are not stored.
  // There is no site-wide limit, so no one elsewhere can switch the recovery key off for everyone.
  const r = await env.DB.batch([
    env.DB.prepare('DELETE FROM login_fail WHERE at < ?').bind(hour),
    env.DB.prepare('INSERT INTO login_fail (ip, at) SELECT ?, ? WHERE (SELECT COUNT(*) FROM login_fail WHERE ip = ? AND at > ?) < ?').bind(ip, now, ip, hour, LOGIN_LIMIT),
  ]);
  if (!r[1].meta.changes) return bad(link ? 'Too many wrong sign-in links from here. Officials can still sign in with their own codes; try the link again in an hour.' : 'Too many wrong codes. Officials can still sign in with their own codes; anything else can be tried again in an hour.', 429);
  if (!link && recoveryOk(env) && same(await sha('cg-rk:' + normCode(code)), await sha('cg-rk:' + normCode(env.EDITOR_PASSCODE)))) {
    await env.DB.prepare('DELETE FROM login_fail WHERE ip = ? AND at = ?').bind(ip, now).run();
    return withCookies(json({ official: RECOVERY }), await cookie(env, 'recovery', await recoveryTag(env)), CLEAR_CAP);
  }
  return bad(once ? ONCE_FAIL : 'That code is not right.', 401);
}
async function logout(req, env) {
  const me = await session(req, env);
  // A page opened for another official than the one this browser is now signed in as signs nobody out.
  const was = req.headers.get('x-cg-me');
  if (was !== null && me && was !== me.id) return bad('This browser is now signed in as someone else (in another tab or window). Reload this page.', 409);
  if (me?.id === 'recovery') await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('recovery_epoch', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(rand()).run();
  else if (me && !me.cap) await env.DB.prepare('UPDATE officials SET sess = ? WHERE id = ?').bind(rand(), me.id).run();
  const cap = await capSession(req, env);
  if (cap) await env.HOME.end('records', cap.ref);   // signs out of Home and every other CAP site too
  return withCookies(json({ official: null }), CLEAR, CLEAR_CAP);
}
// Back from Home with a pass. It works once, and only with the verifier kept in the tab that asked for it.
async function sso(req, env) {
  if (!env.HOME) return bad('Sign in with CAP is not set up yet.', 503);
  const { pass, verifier } = await readJSON(req, 2048);
  const who = await env.HOME.redeem('records', String(pass || ''), String(verifier || ''));
  if (!who) return bad('That sign-in has run out. Sign in with CAP again.', 401);
  const age = Math.max(0, Math.floor((who.until - Date.now()) / 1000));
  return withCookies(json({ ok: true }), `__Host-cg_c=${who.ref}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`, CLEAR);
}
// Connects the CAP card signed in here to the official a Founder's one-time link was made for.
async function connect(req, env) {
  const { once } = await readJSON(req, 2048);
  const cap = await capSession(req, env);
  if (!cap) return bad('Sign in with CAP first.', 401);
  const { who } = cap;
  if (who.status !== 'approved') return bad('This CAP card has not been approved yet, so it cannot be connected.', 403);
  if (!who.pin_epoch) return bad('This CAP card cannot be connected right now. Try again later.', 503);
  const fail = 'This one-time link has been used, has expired or was cancelled. Ask a Founder for a new one.';
  if (typeof once !== 'string' || !HEX32.test(once)) return bad(fail, 401);
  const h = await sha('cg-once:' + once), now = Date.now();
  const target = 'SELECT official FROM link_tokens WHERE hash = ? AND used IS NULL AND until > ?';
  const other = await env.DB.prepare(`SELECT 1 AS x FROM officials WHERE card_id = ? AND id != (${target})`).bind(who.card_id, h, now).first();
  const taken = 'This CAP card is already connected to another official. A Founder can disconnect it on the Officials page.';
  if (other) return bad(taken, 409);
  // One transaction: the official gets the card only while the link is unused, and then the link is used up.
  let r;
  try {
    r = await env.DB.batch([
      env.DB.prepare(`UPDATE officials SET card_id = ?, card_pin = ?, card_name = ?, updated = ? WHERE active = 1 AND id = (${target})`).bind(who.card_id, who.pin_epoch, who.full_name, now, h, now),
      env.DB.prepare('UPDATE link_tokens SET used = ? WHERE hash = ? AND used IS NULL AND until > ? AND official IN (SELECT id FROM officials WHERE active = 1)').bind(now, h, now),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) return bad(taken, 409);
    throw e;
  }
  if (!r[0].meta.changes) return bad(fail, 401);
  return json({ official: await session(req, env) });
}

/* ---------- officials (Founders manage; everyone sees names and roles) ---------- */
const OKEYS = ['name', 'role', 'title', 'perms', 'active', 'newCode', 'card'];
function cleanOfficial(o) {
  const out = {};
  for (const k of Object.keys(o)) if (!OKEYS.includes(k)) no(`“${k}” is not something an official has.`, 400);
  if (own(o, 'name')) { if (typeof o.name !== 'string') no('The name must be text.', 400); out.name = o.name.trim().slice(0, 120); if (!out.name) no('Give the official a name.', 400); }
  if (own(o, 'role')) { if (!ROLES.includes(o.role)) no('Unknown role.', 400); out.role = o.role; }
  if (own(o, 'title')) { if (typeof o.title !== 'string') no('The title must be text.', 400); out.title = o.title.trim().slice(0, 120); }
  if (own(o, 'perms')) { if (!Array.isArray(o.perms)) no('Permissions must be a list.', 400); out.perms = JSON.stringify(PERMS.filter(p => o.perms.includes(p))); }
  if (own(o, 'active')) { if (typeof o.active !== 'boolean') no('“Can sign in” must be true or false.', 400); out.active = o.active ? 1 : 0; }
  if (own(o, 'card')) { if (o.card !== null) no('A CAP card is connected with a one-time link. Here it can only be disconnected.', 400); out.card_id = out.card_pin = out.card_name = null; }
  if (own(o, 'newCode') && typeof o.newCode !== 'boolean') no('newCode must be true or false.', 400);
  return out;
}
// Written into the WHERE clause so the check and the change are one atomic statement.
const KEEPS_A_FOUNDER = "(SELECT COUNT(*) FROM officials WHERE role = 'Founder' AND active = 1 AND id != ?) >= 1";
// Founders see each official's unused one-time links as short fingerprints (`live`), so the page can tell which
// link it shows has been used. A fingerprint is part of the stored hash of a random token: it gives nothing away.
const LIVE_SQL = 'SELECT official, substr(hash, 1, 12) AS ref FROM link_tokens WHERE used IS NULL AND until > ?';
async function liveOf(env, id, now = Date.now()) {
  const live = (await env.DB.prepare(LIVE_SQL + ' AND official = ? ORDER BY created').bind(now, id).all()).results.map(x => x.ref);
  return { links: live.length, live };
}
async function onceLinks(req, env, me, id) {
  if (!me?.founder) return bad('Only a Founder can make sign-in links.', 403);
  const o = await env.DB.prepare('SELECT id, active FROM officials WHERE id = ?').bind(id).first();
  if (!o) return bad('No such official.', 404);
  const now = Date.now();
  const prune = env.DB.prepare('DELETE FROM link_tokens WHERE until <= ? OR used < ?').bind(now, now - DAY * 1000);
  const live = env.DB.prepare(LIVE_SQL + ' AND official = ? ORDER BY created').bind(now, id);
  const info = rows => ({ links: rows.length, live: rows.map(x => x.ref) });
  if (req.method === 'DELETE') {
    // Counts only the links still valid (the ones the card offered to cancel); expired ones are just cleared away.
    const r = await env.DB.batch([env.DB.prepare('DELETE FROM link_tokens WHERE official = ? AND used IS NULL AND until > ?').bind(id, now), prune, live]);
    return json({ cancelled: r[0].meta.changes, ...info(r[2].results) });
  }
  if (req.method !== 'POST') return bad('Method not allowed.', 405);
  if (!o.active) return bad('This official is switched off. Switch them on first.', 409);
  const token = rand(), until = now + ONCE_MS, hash = await sha('cg-once:' + token);
  // The insert itself checks that the official is still there and switched on, so a switch-off or removal
  // at the same moment cannot leave a live link behind.
  const r = await env.DB.batch([
    prune,
    env.DB.prepare('INSERT INTO link_tokens (hash, official, created, until, by) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM officials WHERE id = ? AND active = 1) AND (SELECT COUNT(*) FROM link_tokens WHERE official = ? AND used IS NULL AND until > ?) < ?')
      .bind(hash, id, now, until, me.name, id, id, now, ONCE_MAX),
    live,
    env.DB.prepare('SELECT active FROM officials WHERE id = ?').bind(id),
  ]);
  if (!r[1].meta.changes) {
    const a = r[3].results[0];
    if (!a) return bad('No such official.', 404);
    if (!a.active) return bad('This official is switched off. Switch them on first.', 409);
    return bad(`This official already has ${ONCE_MAX} unused one-time links. Cancel them first.`, 429);
  }
  return json({ token, until, ref: hash.slice(0, 12), ...info(r[2].results) });
}
async function officials(req, env, me, id) {
  const one = oid => env.DB.prepare('SELECT * FROM officials WHERE id = ?').bind(oid).first();
  if (req.method === 'GET') {
    const rows = (await env.DB.prepare('SELECT * FROM officials ORDER BY created, name').all()).results;
    const live = new Map();
    if (me?.founder) for (const x of (await env.DB.prepare(LIVE_SQL + ' ORDER BY created').bind(Date.now()).all()).results) live.set(x.official, [...(live.get(x.official) || []), x.ref]);
    return json({ officials: rows.filter(o => me?.founder || o.active).map(o => me?.founder ? { ...view(o, true), links: (live.get(o.id) || []).length, live: live.get(o.id) || [] } : { id: o.id, name: o.name, role: o.role, title: o.title || '', active: !!o.active }) });
  }
  if (!me?.founder) return bad('Only a Founder can manage officials.', 403);
  const b = req.method === 'DELETE' ? {} : await readJSON(req, 8192);
  const now = Date.now();
  if (req.method === 'POST' && !id) {
    const { newCode: _, ...rest } = b;
    const f = cleanOfficial({ name: '', role: 'Official', title: '', perms: [], ...rest });
    const code = newCode(), oid = 'o' + hex(crypto.getRandomValues(new Uint8Array(6)));
    await env.DB.prepare('INSERT INTO officials (id, name, role, title, code, code_hash, perms, active, sess, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)')
      .bind(oid, f.name, f.role, f.title, code, await codeHash(code), f.perms, rand(), now, now).run();
    return json({ official: { ...view(await one(oid), true), links: 0, live: [] } });
  }
  if (!id) return bad('Method not allowed.', 405);
  const cur = await one(id);
  if (!cur) return bad('No such official.', 404);
  if (req.method === 'DELETE') {
    const r = await env.DB.batch([
      env.DB.prepare(`DELETE FROM officials WHERE id = ? AND (role != 'Founder' OR active = 0 OR ${KEEPS_A_FOUNDER})`).bind(id, id),
      env.DB.prepare('DELETE FROM link_tokens WHERE official = ? AND NOT EXISTS (SELECT 1 FROM officials WHERE id = ?)').bind(id, id),
    ]);
    if (!r[0].meta.changes) return bad('The last Founder cannot be removed.', 409);
    return json({ ok: true });
  }
  if (req.method !== 'PATCH') return bad('Method not allowed.', 405);
  const set = cleanOfficial(b);
  if (b.newCode === true) { set.code = newCode(); set.code_hash = await codeHash(set.code); }
  if (set.code || (own(set, 'active') && !set.active && cur.active)) set.sess = rand();   // signs them out everywhere
  if (!Object.keys(set).length) return json({ official: { ...view(cur, true), ...await liveOf(env, id, now) } });
  set.updated = now;
  const next = { ...cur, ...set }, cols = Object.keys(set);
  // A new code, or switching them off, also cancels their unused one-time links, in the same transaction, and
  // only if the change itself was made.
  const r = await env.DB.batch([
    env.DB.prepare(`UPDATE officials SET ${cols.map(k => k + ' = ?').join(', ')} WHERE id = ? AND (? = 1 OR NOT (role = 'Founder' AND active = 1) OR ${KEEPS_A_FOUNDER})`)
      .bind(...cols.map(k => set[k]), id, next.role === 'Founder' && next.active ? 1 : 0, id),
    ...(set.sess ? [env.DB.prepare('DELETE FROM link_tokens WHERE official = ? AND used IS NULL AND EXISTS (SELECT 1 FROM officials WHERE id = ? AND sess = ?)').bind(id, id, set.sess)] : []),
  ]);
  if (!r[0].meta.changes) return bad('There must always be at least one active Founder.', 409);
  const fresh = await one(id);
  // A Founder who gives themself a new code stays signed in with it.
  const h = fresh && id === me.id && fresh.active && set.sess && !me.cap ? { 'set-cookie': await cookie(env, id, fresh.sess) } : {};
  return json({ official: { ...view(fresh || next, true), ...await liveOf(env, id, now) } }, 200, h);
}

/* ---------- files ---------- */
async function fileRow(env, id) { return HEX32.test(id || '') ? env.DB.prepare('SELECT type, size, chunks, sha, priv FROM files WHERE id = ?').bind(id).first() : null; }
async function fileSha(env, id) {
  const f = await fileRow(env, id);
  if (!f) return null;
  if (f.sha) return f.sha;
  // Files stored before fingerprints were kept: work it out once and keep it.
  const parts = [];
  let n = 0;
  for (let s = 0; s < f.chunks; s++) {
    const r = await env.DB.prepare('SELECT data FROM file_chunks WHERE id = ? AND seq = ?').bind(id, s).first();
    const u = new Uint8Array(r.data); parts.push(u); n += u.length;
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  const h = await sha(all);
  await env.DB.prepare('UPDATE files SET sha = ? WHERE id = ?').bind(h, id).run();
  return h;
}
async function dropIfUnused(env, asset) {
  if (!HEX32.test(asset || '')) return;
  if (await env.DB.prepare('SELECT 1 AS x FROM records WHERE instr(data, ?) > 0 LIMIT 1').bind(asset).first()) return;
  await env.DB.batch([env.DB.prepare('DELETE FROM file_chunks WHERE id = ?').bind(asset), env.DB.prepare('DELETE FROM files WHERE id = ?').bind(asset)]);
}
// Files uploaded for a record that was then never saved (a refused filing, a closed tab) are removed after
// an hour. Only files this version stored and never marked as used are candidates, and each is checked
// against every record before it goes; files still in use are marked so they are not looked at again.
async function sweep(env, now) {
  const rs = (await env.DB.prepare('SELECT id FROM files WHERE kept IS NULL AND by IS NOT NULL AND created < ? ORDER BY created LIMIT 5').bind(now - 3600e3).all()).results;
  const unused = "EXISTS (SELECT 1 FROM files WHERE id = ?1 AND kept IS NULL) AND NOT EXISTS (SELECT 1 FROM records WHERE instr(data, ?1) > 0)";
  for (const { id } of rs) await env.DB.batch([   // one transaction: checked and removed together
    env.DB.prepare(`DELETE FROM file_chunks WHERE id = ?1 AND ${unused}`).bind(id),
    env.DB.prepare(`DELETE FROM files WHERE id = ?1 AND kept IS NULL AND NOT EXISTS (SELECT 1 FROM records WHERE instr(data, ?1) > 0)`).bind(id),
    env.DB.prepare('UPDATE files SET kept = 1 WHERE id = ?1').bind(id),
  ]);
}
async function blob(req, env, id) {
  const f = await fileRow(env, id);
  if (!f || (f.priv && !await session(req, env))) return new Response('Not found', { status: 404, headers: SEC });
  const { readable, writable } = new FixedLengthStream(f.size);
  (async () => {
    const w = writable.getWriter();
    try {
      for (let s = 0; s < f.chunks; s++) {
        const r = await env.DB.prepare('SELECT data FROM file_chunks WHERE id = ? AND seq = ?').bind(id, s).first();
        await w.write(new Uint8Array(r.data));
      }
      await w.close();
    } catch (e) { await w.abort(e); }
  })();
  return new Response(readable, { headers: { 'content-type': f.type, 'cache-control': f.priv ? 'private, no-store' : 'public, max-age=31536000, immutable', 'content-disposition': 'inline', ...SEC } });
}
async function upload(req, env, me) {
  if (!me.founder && !me.perms.length) return bad('Your code has no permissions, so you cannot store files.', 403);
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!own(TYPES, type)) return bad('Only PDF, JPEG, PNG and WebP files can be stored.', 415);
  const buf = await readBody(req, MAX_FILE, 'Files are limited to 32 MB.');
  if (!buf.length) return bad('The file is empty.');
  if (TYPES[type].some(([o, sig]) => [...sig].some((c, i) => buf[o + i] !== c.charCodeAt(0))))
    return bad(type === 'application/pdf' ? 'That file is not a PDF.' : 'That file is not the kind of image it says it is.', 415);
  const now = Date.now(), id = rand(), n = Math.ceil(buf.length / CHUNK), fsha = await sha(buf);
  // One transaction: the file row goes in only while this official is under the quota (so parallel uploads
  // cannot pass it together), and the ledger line and the data go in only if the row did. The quota counts
  // the ledger, not the files still stored, so deleting files gives none of it back.
  const since = now - DAY * 1000;
  const st = [
    env.DB.prepare('DELETE FROM uploads WHERE by = ? AND at <= ?').bind(me.id, since),
    env.DB.prepare('INSERT INTO files (id, type, size, chunks, created, sha, by) SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COALESCE(SUM(size), 0) FROM uploads WHERE by = ? AND at > ?) + ? <= ?')
      .bind(id, type, buf.length, n, now, fsha, me.id, me.id, since, buf.length, UPLOAD_QUOTA),
    env.DB.prepare('INSERT INTO uploads (by, at, size) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM files WHERE id = ?)').bind(me.id, now, buf.length, id),
  ];
  for (let s = 0; s < n; s++) st.push(env.DB.prepare('INSERT INTO file_chunks (id, seq, data) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM files WHERE id = ?)').bind(id, s, buf.slice(s * CHUNK, (s + 1) * CHUNK).buffer, id));
  const r = await env.DB.batch(st);
  if (!r[1].meta.changes) return bad('You have uploaded 100 MB in the last 24 hours, the most allowed. Try again tomorrow.', 429);
  await sweep(env, now);
  return json({ id, url: '/_blob/' + id, sizeBytes: buf.length, contentType: type, sha: fsha });
}

/* ---------- what each step of a record's life may change ---------- */
const CONTENT = ['kind', 'name', 'title', 'numLabel', 'num', 'lead', 'date', 'summary', 'body', 'bold', 'hb', 'signers', 'nb', 'drive', 'file'];
const SERVER_OWNED = ['created', 'updated', 'log', 'seal'];   // written by the server; values sent by the page are ignored
const PLACEHOLDER = /\{[^{}]{1,80}\}/;
async function checkFile(env, f, p = 'file') {
  vobj(f, FILE, p, ['asset', 'sha']);
  const row = await fileRow(env, f.asset);
  if (!row || row.type !== 'application/pdf') no('The PDF for this record is not stored. Upload it again.', 400);
  if (await fileSha(env, f.asset) !== f.sha) no('The PDF fingerprint does not match the stored file.', 400);
  if (own(f, 'size') && f.size !== row.size) no('The PDF size does not match the stored file.', 400);
  if (f.thumb) { const t = await fileRow(env, f.thumb); if (!t || !t.type.startsWith('image/')) no('The preview image is not stored. Upload it again.', 400); }
}
// The A4 PDF is made in the browser, but it is fully determined by the record (see a4.js), so the server
// stores the fingerprint of what it was made from (`key`), and anyone's "Check integrity" can re-make it.
async function stampA4(env, a, cur, now, by) {
  vobj(a, A4, 'a4', ['asset', 'sha', 'pages']);
  const row = await fileRow(env, a.asset);
  if (!row || row.type !== 'application/pdf') no('The A4 PDF is not stored. Make it again.', 400);
  if (await fileSha(env, a.asset) !== a.sha) no('The A4 PDF fingerprint does not match the stored file.', 400);
  if (!(a.pages >= 1 && a.pages <= 5000)) no('The A4 PDF must have between 1 and 5000 pages.', 400);
  // Only the current renderer's A4 PDFs are stored: a page opened before a release could make other bytes.
  if (a.rev !== A4REV) no('This page is out of date. Reload it, then save the A4 PDF again.', 409);
  return { asset: a.asset, sha: a.sha, pages: a.pages, size: row.size, at: now, v: cur.seal?.v || 0, status: cur.status, by, key: await sha(a4Key(cur)), rev: A4REV };
}
// Signing a step needs the `updated` value of the record the official was looking at.
function seenIt(cur, body) {
  if (!own(body, 'seen')) no('Reload the page and try again.', 400);
  if (body.seen !== (cur.updated ?? 0)) no('This record changed since you opened it. Look at it again, then try again.', 409);
}
async function checkNum(env, d, id) {
  const num = String(d.num || '').toUpperCase();
  if (!num) return;
  const rs = (await env.DB.prepare("SELECT id, json_extract(data, '$.num') AS num FROM records WHERE col = 'docs' AND id != ?").bind(id).all()).results;
  if (rs.some(r => String(r.num || '').toUpperCase() === num)) no(`${d.num} is already used by another record. Change the number first.`, 409);
}
async function makeSeal(env, d, now, by, v) {
  let fh = null;
  if (d.format === 'file') {
    if (!d.file?.asset) no('Upload the PDF first.', 400);
    fh = await fileSha(env, d.file.asset);
    if (!fh || fh !== d.file.sha) no('The stored PDF does not match this record. Upload it again.', 400);
  }
  return { hash: await sha(d.format === 'file' ? JSON.stringify(meta(d)) + '\n' + fh : canonDoc(d)), file: fh, at: now, by, v };
}
async function notaryName(env, me, name) {
  if (typeof name !== 'string' || !name.trim()) no('Enter the Notary Public.', 400);
  if (me.id !== 'recovery' && name === me.name) return;
  const ok = await env.DB.prepare("SELECT 1 AS x FROM officials WHERE active = 1 AND name = ? AND (role IN ('Notary Public', 'Founder') OR instr(perms, '\"notarize\"') > 0)").bind(name).first();
  if (!ok) no('The Notary Public must be an official listed on the Officials page who may notarize.', 403);
}
// Editing locks: one official edits a draft (or an amendment) at a time, from one tab. While the lock is
// held, nobody else can change, seal or delete that record. The editor renews it; it lapses on its own.
const tabOf = req => { const t = req.headers.get('x-cg-tab') || ''; return /^[a-z0-9]{8,40}$/.test(t) ? t : ''; };
async function notLocked(env, me, req, id) {
  const l = await env.DB.prepare('SELECT who, tab, name FROM locks WHERE id = ? AND until > ?').bind(id, Date.now()).first();
  if (l && !(l.who === me.id && l.tab === tabOf(req)))
    no(l.who === me.id ? 'You are editing this record in another tab or window. Finish there first.' : `${l.name} is editing this record right now. Try again when they have finished.`, 409);
}
async function lock(req, env, me, id) {
  const tab = tabOf(req);
  if (!tab) return bad('Reload the page and try again.', 400);
  const now = Date.now();
  if (req.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM locks WHERE id = ? AND tab = ?').bind(id, tab).run();
    return json({ ok: true });
  }
  if (req.method !== 'POST') return bad('Method not allowed.', 405);
  const row = await env.DB.prepare("SELECT data FROM records WHERE col = 'docs' AND id = ?").bind(id).first();
  const d = row ? JSON.parse(row.data) : null;
  if (!d) return bad('No such record.', 404);
  if (d.status !== 'draft' && d.status !== 'amending') return bad('Only drafts and records being amended can be edited.', 409);
  const ep = d.format === 'file' ? 'file' : 'draft';
  if (!can(me, ep)) return bad(`You need the “${PERM_NAMES[ep]}” permission to edit this record.`, 403);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM locks WHERE until < ?').bind(now - DAY * 1000),
    env.DB.prepare('INSERT INTO locks (id, who, tab, name, until) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET who = excluded.who, tab = excluded.tab, name = excluded.name, until = excluded.until WHERE locks.until <= ? OR locks.tab = excluded.tab')
      .bind(id, me.id, tab, me.name, now + LOCK_MS, now),
  ]);
  const l = await env.DB.prepare('SELECT who, tab, name, until FROM locks WHERE id = ?').bind(id).first();
  if (l.tab === tab) return json({ ok: true, until: l.until, updated: d.updated ?? 0 });
  return bad(l.who === me.id ? 'You are editing this record in another tab or window.' : `${l.name} is editing this record right now. Try again when they have finished.`, 409);
}

const contentSize = d => JSON.stringify(CONTENT.map(k => d[k] ?? null)).length;
const REPLACED = ['Replacement PDF uploaded for the amendment', 'PDF replaced'];
async function writeDoc(env, me, cur, body, method, id, now) {
  const need = (p, why = 'for that') => { if (!can(me, p)) no(`You need the “${PERM_NAMES[p]}” permission ${why}.`); };
  const entry = (what, file) => ({ at: now, what, by: me.name, ...(file ? { file } : {}) });
  const res = { drop: [], keep: [] };
  if (method === 'DELETE') {
    if (!cur) no('No such record.', 404);
    if (cur.status !== 'draft') no('Only drafts can be deleted; sealed records are kept for good.');
    need(cur.format === 'file' ? 'file' : 'draft', 'to delete this draft');
    res.out = null;
    res.drop = [cur.file?.asset, cur.file?.thumb, cur.a4?.asset];
    return res;
  }
  const input = {};
  for (const k of Object.keys(body)) if (!SERVER_OWNED.includes(k) && k !== 'from' && k !== 'seen' && k !== 'folder') input[k] = body[k];

  if (!cur) {
    if (method !== 'PUT') no('No such record.', 404);
    if (/^(registry|notary-book|officials|edit-|folder-)/i.test(id) || id.includes('~')) no('That record id is reserved.', 400);
    const d = input;
    vobj(d, DOC, 'record', ['format', 'status']);
    for (const k of ['notary', 'amend', 'a4']) if (d[k] != null) no('A new record cannot already be notarized, amended or have an A4 PDF.');
    for (const k of ['notary', 'amend', 'a4']) delete d[k];
    const ep = d.format === 'file' ? 'file' : 'draft';
    if (d.format === 'file') await checkFile(env, d.file || no('Choose the PDF to file.', 400));
    else if (d.file != null) no('Only filed PDFs carry a file.', 400);
    const from = TEMPLATES.includes(body.from) ? body.from : '';
    if (d.status === 'template') { if (!me.founder) no('Only a Founder can add templates.'); d.log = [entry('Template added')]; }
    else if (d.status === 'draft') { need(ep); d.log = [entry(d.format === 'file' ? 'Filed as a PDF' : from ? `Drafted from the ${from} template` : 'Drafted')]; }
    else if (d.status === 'sealed') {
      if (d.format !== 'file') no('Save the document as a draft first, then seal it.');
      if (!(can(me, 'file') && can(me, 'seal'))) no('You need the “File PDFs” and “Seal records” permissions to file a sealed PDF.');
      await checkNum(env, d, id);
      d.seal = await makeSeal(env, d, now, me.name, 1);
      d.log = [entry('Filed as a PDF'), entry('Sealed and entered into the record')];
    } else no('A new record starts as a draft.');
    d.created = now; d.updated = now;
    vobj(d, DOC, 'record');
    res.out = d;
    res.content = true;
    return res;
  }

  if (method === 'PUT') no('That record already exists.', 409);
  const ep = cur.format === 'file' ? 'file' : 'draft';
  const changed = Object.keys(input).filter(k => JSON.stringify(cur[k] ?? null) !== JSON.stringify(input[k] ?? null));
  if (changed.includes('format')) no('The format of a record cannot change.');
  // Every save names the version of the record it was made from, so nothing is overwritten unseen. A save
  // that changes nothing is checked as well: an editor that missed someone else's change learns of it here.
  // The A4 PDF of a sealed record may name instead what it was drawn from (its key), so a save is not refused
  // only because something else (another A4 PDF) was saved meanwhile; the rules below then decide.
  const a4For = cur.status === 'sealed' && changed.length === 1 && changed[0] === 'a4' && isObj(input.a4) && typeof input.a4.key === 'string' && input.a4.key === await sha(a4Key(cur));
  if (!a4For) seenIt(cur, body);
  if (!changed.length) { res.out = cur; res.noop = true; return res; }   // nothing to write
  const from = cur.status, to = own(input, 'status') ? input.status : from;
  const only = (keys, m) => { const x = changed.filter(k => !keys.includes(k)); if (x.length) no(typeof m === 'function' ? m(x) : m); };
  const next = { ...cur, ...input, status: to };
  const log = [...(cur.log || [])];
  // The stored A4 PDF always shows the record as it is now: any change to what it shows takes it off the
  // record. A draft's A4 PDF is simply dropped; a sealed version's is kept in the history (or the snapshot).
  // While two A4 PDFs are disputed, only a Founder may take the record a step further, and the history says so.
  const unsettled = () => {
    if (!cur.a4?.disputed) return;
    if (!me.founder) no('Two different A4 PDFs were offered for this record. A Founder must settle which is right first: Check integrity, then Update the A4 PDF.', 409);
    log.push(entry('The A4 PDF dispute was not settled; the stored A4 PDF and the other one offered are both kept', cur.a4.asset));
  };
  const clearA4 = keepIt => { if (!cur.a4) return; next.a4 = null; if (keepIt) { log.push(entry('A4 PDF of the earlier state kept', cur.a4.asset)); res.keep.push(cur.a4.asset); } else res.drop.push(cur.a4.asset); };

  if (from === 'template') {
    if (!me.founder) no('Only a Founder can change templates.');
    if (to !== 'template') no('A template stays a template; start a new document from it instead.');
    only(CONTENT.filter(k => k !== 'file'), x => `${x.join(', ')} cannot be set on a template.`);
    res.content = true;
  } else if ((from === 'draft' || from === 'amending') && to === from) {
    only([...CONTENT, 'a4'], x => `${x.join(', ')} cannot be changed while the record is ${from === 'draft' ? 'a draft' : 'being amended'}.`);
    const edits = changed.filter(k => CONTENT.includes(k));
    if (edits.length) { need(ep, 'to edit this record'); res.content = true; clearA4(false); }
    if (changed.includes('file')) {
      if (cur.format !== 'file') no('Only filed PDFs carry a file.', 400);
      // The file entry only changes by replacing the PDF itself. One history line covers all the
      // replacements in a row: a later one updates it, and the PDF it replaced is let go.
      if (!isObj(next.file) || next.file.asset === cur.file?.asset) no('Replace the PDF itself to change it.', 400);
      await checkFile(env, next.file);
      const e = entry(from === 'amending' ? REPLACED[0] : REPLACED[1], next.file.asset);
      if (REPLACED.includes(log.at(-1)?.what)) log[log.length - 1] = e; else log.push(e);
      res.drop.push(cur.file?.asset, cur.file?.thumb);
    }
    if (changed.includes('a4')) {
      if (cur.format === 'file') no('Filed PDFs are kept exactly as filed.', 400);
      if (changed.length > 1) no('Save the A4 PDF on its own.', 400);
      need(ep, 'to save its A4 PDF');
      next.a4 = await stampA4(env, input.a4 || no('Send the A4 PDF.', 400), cur, now, me.name);
      if (cur.a4?.asset !== next.a4.asset) res.drop.push(cur.a4?.asset);
    }
  } else if ((from === 'draft' || from === 'amending') && to === 'sealed') {
    need('seal', 'to seal records');
    only(['status', 'signers'], x => `Sealing cannot change ${x.join(', ')} at the same time. Save those changes first.`);
    if (changed.includes('signers')) {
      const a = cur.signers || [], b = input.signers;
      if (!Array.isArray(b) || b.length !== a.length || b.some((s, i) => !isObj(s) || Object.keys(s).some(k => !own(SIGNER, k)) || ['cap', 'name', 'title'].some(k => (s[k] || '') !== (a[i]?.[k] || ''))))
        no('Sealing only records the signatures. Change the signature block in the editor first.');
    }
    if (cur.format !== 'file' && PLACEHOLDER.test(canonDoc(next))) no('Replace the {…} placeholders before sealing.', 400);
    await checkNum(env, next, id);
    const v = (cur.seal?.v || 0) + 1;
    next.seal = await makeSeal(env, next, now, me.name, v);
    next.amend = null;
    clearA4(false);   // an A4 PDF made before sealing is not the sealed record's
    // The amendment's authority stays in the history once the record is sealed again.
    const am = cur.amend, how = am ? `: ${am.method === 'formal' ? 'formal amendment' : 'directive to the Notary Public'} approved by ${(am.approvers || []).join(', ')}; change executed by ${am.executor}${am.by ? '; opened by ' + am.by : ''}` : '';
    log.push(entry(v > 1 ? `Amendment ${v - 1} sealed${how}` : 'Sealed and entered into the record'));
  } else if (from === 'sealed' && to === 'sealed') {
    only(['notary', 'a4'], 'This record is sealed. Open an amendment to change it.');
    if (changed.length > 1) no('Notarize and save the A4 PDF one at a time.', 400);
    if (changed.includes('notary')) {
      need('notarize', 'to notarize records');
      if (cur.notary?.name) no('This record is already notarized.', 409);
      const n = input.notary;
      vobj(n, NOTARY, 'notary', ['name', 'date']);
      if (!n.date) no('Enter the date of the acknowledgment.', 400);
      await notaryName(env, me, n.name);
      unsettled();
      next.notary = { name: n.name.trim(), date: n.date, state: n.state || '', county: n.county || '', by: me.name };
      clearA4(true);
      log.push(entry('Notarial acknowledgment recorded'));
    }
    if (changed.includes('a4')) {
      if (cur.format === 'file') no('Filed PDFs are kept exactly as filed.', 400);
      if (!(can(me, 'seal') || can(me, 'notarize'))) no('You need the “Seal records” or “Notarize” permission to save the A4 PDF of a sealed record.');
      const a = await stampA4(env, input.a4 || no('Send the A4 PDF.', 400), cur, now, me.name);
      // made from this very version, by this revision of the renderer (an older one may lay it out differently)
      const sameState = cur.a4?.key && cur.a4.key === a.key, current = sameState && (cur.a4.rev ?? 1) === A4REV;
      // While two A4 PDFs are disputed, only a Founder decides, whichever renderer made the stored one.
      if (cur.a4?.disputed && !me.founder && a.sha !== cur.a4.sha) no('A different A4 PDF has already been offered for this version. A Founder must check it.', 409);
      if (!cur.a4) { next.a4 = a; log.push(entry('A4 PDF saved', a.asset)); }
      else if (!current) {   // made by an earlier version of this site, or from an earlier state
        next.a4 = cur.a4.disputed ? { ...a, settled: now } : a; res.keep.push(cur.a4.asset);
        log.push(entry(sameState ? 'A4 PDF made by an earlier version of the site kept' : 'A4 PDF of the earlier state kept', cur.a4.asset), entry(cur.a4.disputed ? 'A4 PDF replaced by a Founder; the dispute is settled' : 'A4 PDF saved', a.asset));
      } else if (a.sha === cur.a4.sha) {
        // The same bytes. Nothing to do, unless a Founder's copy settles a dispute in favour of the stored
        // file, or corrects the page count stored with it.
        if (!me.founder || (!cur.a4.disputed && cur.a4.pages === a.pages)) { res.out = cur; res.noop = true; return res; }
        const { disputed: _, ...same } = cur.a4;
        next.a4 = { ...same, pages: a.pages, settled: now };
        log.push(entry(cur.a4.disputed ? 'A Founder confirmed the stored A4 PDF as the right one' : 'A Founder corrected the page count of the A4 PDF'));
      }
      else if (me.founder) {   // a Founder repairs it
        next.a4 = { ...a, settled: now }; res.keep.push(cur.a4.asset);
        log.push(entry('Replaced A4 PDF kept', cur.a4.asset), entry('A4 PDF replaced', a.asset));
      } else {
        // The renderer makes the same bytes from the same record, so two different A4 PDFs for one version
        // mean one of them is wrong. Neither replaces the other: both are kept and the Founders are told.
        if (cur.a4.disputed) no('A different A4 PDF has already been offered for this version. A Founder must check it.', 409);
        if (cur.a4.settled) no('A Founder has already checked the A4 PDF of this version.', 409);
        next.a4 = { ...cur.a4, disputed: true };
        res.keep.push(a.asset);
        log.push(entry('A different A4 PDF was offered for this version; a Founder must check which is right', a.asset));
        res.reply = { status: 409, error: 'A different A4 PDF was already saved for this version. Both are kept, and the Founders are asked to check them with Check integrity.' };
      }
    }
  } else if (from === 'sealed' && to === 'amending') {
    need('amend', 'to open amendments');
    only(['status', 'amend'], 'Opening an amendment cannot change the record at the same time.');
    const a = input.amend;
    vobj(a, AMEND, 'amend', ['method', 'approvers', 'executor', 'reason']);
    if (!a.executor.trim() || !a.reason.trim()) no('Say who executes the change and what changes.', 400);
    const fs = (await env.DB.prepare("SELECT name FROM officials WHERE role = 'Founder' AND active = 1 ORDER BY created, name").all()).results.map(r => r.name);
    if (!fs.length) no('List the Founders on the Officials page before amending a record.', 409);
    if (!fs.every(n => a.approvers.includes(n))) no(`Every Founder must approve an amendment: ${fs.join(', ')}.`);
    next.amend = { method: a.method, approvers: fs, executor: a.executor.trim(), reason: a.reason.trim(), at: now, by: me.name };
    unsettled();
    next.notary = null;
    next.a4 = null;   // the sealed version keeps its A4 PDF in the snapshot, and the history links to it
    if (cur.a4?.asset) { res.keep.push(cur.a4.asset); if (!log.some(e => e.file === cur.a4.asset)) log.push(entry('A4 PDF of the sealed version kept', cur.a4.asset)); }
    log.push(entry(`Amendment opened by ${a.method === 'formal' ? 'formal amendment' : 'directive to the Notary Public'}: ${a.reason.trim()}`));
    const v = cur.seal?.v || 1;
    res.version = { id: `${id}~v${v}`, data: { doc: id, v, at: now, snap: cur } };
  } else no('That change of status is not allowed.');

  next.log = log;
  next.updated = now;
  vobj(next, DOC, 'record', ['format', 'status']);
  res.out = next;
  return res;
}
function writeNotary(me, cur, body, method, now) {
  if (!can(me, 'notarize')) no('You need the “Notarize” permission to keep the Notary book.');
  if (method === 'DELETE') { if (!cur) no('No such line.', 404); return { out: null }; }
  if (method === 'PATCH' || cur) no('Lines in the Notary book are added or removed, not changed.', 409);
  const { by: _, ...d } = body;
  vobj(d, NOTE, 'line', ['notary', 'doc', 'date']);
  if (!d.notary.trim() || !d.doc.trim() || !d.date) no('Enter the notary, the document and the date.', 400);
  return { out: { ...d, created: now, by: me.name } };
}
function writeConfig(me, cur, body, method, id) {
  if (!me.founder) no('Only a Founder can change settings.');
  if (id !== 'officials') no('Unknown setting.', 404);
  if (method === 'DELETE') no('Settings cannot be deleted.');
  const out = method === 'PUT' || !cur ? { ...body } : { ...cur, ...body };
  vobj(out, CONFIG, 'settings');
  return { out };
}

/* ---------- records only officials may see ---------- */
// What each list leaves out for anyone who is not signed in as an official: private records, their earlier
// versions, and the Notary book's lines about them.
const HIDDEN = {
  docs: "json_extract(data, '$.private') = 1",
  versions: "json_extract(data, '$.snap.private') = 1",
  notary: "EXISTS (SELECT 1 FROM records d WHERE d.col = 'docs' AND d.id = json_extract(records.data, '$.docId') AND json_extract(d.data, '$.private') = 1)",
};
const shown = (col, me) => me || !own(HIDDEN, col) ? '' : ` AND NOT COALESCE(${HIDDEN[col]}, 0)`;

/* ---------- public or private ---------- */
// Makes a record public or private, with everything that belongs to it: its earlier versions, its Notary book lines
// (HIDDEN looks them up) and its files. It isn't part of the document, so the seal and the fingerprint stay as they
// are, and the history says who changed it. Registration records name members, many of them children: always private.
async function setVisibility(env, by, id, priv, seen) {
  if (typeof priv !== 'boolean') return bad('Choose public or private.', 400);
  const row = await env.DB.prepare("SELECT data FROM records WHERE col = 'docs' AND id = ?").bind(id).first();
  if (!row) return bad('No such record.', 404);
  const cur = JSON.parse(row.data);
  if (cur.status === 'template') return bad('Templates are always public.', 409);
  if (id.startsWith('reg-')) return bad('Registration records are always private.', 403);
  if (!!cur.private === priv) return json({ ok: true, data: cur });
  if (seen !== (cur.updated ?? 0)) return bad('This record changed since you opened it. Look at it again, then try again.', 409);
  const now = Date.now();
  if (await env.DB.prepare('SELECT 1 AS x FROM locks WHERE id = ? AND until > ?').bind(id, now).first()) return bad('Someone is editing this record right now. Try again when they have finished.', 409);
  const mark = ({ private: _, ...d }) => priv ? { ...d, private: true } : d;
  const next = { ...mark(cur), updated: now, log: [...(cur.log || []), { at: now, what: priv ? 'Made private: only officials can see it' : 'Made public', by }] };
  const text = JSON.stringify(next), files = new Set();
  const collect = d => { for (const a of [d.file?.asset, d.file?.thumb, d.a4?.asset, ...(d.log || []).map(l => l.file)]) if (HEX32.test(a || '')) files.add(a); };
  collect(cur);
  let delta = text.length - row.data.length;
  const olds = (await env.DB.prepare("SELECT id, data FROM records WHERE col = 'versions' AND json_extract(data, '$.doc') = ?").bind(id).all()).results.map(v => {
    const d = JSON.parse(v.data); collect(d.snap);
    const t = JSON.stringify({ ...d, snap: mark(d.snap) }); delta += t.length - v.data.length;
    return [t, v.id];
  });
  const flag = 'w:' + rand(), MINE = 'EXISTS (SELECT 1 FROM meta WHERE k = ?)';
  const r = await env.DB.batch([   // all of it or none, as in record() below
    env.DB.prepare("INSERT INTO meta (k, v) SELECT ?, '1' WHERE EXISTS (SELECT 1 FROM records WHERE col = 'docs' AND id = ? AND data = ?)").bind(flag, id, row.data),
    env.DB.prepare(`UPDATE records SET data = ?, updated = ? WHERE col = 'docs' AND id = ? AND ${MINE}`).bind(text, now, id, flag),
    ...olds.map(([t, vid]) => env.DB.prepare(`UPDATE records SET data = ? WHERE col = 'versions' AND id = ? AND ${MINE}`).bind(t, vid, flag)),
    // A file that another record on the other side also uses stays as that record needs it.
    env.DB.prepare(`UPDATE files SET priv = ? WHERE id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM records o WHERE o.col = 'docs' AND o.id != ? AND COALESCE(json_extract(o.data, '$.private'), 0) != ? AND instr(o.data, files.id) > 0) AND ${MINE}`).bind(+priv, JSON.stringify([...files]), id, +priv, flag),
    env.DB.prepare(`UPDATE meta SET v = CAST(CAST(v AS INTEGER) + ? AS TEXT) WHERE k = 'bytes' AND ${MINE}`).bind(delta, flag),
    ...['docs', 'versions', 'notary'].map(c => env.DB.prepare(`INSERT INTO meta (k, v) SELECT ?, '1' WHERE ${MINE} ON CONFLICT (k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT)`).bind('gen:' + c, flag)),
    env.DB.prepare('DELETE FROM meta WHERE k = ?').bind(flag),
  ]);
  return r[0].meta.changes ? json({ ok: true, data: next }) : bad('This record changed at the same moment. Try again.', 409);
}

// For the Bureau of Information only (a service binding, not reachable from the web): its admin sign-in sees every
// record there, can make one public or private, and sets what each CAP card may do here. Home is asked each time whose sign-in the `ref` is.
export class Bureau extends WorkerEntrypoint {
  // Who changes it, for the history: the master login, or a member whose card Home has made an admin. Null for anyone else.
  async admin(ref) { const who = await this.env.HOME.check('information', ref); return who?.master ? 'Admin sign-in (Bureau of Information)' : who?.admin ? who.full_name : null; }
  async docs(ref) {
    if (!await this.admin(ref)) return null;
    await schema(this.env);
    const rs = (await this.env.DB.prepare("SELECT id, data FROM records WHERE col = 'docs' ORDER BY id").all()).results;
    return rs.map(({ id, data }) => { const d = JSON.parse(data); return { id, name: d.name, title: d.title, num: d.num, kind: d.kind, date: d.date, status: d.status, private: !!d.private, fixed: id.startsWith('reg-') || d.status === 'template', updated: d.updated ?? 0 }; });
  }
  async setPrivate(ref, id, priv, seen) {
    const by = await this.admin(ref);
    if (!by) return { status: 403, error: 'Sign in again as the admin.' };
    await schema(this.env);
    const r = await setVisibility(this.env, by, String(id), priv, seen);
    return { status: r.status, error: (await r.json()).error };
  }
  // The officials with a CAP card, and the PIN their powers were given under.
  async officials(ref) {
    if (!await this.admin(ref)) return null;
    await schema(this.env);
    const rs = (await this.env.DB.prepare('SELECT * FROM officials WHERE card_id IS NOT NULL AND active = 1').all()).results;
    return rs.map(o => ({ card_id: o.card_id, epoch: o.card_pin, founder: o.role === 'Founder', perms: permsOf(o) }));
  }
  // Makes the card's owner an official with these permissions. With none, the official is switched off, because any
  // official can see the private records.
  async setPerms(ref, cardId, perms) {
    const { env } = this, fail = (status, error) => ({ status, error });
    if (!await this.admin(ref)) return fail(403, 'Sign in again as the admin.');
    if (!env.CARDS_DB) return fail(503, 'The CAP cards are not connected to Government Records.');
    await schema(env);
    const list = PERMS.filter(p => Array.isArray(perms) && perms.includes(p)), now = Date.now();
    const o = await env.DB.prepare('SELECT * FROM officials WHERE card_id = ?').bind(cardId).first();
    if (o?.role === 'Founder') return fail(409, 'They are a Founder in Government Records. Change that on its Officials page.');
    if (!list.length) {
      if (o) await env.DB.batch([
        env.DB.prepare("UPDATE officials SET perms = '[]', active = 0, sess = ?, updated = ? WHERE id = ? AND role != 'Founder'").bind(rand(), now, o.id),
        env.DB.prepare('DELETE FROM link_tokens WHERE official = ? AND used IS NULL').bind(o.id),
      ]);
      return { status: 200, perms: [] };
    }
    const card = await env.CARDS_DB.prepare("SELECT c.full_name, p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE c.card_id = ? AND c.status = 'approved'").bind(cardId).first();
    if (!card?.epoch) return fail(409, 'Approve this card first, and have its owner choose a PIN.');
    if (o) {
      await env.DB.prepare("UPDATE officials SET perms = ?, active = 1, card_pin = ?, card_name = ?, updated = ? WHERE id = ? AND role != 'Founder'").bind(JSON.stringify(list), card.epoch, card.full_name, now, o.id).run();
      return { status: 200, perms: list };
    }
    // Someone who already signs in there with a code would become two officials.
    if (await env.DB.prepare('SELECT 1 AS x FROM officials WHERE card_id IS NULL AND active = 1 AND name = ? COLLATE NOCASE').bind(card.full_name).first())
      return fail(409, `${card.full_name} is already an official in Government Records with a sign-in code. On its Officials page, make them a one-time link and have them connect their CAP card. Then you can set this here.`);
    const code = newCode();
    try {
      await env.DB.prepare("INSERT INTO officials (id, name, role, title, code, code_hash, perms, active, sess, created, updated, card_id, card_pin, card_name) VALUES (?, ?, 'Official', '', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)")
        .bind('o' + hex(crypto.getRandomValues(new Uint8Array(6))), card.full_name, code, await codeHash(code), JSON.stringify(list), rand(), now, now, cardId, card.epoch, card.full_name).run();
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) return fail(409, 'This card changed at the same moment. Try again.');
      throw e;
    }
    return { status: 200, perms: list };
  }
}

/* ---------- folders ---------- */
// Everyone else sees a folder only while it holds a record they can see, and is never told that a private record is
// in one. So a folder's name stays with the officials until a public record is put in it.
async function folderList(env, me) {
  const [fs, ps] = await env.DB.batch([
    env.DB.prepare('SELECT id, name FROM folders ORDER BY key'),
    env.DB.prepare(`SELECT places.doc, places.folder FROM places JOIN records ON records.col = 'docs' AND records.id = places.doc WHERE 1${shown('docs', me)}`),
  ]);
  const used = new Set(ps.results.map(p => p.folder));
  return { folders: fs.results.filter(f => me || used.has(f.id)), places: Object.fromEntries(ps.results.map(p => [p.doc, p.folder])) };
}
function folderName(v) {
  const name = typeof v === 'string' ? v.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim() : '';
  if (!name) no('Give the folder a name.', 400);
  if (name.length > 80) no('The name is too long (at most 80 characters).', 400);
  return { name, key: name.normalize('NFKC').toLowerCase() };
}
function folderDocs(v) {
  if (!Array.isArray(v) || v.length > 1000 || v.some(x => typeof x !== 'string' || !ID.test(x))) no('The records to move must be a list of record ids.', 400);
  return JSON.stringify(v);
}
const PLACE = "INSERT INTO places (doc, folder) SELECT r.id, f.id FROM records r JOIN folders f ON f.id = ? WHERE r.col = 'docs' AND r.id IN (SELECT value FROM json_each(?)) ON CONFLICT (doc) DO UPDATE SET folder = excluded.folder";
async function folders(req, env, me, id) {
  const m = req.method;
  if ((m === 'GET' || m === 'HEAD') && !id) return json(await folderList(env, me));
  if (!can(me, 'draft') && !can(me, 'file')) return bad(`You need the “${PERM_NAMES.draft}” or “${PERM_NAMES.file}” permission to change folders.`, 403);
  const TAKEN = 'There is already a folder with that name.', GONE = 'That folder is gone. Reload the page.';
  try {
    if (m === 'POST' && !id) {   // a new folder, with the given records in it
      const b = await readJSON(req, 262144), { name, key } = folderName(b.name), docs = folderDocs(b.docs ?? []), fid = rand().slice(0, 12);
      const r = await env.DB.batch([
        env.DB.prepare('INSERT INTO folders (id, name, key, created, by) SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM folders) < ?').bind(fid, name, key, Date.now(), me.name, FOLDERS_MAX),
        env.DB.prepare(PLACE).bind(fid, docs),
      ]);
      if (!r[0].meta.changes) return bad(`There can be at most ${FOLDERS_MAX} folders. Delete one first.`, 409);
      return json({ id: fid, ...await folderList(env, me) });
    }
    if (m === 'POST' && id === 'move') {   // into a folder, or out of any (folder: '')
      const b = await readJSON(req, 262144), docs = folderDocs(b.docs);
      if (b.folder === '') await env.DB.prepare('DELETE FROM places WHERE doc IN (SELECT value FROM json_each(?))').bind(docs).run();
      else {
        if (typeof b.folder !== 'string' || !await env.DB.prepare('SELECT 1 AS x FROM folders WHERE id = ?').bind(b.folder).first()) return bad(GONE, 404);
        await env.DB.prepare(PLACE).bind(b.folder, docs).run();
      }
      return json(await folderList(env, me));
    }
    if (m === 'PATCH' && id) {
      const { name, key } = folderName((await readJSON(req, 4096)).name);
      const r = await env.DB.prepare('UPDATE folders SET name = ?, key = ? WHERE id = ?').bind(name, key, id).run();
      return r.meta.changes ? json(await folderList(env, me)) : bad(GONE, 404);
    }
    if (m === 'DELETE' && id) {   // the records in it stay, in no folder
      await env.DB.batch([env.DB.prepare('DELETE FROM places WHERE folder = ?').bind(id), env.DB.prepare('DELETE FROM folders WHERE id = ?').bind(id)]);
      return json(await folderList(env, me));
    }
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) return bad(TAKEN, 409);
    throw e;
  }
  return bad('Method not allowed.', 405);
}

/* ---------- registration records ---------- */
// One unsigned draft for every CAP card that is not rejected, readable by officials only. It holds the name, the
// rank and the dates on the card, never the member number (it signs people in) or the date of birth. The id comes
// from the card's permanent id, so running this again only adds the cards that have no record yet.
const RANKS = { founder: 'Founder', governor: 'Governor', chancellor: 'Chancellor', magistrate: 'Magistrate', 'bureau-director': 'Bureau Director', treasurer: 'Treasurer', registrar: 'Registrar', archivist: 'Archivist', schoolmaster: 'Schoolmaster', 'chartered-member': 'Chartered Member', citizen: 'Citizen', resident: 'Resident' };
const REG_BATCH = 40;
const longDate = s => new Date(s + 'T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });
async function registrations(req, env, me) {
  if (!me?.founder) return bad('Only a Founder can make registration records.', 403);
  if (!env.CARDS_DB) return bad('The CAP cards are not connected to this site yet.', 503);
  // Read before the records, so any change made meanwhile makes the write below fail instead of repeating a number.
  const gen = (await env.DB.prepare("SELECT v FROM meta WHERE k = 'gen:docs'").first())?.v || '0';
  const cards = (await env.CARDS_DB.prepare("SELECT card_id, full_name, rank, registered, renewed FROM cards WHERE status != 'rejected' AND card_id IS NOT NULL ORDER BY registered, created, card_id").all()).results;
  const rows = (await env.DB.prepare("SELECT id, json_extract(data, '$.num') AS num FROM records WHERE col = 'docs'").all()).results;
  const have = new Set(rows.map(r => r.id)), missing = [];
  for (const c of cards) { const id = 'reg-' + (await sha('cg-reg:' + c.card_id)).slice(0, 20); if (!have.has(id)) missing.push([id, c]); }
  if (req.method === 'GET' || req.method === 'HEAD') return json({ accounts: cards.length, missing: missing.length });
  if (req.method !== 'POST') return bad('Method not allowed.', 405);
  if (!missing.length) return json({ made: 0, missing: 0 });
  let n = Math.max(0, ...rows.map(r => +(/^CG-REG-(\d{1,9})$/i.exec(r.num || '')?.[1] || 0)));
  const now = Date.now(), todo = missing.slice(0, REG_BATCH).map(([id, c]) => {
    const name = c.full_name.replace(/[*_{}\s]+/g, ' ').trim(), rank = RANKS[c.rank] || c.rank;
    const d = {
      format: 'drafted', status: 'draft', private: true, kind: 'Registration', name: `${name}, registration`, title: 'RECORD OF REGISTRATION',
      numLabel: 'REGISTRATION NO.', num: `CG-REG-${String(++n).padStart(3, '0')}`, lead: name, date: c.registered,
      summary: 'This record enters the account named below in the register of the Capital Government.',
      body: `# ACCOUNT\nName: **${name}**\nRank on the CAP card: **${rank}**\nDate registered: **${longDate(c.registered)}**${c.renewed ? `\nDate last renewed: **${longDate(c.renewed)}**` : ''}`,
      bold: false, hb: false, signers: [], nb: { on: false, state: '', county: '' }, drive: '',
      log: [{ at: now, what: 'Registration record made from the CAP card', by: me.name }], created: now, updated: now,
    };
    vobj(d, DOC, 'record', ['format', 'status']);
    return [id, JSON.stringify(d)];
  });
  const flag = 'w:' + rand(), size = todo.reduce((a, [, t]) => a + t.length, 0), MINE = 'EXISTS (SELECT 1 FROM meta WHERE k = ?)';
  const r = await env.DB.batch([   // all of them or none, as in record() below
    env.DB.prepare("INSERT INTO meta (k, v) SELECT ?, '1' WHERE COALESCE((SELECT v FROM meta WHERE k = 'gen:docs'), '0') = ? AND (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'bytes') + ? <= ?").bind(flag, gen, size, STORE_MAX),
    ...todo.map(([id, t]) => env.DB.prepare(`INSERT INTO records (col, id, data, updated) SELECT 'docs', ?, ?, ? WHERE ${MINE}`).bind(id, t, now, flag)),
    env.DB.prepare(`UPDATE meta SET v = CAST(CAST(v AS INTEGER) + ? AS TEXT) WHERE k = 'bytes' AND ${MINE}`).bind(size, flag),
    env.DB.prepare(`INSERT INTO meta (k, v) SELECT 'gen:docs', '1' WHERE ${MINE} ON CONFLICT (k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT)`).bind(flag),
    env.DB.prepare('DELETE FROM meta WHERE k = ?').bind(flag),
  ]);
  if (!r[0].meta.changes) {
    const b = await env.DB.prepare("SELECT CAST(v AS INTEGER) AS n FROM meta WHERE k = 'bytes'").first();
    return (b?.n ?? 0) + size > STORE_MAX ? bad(FULL, 413) : bad('The records changed at the same moment. Try again.', 409);
  }
  return json({ made: todo.length, missing: missing.length - todo.length });
}

/* ---------- records ---------- */
async function record(req, env, me, col, id) {
  const row = await env.DB.prepare('SELECT data FROM records WHERE col = ? AND id = ?').bind(col, id).first();
  const cur = row ? JSON.parse(row.data) : null;
  const m = req.method;
  if (m === 'GET' || m === 'HEAD') {
    const seen = row && await env.DB.prepare(`SELECT 1 AS x FROM records WHERE col = ? AND id = ?${shown(col, me)}`).bind(col, id).first();
    return json(seen ? { exists: true, data: cur } : { exists: false });
  }
  if (!['PUT', 'PATCH', 'DELETE'].includes(m)) return bad('Method not allowed.', 405);
  const body = m === 'DELETE' ? null : await readJSON(req, CONTENT_MAX + 65536);
  if (col === 'docs' && cur && (cur.status === 'draft' || cur.status === 'amending')) await notLocked(env, me, req, id);
  const now = Date.now();
  const w = col === 'docs' ? await writeDoc(env, me, cur, body, m, id, now)
    : col === 'notary' ? writeNotary(me, cur, body, m, now)
      : col === 'config' ? writeConfig(me, cur, body, m, id)
        : no('Earlier versions are kept by the server when an amendment opens; they cannot be written or removed.');
  const drop = (w.drop || []).filter(Boolean);
  if (w.noop) return json({ ok: true, data: w.out });
  // Each collection has a change counter (meta 'gen:<col>'), which its list uses as its ETag; the running
  // total of stored text (meta 'bytes') keeps all records together under STORE_MAX. Every write is one
  // transaction that first records, under a key of its own, whether its own precondition holds (the stored text
  // is still what this request read, there is room, the official may start another record); the write and all
  // its bookkeeping then happen only under that key. So a request that loses a race changes nothing at all,
  // not even the totals, whatever another request did meanwhile.
  const flag = 'w:' + rand(), MINE = 'EXISTS (SELECT 1 FROM meta WHERE k = ?)';
  const mine = (sqlText, ...b) => env.DB.prepare(sqlText.replace('%MINE%', MINE)).bind(...b, flag);
  const gen = c => mine(`INSERT INTO meta (k, v) SELECT ?, '1' WHERE %MINE% ON CONFLICT (k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT)`, 'gen:' + c);
  const addBytes = n => mine(`UPDATE meta SET v = CAST(CAST(v AS INTEGER) + ? AS TEXT) WHERE k = 'bytes' AND %MINE%`, n);
  const unflag = env.DB.prepare('DELETE FROM meta WHERE k = ?').bind(flag);
  if (w.out === null) {
    const r = await env.DB.batch([
      env.DB.prepare("INSERT INTO meta (k, v) SELECT ?, '1' WHERE EXISTS (SELECT 1 FROM records WHERE col = ? AND id = ? AND data = ?)").bind(flag, col, id, row.data),
      mine('DELETE FROM records WHERE col = ? AND id = ? AND %MINE%', col, id),
      ...(col === 'docs' ? [mine('DELETE FROM places WHERE doc = ? AND %MINE%', id)] : []),
      addBytes(-row.data.length),
      gen(col),
      unflag,
    ]);
    if (!r[0].meta.changes) return bad(CHANGED, 409);
    for (const a of drop) await dropIfUnused(env, a);
    return json({ ok: true });
  }
  const s = JSON.stringify(w.out);
  if (s.length > MAX_DOC) return bad('That record is too large.', 413);
  if (w.content && contentSize(w.out) > CONTENT_MAX) return bad('That record is too large to keep. Shorten it.', 413);
  const vs = w.version ? JSON.stringify(w.version.data) : '';
  const delta = s.length - (row ? row.data.length : 0) + vs.length;
  // Growing needs room under STORE_MAX; officials other than Founders may start NEW_LIMIT records a day.
  const room = delta > 0 ? " AND (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'bytes') + ? <= ?" : '';
  const roomB = delta > 0 ? [delta, STORE_MAX] : [];
  const limited = !row && !me.founder && (col === 'docs' || col === 'notary'), since = now - DAY * 1000;
  const fresh = limited ? ' AND (SELECT COUNT(*) FROM made WHERE by = ? AND at > ?) < ?' : '';
  const freshB = limited ? [me.id, since, NEW_LIMIT] : [];
  // Compare-and-swap on the stored text, so two changes at once cannot both win.
  const cond = row ? 'EXISTS (SELECT 1 FROM records WHERE col = ? AND id = ? AND data = ?)' : 'NOT EXISTS (SELECT 1 FROM records WHERE col = ? AND id = ?)';
  const st = [
    env.DB.prepare(`INSERT INTO meta (k, v) SELECT ?, '1' WHERE ${cond}${room}${fresh}`).bind(flag, col, id, ...(row ? [row.data] : []), ...roomB, ...freshB),
    row ? mine('UPDATE records SET data = ?, updated = ? WHERE col = ? AND id = ? AND %MINE%', s, now, col, id)
      : mine('INSERT INTO records (col, id, data, updated) SELECT ?, ?, ?, ? WHERE %MINE%', col, id, s, now),
  ];
  // A new record can start in a folder (in none, if that folder was deleted meanwhile).
  if (!row && col === 'docs' && typeof body.folder === 'string' && body.folder) st.push(mine('INSERT OR REPLACE INTO places (doc, folder) SELECT ?, id FROM folders WHERE id = ? AND %MINE%', id, body.folder));
  // The sealed version goes into the history.
  if (w.version) st.push(mine(`INSERT OR REPLACE INTO records (col, id, data, updated) SELECT 'versions', ?, ?, ? WHERE %MINE%`, w.version.id, vs, now), gen('versions'));
  // Files the record now uses are marked, so the clean-up of unused uploads never looks at them again.
  const used = col === 'docs' ? [w.out.file?.asset, w.out.file?.thumb, w.out.a4?.asset, ...(w.keep || [])].filter(x => HEX32.test(x || '')) : [];
  // A private record's files are private too. A file another record uses cannot be taken over that way.
  if (used.length && w.out.private) {
    for (const a of used) if (!row?.data.includes(a) && await env.DB.prepare('SELECT 1 AS x FROM records WHERE instr(data, ?) > 0 LIMIT 1').bind(a).first()) return bad('That file belongs to another record. Upload it again.', 409);
    st.push(mine(`UPDATE files SET priv = 1 WHERE id IN (${used.map(() => '?').join(', ')}) AND %MINE%`, ...used));
  }
  if (used.length) st.push(mine(`UPDATE files SET kept = 1 WHERE id IN (${used.map(() => '?').join(', ')}) AND %MINE%`, ...used));
  st.push(addBytes(delta), gen(col));
  if (limited) st.push(env.DB.prepare('DELETE FROM made WHERE by = ? AND at <= ?').bind(me.id, since), mine('INSERT INTO made (by, at) SELECT ?, ? WHERE %MINE%', me.id, now));
  st.push(unflag);
  const res = await env.DB.batch(st);
  if (!res[0].meta.changes) {
    if (delta > 0) { const b = await env.DB.prepare("SELECT CAST(v AS INTEGER) AS n FROM meta WHERE k = 'bytes'").first(); if ((b?.n ?? 0) + delta > STORE_MAX) return bad(FULL, 413); }
    if (limited) { const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM made WHERE by = ? AND at > ?').bind(me.id, since).first(); if (c.n >= NEW_LIMIT) return bad(`You have started ${NEW_LIMIT} records in the last 24 hours, the most allowed. Try again tomorrow.`, 429); }
    return bad(row ? CHANGED : 'That record already exists.', 409);
  }
  for (const a of drop) await dropIfUnused(env, a);
  if (w.reply) return bad(w.reply.error, w.reply.status);
  return json({ ok: true, data: w.out });
}

async function handle(req, env) {
  const url = new URL(req.url), p = url.pathname, method = req.method;
  let m;
  await schema(env);
  if (method === 'GET' || method === 'HEAD') {
    if (p === '/' || p === '/index.html') return new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': CSP, ...SEC } });
    // A sign-in link, /<official code>: only the page is served here. The page signs in with the code the usual
    // way (a POST, under the same limits as the sign-in box) and takes it out of the address bar and history.
    if (/^\/[A-Za-z0-9]{4}(?:-?[A-Za-z0-9]{4}){3}\/?$/.test(p) || /^\/l\/[a-f0-9]{32}\/?$/.test(p)) return new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'content-security-policy': CSP, ...SEC } });
    if (p === '/shim.js') return new Response(SHIM, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', ...SEC } });
    if (p === '/a4.js') return new Response(A4SRC, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', ...SEC } });
    if (p === '/a4worker.js') return new Response(A4WORKER, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', ...SEC } });
    if (own(LIBS, p)) return new Response(LIBS[p], { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable', ...SEC } });
    if (m = /^\/_blob\/([a-f0-9]{32})$/.exec(p)) return blob(req, env, m[1]);
    if (p === '/api/session') return json(await identify(req, env));
    if (p === '/api/registrations') return registrations(req, env, await session(req, env));
    if (p === '/api/folders') return folders(req, env, await session(req, env));
    if (p === '/api/officials') return officials(req, env, await session(req, env));
    if (m = /^\/api\/col\/([a-z]+)$/.exec(p)) {
      if (!COLS.has(m[1])) return bad('Unknown collection.', 404);
      // The page asks again every 30 seconds; it gets the list only when something in it changed. The counter
      // is read before the records, so a change in between makes the next request fetch the list again.
      const viewer = own(HIDDEN, m[1]) ? await session(req, env) : null;
      const g = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind('gen:' + m[1]).first();
      const tag = `"${BUILD}.${m[1]}.${g?.v || 0}${viewer ? '.o' : ''}"`, h = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', etag: tag, ...SEC };
      if (req.headers.get('if-none-match') === tag) return new Response(null, { status: 304, headers: h });
      const rs = await env.DB.prepare(`SELECT id, data FROM records WHERE col = ?${shown(m[1], viewer)} ORDER BY id`).bind(m[1]).all();
      // The stored text is already JSON, so the list is put together without parsing it again.
      return new Response('{"docs":[' + rs.results.map(r => `{"id":${JSON.stringify(r.id)},"data":${r.data}}`).join(',') + ']}', { headers: h });
    }
    if (m = /^\/api\/doc\/([a-z]+)\/([^/]+)$/.exec(p)) {
      const id = decodeURIComponent(m[2]);
      if (!COLS.has(m[1]) || !ID.test(id)) return bad('Unknown record.', 404);
      return record(req, env, await session(req, env), m[1], id);
    }
    if (p === '/favicon.ico') return new Response(null, { status: 204 });
    return new Response('Not found', { status: 404, headers: SEC });
  }
  // Every write must come from this site's own page.
  if (req.headers.get('x-cg') !== '1') return bad('Writes must come from the records page.', 403);
  if (p === '/api/login' && method === 'POST') return login(req, env);
  if (p === '/api/logout' && method === 'POST') return logout(req, env);
  if (p === '/api/sso' && method === 'POST') return sso(req, env);
  if (p === '/api/connect' && method === 'POST') return connect(req, env);
  const me = await session(req, env);
  // A page sends the official it was opened for; if this browser has signed in as someone else since (in another
  // tab, or by a sign-in link), it must reload rather than act for them.
  // A tab may always let go of its own editing lock, whoever it is signed in as now.
  const was = req.headers.get('x-cg-me'), ownLock = method === 'DELETE' && /^\/api\/lock\//.test(p);
  if (!me) return bad(was && was !== 'none' ? 'You have been signed out (elsewhere, or your code was changed). Sign in again.' : 'Sign in with your official code to change records.', 401);
  if (was !== null && was !== me.id && !ownLock) return bad('This browser is now signed in as someone else (in another tab or window). Reload this page.', 409);
  if (p === '/api/officials' && method === 'POST') return officials(req, env, me);
  if (m = /^\/api\/officials\/([a-z0-9]{1,40})$/.exec(p)) return officials(req, env, me, m[1]);
  if (m = /^\/api\/officials\/([a-z0-9]{1,40})\/links$/.exec(p)) return onceLinks(req, env, me, m[1]);
  if (p === '/api/registrations') return registrations(req, env, me);
  if (m = /^\/api\/folders(?:\/([a-z0-9]{1,40}))?$/.exec(p)) return folders(req, env, me, m[1]);
  if (p === '/api/upload' && method === 'POST') return upload(req, env, me);
  if ((m = /^\/api\/visibility\/([^/]+)$/.exec(p)) && method === 'POST') {
    if (!me.founder) return bad('Only a Founder can make a record public or private.', 403);
    const b = await readJSON(req, 1024);
    return setVisibility(env, me.name, decodeURIComponent(m[1]), b.private, b.seen);
  }
  if (m = /^\/api\/lock\/([^/]+)$/.exec(p)) {
    const id = decodeURIComponent(m[1]);
    if (!ID.test(id)) return bad('Unknown record.', 404);
    return lock(req, env, me, id);
  }
  if ((m = /^\/api\/blob\/([a-f0-9]{32})$/.exec(p)) && method === 'DELETE') {
    if (!me.founder) return bad('Only a Founder can delete stored files.', 403);
    if (await env.DB.prepare('SELECT 1 AS x FROM records WHERE instr(data, ?) > 0 LIMIT 1').bind(m[1]).first()) return bad('That file belongs to a record and is kept.', 409);
    await env.DB.batch([env.DB.prepare('DELETE FROM file_chunks WHERE id = ?').bind(m[1]), env.DB.prepare('DELETE FROM files WHERE id = ?').bind(m[1])]);
    return json({ deleted: true });
  }
  if (m = /^\/api\/doc\/([a-z]+)\/([^/]+)$/.exec(p)) {
    const id = decodeURIComponent(m[2]);
    if (!COLS.has(m[1]) || !ID.test(id)) return bad('Unknown record.', 404);
    return record(req, env, me, m[1], id);
  }
  return bad('Not found.', 404);
}

export default {
  async fetch(req, env) {
    try {
      return await handle(req, env);   // `await`, so refusals thrown anywhere below are answered here
    } catch (e) {
      if (e instanceof Bad) return bad(e.message, e.status);
      console.error(e);
      return bad('Something went wrong on the server.', 500);
    }
  },
};
