import { cardFace } from "../../cards/src/shared/card";
import { drawCard, fitCanvas, loadCardFonts, stampFor } from "../../cards/web/canvas";

const N = "https://cards.capgov.workers.dev/", pe = 12096e5, A = [{ key: "founder", tier: "I", title: "Founder", dot: "#fbbf24" }, { key: "governor", tier: "II", title: "Governor", dot: "#059669" }, { key: "chancellor", tier: "III", title: "Chancellor", dot: "#0284c7" }, { key: "magistrate", tier: "IV", title: "Magistrate", dot: "#6366f1" }, { key: "bureau-director", tier: "V", title: "Bureau Director", dot: "#0d9488" }, { key: "treasurer", tier: "VI", title: "Treasurer", dot: "#ca8a04" }, { key: "registrar", tier: "VII", title: "Registrar", dot: "#f43f5e" }, { key: "archivist", tier: "VIII", title: "Archivist", dot: "#78716c" }, { key: "schoolmaster", tier: "IX", title: "Schoolmaster", dot: "#0891b2" }, { key: "chartered-member", tier: "X", title: "Chartered Member", dot: "#8b5cf6" }, { key: "citizen", tier: "XI", title: "Citizen", dot: "#94a3b8" }, { key: "resident", tier: "XII", title: "Resident", dot: "#d4d4d8" }], K = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], q = ["#1d4593", "#1d7446", "#8a3ffc", "#b3261e", "#0e7490", "#9a5b00", "#5b4ec2", "#2f6f4f"], x = document.getElementById("app"), M = document.getElementById("signout"), B = document.getElementById("who");
function e(t, s = {}, ...n) {
  const a = document.createElement(t);
  for (const [r, i] of Object.entries(s)) i == null || i === false || (r === "class" ? a.className = i : r === "style" ? a.style.cssText = i : r.startsWith("on") ? a.addEventListener(r.slice(2), i) : a.setAttribute(r, i === true ? "" : i));
  for (const r of n.flat()) r == null || r === false || a.append(r instanceof Node ? r : document.createTextNode(String(r)));
  return a;
}
async function I(t, { method: s = "GET", body: n } = {}) {
  let a;
  try {
    a = await fetch(t, { method: s, credentials: "same-origin", headers: n ? { "Content-Type": "application/json" } : {}, body: n ? JSON.stringify(n) : void 0 });
  } catch {
    throw Object.assign(new Error("Couldn't reach the server. Check your connection and try again."), { status: 0, fields: {} });
  }
  let r = {};
  try {
    r = await a.json();
  } catch {
  }
  if (!a.ok) {
    const i = new Error(r.error || "Something went wrong. Please try again.");
    throw i.status = a.status, i.fields = r.fields || {}, i;
  }
  return r;
}
async function T(t, s) {
  try {
    return await I(t, s);
  } catch (n) {
    throw n.status === 401 ? (P(n.message), Object.assign(new Error(n.message), { handled: true })) : n;
  }
}
function b(t, s, n = "") {
  t.textContent = s || "", t.className = `status${n ? ` ${n}` : ""}`;
}
async function E(t, s) {
  if (!t.disabled) {
    t.disabled = true;
    try {
      await s();
    } finally {
      t.disabled = false;
    }
  }
}
function F(t) {
  return A.find((s) => s.key === t) ?? A[A.length - 1];
}
function O(t) {
  const s = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t ?? "");
  return s ? { y: +s[1], m: +s[2], d: +s[3] } : null;
}
function Z(t, s) {
  return [31, t % 4 === 0 && t % 100 !== 0 || t % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][s - 1];
}
function Q(t, s) {
  const n = t.y * 12 + (t.m - 1) + s, a = Math.floor(n / 12), r = n % 12 + 1;
  return { y: a, m: r, d: Math.min(t.d, Z(a, r)) };
}
function ee(t, s) {
  return t.y - s.y || t.m - s.m || t.d - s.d;
}
function S(t) {
  return t ? `${K[t.m - 1]} ${t.d}, ${t.y}` : "";
}
function Y() {
  const t = /* @__PURE__ */ new Date();
  return { y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() };
}
function te(t) {
  const s = Y();
  let n = s.y - t.y;
  return (s.m < t.m || s.m === t.m && s.d < t.d) && (n -= 1), n;
}
function U(t) {
  return Date.UTC(t.y, t.m - 1, t.d);
}
function j(t) {
  const s = O(t.dob), n = O(t.registered), a = O(t.renewed), r = n ? Q(a ?? n, 6) : null;
  let i = { label: "Active", kind: "ok" };
  if (r) {
    const d = Y(), l = Math.round((U(r) - U(d)) / 864e5);
    ee(d, r) > 0 ? i = { label: "Expired", kind: "bad" } : l <= 30 && (i = { label: l <= 0 ? "Expires today" : `Renew soon \xB7 ${l} ${l === 1 ? "day" : "days"} left`, kind: "warn" });
  }
  if (t.status === "pending") i = { label: "Waiting for approval", kind: "warn" };
  if (t.status === "rejected") i = { label: "Not approved", kind: "bad" };
  return { dob: s, issued: n, renewed: a, expires: r, status: i };
}
function H(t) {
  return `${t.slice(0, 4)} ${t.slice(4, 8)} ${t.slice(8)}`;
}
function L(t) {
  return `\u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 \u2022${t.slice(9)}`;
}
function ne(t) {
  return t.split(" ")[0] || t;
}
function z(t) {
  const s = t.split(" ").filter(Boolean);
  return ((s[0]?.[0] ?? "") + (s.length > 1 ? s[s.length - 1][0] : "")).toUpperCase() || "?";
}
function V() {
  const t = (/* @__PURE__ */ new Date()).getHours();
  return t < 12 ? "Good morning" : t < 18 ? "Good afternoon" : "Good evening";
}
function R(t, s) {
  return typeof t == "number" && s - t < 12096e5;
}
function J() {
  return e("span", { class: "badge-new" }, "New");
}
function se(t) {
  let s = 0;
  for (const n of t) s = s * 31 + n.codePointAt(0) >>> 0;
  return q[s % q.length];
}
function ae(t) {
  try {
    return new URL(t).host;
  } catch {
    return t;
  }
}
function re(t) {
  return (t.replace(/[^A-Za-z0-9 ]/g, " ").split(" ").filter((n) => n && !/^(the|of|and|cap)$/i.test(n))[0]?.[0] ?? t[0] ?? "?").toUpperCase();
}
function _(t) {
  M.hidden = !t, B.hidden = !t, B.textContent = t ? t.role === "master" ? "Master sign-in" : t.card.full_name : "";
}
M.addEventListener("click", () => E(M, async () => {
  try {
    await I("/api/logout", { method: "POST" });
  } catch {
  }
  P("You're signed out.", "ok");
}));
async function G() {
  if (confirming) return confirmPage();
  if (verifying) return verifyPage();
  x.replaceChildren(e("p", { class: "loading", role: "status" }, "Loading\u2026"));
  try {
    const t = await I("/api/me");
    if (going && (t.role === "member" || t.role === "master" && going.site === "information")) return await carryOn();
    if (going && t.role === "master") going = null;
    t.role === "master" ? ce(t) : t.role === "member" ? ie(t) : P(t.message ?? "");
  } catch (t) {
    t.status === 401 ? P(t.message) : x.replaceChildren(e("div", { class: "panel" }, e("h1", {}, "Something went wrong"), e("p", { class: "lede" }, t.message), e("p", {}, e("button", { class: "btn primary", type: "button", onclick: G }, "Try again"))));
  }
}
// ---------- being sent here to sign in to another CAP site ----------
// The site opens Home with #to=<site>&c=<challenge>. Once a member is signed in, Home sends them back with a pass.
const SITE_NAMES = { cards: "CAP Cards", records: "Government Records", information: "Bureau of Information" };
let going = null, confirming = null, verifying = null;
function readRequest() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (SITE_NAMES[q.get("to")] && /^[0-9a-f]{64}$/.test(q.get("c") ?? "")) going = { site: q.get("to"), challenge: q.get("c") };
  if (q.has("confirm")) confirming = q.get("confirm");
  if (q.has("verify")) verifying = q.get("verify");
  if (q.has("to") || q.has("confirm") || q.has("verify")) history.replaceState(null, "", "/");
}
/** Opened from the link emailed to a new member: signs them in. */
async function verifyPage() {
  const token = verifying;
  verifying = null, going = null;
  x.replaceChildren(e("p", { class: "loading", role: "status" }, "Signing you in\u2026"));
  try {
    await I("/api/verify", { method: "POST", body: { token } });
  } catch (err) {
    return P(err.message);
  }
  await G(), x.focus();
}
/** Opened from the link in an email. A button, because some mail programs open links by themselves to check them. */
function confirmPage() {
  const token = confirming;
  confirming = null, document.title = "Confirm your email \xB7 Cap Government";
  const status = e("p", { class: "status", role: "status", "aria-live": "polite" });
  const on = () => { history.replaceState(null, "", "/"), G(); };
  const go = e("button", { class: "btn primary", type: "button" }, "Confirm my email"), next = e("button", { class: "btn", type: "button", hidden: true, onclick: on }, "Continue to Home");
  go.addEventListener("click", () => E(go, async () => {
    b(status, "Confirming\u2026");
    try {
      await I("/api/confirm-email", { method: "POST", body: { token } });
      go.hidden = true, next.hidden = false, b(status, "Your email is confirmed. Thank you.", "ok"), next.focus();
    } catch (err) {
      b(status, err.message, "error"), next.hidden = false;
    }
  }));
  x.replaceChildren(e("section", { class: "panel info", "aria-labelledby": "confirm-h" }, e("h1", { id: "confirm-h" }, "Confirm your email"), e("p", { class: "lede" }, "Press the button to confirm that this email address is yours."), e("div", { class: "actions" }, go, next), status));
}
/** Shown on the member's page until they confirm. */
function confirmNote(email) {
  const status = e("p", { class: "status", role: "status", "aria-live": "polite" }), send = e("button", { class: "btn small", type: "button" }, "Email me a new link");
  send.addEventListener("click", () => E(send, async () => {
    b(status, "Sending\u2026");
    try {
      const r = await T("/api/me/confirm", { method: "POST", body: {} });
      b(status, r.confirmed ? "Your email is already confirmed." : `Sent to ${email}. Check your inbox and your spam folder.`, "ok");
    } catch (err) {
      err.handled || b(status, err.message, "error");
    }
  }));
  return e("section", { class: "panel confirm-note", "aria-labelledby": "confirm-note-h" }, e("h2", { id: "confirm-note-h" }, "Confirm your email"), e("p", {}, `Open the link we emailed to ${email}. Wrong address? Change it on the `, e("a", { href: "#information" }, "Information tab"), "."), e("div", { class: "actions" }, send), status);
}
async function carryOn() {
  const { site, challenge } = going;
  going = null;
  x.replaceChildren(e("p", { class: "loading", role: "status" }, `Taking you to ${SITE_NAMES[site]}\u2026`));
  const { url } = await I("/api/pass", { method: "POST", body: { site, challenge } });
  location.replace(url);
}

