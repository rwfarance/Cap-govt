// The CAP card designer page: home, designer, "my card" and the master view.
// Only the master view offers PDF downloads (owner's rule).

import { cardFace, cleanName, isEmail, CODE_RE, NAME_MAX, validateFields, type CardFields, type CardRecord, type CardStatus, type FieldErrors } from "../src/shared/card";
import { expiresOn, formatYmd, localToday, parseYmd, toIso } from "../src/shared/dates";
import { sheetPdf, singleCardPdf, type PrintCard } from "../src/shared/pdf";
import { RANKS, rankOf } from "../src/shared/ranks";
import { api, ApiError, getToken, setToken, type CardList, type LoginResult } from "./api";
import { drawCard, fitCanvas, loadCardFonts, stampFor, type PhotoSource } from "./canvas";
import { base64ToBytes, canvasToJpegBase64, cropToCanvas, DEFAULT_CROP, loadImage, type Crop } from "./photo";

// ---------- tiny DOM helper ----------

type Attrs = Record<string, string | number | boolean | null | undefined | ((ev: Event) => void)>;
type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (typeof v === "function") el.addEventListener(k.replace(/^on/, ""), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "style") el.style.cssText = String(v); // CSSOM: allowed by the page's CSP, unlike a style attribute
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const app = document.getElementById("app")!;
const signOutBtn = document.getElementById("signout") as HTMLButtonElement;

/** Replaces the view and moves focus to its heading. */
function show(...nodes: Node[]): void {
  viewCleanup?.();
  viewCleanup = null;
  app.replaceChildren(...nodes);
  const heading = app.querySelector("h1");
  if (heading) {
    heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}
let viewCleanup: (() => void) | null = null;

/** A live region. It stays in the page while empty, so screen readers announce what is put in it later. */
function statusLine(): HTMLParagraphElement {
  const el = h("p", { class: "status", role: "status", "aria-live": "polite" });
  freshStatus.add(el);
  return el;
}
/** Status lines that haven't shown a message yet, and messages waiting to be shown. */
const freshStatus = new WeakSet<HTMLElement>();
const pendingStatus = new Map<HTMLElement, [string, "info" | "error"]>();

function setStatus(el: HTMLElement, msg: string, kind: "info" | "error" = "info"): void {
  const apply = (m: string, k: "info" | "error") => {
    el.classList.toggle("error", k === "error");
    el.textContent = m;
  };
  if (el.isConnected && !freshStatus.has(el)) {
    pendingStatus.delete(el);
    return apply(msg, kind);
  }
  // Screen readers announce changes to a live region, not what it held when it appeared: give a
  // new region a moment in the page before its first message. Later calls replace the waiting one.
  const waiting = pendingStatus.has(el);
  pendingStatus.set(el, [msg, kind]);
  if (waiting) return;
  requestAnimationFrame(() =>
    setTimeout(() => {
      const next = pendingStatus.get(el);
      pendingStatus.delete(el);
      freshStatus.delete(el);
      if (next) apply(...next);
    }, 100),
  );
}

/**
 * Runs a button's async action once at a time. The button is marked busy with aria-disabled
 * instead of `disabled`, so it keeps keyboard focus during and after the request.
 */
async function busy(btn: HTMLButtonElement, fn: () => Promise<void>): Promise<void> {
  if (btn.getAttribute("aria-disabled") === "true") return;
  btn.setAttribute("aria-disabled", "true");
  try {
    await fn();
  } finally {
    btn.removeAttribute("aria-disabled");
  }
}

// ---------- state and navigation ----------

interface Session {
  role: "member" | "master";
  card?: CardRecord;
}
type View = "home" | "design" | "card" | "master" | "edit" | "verify";
/** A history entry: the view, and for "edit" which draft ("new" or the card's `code:updated`). */
interface NavState {
  v?: View;
  k?: string;
}

let session: Session | null = null;
/**
 * Bumped by every navigation (`nav`) and every sign-in or sign-out (`sessionEpoch`). Async work
 * notes them before it awaits and drops its result if they changed meanwhile, so a late answer
 * never navigates away from where the person went, or shows a card after Sign out.
 */
let nav = 0;
let sessionEpoch = 0;
/** "Saved …" to show on the master list once Back has brought it up. */
let pendingMasterMessage = "";
/** code -> photo request (shared by everything that needs it, kept while it succeeds). */
const photoRequests = new Map<string, Promise<string | null>>();

function updateHeader(): void {
  signOutBtn.hidden = !session;
}

function go(view: View, render: () => unknown, replace = false, k?: string): void {
  nav++;
  const state: NavState = k ? { v: view, k } : { v: view };
  if (replace) history.replaceState(state, "", "./");
  else history.pushState(state, "", "./");
  run(render);
}

/** Runs a view's render, showing a way back if it fails instead of leaving the old view up. */
function run(render: () => unknown): void {
  const broken = (e: unknown) => {
    console.error(e);
    const back = h("button", { type: "button", class: "btn primary", onclick: () => history.back() }, "Go back");
    show(h("div", { class: "panel" }, h("h1", {}, "Something went wrong"), h("p", {}, e instanceof Error ? e.message : "Please try again."), h("div", { class: "actions" }, back)));
  };
  try {
    const r = render();
    if (r instanceof Promise) r.catch(broken);
  } catch (e) {
    broken(e);
  }
}

function routeTo(state: NavState | null): void {
  // Signed in but the card office couldn't be reached at start: try again rather than look signed out.
  if (!session && getToken()) return void start();
  const view = state?.v ?? "home";
  if (view === "design") return run(() => renderDesigner(designerDrafts.public ?? { mode: "public" }));
  if (view === "edit" && session?.role === "master") {
    const draft = state?.k === "new" ? designerDrafts.masterNew : state?.k ? designerDrafts.masterEdit.get(state.k) : undefined;
    if (draft) return run(() => renderDesigner(draft));
  }
  if ((view === "master" || view === "edit") && session?.role === "master") {
    const message = pendingMasterMessage;
    pendingMasterMessage = "";
    return run(() => renderMaster(message));
  }
  if (view === "card" && session?.role === "member" && session.card) return run(() => renderMyCard(session!.card!));
  run(() => renderHome());
}

window.addEventListener("popstate", (e) => {
  // A fragment link (#…) makes an entry with no state of ours: not a view change.
  if (e.state === null && location.hash) return;
  nav++;
  routeTo(e.state as NavState | null);
});

// "Skip to content" moves focus without adding a history entry.
document.querySelector<HTMLAnchorElement>("a.skip")?.addEventListener("click", (e) => {
  e.preventDefault();
  app.focus();
});

/**
 * Signs out shortly after a "please sign in again" answer, so the message can be read first; but
 * only if the request was made in the current sign-in (`epoch`, noted before it was sent) and
 * nobody signed in or out since: a late answer must never sign out the next person.
 */
function signOutSoon(epoch: number): void {
  if (epoch !== sessionEpoch) return;
  setTimeout(() => {
    if (epoch === sessionEpoch) signOut();
  }, 1500);
}

/** The master list on screen, if any: a save that finishes late tells it instead of rebuilding it. */
let currentMaster: { notify(message: string): void } | null = null;

function clearMasterDrafts(): void {
  designerDrafts.masterNew = undefined;
  designerDrafts.masterEdit.clear();
  pendingMasterMessage = "";
}

function signOut(): void {
  // Ends a sign-in carried over from Home everywhere. The page doesn't wait for it.
  if (getToken()) void api.logout().catch(() => undefined);
  setToken(null);
  session = null;
  sessionEpoch++;
  photoRequests.clear();
  // Nothing the last person typed stays for the next one at this device.
  designerDrafts.public = undefined;
  clearMasterDrafts();
  updateHeader();
  go("home", () => renderHome(), true);
}
signOutBtn.addEventListener("click", signOut);

// ---------- helpers ----------

function randomCode(): string {
  const out: number[] = [];
  const buf = new Uint8Array(32);
  while (out.length < 13) {
    crypto.getRandomValues(buf);
    for (const b of buf) if (b < 250 && out.length < 13) out.push(b % 10);
  }
  return out.join("");
}

function todayIso(): string {
  return toIso(localToday());
}

function fieldsOf(card: CardRecord): CardFields {
  return { code: card.code, full_name: card.full_name, rank: card.rank, dob: card.dob, registered: card.registered, renewed: card.renewed };
}

/** A stored photo as a decoded <img>; throws if the browser can't decode it (see loadImage). */
async function imageFromBase64(b64: string | null): Promise<HTMLImageElement | null> {
  if (!b64) return null;
  return loadImage(new Blob([base64ToBytes(b64)], { type: "image/jpeg" }));
}

function saveFile(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function printCard(fields: CardFields, photo: Uint8Array | null): PrintCard {
  return { face: cardFace(fields, localToday()), photo };
}

/**
 * A photo's bytes for a PDF if this browser can decode them, else null: a PDF reader would show a
 * stored photo that is broken past its header as an empty frame, or refuse the page.
 */
async function printablePhoto(b64: string | null): Promise<{ bytes: Uint8Array | null; bad: boolean }> {
  if (!b64) return { bytes: null, bad: false };
  const bytes = base64ToBytes(b64);
  try {
    (await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }))).close();
    return { bytes, bad: false };
  } catch {
    return { bytes: null, bad: true };
  }
}

