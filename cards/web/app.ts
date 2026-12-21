// The CAP card designer page: home, designer, "my card" and the master view.

import { cardFace, CODE_RE, NAME_MAX, validateFields, type CardFields, type CardRecord, type FieldErrors } from "../src/shared/card";
import { expiresOn, formatYmd, localToday, parseYmd, toIso } from "../src/shared/dates";
import { sheetPdf, singleCardPdf, type PrintCard } from "../src/shared/pdf";
import { RANKS, rankOf } from "../src/shared/ranks";
import { api, ApiError, getToken, setToken } from "./api";
import { drawCard, fitCanvas, loadCardFonts, type PhotoSource } from "./canvas";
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

function show(...nodes: Node[]): void {
  app.replaceChildren(...nodes);
  const heading = app.querySelector("h1");
  if (heading) {
    heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}

function statusLine(): HTMLParagraphElement {
  return h("p", { class: "status", role: "status", "aria-live": "polite" });
}

function setStatus(el: HTMLElement, msg: string, kind: "info" | "error" = "info"): void {
  el.textContent = msg;
  el.classList.toggle("error", kind === "error");
}

// ---------- state ----------

interface Session {
  role: "member" | "master";
  card?: CardRecord;
}

let session: Session | null = null;
const photoCache = new Map<string, string | null>(); // code -> base64 JPEG (master view)

function updateHeader(): void {
  signOutBtn.hidden = !session;
}

function signOut(): void {
  setToken(null);
  session = null;
  photoCache.clear();
  updateHeader();
  history.replaceState(null, "", "/");
  renderHome();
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

function printCard(fields: CardFields, photoB64: string | null): PrintCard {
  return { face: cardFace(fields, localToday()), photo: photoB64 ? base64ToBytes(photoB64) : null };
}

async function downloadOne(fields: CardFields, photoB64: string | null, eurion: boolean): Promise<void> {
  const bytes = await singleCardPdf(printCard(fields, photoB64), { eurion });
  saveFile(bytes, `CAP-card-${fields.code}${eurion ? "-eurion" : ""}.pdf`);
}

/** A live card preview that redraws when its size or contents change. */
function cardPreview(label: string): { el: HTMLCanvasElement; draw: (fields: CardFields, photo: PhotoSource, eurion: boolean) => void } {
  const el = h("canvas", { class: "card-canvas", role: "img", "aria-label": label });
  let last: [CardFields, PhotoSource, boolean] | null = null;
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (!last || !el.isConnected) return;
    fitCanvas(el);
    drawCard(el, cardFace(last[0], localToday()), last[1], last[2]);
  };
  const draw = (fields: CardFields, photo: PhotoSource, eurion: boolean) => {
    last = [fields, photo, eurion];
    el.setAttribute("aria-label", `${label}: ${fields.full_name || "no name yet"}, ${rankOf(fields.rank).title}, member number ${fields.code}`);
    if (!frame) frame = requestAnimationFrame(paint);
  };
  new ResizeObserver(() => {
    if (!frame) frame = requestAnimationFrame(paint);
  }).observe(el);
  loadCardFonts().then(() => {
    if (!frame) frame = requestAnimationFrame(paint);
  });
  return { el, draw };
}

function eurionToggle(onChange: (on: boolean) => void, initial = false): HTMLElement {
  const input = h("input", { type: "checkbox", id: `eu-${Math.random().toString(36).slice(2)}` });
  input.checked = initial;
  input.addEventListener("change", () => onChange(input.checked));
  return h("label", { class: "toggle", for: input.id }, input, " Show the EURion pattern");
}

function downloadButtons(getFields: () => CardFields, getPhoto: () => Promise<string | null>, status: HTMLElement): HTMLElement {
  const run = async (eurion: boolean, btn: HTMLButtonElement) => {
    btn.disabled = true;
    setStatus(status, "Making your PDF…");
    try {
      await downloadOne(getFields(), await getPhoto(), eurion);
      setStatus(status, "PDF downloaded. Print it at 100% (Actual size).");
    } catch (e) {
      setStatus(status, e instanceof Error ? e.message : "Couldn't make the PDF.", "error");
    } finally {
      btn.disabled = false;
    }
  };
  const withEu = h("button", { type: "button", class: "btn primary" }, "Letter PDF, with EURion");
  const plain = h("button", { type: "button", class: "btn" }, "Letter PDF, no EURion");
  withEu.addEventListener("click", () => run(true, withEu));
  plain.addEventListener("click", () => run(false, plain));
  return h("div", { class: "actions" }, withEu, plain);
}

// ---------- home ----------

function renderHome(prefill = ""): void {
  const status = statusLine();
  const code = h("input", {
    id: "open-code",
    name: "code",
    inputmode: "numeric",
    autocomplete: "off",
    maxlength: 20,
    required: true,
    "aria-describedby": "open-code-hint",
    value: prefill,
  });
  const pin = h("input", { id: "open-pin", name: "pin", type: "password", autocomplete: "current-password", maxlength: 128 });
  const pinRow = h(
    "div",
    { class: "field", hidden: true },
    h("label", { for: "open-pin" }, "Master PIN"),
    pin,
    h("p", { class: "hint" }, "This number is the master card. Enter its PIN to see every card."),
  );
  const submit = h("button", { type: "submit", class: "btn primary" }, "Open");
  const form = h(
    "form",
    { class: "panel", novalidate: true },
    h("h2", {}, "Open my card"),
    h("div", { class: "field" }, h("label", { for: "open-code" }, "Your 13-digit member number"), code, h("p", { id: "open-code-hint", class: "hint" }, "It's printed under the barcode on your card.")),
    pinRow,
    h("div", { class: "actions" }, submit),
    status,
  );
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const digits = code.value.replace(/[\s-]/g, "");
    if (!CODE_RE.test(digits)) {
      setStatus(status, "Enter all 13 digits of the member number.", "error");
      code.setAttribute("aria-invalid", "true");
      code.focus();
      return;
    }
    code.removeAttribute("aria-invalid");
    submit.disabled = true;
    setStatus(status, "Checking…");
    try {
      const res = await api.login(digits, pinRow.hidden ? undefined : pin.value);
      if ("needPin" in res) {
        pinRow.hidden = false;
        setStatus(status, "Enter the master PIN.");
        pin.focus();
        return;
      }
      setToken(res.token);
      if (res.role === "master") {
        session = { role: "master" };
        updateHeader();
        history.pushState({ v: "master" }, "", "/");
        await renderMaster();
      } else {
        session = { role: "member", card: res.card };
        updateHeader();
        history.pushState({ v: "card" }, "", "/");
        await renderMyCard(res.card);
      }
    } catch (e) {
      setStatus(status, e instanceof ApiError ? e.message : "Something went wrong.", "error");
      if (!pinRow.hidden) pin.select();
    } finally {
      submit.disabled = false;
    }
  });

  const design = h(
    "section",
    { class: "panel" },
    h("h2", {}, "Make a new card"),
    h("p", {}, "Add a photo, name, rank and dates and pick a member number. The Founder's office prints the finished cards."),
    h(
      "div",
      { class: "actions" },
      h(
        "button",
        {
          type: "button",
          class: "btn",
          onclick: () => {
            history.pushState({ v: "design" }, "", "/");
            renderDesigner({ mode: "public" });
          },
        },
        "Design a card",
      ),
    ),
  );

  show(
    h(
      "div",
      { class: "home" },
      h("h1", {}, "CAP member cards"),
      h("p", { class: "lede" }, "Credit-card size (CR80) member cards with a scannable barcode. Open yours with your 13-digit member number."),
      h("div", { class: "home-grid" }, form, design),
    ),
  );
}