// ---------- a member's card, opened from their photo ----------
/** Opens a large picture of the card, drawn exactly as CAP Cards draws it. `photoUrl` is null without a photo. */
function openCard(card, photoUrl) {
  const canvas = e("canvas", { class: "card-canvas", role: "img", "aria-label": `Card of ${card.full_name}, ${F(card.rank).title}, code ${card.code}` });
  const note = e("p", { class: "status", role: "status" });
  const box = e("dialog", { class: "card-dialog", "aria-labelledby": "card-dialog-h" }, e("h2", { id: "card-dialog-h" }, `${card.full_name}'s card`), canvas, note, e("button", { class: "btn", type: "button", onclick: () => box.close() }, "Close"));
  let img = null;
  const draw = () => {
    if (!box.isConnected) return;
    fitCanvas(canvas);
    drawCard(canvas, cardFace(card, Y()), img, false, stampFor(card.status));
  };
  const resize = new ResizeObserver(draw);
  box.addEventListener("click", (ev) => ev.target === box && box.close()); // the backdrop
  box.addEventListener("close", () => { resize.disconnect(), box.remove(); });
  x.append(box); // inside the page's view, so signing out takes it away too
  box.showModal();
  resize.observe(canvas);
  loadCardFonts().then(draw);
  if (!photoUrl) return;
  const loading = new Image();
  loading.src = photoUrl;
  loading.decode().then(() => { img = loading, draw(); }, () => b(note, "Couldn't load the photo. Close this and try again.", "error"));
}
/** The member's photo (or initials) as a button that opens their card. */
function photoButton(card, photoUrl, cls, label) {
  return e("button", { class: `photo-open ${cls}`, type: "button", "aria-label": label, title: label, onclick: () => openCard(card, photoUrl) }, photoUrl ? e("img", { src: photoUrl, alt: "", loading: "lazy" }) : z(card.full_name));
}