/**
 * Runs `fn` over `items`, at most `size` at a time, keeping the order. On the first error (or once
 * `stop()` says so) no new item starts; it settles only when every running call has finished, then
 * throws that first error.
 */
async function mapPool<T, R>(items: readonly T[], size: number, fn: (item: T, i: number) => Promise<R>, stop: () => boolean = () => false): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (next < items.length && !failure && !stop()) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!, i);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  return out;
}

/** The master's photo for a card, fetched once even when many parts of the page ask at the same time. */
function photoFor(c: CardRecord): Promise<string | null> {
  if (!c.has_photo) return Promise.resolve(null);
  const key = `${c.code}:${c.updated}`;
  let p = photoRequests.get(key);
  if (!p) {
    p = api.photoOf(c.code).then((r) => r.photo);
    p.catch(() => photoRequests.delete(key));
    photoRequests.set(key, p);
  }
  return p;
}

/** A card preview canvas that redraws when its size or contents change. */
function cardPreview(label: string, maxPixelRatio = 3): { el: HTMLCanvasElement; draw: (fields: CardFields, photo: PhotoSource, eurion: boolean, stamp?: string) => void; dispose: () => void } {
  const el = h("canvas", { class: "card-canvas", role: "img", "aria-label": label });
  let last: [CardFields, PhotoSource, boolean, string | undefined] | null = null;
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (!last || !el.isConnected) return;
    fitCanvas(el, maxPixelRatio);
    drawCard(el, cardFace(last[0], localToday()), last[1], last[2], last[3]);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const draw = (fields: CardFields, photo: PhotoSource, eurion: boolean, stamp?: string) => {
    last = [fields, photo, eurion, stamp];
    el.setAttribute(
      "aria-label",
      `${label}: ${fields.full_name || "no name yet"}, ${rankOf(fields.rank).title}, member number ${fields.code}${stamp ? `, ${stamp.toLowerCase()}` : ""}`,
    );
    schedule();
  };
  const resize = new ResizeObserver(schedule);
  resize.observe(el);
  loadCardFonts().then(schedule);
  return { el, draw, dispose: () => resize.disconnect() };
}

function eurionToggle(onChange: (on: boolean) => void, initial = false): HTMLElement {
  const input = h("input", { type: "checkbox", id: `eu-${Math.random().toString(36).slice(2)}` });
  input.checked = initial;
  input.addEventListener("change", () => onChange(input.checked));
  return h("label", { class: "toggle", for: input.id }, input, " Show the EURion pattern");
}

/** The two Letter PDF buttons (master view only). */
function downloadButtons(getFields: () => CardFields, getPhoto: () => Promise<string | null>, status: HTMLElement): HTMLElement {
  const make = (eurion: boolean, btn: HTMLButtonElement) =>
    busy(btn, async () => {
      const epoch = sessionEpoch;
      setStatus(status, "Making the PDF…");
      try {
        const fields = getFields();
        const photo = await printablePhoto(await getPhoto());
        let bad = photo.bad;
        const bytes = await singleCardPdf(printCard(fields, photo.bytes), { eurion, onBadPhoto: () => (bad = true) });
        if (epoch !== sessionEpoch) return; // signed out meanwhile: don't hand over the card
        saveFile(bytes, `CAP-card-${fields.code}${eurion ? "-eurion" : ""}.pdf`);
        setStatus(
          status,
          bad ? "PDF downloaded, but the photo couldn't be printed, so the frame is empty. Upload a new photo with Edit." : "PDF downloaded. Print it at 100% (Actual size).",
          bad ? "error" : "info",
        );
      } catch (e) {
        if (epoch === sessionEpoch) setStatus(status, e instanceof Error ? e.message : "Couldn't make the PDF.", "error");
      }
    });
  const withEu = h("button", { type: "button", class: "btn primary small" }, "Letter PDF, with EURion");
  const plain = h("button", { type: "button", class: "btn small" }, "Letter PDF, no EURion");
  withEu.addEventListener("click", () => make(true, withEu));
  plain.addEventListener("click", () => make(false, plain));
  return h("div", { class: "actions" }, withEu, plain);
}

// ---------- home ----------

function renderHome(prefill = "", problem = ""): void {
  const status = statusLine();
  if (problem) setStatus(status, problem, "error");
  const cap = h("button", { type: "button", class: "btn primary" }, "Sign in with CAP");
  cap.addEventListener("click", () => busy(cap, signInWithCap));
  const code = h("input", {
    id: "open-code",
    name: "code",
    inputmode: "numeric",
    autocomplete: "off",
    maxlength: 20,
    required: true,
    "aria-describedby": "open-code-hint",
    value: prefill,
    class: "mono",
  });
  const pin = h("input", { id: "open-pin", name: "pin", type: "password", autocomplete: "current-password", maxlength: 128 });
  const pinRow = h(
    "div",
    { class: "field", hidden: true },
    h("label", { for: "open-pin" }, "PIN or password"),
    pin,
    h("p", { class: "hint" }, "Enter the PIN or password for this number. Forgot it? Ask the Founder's office to reset it."),
  );
  // A card without a PIN yet: its holder chooses one here.
  const newPin = h("input", { id: "open-new-pin", type: "password", autocomplete: "new-password", maxlength: 128, "aria-describedby": "open-new-pin-hint" });
  const newPinAgain = h("input", { id: "open-new-pin-again", type: "password", autocomplete: "new-password", maxlength: 128 });
  const newPinRow = h(
    "div",
    { hidden: true },
    h("div", { class: "field" }, h("label", { for: "open-new-pin" }, "Choose a PIN or password"), newPin, h("p", { class: "hint", id: "open-new-pin-hint" }, NEW_PIN_HINT)),
    h("div", { class: "field" }, h("label", { for: "open-new-pin-again" }, "Enter it again"), newPinAgain),
  );
  // A different number than the one the PIN was asked for hides the PIN field again.
  let pinFor = "";
  code.addEventListener("input", () => {
    if ((!pinRow.hidden || !newPinRow.hidden) && code.value.replace(/[\s-]/g, "") !== pinFor) {
      pinRow.hidden = newPinRow.hidden = true;
      pin.value = newPin.value = newPinAgain.value = "";
    }
  });
  const submit = h("button", { type: "submit", class: "btn" }, "Open");
  const form = h(
    "form",
    { class: "panel", novalidate: true },
    h("h2", {}, "Open my card"),
    h("p", {}, "Sign in once and use every CAP site."),
    h("div", { class: "actions" }, cap),
    h("p", { class: "hint" }, "Or open only this site with your member number:"),
    h("div", { class: "field" }, h("label", { for: "open-code" }, "Your 13-digit member number"), code, h("p", { id: "open-code-hint", class: "hint" }, "It's printed under the barcode on your card.")),
    pinRow,
    newPinRow,
    h("div", { class: "actions" }, submit),
    status,
  );
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void busy(submit, async () => {
      const digits = code.value.replace(/[\s-]/g, "");
      if (!CODE_RE.test(digits)) {
        setStatus(status, "Enter all 13 digits of the member number.", "error");
        code.setAttribute("aria-invalid", "true");
        code.focus();
        return;
      }
      code.removeAttribute("aria-invalid");
      if (!newPinRow.hidden) {
        const problem = newPinProblem(newPin.value, newPinAgain.value);
        if (problem) {
          setStatus(status, problem, "error");
          newPin.focus();
          return;
        }
      }
      setStatus(status, "Checking…");
      const at = nav;
      try {
        const res = newPinRow.hidden ? await api.login(digits, pinRow.hidden ? undefined : pin.value) : await api.loginNewPin(digits, newPin.value);
        if (at !== nav) return; // the person went elsewhere meanwhile
        if ("needPin" in res) {
          pinFor = digits;
          newPinRow.hidden = true;
          pinRow.hidden = false;
          setStatus(status, "Enter your PIN or password.");
          pin.focus();
          return;
        }
        if ("needNewPin" in res) {
          pinFor = digits;
          pinRow.hidden = true;
          newPinRow.hidden = false;
          setStatus(status, "This card has no PIN yet. Choose one to open it.");
          newPin.focus();
          return;
        }
        if ("needCode" in res) {
          const secret = newPinRow.hidden ? pin.value : newPin.value;
          return go("verify", () => renderVerify(digits, secret, ""));
        }
        setToken(res.token);
        sessionEpoch++;
        photoRequests.clear();
        clearMasterDrafts();
        if (res.role === "master") {
          session = { role: "master" };
          updateHeader();
          go("master", () => renderMaster());
        } else {
          session = { role: "member", card: res.card };
          updateHeader();
          go("card", () => renderMyCard(res.card));
        }
      } catch (e) {
        if (at !== nav) return;
        setStatus(status, e instanceof ApiError ? e.message : "Something went wrong.", "error");
        if (!pinRow.hidden) pin.select();
      }
    });
  });

  const design = h(
    "section",
    { class: "panel" },
    h("h2", {}, "Make a new card"),
    h("p", {}, "Add a photo, name, rank and dates and pick a member number. The Founder's office prints the finished cards."),
    h("div", { class: "actions" }, h("button", { type: "button", class: "btn", onclick: () => go("design", () => renderDesigner(designerDrafts.public ?? { mode: "public" })) }, "Design a card")),
  );

  const signedIn =
    session?.role === "member" && session.card
      ? h("p", { class: "notice" }, `You're signed in to ${session.card.full_name}'s card. `, h("button", { type: "button", class: "linklike", onclick: () => go("card", () => renderMyCard(session!.card!)) }, "Open it"))
      : session?.role === "master"
        ? h("p", { class: "notice" }, "You're signed in as the master. ", h("button", { type: "button", class: "linklike", onclick: () => go("master", () => renderMaster()) }, "Open all cards"))
        : null;

  show(
    h(
      "div",
      { class: "home" },
      h("h1", {}, "CAP member cards"),
      h("p", { class: "lede" }, "Credit-card size (CR80) member cards with a scannable barcode. Open yours with your 13-digit member number."),
      signedIn,
      h("div", { class: "home-grid" }, form, design),
    ),
  );
}