// ---------- designer ----------

interface DesignerOptions {
  mode: "public" | "master-new" | "master-edit";
  card?: CardRecord;
  photo?: string | null;
}

async function renderDesigner(opts: DesignerOptions): Promise<void> {
  const editing = opts.mode === "master-edit" && opts.card;
  const start: CardFields = editing
    ? fieldsOf(opts.card!)
    : { code: randomCode(), full_name: "", rank: "resident", dob: "", registered: todayIso(), renewed: null };

  let sourceImg: HTMLImageElement | null = await imageFromBase64(opts.photo ?? null);
  let crop: Crop = { ...DEFAULT_CROP };
  let photoChanged = false; // true once the photo was replaced, re-cropped or removed
  let eurion = false;
  const cropCanvas = document.createElement("canvas");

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
  const code = h("input", { name: "code", inputmode: "numeric", autocomplete: "off", maxlength: 13, value: start.code, required: true, class: "mono" });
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
  const zoom = h("input", { type: "range", min: 1, max: 3, step: 0.01, value: 1 });
  const panX = h("input", { type: "range", min: -1, max: 1, step: 0.01, value: 0 });
  const panY = h("input", { type: "range", min: -1, max: 1, step: 0.01, value: 0 });
  const removeBtn = h("button", { type: "button", class: "btn small" }, "Remove photo");
  const sliders = h(
    "div",
    { class: "sliders" },
    h("label", {}, "Zoom", zoom),
    h("label", {}, "Left / right", panX),
    h("label", {}, "Up / down", panY),
  );
  const syncPhotoControls = () => {
    sliders.hidden = !sourceImg;
    removeBtn.hidden = !sourceImg;
  };
  const onCrop = () => {
    crop = { zoom: Number(zoom.value), x: Number(panX.value), y: Number(panY.value) };
    photoChanged = true;
    update();
  };
  for (const r of [zoom, panX, panY]) r.addEventListener("input", onCrop);
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    setFieldError("photo", "");
    if (!file.type.startsWith("image/")) {
      setFieldError("photo", "Choose a picture file (JPEG, PNG, HEIC…).");
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setFieldError("photo", "That picture is over 25 MB. Choose a smaller one.");
      return;
    }
    try {
      sourceImg = await loadImage(file);
      zoom.value = "1";
      panX.value = "0";
      panY.value = "0";
      crop = { ...DEFAULT_CROP };
      photoChanged = true;
      syncPhotoControls();
      update();
    } catch (e) {
      setFieldError("photo", e instanceof Error ? e.message : "Couldn't open that picture.");
    }
  });
  removeBtn.addEventListener("click", () => {
    sourceImg = null;
    photoChanged = true;
    fileInput.value = "";
    syncPhotoControls();
    update();
  });

  const photoField = h(
    "div",
    { class: "field" },
    h("label", { for: "f-photo" }, "Photo"),
    fileInput,
    h("p", { class: "hint", id: "photo-hint" }, "A head-and-shoulders picture works best. You can zoom and move it to fit the frame."),
    sliders,
    removeBtn,
  );
  fileInput.id = "f-photo";
  const photoErr = h("p", { class: "field-error", id: "photo-error", hidden: true });
  errors.photo = photoErr;
  fileInput.setAttribute("aria-describedby", "photo-hint photo-error");
  photoField.append(photoErr);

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
    preview.draw({ ...f, full_name: f.full_name.trim() }, photo, eurion);
  }
  for (const el of [name, rank, dob, registered, renewed, code]) el.addEventListener("input", update);

  const save = h("button", { type: "submit", class: "btn primary" }, editing ? "Save changes" : "Save card");
  const cancel = h("button", { type: "button", class: "btn" }, "Cancel");
  cancel.addEventListener("click", () => history.back());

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
      h("p", { class: "hint", id: "code-hint" }, "This is the barcode. Anyone who has this number can open the card, so keep it private."),
      (errors.code = h("p", { class: "field-error", id: "code-error", hidden: true })),
    ),
    h("div", { class: "actions" }, save, cancel),
    status,
  );
  code.id = "f-code";
  code.setAttribute("aria-describedby", "code-hint code-error");

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    for (const id of Object.keys(errors)) setFieldError(id, "");
    const check = validateFields(current() as unknown as Record<string, unknown>, localToday());
    if (!check.ok) {
      showErrors(check.errors);
      return;
    }
    save.disabled = true;
    setStatus(status, "Saving…");
    try {
      let photoB64: string | null | undefined = undefined;
      if (!editing || photoChanged) photoB64 = sourceImg ? await canvasToJpegBase64(cropToCanvas(sourceImg, crop, cropCanvas)) : null;
      if (opts.mode === "public") {
        const res = await api.create(check.fields, photoB64 ?? null);
        setToken(res.token);
        session = { role: "member", card: res.card };
        updateHeader();
        history.replaceState({ v: "card" }, "", "/");
        await renderMyCard(res.card, photoB64 ?? null, "Card saved. Write down your member number: you'll need it to open the card again.");
      } else {
        const res = await api.save(editing ? opts.card!.code : null, check.fields, editing ? photoB64 : (photoB64 ?? null));
        if (editing && opts.card!.code !== res.card.code) photoCache.delete(opts.card!.code);
        if (photoB64 !== undefined) photoCache.set(res.card.code, photoB64);
        else if (editing && photoCache.has(opts.card!.code)) photoCache.set(res.card.code, photoCache.get(opts.card!.code) ?? null);
        history.replaceState({ v: "master" }, "", "/");
        await renderMaster(`Saved ${res.card.full_name}'s card.`);
      }
    } catch (e) {
      if (e instanceof ApiError) {
        showErrors(e.fields);
        setStatus(status, e.message, "error");
        if (e.status === 401) setTimeout(signOut, 1500);
      } else setStatus(status, e instanceof Error ? e.message : "Couldn't save the card.", "error");
    } finally {
      save.disabled = false;
    }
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
          }),
          h("p", { class: "hint" }, "This is how the card prints: 3.375 × 2.125 in."),
        ),
      ),
    ),
  );
  syncPhotoControls();
  update();
}