function P(t = "", s = "error") {
  _(null), document.title = "Cap Government \xB7 Home";
  const field = (label, input, hint) => {
    const err = e("p", { id: `${input.id}-err`, class: "err", hidden: true });
    input.setAttribute("aria-describedby", [hint && `${input.id}-hint`, `${input.id}-err`].filter(Boolean).join(" "));
    input.addEventListener("input", () => { input.removeAttribute("aria-invalid"), err.hidden = true; });
    return { input, err, el: e("div", { class: "field" }, e("label", { for: input.id }, label), input, hint ? e("p", { id: `${input.id}-hint`, class: "hint" }, hint) : null, err) };
  };
  const secret = (id, autocomplete) => e("input", { id, type: "password", autocomplete, maxlength: "128" });
  const code = e("input", { id: "code", class: "code", type: "text", inputmode: "numeric", autocomplete: "username", spellcheck: "false", maxlength: "20", "aria-describedby": "code-hint code-err", required: true });
  const count = e("span", {}, "0 of 13 digits"), codeErr = e("p", { id: "code-err", class: "err", hidden: true });
  const pin = field("PIN or password", secret("pin", "current-password"), "Forgot it? Ask the Founder's office to reset it.");
  const newPin = field("Choose a PIN or password", secret("new-pin", "new-password"), "At least 8 characters. You'll use it with your code on every CAP site.");
  const again = field("Enter it again", secret("new-pin-again", "new-password"));
  const mail = field("6-digit code from your email", e("input", { id: "email-code", class: "code", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "12" }), "We emailed it when you made your card, with a link that also signs you in.");
  const other = () => e("p", { class: "hint" }, e("button", { class: "linkish", type: "button", onclick: () => { step("code"), code.focus(); } }, "Use a different code"));
  const resend = e("button", { class: "linkish", type: "button", onclick: () => E(resend, async () => {
    b(o, "Sending\u2026");
    try {
      const r = await I("/api/login", { method: "POST", body: { ...secretOf(), sendCode: true } });
      if (!r.needCode) return await G(); // confirmed meanwhile with the link
      b(o, "Sent. Check your inbox and your spam folder.", "ok"), mail.input.focus();
    } catch (c) { b(o, c.message, "error"); }
  }) }, "Email me a new code");
  let secretUsed = {};
  const secretOf = () => ({ code: code.value.replace(/\D/g, ""), ...secretUsed });
  const mailStep = e("div", { hidden: true }, mail.el, e("p", { class: "hint" }, resend), other());
  const pinStep = e("div", { hidden: true }, pin.el, other()), newStep = e("div", { class: "signin-new", hidden: true }, newPin.el, again.el, other());
  const o = e("p", { class: "status", role: "status", "aria-live": "polite" }), go = e("button", { class: "btn primary", type: "submit" }, "Continue");
  let at = "code";
  function step(to) {
    at = to, pinStep.hidden = to !== "pin", newStep.hidden = to !== "new", mailStep.hidden = to !== "mail", code.readOnly = to !== "code";
    if (to !== "mail") secretUsed = {};
    for (const f of [pin, newPin, again, mail]) f.input.value = "", f.input.removeAttribute("aria-invalid"), f.err.hidden = true;
    go.textContent = to === "code" ? "Continue" : "Sign in", b(o, to === "new" ? "Your card has no PIN or password yet. Choose one to sign in." : to === "mail" ? "Confirm your email to finish signing in." : "");
  }
  function bad(input, err, msg) {
    input.setAttribute("aria-invalid", "true"), err.textContent = msg, err.hidden = false, input.focus();
  }
  code.addEventListener("input", () => {
    const m = code.value.replace(/\D/g, "").slice(0, 13);
    m !== code.value && (code.value = m), count.textContent = `${m.length} of 13 digits`, code.removeAttribute("aria-invalid"), codeErr.hidden = true;
  });
  const f = e("form", { class: "panel signin", novalidate: true, "aria-labelledby": "signin-h" }, e("div", {}, e("h2", { id: "signin-h" }, "Sign in"), e("p", { class: "sub" }, going ? `Sign in to continue to ${SITE_NAMES[going.site]}.` : "Use the 13-digit code on your CAP card and your PIN or password.")), e("div", { class: "field" }, e("label", { for: "code" }, "13-digit code"), code, e("p", { id: "code-hint", class: "hint" }, "It's printed under the barcode on your card. ", count), codeErr), pinStep, newStep, mailStep, o, go, e("div", { class: "newhere" }, e("p", {}, "New to the Cap Government?"), e("p", {}, e("a", { href: N }, "Get your member card \u2192")), e("p", { class: "hint" }, "Your new code works here once you confirm your email.")));
  f.addEventListener("submit", (ev) => {
    ev.preventDefault(), E(go, async () => {
      const k = code.value.replace(/\D/g, "");
      if (k.length !== 13) return bad(code, codeErr, "Enter all 13 digits of your code.");
      if (at === "pin" && !pin.input.value) return bad(pin.input, pin.err, "Enter your PIN or password.");
      if (at === "new" && newPin.input.value.length < 8) return bad(newPin.input, newPin.err, "Use at least 8 characters.");
      if (at === "new" && newPin.input.value !== again.input.value) return bad(again.input, again.err, "The two don't match.");
      if (at === "mail" && mail.input.value.replace(/\D/g, "").length !== 6) return bad(mail.input, mail.err, "Enter the 6 digits.");
      b(o, "Checking\u2026");
      try {
        const r = await I("/api/login", { method: "POST", body: at === "mail" ? { ...secretOf(), emailCode: mail.input.value } : at === "pin" ? { code: k, pin: pin.input.value } : at === "new" ? { code: k, newPin: newPin.input.value } : { code: k } });
        if (r.needPin) return step("pin"), pin.input.focus();
        if (r.needNewPin) return step("new"), newPin.input.focus();
        if (r.needCode) {
          const used = { pin: at === "new" ? newPin.input.value : pin.input.value };
          return step("mail"), secretUsed = used, mail.input.focus();
        }
        b(o, "Signed in.", "ok"), await G(), x.focus();
      } catch (c) {
        if (c.status === 409) return step("pin"), b(o, c.message, "error"), pin.input.focus();
        b(o, c.message, "error");
        if (c.fields?.pin) bad(pin.input, pin.err, c.fields.pin);
        else if (c.fields?.emailCode) bad(mail.input, mail.err, c.fields.emailCode);
        else if (c.fields?.newPin) bad(newPin.input, newPin.err, c.fields.newPin);
        else if (c.fields?.code) bad(code, codeErr, c.fields.code);
      }
    });
  }), x.replaceChildren(e("section", { class: "hero" }, e("div", { class: "hero-copy" }, e("p", { class: "eyebrow" }, "Official portal"), e("h1", {}, "Every part of the Cap Government, in one place."), e("p", { class: "lede" }, "Sign in once with your CAP card's 13-digit code and your PIN or password to see your account and reach the government sites."), e("ul", { class: "ticks" }, e("li", {}, "Your member card, rank and renewal date"), e("li", {}, "A link to every CAP site, with new ones marked"), e("li", {}, "Every CAP code works, including brand-new ones"))), f)), t && b(o, t, s), code.focus({ preventScroll: true });
}
// ---------- the member's password ----------
// Each card has one secret: a PIN or a password. Setting a password replaces the PIN.
function passwordPanel(card) {
  const field = (id, label, autocomplete, hint) => {
    const input = e("input", { id, type: "password", autocomplete, maxlength: "128", "aria-describedby": hint ? `${id}-hint ${id}-err` : `${id}-err` }), err = e("p", { id: `${id}-err`, class: "err", hidden: true });
    input.addEventListener("input", () => { input.removeAttribute("aria-invalid"), err.hidden = true; });
    const bad = (msg) => { input.setAttribute("aria-invalid", "true"), err.textContent = msg, err.hidden = false, input.focus(); };
    return { input, bad, el: e("div", { class: "field" }, e("label", { for: id }, label), input, hint ? e("p", { id: `${id}-hint`, class: "hint" }, hint) : null, err) };
  };
  const current = field("pw-current", "Current PIN or password", "current-password");
  const next = field("pw-next", "New password", "new-password", "At least 8 characters. Three or four random words work well.");
  const again = field("pw-again", "New password again", "new-password");
  const save = e("button", { class: "btn primary", type: "submit" }, "Save password"), status = e("p", { class: "status", role: "status", "aria-live": "polite" });
  const user = e("input", { type: "text", autocomplete: "username", value: card.code, hidden: true, readonly: true, "aria-label": "13-digit code" }); // so a password manager saves it under the code
  const form = e("form", { novalidate: true }, user, current.el, next.el, again.el, save, status);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault(), E(save, async () => {
      if (!current.input.value) return current.bad("Enter your current PIN or password.");
      if (next.input.value.length < 8) return next.bad("Use at least 8 characters.");
      if (next.input.value !== again.input.value) return again.bad("The two don't match.");
      b(status, "Saving\u2026");
      try {
        await I("/api/password", { method: "POST", body: { current: current.input.value, next: next.input.value } });
        form.reset(), b(status, "Saved. Use it from now on to sign in to every CAP site. Your old PIN or password no longer works, and other devices are signed out.", "ok");
      } catch (c) {
        if (c.status === 401 && !c.fields?.current) return P(c.message);
        b(status, c.message, "error");
        if (c.fields?.current) current.bad(c.fields.current);
        else if (c.fields?.next) next.bad(c.fields.next);
      }
    });
  });
  return e("details", { class: "panel password" }, e("summary", {}, "Set a password"), e("p", { class: "hint" }, "Use a password instead of your PIN. It replaces the PIN on every CAP site."), form);
}
function ie(t) {
  _(t);
  const s = t.card, n = F(s.rank), a = j(s);
  document.title = `${s.full_name} \xB7 Cap Government`;
  const r = photoButton(s, s.has_photo ? `/api/me/photo?v=${s.updated}` : null, "idcard-photo", "Open your card"), i = e("div", { class: "idcard" }, e("div", { class: "idcard-top", "aria-hidden": "true" }, e("span", {}, "\u2605 Cap Government"), e("span", {}, "Member card")), e("div", { class: "idcard-body" }, r, e("div", { "aria-hidden": "true" }, e("div", { class: "idcard-name" }, s.full_name), e("div", { class: "idcard-rank" }, e("span", { class: "dot", style: `background:${n.dot}` }), `${n.title} \xB7 Tier ${n.tier}`))), e("div", { class: "idcard-num", "aria-hidden": "true" }, e("div", {}, e("small", {}, "Member code"), L(s.code)), e("div", {}, e("small", {}, "Expires"), a.expires ? S(a.expires) : "\u2014"))), d = e("span", { class: "mono" }, L(s.code)), l = e("button", { class: "linkish", type: "button", "aria-pressed": "false" }, "Show");
  l.addEventListener("click", () => {
    const o = l.getAttribute("aria-pressed") === "true";
    d.textContent = o ? L(s.code) : H(s.code), l.textContent = o ? "Show" : "Hide", l.setAttribute("aria-pressed", String(!o));
  });
  const p = e("dl", { class: "facts" }, e("dt", {}, "Name"), e("dd", {}, s.full_name), e("dt", {}, "Rank"), e("dd", {}, `${n.title} (Tier ${n.tier})`), e("dt", {}, "13-digit code"), e("dd", {}, d, l), e("dt", {}, "Date of birth"), e("dd", {}, a.dob ? `${S(a.dob)} \xB7 ${te(a.dob)} years` : "\u2014"), e("dt", {}, "Issued"), e("dd", {}, a.issued ? S(a.issued) : "\u2014"), a.renewed ? [e("dt", {}, "Renewed"), e("dd", {}, S(a.renewed))] : null, e("dt", {}, "Expires"), e("dd", {}, a.expires ? S(a.expires) : "\u2014"), e("dt", {}, "Status"), e("dd", {}, e("span", { class: `pill ${a.status.kind}` }, a.status.label)));
  x.replaceChildren(e("section", { class: "greet" }, e("div", { class: "greet-copy" }, e("p", { class: "eyebrow" }, "Your CAP account"), e("h1", {}, `${V()}, ${ne(s.full_name)}.`), e("p", { class: "lede" }, "Your member card and every Cap Government site are below.")), e("span", { class: "chip" }, e("span", { class: "dot", style: `background:${n.dot}` }), `${n.title} \xB7 Tier ${n.tier}`)), e("div", { class: "layout" }, e("section", { class: "panel", "aria-labelledby": "acct-h" }, e("div", { class: "panel-head" }, e("h2", { id: "acct-h" }, "Your account")), i, p, e("a", { class: "btn", href: `${N}#cap` }, "Open your card in CAP Cards")), W(t, !!t.admin)), ...(t.admin ? [e("div", { class: "stack", style: "margin-top:24px" }, de())] : []), ...(s.status === "approved" ? [linksPanel(s)] : []), passwordPanel(s));
  t.unconfirmed && x.prepend(confirmNote(t.unconfirmed));
  addTabs(s);
}