// ---------- designer ----------

interface DesignerOptions {
  mode: "public" | "master-new" | "master-edit";
  card?: CardRecord;
  photo?: string | null;
  /** A draft kept when the person navigated away (Back) without saving. */
  draft?: { fields: CardFields; sourceImg: HTMLImageElement | null; crop: Crop; eurion: boolean; photoChanged: boolean; photoBroken: boolean };
}

/**
 * Unsaved designer work, kept so Back and Forward don't lose it: one slot for the public designer,
 * one for the master's new card, and one per card the master is editing (`code:updated`, so a
 * draft never outlives a change made to the card since).
 */
const designerDrafts: { public?: DesignerOptions; masterNew?: DesignerOptions; masterEdit: Map<string, DesignerOptions> } = { masterEdit: new Map() };

const editKey = (c: CardRecord) => `${c.code}:${c.updated}`;

async function renderDesigner(opts: DesignerOptions): Promise<void> {
  const at = nav;
  const editing = opts.mode === "master-edit" && opts.card;
  const getDraft = () => (opts.mode === "public" ? designerDrafts.public : opts.mode === "master-new" ? designerDrafts.masterNew : designerDrafts.masterEdit.get(editKey(opts.card!)));
  const setDraft = (d: DesignerOptions | undefined) => {
    if (opts.mode === "public") designerDrafts.public = d;
    else if (opts.mode === "master-new") designerDrafts.masterNew = d;
    else if (d) designerDrafts.masterEdit.set(editKey(opts.card!), d);
    else designerDrafts.masterEdit.delete(editKey(opts.card!));
  };
  const start: CardFields =
    opts.draft?.fields ??
    (editing ? fieldsOf(opts.card!) : { code: randomCode(), full_name: "", rank: "resident", dob: "", registered: todayIso(), renewed: null });

  let sourceImg: HTMLImageElement | null = null;
  let storedPhotoBroken = opts.draft?.photoBroken ?? false; // the saved photo can't be decoded
  if (opts.draft) sourceImg = opts.draft.sourceImg;
  else if (opts.photo) {
    try {
      sourceImg = await imageFromBase64(opts.photo);
    } catch {
      storedPhotoBroken = true; // the card still opens, so a new photo can replace it
    }
    if (at !== nav) return;
  }
  let crop: Crop = opts.draft ? { ...opts.draft.crop } : { ...DEFAULT_CROP };
  let photoChanged = opts.draft?.photoChanged ?? false; // true once the photo was replaced, re-cropped or removed
  let eurion = opts.draft?.eurion ?? false;
  let photoSeq = 0; // the latest photo pick wins, even if an earlier one finishes loading later
  const cropCanvas = document.createElement("canvas");
  // A card designed on the public page can only ever be waiting for approval, so its preview is
  // stamped like one (a screenshot of the designer mustn't pass for a valid card). The master's
  // editor shows the card's own status; a new master card is approved when saved.
  const designStamp = opts.mode === "public" ? stampFor("pending") : editing ? stampFor(opts.card!.status) : undefined;

  const preview = cardPreview("Card preview");
  const status = statusLine();
  const errors: Record<string, HTMLElement> = {};

  const field = (id: string, label: string, input: HTMLElement, hint?: string, extra?: HTMLElement): HTMLElement => {
    const err = h("p", { class: "field-error", id: `${id}-error`, hidden: true });
    errors[id] = err;
    input.id = `f-${id}`;
    const describedBy = [hint ? `${id}-hint` : "", extra?.id ?? "", `${id}-error`].filter(Boolean).join(" ");
    input.setAttribute("aria-describedby", describedBy);
    return h("div", { class: "field" }, h("label", { for: `f-${id}` }, label), input, hint ? h("p", { class: "hint", id: `${id}-hint` }, hint) : null, extra, err);
  };

  const name = h("input", { name: "full_name", maxlength: NAME_MAX, autocomplete: "off", value: start.full_name, required: true });
  const rank = h("select", { name: "rank" }, ...RANKS.map((r) => h("option", { value: r.key }, `${r.title} · Tier ${r.tier}`)));
  rank.value = start.rank;
  const rankHint = h("p", { class: "hint", id: "rank-desc" });
  const syncRankHint = () => (rankHint.textContent = rankOf(rank.value).summary);
  rank.addEventListener("change", syncRankHint);
  syncRankHint();
  const dob = h("input", { name: "dob", type: "date", min: "1900-01-01", max: todayIso(), value: start.dob, required: true });
  const registered = h("input", { name: "registered", type: "date", min: "1900-01-01", max: "2100-12-31", value: start.registered, required: true });
  const renewed = h("input", { name: "renewed", type: "date", min: "1900-01-01", max: "2100-12-31", value: start.renewed ?? "" });
  // maxlength 20 so a pasted "5550 1002 00300" arrives whole; the handler keeps the 13 digits.
  const code = h("input", { name: "code", inputmode: "numeric", autocomplete: "off", maxlength: 20, value: start.code, required: true, class: "mono" });
  code.addEventListener("input", () => {
    const clean = code.value.replace(/\D/g, "").slice(0, 13);
    if (clean !== code.value) code.value = clean;
  });
  const gen = h("button", { type: "button", class: "btn small" }, "Generate");
  gen.addEventListener("click", () => {
    code.value = randomCode();
    update();
  });
  const expiresNote = h("p", { class: "hint", id: "expires-note" });

  // Photo controls
  const fileInput = h("input", { type: "file", accept: "image/*", name: "photo" });
  const zoom = h("input", { type: "range", min: 1, max: 3, step: 0.01, value: crop.zoom });
  const panX = h("input", { type: "range", min: -1, max: 1, step: 0.01, value: crop.x });
  const panY = h("input", { type: "range", min: -1, max: 1, step: 0.01, value: crop.y });
  const removeBtn = h("button", { type: "button", class: "btn small" }, "Remove photo");
  const sliders = h("div", { class: "sliders" }, h("label", {}, "Zoom", zoom), h("label", {}, "Left / right", panX), h("label", {}, "Up / down", panY));
  const syncPhotoControls = () => {
    sliders.hidden = !sourceImg;
    removeBtn.hidden = !sourceImg && !storedPhotoBroken;
  };
  const onCrop = () => {
    crop = { zoom: Number(zoom.value), x: Number(panX.value), y: Number(panY.value) };
    photoChanged = true;
    update();
  };
  for (const r of [zoom, panX, panY]) r.addEventListener("input", onCrop);
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    const seq = ++photoSeq;
    if (!file) return;
    setFieldError("photo", "");
    if (!file.type.startsWith("image/")) return setFieldError("photo", "Choose a picture file (JPEG, PNG, HEIC…).");
    if (file.size > 25 * 1024 * 1024) return setFieldError("photo", "That picture is over 25 MB. Choose a smaller one.");
    try {
      const img = await loadImage(file);
      if (seq !== photoSeq) return; // a newer pick or a removal happened meanwhile
      sourceImg = img;
      storedPhotoBroken = false;
      zoom.value = "1";
      panX.value = "0";
      panY.value = "0";
      crop = { ...DEFAULT_CROP };
      photoChanged = true;
      syncPhotoControls();
      update();
    } catch (e) {
      if (seq === photoSeq) setFieldError("photo", e instanceof Error ? e.message : "Couldn't open that picture.");
    }
  });
  removeBtn.addEventListener("click", () => {
    photoSeq++;
    sourceImg = null;
    storedPhotoBroken = false;
    setFieldError("photo", "");
    photoChanged = true;
    fileInput.value = "";
    fileInput.focus(); // the Remove button is about to disappear
    syncPhotoControls();
    update();
  });

  const photoErr = h("p", { class: "field-error", id: "photo-error", hidden: true });
  errors.photo = photoErr;
  fileInput.id = "f-photo";
  fileInput.setAttribute("aria-describedby", "photo-hint photo-error");
  const photoField = h(
    "div",
    { class: "field" },
    h("label", { for: "f-photo" }, "Photo"),
    fileInput,
    h("p", { class: "hint", id: "photo-hint" }, "A head-and-shoulders picture works best. You can zoom and move it to fit the frame."),
    sliders,
    removeBtn,
    photoErr,
  );

  function setFieldError(id: string, msg: string): void {
    const el = errors[id];
    if (!el) return;
    el.textContent = msg;
    el.hidden = !msg;
    const input = document.getElementById(`f-${id}`);
    if (input) {
      if (msg) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
  }

  const current = (): CardFields => ({
    code: code.value,
    full_name: name.value,
    rank: rank.value,
    dob: dob.value,
    registered: registered.value,
    renewed: renewed.value || null,
  });

  function update(): void {
    const f = current();
    const reg = parseYmd(f.registered);
    if (reg) {
      const exp = expiresOn(reg, parseYmd(f.renewed));
      expiresNote.textContent = `Expires ${formatYmd(exp)}: 6 months after ${f.renewed ? "the renewal date" : "registration"}.`;
    } else expiresNote.textContent = "";
    const photo = sourceImg ? cropToCanvas(sourceImg, crop, cropCanvas) : null;
    // The same cleaning as when saving, so the preview is what will print.
    preview.draw({ ...f, full_name: cleanName(f.full_name) }, photo, eurion, designStamp);
    setDraft({ ...opts, draft: { fields: f, sourceImg, crop, eurion, photoChanged, photoBroken: storedPhotoBroken } });
  }
  for (const el of [name, rank, dob, registered, renewed, code]) el.addEventListener("input", update);

  // Never kept in a draft: typed again after leaving the page.
  const pin = h("input", { type: "password", autocomplete: "new-password", maxlength: 128, required: true });
  const pinAgain = h("input", { id: "f-pin-again", type: "password", autocomplete: "new-password", maxlength: 128, required: true });

  const email = h("input", { type: "email", autocomplete: opts.mode === "public" ? "email" : "off", maxlength: 254, required: opts.mode === "public" });

  const save = h("button", { type: "submit", class: "btn primary" }, editing ? "Save changes" : "Save card");
  const cancel = h("button", { type: "button", class: "btn" }, "Cancel");
  cancel.addEventListener("click", () => {
    setDraft(undefined);
    history.back();
  });

  const codeErr = h("p", { class: "field-error", id: "code-error", hidden: true });
  errors.code = codeErr;
  code.id = "f-code";
  code.setAttribute("aria-describedby", "code-hint code-error");
  const form = h(
    "form",
    { class: "panel designer-form", novalidate: true },
    photoField,
    field("full_name", "Full name", name, "As it should be printed."),
    field("rank", "Rank", rank, undefined, rankHint),
    field("dob", "Date of birth", dob),
    field("registered", "Registration date", registered, "Printed as ISSUED."),
    field("renewed", "Renewed on (optional)", renewed, undefined, expiresNote),
    h(
      "div",
      { class: "field" },
      h("label", { for: "f-code" }, "Member number (13 digits)"),
      h("div", { class: "row" }, code, gen),
      h("p", { class: "hint", id: "code-hint" }, "This is the barcode. You'll use it with your PIN or password to open the card."),
      codeErr,
    ),
    ...(opts.mode === "public"
      ? [
          field("pin", "Choose a PIN or password", pin, NEW_PIN_HINT),
          h("div", { class: "field" }, h("label", { for: "f-pin-again" }, "Enter it again"), pinAgain),
        ]
      : []),
    ...(opts.mode === "public"
      ? [field("email", "Email", email, "We'll email you a link and a code to sign in with. If you're under 18, ask a parent or guardian first.")]
      : opts.mode === "master-new"
        ? [field("email", "Member's email (optional)", email, "They're sent their member number and a starter PIN. Without it, whoever signs in first with the number chooses the PIN.")]
        : []),
    h("div", { class: "actions" }, save, cancel),
    status,
  );

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void busy(save, async () => {
      for (const id of Object.keys(errors)) setFieldError(id, "");
      const check = validateFields(current() as unknown as Record<string, unknown>, localToday());
      const pinProblem = opts.mode === "public" ? newPinProblem(pin.value, pinAgain.value) : "";
      const address = email.value.trim();
      const emailProblem = editing || (!address && opts.mode !== "public") || isEmail(address) ? "" : "Enter an email address like name@example.com.";
      if (!check.ok || pinProblem || emailProblem) {
        return showErrors({ ...(check.ok ? {} : check.errors), ...(pinProblem ? { pin: pinProblem } : {}), ...(emailProblem ? { email: emailProblem } : {}) });
      }
      setStatus(status, "Saving…");
      const navAt = nav;
      const epoch = sessionEpoch;
      try {
        let photoB64: string | null | undefined = undefined;
        if (!editing || photoChanged) photoB64 = sourceImg ? await canvasToJpegBase64(cropToCanvas(sourceImg, crop, cropCanvas)) : null;
        if (opts.mode === "public") {
          const res = await api.create(check.fields, photoB64 ?? null, pin.value, address);
          setDraft(undefined);
          if (epoch !== sessionEpoch) return; // someone signed in or out meanwhile: leave their session alone
          // The card exists now, so its number must be shown, even if the person pressed Back meanwhile.
          go("verify", () => renderVerify(res.card.code, pin.value, address), navAt === nav);
        } else {
          const res = await api.save(editing ? opts.card!.code : null, check.fields, editing ? photoB64 : (photoB64 ?? null), editing || !address ? undefined : address);
          setDraft(undefined);
          if (epoch !== sessionEpoch) return;
          const mail =
            res.emailed === undefined
              ? ""
              : res.emailed
                ? ` Their sign-in email was sent to ${address}.`
                : " The sign-in email couldn't be sent, so the card has no PIN. Ask them to sign in now and choose one.";
          const message = `Saved ${res.card.full_name}'s card.${mail}`;
          if (navAt === nav) {
            pendingMasterMessage = message;
            history.back(); // to the list's own history entry: no second "All cards" entry
          } else currentMaster?.notify(message); // went back to the list meanwhile: refresh it in place
        }
      } catch (e) {
        if (navAt !== nav || epoch !== sessionEpoch) return;
        if (e instanceof ApiError) {
          if (Object.keys(e.fields).length) showErrors(e.fields);
          setStatus(status, e.message, "error");
          if (e.status === 401) signOutSoon(epoch);
        } else setStatus(status, e instanceof Error ? e.message : "Couldn't save the card.", "error");
      }
    });
  });

  function showErrors(errs: FieldErrors): void {
    let first: string | null = null;
    for (const [id, msg] of Object.entries(errs)) {
      if (!msg) continue;
      setFieldError(id, msg);
      first ??= id;
    }
    if (first) document.getElementById(`f-${first}`)?.focus();
    setStatus(status, "Please fix the highlighted fields.", "error");
  }

  const title = opts.mode === "public" ? "Design a card" : editing ? `Edit ${opts.card!.full_name}'s card` : "New card";
  const onUnload = (e: BeforeUnloadEvent) => {
    if (getDraft()) e.preventDefault();
  };
  show(
    h(
      "div",
      { class: "designer" },
      h("h1", {}, title),
      h(
        "div",
        { class: "designer-grid" },
        form,
        h(
          "aside",
          { class: "preview" },
          h("h2", { class: "sr-only" }, "Preview"),
          preview.el,
          eurionToggle((on) => {
            eurion = on;
            update();
          }, eurion),
          h("p", { class: "hint" }, "This is how the card prints: 3.375 × 2.125 in."),
        ),
      ),
    ),
  );
  window.addEventListener("beforeunload", onUnload);
  viewCleanup = () => {
    window.removeEventListener("beforeunload", onUnload);
    preview.dispose();
  };
  syncPhotoControls();
  if (storedPhotoBroken) setFieldError("photo", "The saved photo can't be opened. Choose a new picture, or press Remove photo.");
  preview.draw({ ...start, full_name: cleanName(start.full_name) }, sourceImg ? cropToCanvas(sourceImg, crop, cropCanvas) : null, eurion, designStamp);
  if (opts.draft) update();
  else setDraft(undefined);
  // Only real edits create a draft.
  for (const el of [name, rank, dob, registered, renewed, code, fileInput]) el.addEventListener("change", update);
}