// ---------- my card ----------

async function renderMyCard(card: CardRecord, photoB64?: string | null, message = ""): Promise<void> {
  const status = statusLine();
  if (message) setStatus(status, message);
  let photo: string | null = photoB64 === undefined ? null : photoB64;
  let loaded = photoB64 !== undefined || !card.has_photo;
  const getPhoto = async () => {
    if (!loaded) {
      photo = (await api.myPhoto()).photo;
      loaded = true;
    }
    return photo;
  };
  const fields = fieldsOf(card);
  const preview = cardPreview("Your card");
  let eurion = false;
  let img: HTMLImageElement | null = null;
  const redraw = () => preview.draw(fields, img, eurion);

  const exp = expiresOn(parseYmd(card.registered)!, parseYmd(card.renewed));
  show(
    h(
      "div",
      { class: "mycard" },
      h("h1", {}, `${card.full_name}'s card`),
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
          h("p", { class: "hint" }, "To change anything on this card, ask the Founder's office. Keep your member number private: anyone who has it can open this card."),
        ),
      ),
    ),
  );
  redraw();
  try {
    img = await imageFromBase64(await getPhoto());
    redraw();
  } catch (e) {
    setStatus(status, e instanceof ApiError ? e.message : "Couldn't load the photo.", "error");
  }
}