// ---------- the links a member gives out ----------
let refreshLinks = () => {}, linksStale = () => {};
function linksPanel(card) {
  const young = te(j(card).dob) < 18;
  const status = e("p", { class: "status", role: "status", "aria-live": "polite" });
  const row = (id, label, hint) => {
    const input = e("input", { id, type: "text", readonly: true, "aria-describedby": `${id}-hint`, onfocus: () => input.select() });
    const copy = e("button", { class: "btn", type: "button", "aria-label": `Copy ${label.toLowerCase()}` }, "Copy");
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(input.value), b(status, "Copied. Paste it in a message to anyone.", "ok");
      } catch {
        input.focus(), input.select(), b(status, "The link is selected. Copy it from there.");
      }
    });
    return { input, el: e("div", { class: "field" }, e("label", { for: id }, label), e("div", { class: "input-row" }, input, copy), e("p", { class: "hint", id: `${id}-hint` }, hint)) };
  };
  const mail = row("link-mail", "Mail link", young ? "Opens Mail with a message addressed to you. Only members under 18 and officials of the Department of Mail can start a conversation with you." : "Opens Mail with a message addressed to you.");
  const text = row("link-text", "Text link", "They type a message, and it opens in their texting app, ready to send to you.");
  const texts = e("input", { id: "link-texts", type: "checkbox", "aria-describedby": "link-texts-hint" });
  const hint = e("p", { class: "hint", id: "link-texts-hint" });
  const renew = e("button", { class: "btn small", type: "button" }, "Get new links");
  const body = e("div", { class: "links-body", hidden: true }, mail.el, e("div", { class: "field" }, e("label", { class: "check", for: "link-texts" }, texts, "Let people text my phone"), hint), text.el, e("div", { class: "actions" }, renew));
  const fill = (l) => {
    mail.input.value = l.mail, text.input.value = l.text, texts.checked = l.texts && l.phone, texts.disabled = !l.phone, text.el.hidden = !texts.checked, body.hidden = false;
    hint.replaceChildren(...(l.phone ? [young ? "Members under 18 who have your text link will see your phone number. Adults won't. Ask a parent or guardian before you turn this on." : "Any member who has your text link will see your phone number."] : ["To turn this on, add your phone number on the ", e("a", { href: "#information" }, "Information tab"), "."]));
  };
  const save = async (change, done) => {
    try {
      fill((await T("/api/me/links", { method: "POST", body: change })).links), b(status, done, "ok");
    } catch (err) {
      err.handled || b(status, err.message, "error");
      if ("texts" in change) texts.checked = !change.texts;
    }
  };
  texts.addEventListener("change", () => save({ texts: texts.checked }, texts.checked ? "Your text link is on." : "Your text link is off. Nobody can see your number with it."));
  let sure = false;
  const calm = () => { sure = false, renew.textContent = "Get new links"; };
  renew.addEventListener("blur", calm);
  renew.addEventListener("click", () => {
    if (!sure) return sure = true, renew.textContent = "Stop the old links?", b(status, "The links you already gave out will stop working.");
    calm(), save({ renew: true }, "These are your new links. The old ones no longer work.");
  });
  let loaded = false;
  refreshLinks = async () => {
    if (loaded) return;
    loaded = true;
    try {
      fill((await T("/api/me/links")).links);
    } catch (err) {
      loaded = false, err.handled || b(status, err.message, "error");
    }
  };
  linksStale = () => { loaded = false; };
  return e("section", { class: "panel links", "aria-labelledby": "links-h" }, e("h2", { id: "links-h" }, "Links to reach you"), e("p", { class: "hint" }, "Copy a link and give it to someone. They sign in with their CAP card to use it."), body, status);
}