// ---------- confirming a new member's email ----------

/** `email` is "" when they come back later by signing in. The PIN is kept only while this view is up. */
function renderVerify(code: string, pin: string, email: string): void {
  const status = statusLine();
  const input = h("input", { id: "email-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 12, required: true, class: "mono", "aria-describedby": "email-code-hint" });
  const submit = h("button", { type: "submit", class: "btn primary" }, "Sign in");
  const resend = h("button", { type: "button", class: "btn" }, "Email me a new code");
  const attempt = (btn: HTMLButtonElement, busyText: string, ask: () => Promise<LoginResult>) =>
    busy(btn, async () => {
      setStatus(status, busyText);
      const at = nav;
      try {
        const res = await ask();
        if (at !== nav) return;
        if ("needCode" in res) {
          setStatus(status, "Sent. Check your inbox and your spam folder.");
          return input.focus();
        }
        if (!("role" in res) || res.role !== "member") return go("home", () => renderHome(code)); // the PIN was reset meanwhile
        setToken(res.token);
        sessionEpoch++;
        photoRequests.clear();
        clearMasterDrafts();
        session = { role: "member", card: res.card };
        updateHeader();
        go("card", () => renderMyCard(res.card, undefined, "new"), true);
      } catch (e) {
        if (at !== nav) return;
        setStatus(status, e instanceof ApiError ? e.message : "Something went wrong.", "error");
        input.select();
      }
    });
  resend.addEventListener("click", () => void attempt(resend, "Sending…", () => api.sendCode(code, pin)));
  const form = h(
    "form",
    { class: "panel verify", novalidate: true },
    h("h1", {}, "Check your email"),
    h("p", {}, email ? `We sent an email to ${email}. Open its link to sign in, or type the code here.` : "Open the link in the email we sent when this card was made, or type its code here."),
    h("p", {}, "Your member number is ", h("strong", { class: "mono", id: "verify-number" }, code), ". Write it down: you'll sign in with it and your PIN or password."),
    h("div", { class: "field" }, h("label", { for: "email-code" }, "6-digit code"), input, h("p", { class: "hint", id: "email-code-hint" }, "The code and the link work for 1 hour. If you don't see the email, look in your spam folder.")),
    h("div", { class: "actions" }, submit, resend),
    status,
  );
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const digits = input.value.replace(/\D/g, "");
    if (digits.length !== 6) {
      setStatus(status, "Enter the 6 digits.", "error");
      return input.focus();
    }
    void attempt(submit, "Checking…", () => api.verify(code, pin, digits));
  });
  show(form);
  input.focus();
}