// ---------- master ----------

async function renderMaster(message = ""): Promise<void> {
  const status = statusLine();
  const listEl = h("ul", { class: "card-list", "aria-label": "All cards" });
  const search = h("input", { type: "search", id: "m-search", placeholder: "Name or number", autocomplete: "off" });
  const rankFilter = h("select", { id: "m-rank" }, h("option", { value: "" }, "All ranks"), ...RANKS.map((r) => h("option", { value: r.key }, r.title)));
  const count = h("p", { class: "hint", "aria-live": "polite" });
  let cards: CardRecord[] = [];

  const allBtn = (eurion: boolean) => {
    const b = h("button", { type: "button", class: eurion ? "btn primary" : "btn" }, eurion ? "Download all, with EURion" : "Download all, no EURion");
    b.addEventListener("click", async () => {
      const shown = filtered();
      if (!shown.length) return setStatus(status, "No cards to download.", "error");
      b.disabled = true;
      try {
        for (const [i, c] of shown.entries()) {
          setStatus(status, `Getting photos… ${i + 1} of ${shown.length}`);
          await photoFor(c);
        }
        setStatus(status, "Making the PDF…");
        const bytes = await sheetPdf(shown.map((c) => printCard(fieldsOf(c), photoCache.get(c.code) ?? null)), { eurion });
        saveFile(bytes, `CAP-cards-${shown.length}${eurion ? "-eurion" : ""}.pdf`);
        setStatus(status, `Downloaded ${shown.length} card${shown.length === 1 ? "" : "s"}, 8 per page.`);
      } catch (e) {
        setStatus(status, e instanceof Error ? e.message : "Couldn't make the PDF.", "error");
      } finally {
        b.disabled = false;
      }
    });
    return b;
  };

  const filtered = () => {
    const q = search.value.trim().toLowerCase().replace(/[\s-]/g, "");
    return cards.filter(
      (c) => (!rankFilter.value || c.rank === rankFilter.value) && (!q || c.full_name.toLowerCase().replace(/\s/g, "").includes(q) || c.code.includes(q)),
    );
  };

  const rankGrid = h("ul", { class: "rank-grid", "aria-label": "Ranks" });
  const renderRanks = () => {
    rankGrid.replaceChildren(
      ...RANKS.map((r) => {
        const n = cards.filter((c) => c.rank === r.key).length;
        const pressed = rankFilter.value === r.key;
        const btn = h(
          "button",
          { type: "button", class: "rank-tile", "aria-pressed": pressed ? "true" : "false" },
          h("span", { class: "rank-tier" }, `Tier ${r.tier}`, h("span", { class: "dot", style: `background:${r.dot}`, "aria-hidden": "true" })),
          h("span", { class: "rank-title" }, r.title),
          h("span", { class: "rank-summary" }, r.summary),
          h("span", { class: "rank-count" }, `${n} member${n === 1 ? "" : "s"}`),
        );
        btn.addEventListener("click", () => {
          rankFilter.value = pressed ? "" : r.key;
          renderList();
        });
        return h("li", {}, btn);
      }),
    );
  };

  const renderList = () => {
    const shown = filtered();
    count.textContent = `${shown.length} of ${cards.length} card${cards.length === 1 ? "" : "s"}`;
    listEl.replaceChildren(...shown.map(cardItem));
    renderRanks();
  };

  const cardItem = (c: CardRecord): HTMLElement => {
    const fields = fieldsOf(c);
    const preview = cardPreview("Card");
    preview.draw(fields, null, false);
    if (c.has_photo) {
      photoFor(c)
        .then((b64) => imageFromBase64(b64))
        .then((img) => img && preview.draw(fields, img, false))
        .catch(() => undefined);
    }
    const itemStatus = statusLine();
    const exp = expiresOn(parseYmd(c.registered)!, parseYmd(c.renewed));
    const del = h("button", { type: "button", class: "btn small danger" }, "Delete");
    del.addEventListener("click", async () => {
      if (!confirm(`Delete ${c.full_name}'s card (${c.code})? This can't be undone.`)) return;
      try {
        await api.remove(c.code);
        cards = cards.filter((x) => x.code !== c.code);
        photoCache.delete(c.code);
        renderList();
        setStatus(status, `Deleted ${c.full_name}'s card.`);
      } catch (e) {
        handleMasterError(e, itemStatus);
      }
    });
    const edit = h("button", { type: "button", class: "btn small" }, "Edit");
    edit.addEventListener("click", async () => {
      try {
        const photo = await photoFor(c);
        history.pushState({ v: "edit" }, "", "/");
        await renderDesigner({ mode: "master-edit", card: c, photo });
      } catch (e) {
        handleMasterError(e, itemStatus);
      }
    });
    return h(
      "li",
      { class: "card-item" },
      preview.el,
      h(
        "div",
        { class: "card-meta" },
        h("p", { class: "name" }, c.full_name),
        h("p", { class: "hint" }, h("span", { class: "mono" }, c.code), ` · ${rankOf(c.rank).title} · expires ${formatYmd(exp)}`),
      ),
      h("div", { class: "actions" }, edit, downloadButtons(() => fields, () => photoFor(c), itemStatus), del),
      itemStatus,
    );
  };

  const handleMasterError = (e: unknown, where: HTMLElement) => {
    setStatus(where, e instanceof Error ? e.message : "Something went wrong.", "error");
    if (e instanceof ApiError && e.status === 401) setTimeout(signOut, 1500);
  };

  const newBtn = h("button", { type: "button", class: "btn primary" }, "New card");
  newBtn.addEventListener("click", () => {
    history.pushState({ v: "edit" }, "", "/");
    renderDesigner({ mode: "master-new" });
  });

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
        h("div", { class: "actions" }, newBtn, allBtn(true), allBtn(false)),
        count,
        status,
      ),
      listEl,
      h("details", { class: "panel ranks-panel", open: true }, h("summary", {}, "Ranks"), rankGrid),
      pinPanel(),
    ),
  );
  if (message) setStatus(status, message);
  search.addEventListener("input", renderList);
  rankFilter.addEventListener("change", renderList);
  try {
    cards = (await api.allCards()).cards;
    renderList();
  } catch (e) {
    handleMasterError(e, status);
  }
}