// ---------- the member's tabs: Home and Information ----------
let showTab = () => {};
/** Puts what is on the page under a Home tab, with an Information tab beside it. The address says which is open. */
function addTabs(card) {
  const info = informationTab(card);
  const views = { home: e("div", {}, [...x.childNodes]), information: info.el };
  const links = { home: e("a", { href: "#home" }, "Home"), information: e("a", { href: "#information" }, "Information") };
  x.replaceChildren(e("nav", { class: "tabs", "aria-label": "Your account" }, Object.values(links)), ...Object.values(views));
  showTab = () => {
    const at = location.hash === "#information" ? "information" : "home";
    for (const k of Object.keys(views)) {
      views[k].hidden = k !== at;
      k === at ? links[k].setAttribute("aria-current", "page") : links[k].removeAttribute("aria-current");
    }
    if (at === "information") info.open();
    else refreshLinks(); // the phone number may have changed on the other tab
  };
  showTab();
}
function informationTab(card) {
  const status = e("p", { class: "status", role: "status", "aria-live": "polite" });
  const save = e("button", { class: "btn primary", type: "submit" }, "Save");
  const inputs = {
    email: e("input", { id: "info-email", type: "email", autocomplete: "email", maxlength: "254" }),
    phone: e("input", { id: "info-phone", type: "tel", autocomplete: "tel", maxlength: "30" }),
    other: e("textarea", { id: "info-other", maxlength: "300" }),
  };
  const labels = { email: "Email", phone: "Phone number", other: "Other ways to reach you" };
  const errs = {};
  const fields = Object.entries(inputs).map(([k, input]) => {
    errs[k] = e("p", { id: `${input.id}-err`, class: "err", hidden: true });
    input.setAttribute("aria-describedby", errs[k].id);
    input.addEventListener("input", () => { input.removeAttribute("aria-invalid"), errs[k].hidden = true, b(status, ""); });
    return e("div", { class: "field" }, e("label", { for: input.id }, labels[k]), input, errs[k]);
  });
  const share = e("input", { id: "info-share", type: "checkbox", "aria-describedby": "info-share-hint" });
  share.addEventListener("change", () => b(status, ""));
  const young = te(j(card).dob) < 18;
  const sharing = e("div", { class: "field" }, e("label", { class: "check", for: "info-share" }, share, "Let the Founders see this so they can contact me"),
    e("p", { class: "hint", id: "info-share-hint" }, young ? "You're under 18, so only Founders who are under 18 too can see it, and pass it on to each other. Ask a parent or guardian before you turn this on." : "Founders can see it on the Bureau of Information and pass it on to other Founders. You can turn this off at any time."));
  const fill = (c) => { for (const k of Object.keys(inputs)) inputs[k].value = c[k]; share.checked = !!c.shared; };
  const form = e("form", { class: "info-form", novalidate: true, hidden: true }, fields, sharing, e("div", { class: "actions" }, save));
  form.addEventListener("submit", (ev) => {
    ev.preventDefault(), E(save, async () => {
      b(status, "Saving\u2026");
      try {
        const { contact, emailed } = await T("/api/me/contact", { method: "POST", body: { ...Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])), share: share.checked } });
        fill(contact), linksStale(), b(status, emailed === "sent" ? `Saved. We sent ${contact.email} a link to confirm it.` : emailed ? "Saved, but we couldn't email you a link to confirm the address. Check it, or try again later." : contact.updated ? "Saved." : "Saved. You have no contact info on file.", "ok");
      } catch (err) {
        if (err.handled) return;
        b(status, err.message, "error");
        const wrong = Object.keys(inputs).filter((k) => err.fields?.[k]);
        for (const k of wrong) inputs[k].setAttribute("aria-invalid", "true"), errs[k].textContent = err.fields[k], errs[k].hidden = false;
        inputs[wrong[0]]?.focus();
      }
    });
  });
  const retry = e("button", { class: "btn", type: "button", hidden: true, onclick: () => open() }, "Try again");
  let state = "new"; // then loading, and ready or back to new if it failed
  async function open() {
    if (state !== "new") return;
    state = "loading", retry.hidden = true, b(status, "Loading\u2026");
    try {
      fill((await T("/api/me/contact")).contact);
      state = "ready", form.hidden = false, b(status, "");
    } catch (err) {
      state = "new";
      if (!err.handled) b(status, err.message, "error"), retry.hidden = false;
    }
  }
  const el = e("section", { class: "panel info", "aria-labelledby": "info-h" }, e("h1", { id: "info-h" }, "Your information"), e("p", { class: "lede" }, "Put down how to contact you. Fill in only what you want to. To remove something, clear it and save."), e("p", { class: "info-note" }, "Nobody else sees this unless you let the Founders see it below, or turn on your text link on the Home tab, which shows only your phone number. When we email you, the Founder's office can see the address in its mailbox. If you're under 18, ask a parent or guardian first."), form, status, retry);
  return { el, open };
}
function oe(t, s) {
  return t.length ? e("ul", { class: "tiles" }, t.map((n) => e("li", {}, e("a", { class: "tile", href: /^(cards|cap-records|information)\.capgov\.workers\.dev$/.test(ae(n.url)) ? `https://${ae(n.url)}/#cap` : n.url }, e("span", { class: "tile-mark", style: `background:${se(n.name)}`, "aria-hidden": "true" }, re(n.name)), e("span", { class: "tile-name" }, n.name, R(n.created, s) ? J() : null, e("span", { class: "arrow", "aria-hidden": "true" }, "\u2192")), n.blurb ? e("span", { class: "tile-blurb" }, n.blurb) : null, e("span", { class: "tile-host" }, ae(n.url)))))) : e("p", { class: "empty" }, "No sites are listed yet.");
}
function W(t, s) {
  const n = e("section", { class: "panel", "aria-labelledby": "sites-h" }), a = () => {
    const r = t.links.filter((d) => R(d.created, t.now)).length, i = e("div", { class: "panel-head" }, e("h2", { id: "sites-h" }, "Government sites"), e("p", {}, `${t.links.length} ${t.links.length === 1 ? "site" : "sites"}${r ? ` \xB7 ${r} new` : ""}`));
    n.replaceChildren(...[i, oe(t.links, t.now), s && le(t, a)].filter(Boolean));
  };
  return a(), n;
}
function le(t, s) {
  let n = null;
  const a = e("div", { class: "manage" }), r = (d) => {
    const l = e("p", { class: "status", role: "status", "aria-live": "polite" }), p = e("ol", { class: "manage-list", "aria-label": "Sites in display order" }, t.links.map((c, C) => {
      const h = e("button", { class: "btn small danger", type: "button" }, "Remove");
      let w = 0;
      return h.addEventListener("click", () => {
        if (!h.classList.contains("armed")) {
          h.classList.add("armed"), h.textContent = `Remove ${c.name}?`, clearTimeout(w), w = setTimeout(() => {
            h.classList.remove("armed"), h.textContent = "Remove";
          }, 4e3);
          return;
        }
        E(h, () => i("/api/admin/links/delete", { id: c.id }, l, `${c.name} was removed.`));
      }), e("li", {}, e("div", { class: "what" }, e("strong", {}, c.name), e("span", {}, c.url)), e("div", { class: "acts" }, e("button", { class: "btn small", type: "button", disabled: C === 0, "aria-label": `Move ${c.name} up`, "data-move": `${c.id}:-1`, onclick: (v) => E(v.currentTarget, () => i("/api/admin/links/move", { id: c.id, dir: -1 }, l, "", `[data-move="${c.id}:-1"]`)) }, "\u2191"), e("button", { class: "btn small", type: "button", disabled: C === t.links.length - 1, "aria-label": `Move ${c.name} down`, "data-move": `${c.id}:1`, onclick: (v) => E(v.currentTarget, () => i("/api/admin/links/move", { id: c.id, dir: 1 }, l, "", `[data-move="${c.id}:1"]`)) }, "\u2193"), e("button", { class: "btn small", type: "button", onclick: () => {
        n = c.id, r("#link-name");
      } }, "Edit"), h));
    })), o = t.links.find((c) => c.id === n) ?? null, u = e("input", { id: "link-name", type: "text", maxlength: "60", value: o?.name ?? "", required: true }), g = e("input", { id: "link-url", type: "url", inputmode: "url", placeholder: "https://\u2026", maxlength: "300", value: o?.url ?? "", required: true }), y = e("input", { id: "link-blurb", type: "text", maxlength: "160", value: o?.blurb ?? "" }), f = { name: e("p", { class: "err", hidden: true }), url: e("p", { class: "err", hidden: true }), blurb: e("p", { class: "err", hidden: true }) }, m = e("button", { class: "btn primary", type: "submit" }, o ? "Save changes" : "Add site"), k = e("p", { class: "status", role: "status", "aria-live": "polite" }), $ = e("form", { class: "link-form", novalidate: true }, e("h3", {}, o ? `Edit ${o.name}` : "Add a site"), e("div", { class: "field" }, e("label", { for: "link-name" }, "Name"), u, f.name), e("div", { class: "field" }, e("label", { for: "link-url" }, "Address"), g, f.url), e("div", { class: "field full" }, e("label", { for: "link-blurb" }, "What it's for (optional)"), y, f.blurb), e("div", { class: "actions" }, m, o ? e("button", { class: "btn", type: "button", onclick: () => {
      n = null, r("#link-name");
    } }, "Cancel") : null, k));
    $.addEventListener("submit", (c) => {
      c.preventDefault(), E(m, async () => {
        for (const [h, w] of Object.entries(f)) w.hidden = true, { name: u, url: g, blurb: y }[h].removeAttribute("aria-invalid");
        b(k, "Saving\u2026");
        const C = { name: u.value, url: g.value, blurb: y.value };
        try {
          const h = o ? await T("/api/admin/links/update", { method: "POST", body: { ...C, id: o.id } }) : await T("/api/admin/links", { method: "POST", body: C });
          t.links = h.links;
          const w = o ? `${C.name.trim()} was saved.` : `${C.name.trim()} was added.`;
          n = null, s();
          const v = document.querySelector(".manage .link-form .status");
          v && b(v, w, "ok"), document.getElementById("link-name")?.focus();
        } catch (h) {
          if (h.handled) return;
          b(k, h.message, "error");
          let w = null;
          for (const [v, X] of Object.entries(h.fields ?? {})) {
            if (!f[v]) continue;
            f[v].textContent = X, f[v].hidden = false;
            const D = { name: u, url: g, blurb: y }[v];
            D.setAttribute("aria-invalid", "true"), w ??= D;
          }
          w?.focus();
        }
      });
    }), a.replaceChildren(...[e("div", { class: "panel-head" }, e("h3", {}, "Manage the list"), e("p", {}, "Add each new CAP site here so every member can find it. New sites are marked for two weeks.")), t.links.length && p, l, $].filter(Boolean)), d && a.querySelector(d)?.focus();
  };
  async function i(d, l, p, o, u) {
    try {
      const g = await T(d, { method: "POST", body: l });
      t.links = g.links, s();
      const y = document.querySelector(".manage > .status");
      if (y && o && b(y, o, "ok"), u) {
        const f = document.querySelector(u);
        (f && !f.disabled ? f : document.getElementById("link-name"))?.focus();
      }
    } catch (g) {
      g.handled || b(p, g.message, "error");
    }
  }
  return r(), a;
}
function ce(t) {
  _(t), document.title = "Founder's desk \xB7 Cap Government", x.replaceChildren(e("section", { class: "greet" }, e("div", { class: "greet-copy" }, e("p", { class: "eyebrow" }, "Founder's desk"), e("h1", {}, `${V()}.`), e("p", { class: "lede" }, "You're signed in with the master code. Keep the site list current and see every member's account.")), e("div", { class: "stats" }, e("div", { class: "stat" }, e("b", {}, String(t.stats.total)), e("span", {}, t.stats.total === 1 ? "account" : "accounts")), e("div", { class: "stat" }, e("b", {}, String(t.stats.recent)), e("span", {}, "new in 2 weeks")), e("div", { class: "stat" }, e("b", {}, String(t.links.length)), e("span", {}, t.links.length === 1 ? "site" : "sites")))), e("div", { class: "stack" }, W(t, true), de()));
}
function de() {
  const t = e("input", { id: "acct-q", type: "search", placeholder: "Name or code", autocomplete: "off" }), s = e("select", { id: "acct-rank" }, e("option", { value: "" }, "All ranks"), A.map((p) => e("option", { value: p.key }, `${p.title} (${p.tier})`))), n = e("p", { class: "status", role: "status", "aria-live": "polite" }), a = e("div", {}), r = e("p", { class: "count-note" });
  let i = 0, d = 0;
  async function l() {
    const p = ++d;
    b(n, "Loading accounts\u2026");
    try {
      const o = new URLSearchParams({ q: t.value.trim(), rank: s.value }), u = await T(`/api/admin/accounts?${o}`);
      if (p !== d) return;
      b(n, ""), a.replaceChildren(ue(u.cards, u.now)), r.textContent = u.matched === u.total ? `${u.total} ${u.total === 1 ? "account" : "accounts"}, newest first.` : `${u.matched} of ${u.total} accounts match${u.truncated ? ` (showing the first ${u.cards.length})` : ""}.`;
    } catch (o) {
      !o.handled && p === d && b(n, o.message, "error");
    }
  }
  return t.addEventListener("input", () => {
    clearTimeout(i), i = setTimeout(l, 250);
  }), s.addEventListener("change", l), l(), e("section", { class: "panel", "aria-labelledby": "acct-h" }, e("div", { class: "panel-head" }, e("h2", { id: "acct-h" }, "Everybody's accounts"), e("p", {}, "Every CAP card, newest first. New cards appear here the moment they're made. ", e("a", { href: N }, "Edit cards in CAP Cards"), " \xB7 ", e("a", { href: "https://information.capgov.workers.dev/#contacts" }, "Members' contact details"))), e("div", { class: "filters" }, e("div", { class: "field" }, e("label", { for: "acct-q" }, "Search"), t), e("div", { class: "field narrow" }, e("label", { for: "acct-rank" }, "Rank"), s)), n, a, r);
}
function ue(t, s) {
  return t.length ? e("div", { class: "table-wrap" }, e("table", {}, e("caption", { class: "sr-only" }, "Member accounts"), e("thead", {}, e("tr", {}, e("th", { scope: "col" }, "Member"), e("th", { scope: "col" }, "Rank"), e("th", { scope: "col" }, "Code"), e("th", { scope: "col" }, "Issued"), e("th", { scope: "col" }, "Expires"))), e("tbody", {}, t.map((n) => {
    const a = F(n.rank), r = j(n);
    return e("tr", {}, e("td", {}, e("div", { class: "who-cell" }, photoButton(n, n.has_photo ? `/api/admin/photo?code=${n.code}&v=${n.updated}` : null, "thumb", `Open ${n.full_name}'s card`), e("span", {}, e("strong", {}, n.full_name), R(n.created, s) ? [" ", J()] : null))), e("td", {}, e("span", { class: "chip", style: "padding:2px 10px;font-size:14px" }, e("span", { class: "dot", style: `background:${a.dot}` }), a.title)), e("td", { class: "mono" }, H(n.code)), e("td", {}, r.issued ? S(r.issued) : "\u2014"), e("td", {}, r.expires ? S(r.expires) : "\u2014", " ", e("span", { class: `pill ${r.status.kind}` }, /^(Waiting|Not)/.test(r.status.label) ? r.status.label : r.status.kind === "ok" ? "Active" : r.status.kind === "bad" ? "Expired" : "Renew soon")));
  })))) : e("p", { class: "empty" }, "No accounts match.");
}
readRequest();
window.addEventListener("hashchange", () => { readRequest(), going || confirming || verifying ? G() : showTab(); });
G();