// ---------- my card ----------

/** Add or change your photo. `show` draws the pick on the card's preview, or null to go back to the saved one. */
function photoPanel(hasPhoto: boolean, show: (photo: PhotoSource) => void): HTMLElement {
  const status = statusLine();
  const file = h("input", { type: "file", accept: "image/*", id: "my-photo", "aria-describedby": "my-photo-hint" });
  const slider = (min: number, value: number) => h("input", { type: "range", min, max: min === 1 ? 3 : 1, step: 0.01, value });
  const zoom = slider(1, DEFAULT_CROP.zoom);
  const panX = slider(-1, DEFAULT_CROP.x);
  const panY = slider(-1, DEFAULT_CROP.y);
  const sliders = h("div", { class: "sliders", hidden: true }, h("label", {}, "Zoom", zoom), h("label", {}, "Left / right", panX), h("label", {}, "Up / down", panY));
  const save = h("button", { type: "button", class: "btn primary", hidden: true }, "Save photo");
  const canvas = document.createElement("canvas");
  let img: HTMLImageElement | null = null;
  let seq = 0; // the latest pick wins, even if an earlier one finishes loading later
  const cropped = () => cropToCanvas(img!, { zoom: Number(zoom.value), x: Number(panX.value), y: Number(panY.value) }, canvas);
  const sync = () => {
    sliders.hidden = save.hidden = !img;
    show(img ? cropped() : null);
  };
  for (const r of [zoom, panX, panY]) r.addEventListener("input", sync);
  file.addEventListener("change", async () => {
    const picked = file.files?.[0];
    const mine = ++seq;
    img = null;
    setStatus(status, "");
    if (picked) {
      try {
        if (!picked.type.startsWith("image/")) throw new Error("Choose a picture file (JPEG, PNG, HEIC…).");
        if (picked.size > 25 * 1024 * 1024) throw new Error("That picture is over 25 MB. Choose a smaller one.");
        const loaded = await loadImage(picked);
        if (mine !== seq) return;
        img = loaded;
        zoom.value = String(DEFAULT_CROP.zoom);
        panX.value = String(DEFAULT_CROP.x);
        panY.value = String(DEFAULT_CROP.y);
      } catch (e) {
        if (mine !== seq) return;
        setStatus(status, e instanceof Error ? e.message : "Couldn't open that picture.", "error");
      }
    }
    sync();
  });
  save.addEventListener("click", () =>
    busy(save, async () => {
      if (!img) return;
      const navAt = nav;
      const epoch = sessionEpoch;
      setStatus(status, "Saving…");
      try {
        const b64 = await canvasToJpegBase64(cropped());
        const { card } = await api.setMyPhoto(b64);
        if (epoch !== sessionEpoch) return; // signed out meanwhile
        session = { role: "member", card };
        if (navAt === nav) go("card", () => renderMyCard(card, b64, "Your photo is on your card."), true);
      } catch (e) {
        if (navAt !== nav || epoch !== sessionEpoch) return;
        setStatus(status, e instanceof Error ? e.message : "Couldn't save the photo.", "error");
        if (e instanceof ApiError && e.status === 401) signOutSoon(epoch);
      }
    }),
  );
  return h(
    "div",
    { class: "field photo-panel" },
    h("label", { for: "my-photo" }, hasPhoto ? "Change your photo" : "Add your photo"),
    h("p", { class: "hint", id: "my-photo-hint" }, `${hasPhoto ? "" : "Your card has no photo yet. "}A head-and-shoulders picture works best. Check how it looks on the card, then press Save photo.`),
    file,
    sliders,
    save,
    status,
  );
}

async function renderMyCard(card: CardRecord, photoB64?: string | null, saved = "", toPhoto = false): Promise<void> {
  const status = statusLine();
  const fields = fieldsOf(card);
  const preview = cardPreview("Your card");
  let eurion = false;
  let img: HTMLImageElement | null = null; // the saved photo
  let picked: PhotoSource = null; // one being chosen, not saved yet
  const stamp = stampFor(card.status);
  const redraw = () => preview.draw(fields, picked ?? img, eurion, stamp);
  const exp = expiresOn(parseYmd(card.registered)!, parseYmd(card.renewed));
  const statusText =
    card.status === "pending"
      ? "Waiting for approval. The Founder's office checks every new card. It isn't valid until it's approved."
      : card.status === "rejected"
        ? "This card wasn't approved. Ask the Founder's office."
        : "";
  const savedText = saved === "new" ? `Card saved. Write down your member number, ${card.code}, and remember your PIN or password: you'll need both to open the card again.` : saved;
  const notice =
    savedText || statusText
      ? h("p", { class: `notice${card.status === "rejected" ? " notice-error" : ""}`, id: "saved-note" }, [savedText, statusText].filter(Boolean).join(" "))
      : null;
  const heading = h("h1", {}, `${card.full_name}'s card`);
  if (notice) heading.setAttribute("aria-describedby", "saved-note");

  show(
    h(
      "div",
      { class: "mycard" },
      heading,
      notice,
      h(
        "div",
        { class: "card-view" },
        h(
          "div",
          { class: "preview" },
          preview.el,
          eurionToggle((on) => {
            eurion = on;
            redraw();
          }),
        ),
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "Card details"),
          // Only the master login can download print-ready PDFs (owner's rule).
          photoPanel(card.has_photo, (photo) => {
            picked = photo;
            redraw();
          }),
          h("p", {}, "Printed cards are made by the Founder's office. Give them your member number to get yours printed."),
          status,
          h(
            "dl",
            { class: "facts" },
            h("dt", {}, "Member number"),
            h("dd", { class: "mono" }, card.code),
            h("dt", {}, "Rank"),
            h("dd", {}, `${rankOf(card.rank).title} · Tier ${rankOf(card.rank).tier}`),
            h("dt", {}, "Expires"),
            h("dd", {}, formatYmd(exp)),
          ),
          h("p", { class: "hint" }, "To change anything else on this card, ask the Founder's office. Keep your PIN or password private."),
          changePinPanel({ summary: "Set a password or change your PIN", min: 8, hint: NEW_PIN_HINT, change: api.changeMyPin }),
        ),
      ),
    ),
  );
  viewCleanup = preview.dispose;
  redraw();
  if (toPhoto) {
    const input = document.getElementById("my-photo")!;
    input.focus({ preventScroll: true });
    input.closest(".photo-panel")!.scrollIntoView({ block: "center" });
  }
  const epoch = sessionEpoch;
  try {
    const b64 = photoB64 !== undefined ? photoB64 : card.has_photo ? (await api.myPhoto()).photo : null;
    img = await imageFromBase64(b64);
    redraw();
  } catch (e) {
    if (epoch !== sessionEpoch) return;
    setStatus(status, e instanceof ApiError ? e.message : "Couldn't load the photo.", "error");
    if (e instanceof ApiError && e.status === 401) signOutSoon(epoch);
  }
}

// ---------- master ----------