async function photoFor(c: CardRecord): Promise<string | null> {
  if (!c.has_photo) return null;
  if (photoCache.has(c.code)) return photoCache.get(c.code) ?? null;
  const { photo } = await api.photoOf(c.code);
  photoCache.set(c.code, photo);
  return photo;
}

function pinPanel(): HTMLElement {
  const status = statusLine();
  const current = h("input", { id: "pin-current", type: "password", autocomplete: "current-password", maxlength: 128, required: true });
  const next = h("input", { id: "pin-next", type: "password", autocomplete: "new-password", minlength: 12, maxlength: 128, required: true, "aria-describedby": "pin-next-hint" });
  const again = h("input", { id: "pin-again", type: "password", autocomplete: "new-password", maxlength: 128, required: true });
  const submit = h("button", { type: "submit", class: "btn primary" }, "Change PIN");
  const form = h(
    "form",
    { novalidate: true },
    h("div", { class: "field" }, h("label", { for: "pin-current" }, "Current PIN"), current),
    h("div", { class: "field" }, h("label", { for: "pin-next" }, "New PIN"), next, h("p", { class: "hint", id: "pin-next-hint" }, "At least 12 characters. Mixing letters, numbers and dashes is good.")),
    h("div", { class: "field" }, h("label", { for: "pin-again" }, "New PIN again"), again),
    h("div", { class: "actions" }, submit),
    status,
  );
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (next.value.length < 12) return setStatus(status, "The new PIN needs at least 12 characters.", "error");
    if (next.value !== again.value) return setStatus(status, "The two new PINs don't match.", "error");
    submit.disabled = true;
    try {
      const { token } = await api.changePin(current.value, next.value);
      setToken(token);
      form.reset();
      setStatus(status, "PIN changed. Use the new PIN next time.");
    } catch (e) {
      setStatus(status, e instanceof Error ? e.message : "Couldn't change the PIN.", "error");
    } finally {
      submit.disabled = false;
    }
  });
  return h("details", { class: "panel pin-panel" }, h("summary", {}, "Change the master PIN"), form);
}

// ---------- start ----------

window.addEventListener("popstate", () => {
  if (session?.role === "master") renderMaster();
  else if (session?.role === "member" && session.card) renderMyCard(session.card);
  else renderHome();
});

async function start(): Promise<void> {
  loadCardFonts();
  if (getToken()) {
    try {
      const res = await api.me();
      session = res.role === "master" ? { role: "master" } : { role: "member", card: res.card };
      updateHeader();
      if (res.role === "master") return void (await renderMaster());
      return void (await renderMyCard(res.card));
    } catch {
      setToken(null);
    }
  }
  updateHeader();
  renderHome();
}

start();