/** Opens a large picture of a card over the list. It lives in the view, so leaving the view closes it. */
function openCardPicture(c: CardRecord): void {
  const preview = cardPreview("Card");
  const fields = fieldsOf(c);
  const stamp = stampFor(c.status);
  const status = statusLine();
  const close = h("button", { type: "button", class: "btn" }, "Close");
  const box = h("dialog", { class: "card-dialog", "aria-labelledby": "card-dialog-h" }, h("h2", { id: "card-dialog-h" }, `${c.full_name}'s card`), preview.el, status, close);
  close.addEventListener("click", () => box.close());
  box.addEventListener("click", (e) => {
    if (e.target === box) box.close(); // the backdrop: the dialog itself has no padding of its own to click
  });
  box.addEventListener("close", () => {
    preview.dispose();
    box.remove();
  });
  app.append(box);
  box.showModal();
  preview.draw(fields, null, false, stamp);
  photoFor(c)
    .then((b64) => imageFromBase64(b64))
    .then((img) => img && preview.draw(fields, img, false, stamp))
    .catch(() => box.isConnected && setStatus(status, "Couldn't load the photo. Close this and try again.", "error"));
}

interface MasterItem {
  li: HTMLLIElement;
  card: CardRecord;
  drawn: boolean;
  preview: ReturnType<typeof cardPreview>;
}

async function renderMaster(message = ""): Promise<void> {
  const status = statusLine();
  const listEl = h("ul", { class: "card-list", "aria-label": "All cards", tabindex: "-1" });
  const search = h("input", { type: "search", id: "m-search", placeholder: "Name or number", autocomplete: "off" });
  const rankFilter = h("select", { id: "m-rank" }, h("option", { value: "" }, "All ranks"), ...RANKS.map((r) => h("option", { value: r.key }, r.title)));
  const statusFilter = h(
    "select",
    { id: "m-status" },
    h("option", { value: "" }, "All"),
    h("option", { value: "pending" }, "Waiting for approval"),
    h("option", { value: "approved" }, "Approved"),
    h("option", { value: "rejected" }, "Rejected"),
  );
  const count = h("p", { class: "hint", "aria-live": "polite" });
  // "3 waiting for approval": a button that shows just those cards.
  const waiting = h("button", { type: "button", class: "waiting-pill", hidden: true });
  waiting.addEventListener("click", () => {
    // Every waiting card: the other filters are cleared too.
    clearTimeout(debounce);
    search.value = "";
    rankFilter.value = "";
    statusFilter.value = "pending";
    statusFilter.focus(); // the button hides itself now; focus goes to the filter it set
    void load();
  });
  let list: CardList = { cards: [], matched: 0, truncated: false, rank_counts: {}, status_counts: { pending: 0, approved: 0, rejected: 0 } };
  const items = new Map<string, MasterItem>(); // `${code}:${updated}` -> list item, reused across searches

  // Thumbnails are drawn (and their photos fetched) only once they scroll into view, at 1x pixel ratio.
  const seen = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const item = [...items.values()].find((it) => it.li === en.target);
      if (item && !item.drawn) drawItem(item);
      seen.unobserve(en.target);
    }
  });
  const drawItem = (item: MasterItem) => {
    item.drawn = true;
    const fields = fieldsOf(item.card);
    const stamp = stampFor(item.card.status);
    item.preview.draw(fields, null, false, stamp);
    if (item.card.has_photo) {
      photoFor(item.card)
        .then((b64) => imageFromBase64(b64))
        .then((img) => img && item.preview.draw(fields, img, false, stamp))
        .catch(() => undefined);
    }
  };

  // Rank tiles: built once, updated in place so focus stays on the pressed tile.
  const rankTiles = RANKS.map((r) => {
    const countEl = h("span", { class: "rank-count" });
    const btn = h(
      "button",
      { type: "button", class: "rank-tile", "aria-pressed": "false" },
      h("span", { class: "rank-tier" }, `Tier ${r.tier}`, h("span", { class: "dot", style: `background:${r.dot}`, "aria-hidden": "true" })),
      h("span", { class: "rank-title" }, r.title),
      h("span", { class: "rank-summary" }, r.summary),
      countEl,
    );
    btn.addEventListener("click", () => {
      rankFilter.value = rankFilter.value === r.key ? "" : r.key;
      void load();
    });
    return { r, btn, countEl };
  });
  const rankGrid = h("ul", { class: "rank-grid", "aria-label": "Ranks" }, ...rankTiles.map((t) => h("li", {}, t.btn)));
  const syncRanks = () => {
    for (const t of rankTiles) {
      const n = list.rank_counts[t.r.key] ?? 0;
      t.countEl.textContent = `${n} member${n === 1 ? "" : "s"}`;
      t.btn.setAttribute("aria-pressed", String(rankFilter.value === t.r.key));
    }
  };

  /** Approve (and, for a waiting card, Reject) buttons. Afterwards the list reloads with the card's new state. */
  const reviewButtons = (c: CardRecord, itemStatus: HTMLElement): HTMLButtonElement[] => {
    const make = (decision: "approve" | "reject") => {
      const btn = h("button", { type: "button", class: decision === "approve" ? "btn small primary" : "btn small danger" }, decision === "approve" ? "Approve" : "Reject");
      btn.addEventListener("click", () =>
        busy(btn, async () => {
          if (decision === "reject" && !confirm(`Reject ${c.full_name}'s card (${c.code})? It stays on the list as rejected until you delete it.`)) return;
          const epoch = sessionEpoch;
          try {
            const res = await api.review(c.code, decision).catch((e: unknown) => {
              if (!(e instanceof ApiError && e.unconfirmed)) throw e;
              return confirm(`${c.full_name} hasn't confirmed their email yet. Approve the card anyway?`) ? api.review(c.code, decision, true) : null;
            });
            if (!res) return;
            // Reviewing gives the card a new version: an unsaved edit of it moves along.
            const draft = designerDrafts.masterEdit.get(editKey(c));
            if (draft) {
              designerDrafts.masterEdit.delete(editKey(c));
              designerDrafts.masterEdit.set(editKey(res.card), { ...draft, card: res.card });
            }
            if (!listEl.isConnected || epoch !== sessionEpoch) return;
            setStatus(status, `${decision === "approve" ? "Approved" : "Rejected"} ${res.card.full_name}'s card.`);
            await load();
            // Keep focus on this card (its new list item), or the list.
            const next = items.get(editKey(res.card))?.li.querySelector<HTMLButtonElement>(".actions button");
            (next ?? listEl).focus();
          } catch (e) {
            if (listEl.isConnected) handleMasterError(e, itemStatus, epoch);
          }
        }),
      );
      return btn;
    };
    return c.status === "pending" ? [make("approve"), make("reject")] : [make("approve")];
  };

  const itemFor = (c: CardRecord): MasterItem => {
    const key = `${c.code}:${c.updated}`;
    const known = items.get(key);
    if (known) return known;
    const preview = cardPreview("Card", 1);
    const itemStatus = statusLine();
    const fields = fieldsOf(c);
    const exp = expiresOn(parseYmd(c.registered)!, parseYmd(c.renewed));
    const edit = h("button", { type: "button", class: "btn small" }, "Edit");
    edit.addEventListener("click", () =>
      busy(edit, async () => {
        const at = nav;
        const epoch = sessionEpoch;
        const k = editKey(c);
        try {
          const draft = designerDrafts.masterEdit.get(k);
          const photo = draft ? null : await photoFor(c);
          if (at !== nav) return; // signed out or went elsewhere while the photo loaded
          go("edit", () => renderDesigner(draft ?? { mode: "master-edit", card: c, photo }), false, k);
        } catch (e) {
          if (at === nav) handleMasterError(e, itemStatus, epoch);
        }
      }),
    );
    const del = h("button", { type: "button", class: "btn small danger" }, "Delete");
    del.addEventListener("click", () =>
      busy(del, async () => {
        if (!confirm(`Delete ${c.full_name}'s card (${c.code})? This can't be undone.`)) return;
        const epoch = sessionEpoch;
        try {
          loadSeq++; // a list answer already on its way still has this card: drop it
          await api.remove(c.code);
          if (!listEl.isConnected) return;
          designerDrafts.masterEdit.delete(key);
          const idx = list.cards.findIndex((x) => x.code === c.code);
          list.cards = list.cards.filter((x) => x.code !== c.code);
          list.matched--;
          if (c.status === "approved") list.rank_counts[c.rank] = Math.max(0, (list.rank_counts[c.rank] ?? 1) - 1);
          list.status_counts[c.status] = Math.max(0, list.status_counts[c.status] - 1);
          items.get(key)?.preview.dispose();
          items.delete(key);
          renderList();
          setStatus(status, `Deleted ${c.full_name}'s card.`);
          // Keep keyboard focus in the list: the next card's Edit, or the list itself.
          const next = list.cards[Math.min(idx, list.cards.length - 1)];
          const nextBtn = next ? items.get(`${next.code}:${next.updated}`)?.li.querySelector<HTMLButtonElement>(".actions button") : null;
          (nextBtn ?? listEl).focus();
          void load(); // bring counts and the list back in line with the server
        } catch (e) {
          if (!listEl.isConnected) return;
          handleMasterError(e, itemStatus, epoch);
          void load(); // the search answer dropped above is fetched again
        }
      }),
    );
    const reset = h("button", { type: "button", class: "btn small" }, "Reset PIN");
    reset.addEventListener("click", () =>
      busy(reset, async () => {
        if (!confirm(`Reset the PIN on ${c.full_name}'s card (${c.code})? They're signed out, and whoever signs in next with this number chooses the new PIN.`)) return;
        const epoch = sessionEpoch;
        try {
          await api.resetPin(c.code);
          if (listEl.isConnected) setStatus(itemStatus, "PIN reset. Ask them to sign in now and choose a new one.");
        } catch (e) {
          if (listEl.isConnected) handleMasterError(e, itemStatus, epoch);
        }
      }),
    );
    const open = h("button", { type: "button", class: "card-open", "aria-label": `Open ${c.full_name}'s card` }, preview.el);
    open.addEventListener("click", () => openCardPicture(c));
    const li = h(
      "li",
      { class: "card-item" },
      open,
      h(
        "div",
        { class: "card-meta" },
        h("p", { class: "name" }, c.full_name, c.status === "approved" ? null : h("span", { class: `badge badge-${c.status}` }, c.status === "pending" ? "Waiting for approval" : "Rejected")),
        h("p", { class: "hint" }, h("span", { class: "mono" }, c.code), ` · ${rankOf(c.rank).title} · expires ${formatYmd(exp)}`),
      ),
      h(
        "div",
        { class: "actions" },
        ...(c.status === "approved" ? [] : reviewButtons(c, itemStatus)),
        edit,
        c.status === "approved" ? downloadButtons(() => fields, () => photoFor(c), itemStatus) : null,
        reset,
        del,
      ),
      itemStatus,
    );
    const item: MasterItem = { li, card: c, drawn: false, preview };
    items.set(key, item);
    seen.observe(li);
    return item;
  };

  const renderList = () => {
    const want = list.cards.map((c) => itemFor(c).li);
    const have = Array.from(listEl.children);
    if (want.length !== have.length || want.some((li, i) => li !== have[i])) {
      // Moving list items drops the focus inside them: put it back (or on the list, if its card went).
      const active = document.activeElement;
      const hadFocus = active instanceof HTMLElement && active !== listEl && listEl.contains(active);
      listEl.replaceChildren(...want);
      if (hadFocus && document.activeElement !== active) (active.isConnected ? active : listEl).focus({ preventScroll: true });
    }
    const shown = list.cards.length;
    count.textContent = list.truncated
      ? `Showing the first ${shown.toLocaleString()} of ${list.matched.toLocaleString()} matching cards. Search to narrow it down.`
      : `${shown} card${shown === 1 ? "" : "s"}${search.value.trim() || rankFilter.value || statusFilter.value ? " match" : ""}`;
    for (const [b, eurion] of [[allWith, true], [allPlain, false]] as const) {
      const which = list.truncated ? `Download the first ${shown.toLocaleString()}` : "Download all";
      b.textContent = `${which}, ${eurion ? "with" : "no"} EURion`;
    }
    const pending = list.status_counts.pending;
    waiting.hidden = !pending || statusFilter.value === "pending";
    waiting.textContent = `${pending.toLocaleString()} waiting for approval`;
    syncRanks();
  };

  let loadSeq = 0;
  const load = async () => {
    const seq = ++loadSeq;
    const epoch = sessionEpoch;
    try {
      const res = await api.allCards(search.value.trim(), rankFilter.value, statusFilter.value);
      if (seq !== loadSeq || epoch !== sessionEpoch) return; // a newer search answered first, or signed out
      list = res;
      renderList();
    } catch (e) {
      if (seq === loadSeq) handleMasterError(e, status, epoch);
    }
  };
  let debounce = 0;
  search.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = window.setTimeout(load, 250);
  });
  rankFilter.addEventListener("change", () => void load());
  statusFilter.addEventListener("change", () => void load());

  /** Shows a request's error, unless it was made in an earlier sign-in (`epoch`, noted before it was sent). */
  const handleMasterError = (e: unknown, where: HTMLElement, epoch: number) => {
    if (epoch !== sessionEpoch) return;
    setStatus(where, e instanceof Error ? e.message : "Something went wrong.", "error");
    if (e instanceof ApiError && e.status === 401) signOutSoon(epoch);
  };

  const allBtn = (eurion: boolean) => {
    const b = h("button", { type: "button", class: eurion ? "btn primary" : "btn" }, eurion ? "Download all, with EURion" : "Download all, no EURion");
    b.addEventListener("click", () =>
      busy(b, async () => {
        // Only approved cards are printed.
        const shown = list.cards.filter((c) => c.status === "approved");
        const notApproved = list.cards.length - shown.length;
        const missing = list.truncated ? list.matched - list.cards.length : 0;
        if (!shown.length) return setStatus(status, notApproved ? "None of these cards is approved yet, so there's nothing to print." : "No cards to download.", "error");
        const epoch = sessionEpoch;
        const left = () => epoch !== sessionEpoch || !status.isConnected; // signed out, or left the list
        type Photo = Awaited<ReturnType<typeof printablePhoto>>;
        /** A card's photo for the PDF; null if the card no longer exists under that number. */
        const photoOrGone = async (c: CardRecord): Promise<Photo | null> => {
          try {
            return await printablePhoto(await photoFor(c));
          } catch (e) {
            if (e instanceof ApiError && e.status === 404) return null;
            throw e;
          }
        };
        try {
          let done = 0;
          setStatus(status, `Getting photos… 0 of ${shown.length}`);
          // A few at a time: each photo is fetched, then decoded once to check it prints. Any error
          // other than a card that's gone stops the whole download.
          const photos = await mapPool(
            shown,
            6,
            async (c) => {
              const p = await photoOrGone(c);
              done++;
              if (!left() && (done % 5 === 0 || done === shown.length)) setStatus(status, `Getting photos… ${done} of ${shown.length}`);
              return p;
            },
            left,
          );
          if (left()) return;
          // Asked by number, the server says which of these cards still exist: those deleted or given
          // a new number meanwhile (here or elsewhere) are left out; those changed print as they are now.
          const now = await api.lookup(shown.map((c) => c.code));
          if (left()) return;
          const current = new Map(now.cards.map((c) => [c.code, c]));
          const print: Array<{ card: CardRecord; photo: Photo }> = [];
          const gone: CardRecord[] = [];
          const unapproved: CardRecord[] = []; // approval taken back meanwhile
          for (const [i, c] of shown.entries()) {
            const found = current.get(c.code);
            if (found && found.status !== "approved") {
              unapproved.push(found);
              continue;
            }
            const cur = found;
            let photo = photos[i] ?? null;
            if (cur && photo && cur.updated !== c.updated) photo = await photoOrGone(cur);
            if (!cur || !photo) gone.push(c);
            else print.push({ card: cur, photo });
          }
          if (left()) return;
          const goneNames = gone.map((c) => c.full_name).join(", ");
          if (!print.length) {
            const why = [
              gone.length ? `${goneNames} no longer found (deleted, or given a new number)` : "",
              unapproved.length ? `${unapproved.map((c) => c.full_name).join(", ")} no longer approved` : "",
            ].filter(Boolean);
            return setStatus(status, `No cards to download: ${why.join("; ")}.`, "error");
          }
          setStatus(status, "Making the PDF…");
          const bad = new Set(print.filter((p) => p.photo.bad).map((p) => p.card.code));
          const bytes = await sheetPdf(
            print.map((p) => printCard(fieldsOf(p.card), p.photo.bytes)),
            { eurion, onBadPhoto: (code) => bad.add(code) },
          );
          if (left()) return; // signed out meanwhile: don't hand over the cards
          saveFile(bytes, `CAP-cards-${print.length}${eurion ? "-eurion" : ""}.pdf`);
          const badNames = print.filter((p) => bad.has(p.card.code)).map((p) => p.card.full_name);
          setStatus(
            status,
            `Downloaded ${print.length.toLocaleString()} card${print.length === 1 ? "" : "s"}, 8 per page.` +
              (missing ? ` ${missing.toLocaleString()} more matching card${missing === 1 ? " isn't" : "s aren't"} in it: search or pick a rank to print the rest.` : "") +
              (notApproved + unapproved.length ? ` Left out because not approved: ${(notApproved + unapproved.length).toLocaleString()}.` : "") +
              (gone.length ? ` No longer found (deleted, or given a new number), so left out: ${goneNames}.` : "") +
              (badNames.length ? ` These photos couldn't be printed, so their frames are empty: ${badNames.join(", ")}.` : ""),
            badNames.length || gone.length || missing ? "error" : "info",
          );
        } catch (e) {
          if (!left()) handleMasterError(e, status, epoch);
        }
      }),
    );
    return b;
  };
  const allWith = allBtn(true);
  const allPlain = allBtn(false);

  const newBtn = h("button", { type: "button", class: "btn primary" }, "New card");
  newBtn.addEventListener("click", () => go("edit", () => renderDesigner(designerDrafts.masterNew ?? { mode: "master-new" }), false, "new"));

  show(
    h(
      "div",
      { class: "master" },
      h("h1", {}, "All cards"),
      h(
        "div",
        { class: "toolbar panel" },
        h("div", { class: "field" }, h("label", { for: "m-search" }, "Search"), search),
        h("div", { class: "field" }, h("label", { for: "m-rank" }, "Rank"), rankFilter),
        h("div", { class: "field" }, h("label", { for: "m-status" }, "Status"), statusFilter),
        h("div", { class: "actions" }, newBtn, allWith, allPlain),
        waiting,
        count,
        status,
      ),
      listEl,
      h("details", { class: "panel ranks-panel", open: true }, h("summary", {}, "Ranks"), rankGrid),
      changePinPanel({ summary: "Change the master PIN", min: 12, hint: "At least 12 characters. Mixing letters, numbers and dashes is good.", change: api.changePin }),
    ),
  );
  // After show(): it runs the previous view's cleanup, then this view's is set for when it's left.
  const me = {
    notify(msg: string) {
      setStatus(status, msg);
      void load();
    },
  };
  currentMaster = me;
  viewCleanup = () => {
    if (currentMaster === me) currentMaster = null;
    clearTimeout(debounce);
    seen.disconnect();
    for (const it of items.values()) it.preview.dispose();
  };
  if (message) setStatus(status, message);
  await load();
}

const NEW_PIN_HINT = "At least 8 characters. Letters, numbers and dashes are all fine.";

function newPinProblem(pin: string, again: string): string {
  if (pin.length < 8) return "Use at least 8 characters.";
  return pin === again ? "" : "The two don't match.";
}

function changePinPanel(o: { summary: string; min: number; hint: string; change: (current: string, next: string) => Promise<{ token: string }> }): HTMLElement {
  const status = statusLine();
  const current = h("input", { id: "pin-current", type: "password", autocomplete: "current-password", maxlength: 128, required: true });
  const next = h("input", { id: "pin-next", type: "password", autocomplete: "new-password", minlength: o.min, maxlength: 128, required: true, "aria-describedby": "pin-next-hint" });
  const again = h("input", { id: "pin-again", type: "password", autocomplete: "new-password", maxlength: 128, required: true });
  const submit = h("button", { type: "submit", class: "btn primary" }, "Save");
  const form = h(
    "form",
    { novalidate: true },
    h("div", { class: "field" }, h("label", { for: "pin-current" }, "Current PIN or password"), current),
    h("div", { class: "field" }, h("label", { for: "pin-next" }, "New PIN or password"), next, h("p", { class: "hint", id: "pin-next-hint" }, o.hint)),
    h("div", { class: "field" }, h("label", { for: "pin-again" }, "Enter it again"), again),
    h("div", { class: "actions" }, submit),
    status,
  );
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void busy(submit, async () => {
      if (next.value.length < o.min) return setStatus(status, `Use at least ${o.min} characters.`, "error");
      if (next.value !== again.value) return setStatus(status, "The two don't match.", "error");
      const epoch = sessionEpoch;
      try {
        const { token } = await o.change(current.value, next.value);
        // Signed out meanwhile: never hand this sign-in to whoever is at the device now.
        if (epoch !== sessionEpoch) return;
        setToken(token);
        form.reset();
        setStatus(status, "Saved. Use the new one next time.");
      } catch (e) {
        if (epoch !== sessionEpoch) return;
        setStatus(status, e instanceof Error ? e.message : "Couldn't save it.", "error");
        if (e instanceof ApiError && e.status === 401 && !(e.fields as Record<string, string>).current) signOutSoon(epoch);
      }
    });
  });
  return h("details", { class: "panel pin-panel" }, h("summary", {}, o.summary), form);
}

// ---------- Sign in with CAP ----------
// Home signs the member in and sends them back with a single-use pass in the fragment. The pass only
// works together with the verifier kept in this tab, so one that leaks, or was made for another
// browser, is useless.

const HOME_URL = "https://home.capgov.workers.dev/";
const VERIFIER_KEY = "cap-cards-verifier";
/** Shown inside the Bureau of Information, whose sign-in counts here too (class Bureau in src/worker.ts). */
const AT_BUREAU = location.pathname.startsWith("/cards/");
/** What a button at the Bureau asked to open: "design", "new" or a member number. Read once. */
const OPEN_KEY = "cap-cards-open";

async function signInWithCap(): Promise<void> {
  if (AT_BUREAU) return location.assign("/#enter-cards");
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  location.assign(`${HOME_URL}#to=cards&c=${challenge}`);
}

/** Handles #pass=… (back from Home) and #cap (opened from Home). Returns a message to show, if it failed. */
async function arriveFromHome(): Promise<string> {
  const q = new URLSearchParams(location.hash.slice(1));
  const pass = q.get("pass");
  if (!pass && !q.has("cap")) return "";
  history.replaceState(history.state, "", "./");
  if (!pass) {
    if (!getToken()) await signInWithCap();
    return "";
  }
  try {
    const verifier = sessionStorage.getItem(VERIFIER_KEY) ?? "";
    sessionStorage.removeItem(VERIFIER_KEY);
    const res = await api.sso(pass, verifier);
    setToken(res.token);
    sessionEpoch++;
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : "Couldn't sign you in. Please try again.";
  }
}

/** Handles #photo=… (the personal link in a photo reminder email). Returns a message to show, if it failed. */
async function arriveFromPhotoLink(token: string): Promise<string> {
  history.replaceState(history.state, "", "./"); // keep the link out of the address bar and history
  try {
    const res = await api.photoLink(token);
    setToken(res.token);
    sessionEpoch++;
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : "Couldn't open that link. Please try again.";
  }
}

// ---------- start ----------

let starting: Promise<void> | null = null;

/** Opens the page: with a stored sign-in, the card or the master list; otherwise home. One at a time. */
function start(): Promise<void> {
  starting ??= startOnce().finally(() => (starting = null));
  return starting;
}

async function startOnce(): Promise<void> {
  loadCardFonts();
  if (AT_BUREAU && !getToken()) setToken("bureau"); // not a real token: the Bureau adds the sign-in, if there is one
  const wanted = AT_BUREAU ? sessionStorage.getItem(OPEN_KEY) : null;
  sessionStorage.removeItem(OPEN_KEY);
  const photoToken = new URLSearchParams(location.hash.slice(1)).get("photo");
  const fromHome = new URLSearchParams(location.hash.slice(1)).has("cap");
  const problem = photoToken ? await arriveFromPhotoLink(photoToken) : await arriveFromHome();
  if (getToken()) {
    const epoch = sessionEpoch;
    const at = nav;
    try {
      const res = await api.me();
      // Signed out ("Use a different number") meanwhile: this answer is stale.
      if (epoch !== sessionEpoch) return;
      session = res.role === "master" ? { role: "master" } : { role: "member", card: res.card };
      updateHeader();
      // Back/Forward meanwhile: show the entry the person is on now, signed in.
      if (at !== nav) return routeTo(history.state as NavState | null);
      if (res.role === "master") {
        go("master", () => renderMaster(), true);
        return wanted ? await openFromBureau(wanted) : undefined;
      }
      return go("card", () => renderMyCard(res.card, undefined, "", !!photoToken && !problem), true);
    } catch (e) {
      if (epoch !== sessionEpoch) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setToken(null);
        // Opened from Home, whose sign-in hasn't reached the Bureau yet: fetch it.
        if (AT_BUREAU && fromHome) return await signInWithCap();
      } else {
        // Offline or a server hiccup: keep the sign-in and offer to try again.
        const retry = h("button", { type: "button", class: "btn primary", onclick: () => void start() }, "Try again");
        const other = h("button", { type: "button", class: "btn", onclick: signOut }, "Use a different number");
        show(
          h(
            "div",
            { class: "panel" },
            h("h1", {}, "Can't reach the card office"),
            h("p", {}, e instanceof Error ? e.message : "Please try again."),
            h("div", { class: "actions" }, retry, other),
          ),
        );
        return;
      }
    }
  }
  updateHeader();
  go("home", () => renderHome("", problem), true);
  if (wanted === "design") go("design", () => renderDesigner({ mode: "public" }));
}

/** Opens the master's new card, or the card with this number, on top of the list. */
async function openFromBureau(wanted: string): Promise<void> {
  if (!CODE_RE.test(wanted)) return go("edit", () => renderDesigner({ mode: "master-new" }), false, "new");
  const at = nav;
  const [card] = (await api.lookup([wanted])).cards;
  const photo = card?.has_photo ? await photoFor(card) : null;
  if (card && at === nav) go("edit", () => renderDesigner({ mode: "master-edit", card, photo }), false, editKey(card));
}

if (AT_BUREAU) {
  document.querySelector(".brand-sub")!.textContent = "Bureau of Information";
  document.querySelector<HTMLAnchorElement>(".brand")!.href = "/";
  document.querySelector(".top-nav")!.prepend(h("a", { class: "top-link", href: "/" }, "Bureau"));
}
void start();
