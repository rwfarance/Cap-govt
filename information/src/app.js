// The page. Views are named in the address: #news, #documents, #calendar, #cards, #contacts, #mail, #distribution, #chat-<id>, #report-<id>, #contact-<id>,
// and the links members give out: #to-<link>, #text-<link>.

const HOME = "https://home.capgov.workers.dev/";
const DEPT = { mail: "Department of Mail", distribution: "Department of Distribution of Information" };
const VERIFIER = "information-verifier";
const $ = (id) => document.getElementById(id);
const app = $("app");
let me = null;
let turn = 0; // each navigation takes a number; a slow answer for an earlier view is dropped

/** Makes an element. Text always goes in as text, never as markup. */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return n;
}

/** The preview page (build.mjs) puts a pretend server in globalThis.preview. */
async function api(method, path, body) {
  if (globalThis.preview) return globalThis.preview.api(method, path, body);
  let res;
  try {
    res = await fetch(path, { method, credentials: "same-origin", ...(body instanceof FormData ? { body } : body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  } catch {
    throw Object.assign(new Error("Couldn't reach the server. Check your connection and try again."), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong. Please try again."), { status: res.status, fields: data.fields, unconfirmed: data.unconfirmed });
  return data;
}

// ---------- signing in, at Home ----------

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function signIn() {
  if (globalThis.preview) return globalThis.preview.signIn();
  const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  sessionStorage.setItem(VERIFIER, verifier);
  sessionStorage.setItem(`${VERIFIER}-view`, viewName());
  location.assign(`${HOME}#to=information&c=${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("")}`);
}

/** Back from Home with #pass=…, which is taken out of the address at once. Returns what went wrong, if anything. */
async function arrive() {
  const pass = new URLSearchParams(location.hash.slice(1)).get("pass");
  if (!pass) return "";
  history.replaceState(null, "", `/#${sessionStorage.getItem(`${VERIFIER}-view`) || "news"}`);
  const verifier = sessionStorage.getItem(VERIFIER);
  sessionStorage.removeItem(VERIFIER);
  try {
    await api("POST", "/api/sso", { pass, verifier });
    return "";
  } catch (err) {
    return err.message;
  }
}

async function refreshMe() {
  me = (await api("GET", "/api/me")).me;
  const sign = $("sign");
  sign.hidden = false;
  sign.textContent = me ? "Sign out" : "Sign in";
  $("tab-contacts").hidden = !me?.admin;
  for (const [id, n] of [["n-mail", (me?.newMail ?? 0) + (me?.reports ?? 0)], ["n-distribution", me?.newIssues ?? 0]]) {
    $(id).hidden = !n;
    $(id).textContent = n;
    $(id).setAttribute("aria-label", `${n} new`);
  }
}

$("sign").addEventListener("click", (e) =>
  busy(e.currentTarget, async () => {
    if (!me) return signIn();
    await api("POST", "/api/logout", {});
    await show();
  }),
);

// ---------- pieces ----------

const when = (t) => new Date(t).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
const whenExact = (t) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const can = (desk) => !!me?.desks.includes(desk);

/** Plain text as paragraphs, with web addresses turned into links. */
function prose(text) {
  const inline = (s) => s.split(/(https:\/\/[^\s<>"]*[^\s<>".,;:!?)])/).map((part, i) => (i % 2 ? el("a", { href: part, rel: "noopener noreferrer" }, part) : part));
  return el("div", { class: "post-body" }, text.split(/\n{2,}/).map((p) => el("p", {}, inline(p))));
}

async function busy(button, work) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await work();
  } catch (err) {
    say(err.message);
  } finally {
    button.disabled = false;
  }
}

/** One line of trouble at the top of the view. */
function say(message) {
  $("trouble")?.remove();
  if (message) app.prepend(el("div", { id: "trouble", class: "wrap", role: "alert", style: "padding-top:20px" }, el("p", { class: "err" }, message)));
}

/** A form that sends its fields. `fields`: [{name, label, max, value}], with `long` for a text box, `check` for a
 *  tick box, `options` for a list, or `type`. */
function form({ id, fields, button, send, cancel, extra }) {
  const inputs = {};
  const errs = {};
  const rows = fields.map((f) => {
    const key = `${id}-${f.name}`;
    if (f.check) {
      inputs[f.name] = el("input", { type: "checkbox", id: key, checked: f.value });
      return el("label", { class: "check", for: key }, inputs[f.name], f.label);
    }
    const props = { id: key, maxlength: f.max, "aria-describedby": `${key}-err` };
    inputs[f.name] = f.long ? el("textarea", props) : f.options ? el("select", props, Object.entries(f.options).map(([value, text]) => el("option", { value }, text))) : el("input", { type: f.type ?? "text", autocomplete: "off", ...props });
    if (f.value != null) inputs[f.name].value = f.value;
    errs[f.name] = el("p", { class: "err", id: `${key}-err` });
    return el("div", { class: "field" }, el("label", { for: key }, f.label), inputs[f.name], errs[f.name]);
  });
  const status = el("p", { class: "err", role: "alert" });
  const submit = el("button", { class: "btn primary", type: "submit" }, button);
  return el(
    "form",
    {
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        status.textContent = "";
        for (const k of Object.keys(errs)) (errs[k].textContent = ""), inputs[k].removeAttribute("aria-invalid");
        try {
          await send(Object.fromEntries(Object.entries(inputs).map(([k, n]) => [k, n.type === "checkbox" ? n.checked : n.value])));
        } catch (err) {
          const bad = Object.keys(err.fields ?? {}).filter((k) => errs[k]);
          for (const k of bad) (errs[k].textContent = err.fields[k]), inputs[k].setAttribute("aria-invalid", "true");
          if (bad.length) inputs[bad[0]].focus();
          else status.textContent = err.message;
        } finally {
          submit.disabled = false;
        }
      },
    },
    rows,
    extra,
    status,
    el("div", { class: "acts" }, submit, cancel && el("button", { class: "btn", type: "button", onclick: cancel }, "Cancel")),
  );
}

const pageHead = (title, text, ...actions) => el("div", { class: "page-head" }, el("div", {}, el("h1", {}, title), el("p", {}, text)), actions.length > 0 && el("div", { class: "acts" }, actions));

/** What someone sees where a signed-in, approved member is needed. Null when they are one. */
function gate(what) {
  if (me?.approved) return null;
  if (me) return el("div", { class: "panel stack" }, el("h2", {}, "Your card is waiting for approval"), el("p", {}, `${what} once the Founder's office approves your card.`));
  return el("div", { class: "panel dept" }, el("h2", {}, "Sign in to continue"), el("p", {}, `${what} when you sign in with your CAP card.`), el("button", { class: "btn primary", type: "button", onclick: (e) => busy(e.currentTarget, signIn) }, "Sign in with CAP"));
}

// ---------- posts ----------

const POST_FIELDS = (p = {}) => [
  { name: "title", label: "Title", max: 120, value: p.title },
  { name: "body", label: "Text", long: true, max: 10000, value: p.body },
  { name: "pinned", label: "Keep at the top", check: true, value: p.pinned },
];

/** The button that opens a form for a new post, and the place the form appears. */
function writer(desk, label, sendLabel) {
  const place = el("div", { hidden: true });
  const open = el("button", { class: "btn primary", type: "button", onclick: () => {
    place.replaceChildren(el("div", { class: "panel stack" }, el("h2", {}, label), form({ id: "new", fields: POST_FIELDS(), button: sendLabel, send: async (v) => { await api("POST", "/api/posts", { desk, ...v }); await show(); }, cancel: () => (place.hidden = true) })));
    place.hidden = false;
    $("new-title").focus();
  } }, label);
  return { open, place };
}

function post(p, { heading = "h3", sheet = false } = {}) {
  const box = el("article", { class: sheet ? "sheet" : "panel post", "aria-label": p.title });
  const draw = () => {
    let sure = false;
    box.replaceChildren(
      ...(sheet ? [el("div", { class: "sheet-top" }, document.querySelector(".seal").cloneNode(true), "Official notice")] : []),
      el(heading, {}, p.title),
      el("p", { class: "byline" }, p.fresh && el("span", { class: "tag" }, "New"), p.pinned && !sheet && el("span", { class: "tag plain" }, "Pinned"), el("span", { class: "mute" }, `${when(p.created)} · ${p.by_name}${p.updated ? " · edited" : ""}`)),
      prose(p.body),
      ...(can(p.desk)
        ? [el("div", { class: "acts" },
            el("button", { class: "btn", type: "button", onclick: edit }, "Edit"),
            el("button", { class: "btn danger", type: "button", onclick: (e) => {
              const b = e.currentTarget;
              if (!sure) return (sure = true), (b.textContent = "Delete for good?");
              busy(b, async () => { await api("POST", `/api/posts/${p.id}/delete`, {}); await show(); });
            } }, "Delete"))]
        : []),
    );
  };
  const edit = () => {
    box.replaceChildren(form({ id: `edit-${p.id}`, fields: POST_FIELDS(p), button: "Save", send: async (v) => { await api("POST", `/api/posts/${p.id}`, v); await show(); }, cancel: draw }));
    $(`edit-${p.id}-title`).focus();
  };
  draw();
  return box;
}

function feed(desk, posts, more, empty) {
  const list = el("div", { class: "stack" }, posts.length ? posts.map((p) => post(p)) : el("p", { class: "empty" }, empty));
  let last = posts.findLast((p) => !p.pinned)?.created;
  if (!more) return list;
  const button = el("button", { class: "btn", type: "button", onclick: () => busy(button, async () => {
    const next = await api("GET", `/api/posts?desk=${desk}&before=${last}`);
    button.before(...next.posts.map((p) => post(p)));
    last = next.posts.at(-1)?.created ?? last;
    if (!next.more) button.remove();
  }) }, "Show older");
  list.append(button);
  return list;
}

// ---------- views ----------

async function newsView() {
  const [{ posts, more }, { events }, { records }] = await Promise.all([
    api("GET", "/api/posts?desk=news"),
    api("GET", `/api/events?from=${today()}`),
    api("GET", "/api/records?q=").then((r) => ({ records: r.records.filter((d) => !d.private) })).catch(() => ({ records: null })), // the news doesn't wait for Government Records
  ]);
  const soon = events[0] && daysTo(events[0].day) <= 7 ? events[0] : null;
  const [first, ...rest] = posts;
  const { open, place } = writer("news", "Post news", "Post for everyone");
  const dept = (view, text, link) => el("section", { class: "panel dept" }, el("h3", {}, DEPT[view]), el("p", { class: "mute" }, text), el("a", { class: "btn", href: `#${view}` }, link));
  return [
    soon && el("div", { class: "notice" }, el("div", { class: "wrap" }, el("a", { href: "#calendar" }, `${nearDay(soon.day)}${soon.time ? ` at ${clock(soon.time)}` : ""}: ${soon.title}`))),
    el("section", { class: "front" }, el("div", { class: "wrap front-row" },
      el("div", { class: "front-copy" },
        el("h1", {}, "Bureau of Information"),
        el("p", {}, "News, documents and dates from the Cap Government, in one place."),
        el("div", { class: "acts" }, can("news") ? open : null, el("a", { class: "btn on-navy", href: "#documents" }, "Read the documents"), el("a", { class: "btn on-navy", href: "#calendar" }, "See the calendar"))),
      first ? post(first, { heading: "h2", sheet: true }) : el("div", { class: "sheet" }, el("h2", {}, "No news yet"), el("p", {}, "The first official notice will appear here.")))),
    el("div", { class: "wrap page" }, place,
      el("section", { class: "stack", "aria-labelledby": "docs-h" },
        el("div", { class: "page-head" }, el("h2", { id: "docs-h" }, "Government documents"), records && el("a", { href: "#documents" }, `All ${records.length} documents`)),
        records ? papers(records.slice(0, 4)) : el("p", { class: "empty" }, "The documents can't be shown right now. ", el("a", { href: RECORDS }, "Open Government Records"))),
      el("div", { class: "cols" },
        el("section", { class: "stack", "aria-labelledby": "more-h" }, el("h2", { id: "more-h" }, "More news"), feed("news", rest, more, "Older news will be kept here.")),
        el("div", { class: "stack" },
          el("section", { class: "panel dept", "aria-labelledby": "cards-h" }, el("h2", { id: "cards-h" }, "CAP cards"), el("p", { class: "mute" }, me?.admin ? "Make, change, approve and delete cards." : me ? "See your card, or change its photo." : "Make a member card, or open yours."), el("div", { class: "acts" }, cardButtons())),
          el("section", { class: "panel stack", "aria-labelledby": "soon-h" }, el("h2", { id: "soon-h" }, "Coming up"), events.length ? el("div", { class: "dates" }, events.slice(0, 3).map((e) => dateRow(e, false))) : el("p", { class: "mute" }, "Nothing is planned yet."), el("a", { href: "#calendar" }, "Whole calendar")),
          el("section", { class: "stack", "aria-labelledby": "dept-h" }, el("h2", { id: "dept-h" }, "Departments"),
          dept("mail", "Find any member by name and send them a private message or a document.", "Open Mail"),
          dept("distribution", "Newsletters for members, all kept in one place.", "Open Newsletters"))))),
  ];
}

/** The documents as sheets. `foot` adds something under one. */
const papers = (records, foot) =>
  records.length
    ? el("ul", { class: "papers" }, records.map((r) => el("li", {}, el("a", { href: `${RECORDS}#${encodeURIComponent(r.id)}`, target: "_blank", rel: "noopener" }, el("span", { class: "small mute" }, r.kind), el("b", {}, r.name), el("span", { class: "small mute" }, [r.num, isDay(r.date) && dayText(r.date, { month: "short", day: "numeric", year: "numeric" })].filter(Boolean).join(" · "))), foot?.(r))))
    : el("p", { class: "empty" }, "No document matches that.");
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);

async function documentsView() {
  const { records } = await api("GET", "/api/records?q=");
  const kinds = [...new Set(records.map((r) => r.kind).filter(Boolean))].sort();
  const list = el("div");
  const count = el("p", { class: "mute", role: "status" });
  const draw = () => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = records.filter((r) => (!kind.value || r.kind === kind.value) && (!seen.value || r.private === (seen.value === "private")) && words.every((w) => `${r.name} ${r.num} ${r.kind}`.toLowerCase().includes(w)));
    count.textContent = `${found.length} of ${records.length} documents`;
    list.replaceChildren(papers(found, me?.admin ? visibility : null));
  };
  const q = el("input", { type: "search", id: "docs-q", oninput: draw });
  const kind = el("select", { id: "docs-kind", onchange: draw }, el("option", { value: "" }, "All kinds"), kinds.map((k) => el("option", {}, k)));
  const seen = el("select", { id: "docs-seen", onchange: draw }, Object.entries({ "": "Public and private", public: "Public only", private: "Private only" }).map(([value, text]) => el("option", { value }, text)));
  // The admin sign-in makes a document public or private here, in two presses.
  const visibility = (r) => {
    const box = el("div", { class: "vis" });
    const rest = (focus) => {
      const b = r.fixed ? el("span", { class: "small mute" }, "Always private") : el("button", { type: "button", class: "btn", onclick: ask, "aria-label": `${r.private ? "Make public" : "Make private"}: ${r.name}` }, r.private ? "Make public" : "Make private");
      box.replaceChildren(el("span", { class: r.private ? "tag" : "tag plain" }, r.private ? "Private" : "Public"), b);
      if (focus) b.focus();
    };
    const ask = () => {
      const yes = el("button", { type: "button", class: "btn primary", onclick: () => busy(yes, async () => {
        Object.assign(r, (await api("POST", `/api/records/${encodeURIComponent(r.id)}`, { private: !r.private, seen: r.updated })).record);
        say("");
        rest(true);
      }) }, r.private ? "Yes, make public" : "Yes, make private");
      box.replaceChildren(el("p", { class: "small" }, r.private ? "Anyone will be able to read it, with its files, history and earlier versions." : "Only officials will see it. People who already saved it keep their copy."), yes, el("button", { type: "button", class: "btn", onclick: () => rest(true) }, "Cancel"));
      yes.focus();
    };
    rest();
    return box;
  };
  draw();
  return [el("div", { class: "wrap page" }, pageHead("Government documents", me?.admin ? "Every record, public and private. Private ones open in Government Records only when you're signed in there as an official." : "Laws, charters, agreements and other public records. They open in Government Records."),
    el("div", { class: "filters" }, el("div", { class: "field" }, el("label", { for: "docs-q" }, "Search by name or number"), q), el("div", { class: "field" }, el("label", { for: "docs-kind" }, "Kind"), kind), me?.admin && el("div", { class: "field" }, el("label", { for: "docs-seen" }, "Who can see it"), seen)), count, list)];
}

async function distributionView() {
  const blocked = gate("You can read the newsletters");
  const { open, place } = writer("distribution", "Write a newsletter", "Send to all members");
  const head = pageHead(DEPT.distribution, "Newsletters from the government to its members.", ...(can("distribution") ? [open] : []));
  if (blocked) return [el("div", { class: "wrap page" }, head, blocked)];
  const { posts, more } = await api("GET", "/api/posts?desk=distribution");
  await refreshMe();
  return [el("div", { class: "wrap page" }, head, place, feed("distribution", posts, more, "No newsletters yet. New ones will appear here."))];
}

// ---------- calendar ----------
// Dates are Arizona's, as "2026-12-31". They are counted in UTC here only to do sums with them.

const KINDS = { meeting: "Meeting", vote: "Vote", deadline: "Deadline", event: "Event" };
const today = () => new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
const daysTo = (day) => Math.round((Date.parse(day) - Date.parse(today())) / 864e5);
const dayText = (day, o) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
const nearDay = (day) => ["Today", "Tomorrow"][daysTo(day)] ?? dayText(day, { weekday: "long", month: "long", day: "numeric" });
const clock = (t) => new Date(`2000-01-01T${t}:00Z`).toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
let month = null; // the month shown, as "2026-12"

const EVENT_FIELDS = (e = {}) => [
  { name: "kind", label: "What is it?", options: KINDS, value: e.kind },
  { name: "title", label: "Title", max: 120, value: e.title },
  { name: "day", label: "Date", type: "date", value: e.day },
  { name: "time", label: "Time in Arizona (leave empty for all day)", type: "time", value: e.time },
  { name: "place", label: "Where (optional)", max: 120, value: e.place },
  { name: "details", label: "Details (optional)", long: true, max: 2000, value: e.details },
  { name: "open", label: "Show it to everyone, not only members", check: true, value: e.open },
];

function dateRow(e, full = true) {
  const box = el("article", { class: "date", id: full ? `date-${e.id}` : null, "aria-label": e.title });
  const draw = () => {
    let sure = false;
    box.replaceChildren(
      el("div", { class: "leaf" }, el("b", { class: `k-${e.kind}` }, dayText(e.day, { month: "short" })), el("span", {}, String(+e.day.slice(8)))),
      el("div", { class: "date-what" },
        el("h3", {}, e.title),
        el("p", { class: "byline" }, [KINDS[e.kind], dayText(e.day, { weekday: "long" }), e.time && `${clock(e.time)} Arizona time`, e.place].filter(Boolean).join(" · "), full && !e.open && el("span", { class: "tag plain" }, "Members only")),
        full && e.details && prose(e.details),
        full && el("div", { class: "acts" },
          el("a", { class: "btn", href: `/api/events/${e.id}.ics`, download: "cap-calendar.ics" }, "Add to my calendar"),
          can("news") && el("button", { class: "btn", type: "button", onclick: edit }, "Edit"),
          can("news") && el("button", { class: "btn danger", type: "button", onclick: (ev) => {
            const b = ev.currentTarget;
            if (!sure) return (sure = true), (b.textContent = "Delete for good?");
            busy(b, async () => { await api("POST", `/api/events/${e.id}/delete`, {}); await show(); });
          } }, "Delete"))));
  };
  const edit = () => {
    box.replaceChildren(el("div", { style: "grid-column:1/-1" }, form({ id: `edit-${e.id}`, fields: EVENT_FIELDS(e), button: "Save", send: async (v) => { await api("POST", `/api/events/${e.id}`, v); month = v.day.slice(0, 7); await show(); }, cancel: draw })));
  };
  draw();
  return box;
}

async function calendarView() {
  month ??= today().slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const iso = (d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
  const last = iso(new Date(Date.UTC(y, m, 0)).getUTCDate());
  const { events } = await api("GET", `/api/events?from=${iso(1)}&to=${last}`);
  const go = (label, to) => el("button", { class: "btn", type: "button", onclick: () => { month = to; show(); } }, label);
  const weeks = [];
  for (let d = 1 - new Date(`${iso(1)}T00:00:00Z`).getUTCDay(); iso(d) <= last; d += 7) weeks.push([0, 1, 2, 3, 4, 5, 6].map((i) => iso(d + i)));
  const cell = (day) =>
    day.slice(0, 7) !== month
      ? el("td", { class: "off" })
      : el("td", { class: day === today() ? "today" : null }, el("time", { datetime: day }, String(+day.slice(8))),
          events.filter((e) => e.day === day).map((e) => el("a", { class: `k-${e.kind}`, href: "#calendar", title: e.title, onclick: (ev) => { ev.preventDefault(); $(`date-${e.id}`).scrollIntoView({ block: "center" }); } }, e.title)));
  const place = el("div", { hidden: true });
  const add = el("button", { class: "btn primary", type: "button", onclick: () => {
    place.replaceChildren(el("div", { class: "panel stack" }, el("h2", {}, "Add a date"), form({ id: "event", fields: EVENT_FIELDS({ day: today() }), button: "Add to the calendar", send: async (v) => { await api("POST", "/api/events", v); month = v.day.slice(0, 7); await show(); }, cancel: () => (place.hidden = true) })));
    place.hidden = false;
    $("event-title").focus();
  } }, "Add a date");
  const name = dayText(iso(1), { month: "long", year: "numeric" });
  return [
    el("div", { class: "wrap page" },
      pageHead("Calendar", me?.approved ? "Meetings, votes and deadlines of the Cap Government." : "Meetings, votes and deadlines. Members see more dates when they sign in.", ...(can("news") ? [add] : [])),
      place,
      el("section", { class: "panel", "aria-labelledby": "month-h" },
        el("div", { class: "month-head" }, el("h2", { id: "month-h" }, name), el("div", { class: "acts" }, go("Earlier", iso(0).slice(0, 7)), go("Today", today().slice(0, 7)), go("Later", iso(32).slice(0, 7)))),
        el("table", { class: "month" }, el("thead", {}, el("tr", {}, ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => el("th", { scope: "col" }, d)))), el("tbody", {}, weeks.map((w) => el("tr", {}, w.map(cell)))))),
      el("section", { class: "panel stack", "aria-label": `Dates in ${name}` }, events.length ? el("div", { class: "dates" }, events.map((e) => dateRow(e))) : el("p", { class: "mute" }, `Nothing is planned in ${name}.`))),
  ];
}

// ---------- mail ----------

const RANKS = { founder: "Founder", governor: "Governor", chancellor: "Chancellor", magistrate: "Magistrate", "bureau-director": "Bureau Director", treasurer: "Treasurer", registrar: "Registrar", archivist: "Archivist", schoolmaster: "Schoolmaster", "chartered-member": "Chartered Member", citizen: "Citizen", resident: "Resident" };
const TYPES = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.heic,.txt,.csv,.rtf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.pages,.numbers,.key";
const RECORDS = "https://cap-records.capgov.workers.dev/";
const face = (name) => el("span", { class: "face", "aria-hidden": "true" }, name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase());

/** A search box whose answers appear under it as you type. `draw` makes the items of the list. */
function finder({ id, label, path, min = 0, draw, empty }) {
  const list = el("ul", { class: "box drop" });
  const note = el("p", { class: "mute small", role: "status" });
  let n = 0, timer;
  const look = async () => {
    const mine = ++n, q = input.value.trim();
    if (q.length < min) return list.replaceChildren(), (note.textContent = "");
    try {
      const items = draw(await api("GET", `${path}?q=${encodeURIComponent(q)}`));
      if (mine !== n) return;
      list.replaceChildren(...items);
      note.textContent = items.length ? "" : empty;
    } catch (err) {
      if (mine === n) note.textContent = err.message;
    }
  };
  const input = el("input", { type: "search", id, autocomplete: "off", maxlength: 60, oninput: () => { clearTimeout(timer); timer = setTimeout(look, 250); } });
  return { box: el("div", { class: "field" }, el("label", { for: id }, label), input, note, list), look };
}

function mailSide(chats, reports, current) {
  const search = finder({
    id: "people", label: "Find a member by name", path: "/api/people", min: 2, empty: "Nobody was found with that name.",
    draw: ({ people }) => people.map((p) => el("li", {}, el("button", { type: "button", onclick: (e) => busy(e.currentTarget, async () => { const { id } = await api("POST", "/api/chats", { to: p.id }); location.hash = `chat-${id}`; }) }, face(p.name), el("span", {}, el("b", {}, p.name), el("span", { class: "mute" }, RANKS[p.rank] ?? ""))))),
  });
  return el("div", { class: "stack side" },
    el("section", { class: "panel stack", "aria-label": "Conversations" }, search.box,
      chats.length ? el("ul", { class: "box" }, chats.map((c) => el("li", {}, el("a", { href: `#chat-${c.id}`, "aria-current": c.id === current ? "true" : null }, face(c.name), el("span", {}, el("b", {}, c.name), el("span", { class: "mute" }, whenExact(c.updated))), c.unread ? el("span", { class: "count", "aria-label": `${c.unread} new` }, String(c.unread)) : null)))) : el("p", { class: "mute" }, "Your conversations will be kept here.")),
    reports && reportList(reports));
}

const reportList = (reports) => el("section", { class: "panel stack", "aria-labelledby": "reports-h" }, el("h3", { id: "reports-h" }, "Reported conversations"),
  reports.length ? el("ul", { class: "box" }, reports.map((r) => el("li", {}, el("a", { href: `#report-${r.id}` }, face(r.about), el("span", {}, el("b", {}, r.about), el("span", { class: "mute" }, `Reported by ${r.by_name}`)))))) : el("p", { class: "mute" }, "No reports are waiting."));

async function mailPage(current, load) {
  const head = pageHead(DEPT.mail, "Private messages between members. You only need a name.");
  const blocked = gate("You can write to other members");
  if (blocked) return [el("div", { class: "wrap page" }, head, blocked)];
  if (!me.card && !current?.report) {
    const { reports } = await api("GET", "/api/reports");
    return [el("div", { class: "wrap page" }, head, el("p", { class: "note" }, "The admin sign-in has no card, so it can't send or read mail. Sign in with your own card for that. Conversations that members report are listed here."), reportList(reports))];
  }
  if (!me.card) return [el("div", { class: "wrap page" }, head, await load())];
  if (current?.report) current = current.report;
  const main = await load?.();
  const [{ chats }, reports, mine] = await Promise.all([api("GET", "/api/chats"), can("mail") ? api("GET", "/api/reports") : null, main ? null : api("GET", "/api/links").catch(() => null)]);
  if (current) await refreshMe();
  return [el("div", { class: "wrap page" }, head, el("div", { class: `mailbox${current ? " open" : ""}` }, mailSide(chats, reports?.reports, current), main ?? el("div", { class: "stack" }, mine?.links && myLinks(mine.links),
    el("section", { class: "panel stack" }, el("h2", {}, "Write to a member"), el("p", {}, "Search for a name, then send a message, a document of your own or a public record from Government Records."),
      el("p", { class: "note" }, "Messages and documents are stored encrypted. Officials can read a conversation only while someone in it has reported it. Never send anyone your PIN or password. If someone is in danger, call 911 or tell an adult you trust.")))))];
}
const mailView = () => mailPage();

/** The member's own links, to copy. They are changed on Home. */
function myLinks({ mail, text }) {
  const status = el("p", { class: "small", role: "status" });
  const row = (id, label, link) => {
    const input = el("input", { type: "text", id, readonly: true, value: link, onfocus: () => input.select() });
    const copy = el("button", { class: "btn", type: "button", "aria-label": `Copy ${label.toLowerCase()}`, onclick: async () => {
      try {
        await navigator.clipboard.writeText(link);
        status.textContent = "Copied. Paste it in a message to anyone.";
      } catch {
        input.select();
        status.textContent = "The link is selected. Copy it from there.";
      }
    } }, "Copy");
    return el("div", { class: "field" }, el("label", { for: id }, label), el("div", { class: "copy-row" }, input, copy));
  };
  return el("section", { class: "panel stack", "aria-labelledby": "links-h" }, el("h2", { id: "links-h" }, "Links to reach you"), el("p", { class: "mute" }, "Copy a link and give it to someone. They sign in with their CAP card to use it."),
    row("my-mail", "Mail link", mail), text && row("my-text", "Text link", text), status, el("a", { href: HOME }, text ? "Change your links on Home" : "Get a text link on Home"));
}

/** A mail link someone was given: opens the conversation with its owner. */
async function toView(link) {
  const blocked = gate("You can write to the person who gave you this link");
  if (blocked) return [el("div", { class: "wrap page" }, pageHead(DEPT.mail, "Private messages between members."), blocked)];
  const { id } = await api("POST", "/api/chats", { link });
  history.replaceState(null, "", `#chat-${id}`); // so Back doesn't open the link again
  const page = await chatView(id);
  requestAnimationFrame(() => $("message-body")?.focus());
  return page;
}

/** A text link: the visitor types a message, and it opens in their own texting app. Nothing is sent from here. */
async function textView(link) {
  const page = (...kids) => [el("div", { class: "wrap page" }, pageHead("Send a text message", "Type it here, and it opens in your own texting app."), ...kids)];
  const blocked = gate("You can text the person who gave you this link");
  if (blocked) return page(blocked);
  const { to } = await api("GET", `/api/links/${link}`);
  const number = to.phone.replace(/(?!^\+)\D/g, "");
  const input = el("textarea", { id: "text-body", maxlength: 1000, oninput: () => draw() });
  const go = el("a", { class: "btn primary" }, "Open in my texting app");
  // "?&body=" is the one form that both iPhone and Android read.
  const draw = () => go.setAttribute("href", `sms:${number}?&body=${encodeURIComponent(input.value.trim())}`);
  draw();
  return page(el("section", { class: "panel stack" }, el("div", { class: "field" }, el("label", { for: "text-body" }, `Text message to ${to.name}`), input), el("div", { class: "acts" }, go, el("a", { class: "btn", href: `#to-${link}` }, "Write in Mail instead")),
    el("p", { class: "note" }, `On a computer without a texting app, text ${to.phone} from your phone. ${to.name} will see your phone number. Please keep theirs to yourself.`)));
}

const size = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);
const bubble = (m) => el("article", { class: `msg${m.mine ? " mine" : ""}` },
  m.text && prose(m.text),
  m.files.map((f) => el("a", { class: "doc", href: `/api/files/${f.id}`, download: f.name }, `${f.name} (${size(f.size)})`)),
  m.records.map((r) => el("a", { class: "doc", href: `${RECORDS}#${encodeURIComponent(r.id)}`, target: "_blank", rel: "noopener" }, `Record: ${r.name}`)),
  (m.contacts ?? []).map((c) => el("a", { class: "doc", href: `#contact-${c.id}` }, `Contact details: ${c.name}`)),
  el("p", { class: "byline" }, `${m.mine ? "You" : m.name} · ${whenExact(m.created)}`));

function chatView(id) {
  return mailPage(id, async () => {
    const { chat, messages } = await api("GET", `/api/chats/${id}`);
    const talk = el("div", { class: "talk", role: "log", tabindex: "0", "aria-label": `Messages with ${chat.name}` });
    let shown = "";
    const fill = (list) => {
      if (shown === (shown = list.at(-1)?.id ?? "none")) return;
      talk.replaceChildren(...(list.length ? list.map(bubble) : [el("p", { class: "mute" }, `Say hello to ${chat.name}.`)]));
      requestAnimationFrame(() => (talk.scrollTop = talk.scrollHeight));
    };
    fill(messages);
    const reload = async () => fill((await api("GET", `/api/chats/${id}`)).messages);
    watch(reload, talk);

    let files = [], records = [];
    const docs = el("div", { class: "docs" });
    const drawDocs = () => docs.replaceChildren(...[files, records].flatMap((list) => list.map((d) => el("div", { class: "acts" }, el("span", {}, d.name), el("button", { class: "btn", type: "button", "aria-label": `Remove ${d.name}`, onclick: () => { list.splice(list.indexOf(d), 1); drawDocs(); } }, "Remove")))));
    const pick = el("input", { type: "file", id: "pick", multiple: true, accept: TYPES, class: "sr", onchange: () => { files.push(...pick.files); pick.value = ""; drawDocs(); } });
    const search = finder({
      id: "records", label: "Find a public record", path: "/api/records", empty: "No public record matches that.",
      draw: ({ records: found }) => found.map((r) => el("li", {}, el("button", { type: "button", onclick: () => { if (!records.some((x) => x.id === r.id)) records.push(r); place.hidden = true; drawDocs(); } }, el("span", { class: "face", "aria-hidden": "true" }, "R"), el("span", {}, el("b", {}, r.name), el("span", { class: "mute" }, r.num))))),
    });
    const place = el("div", { hidden: true }, search.box);
    const compose = form({
      id: "message", button: "Send",
      fields: [{ name: "body", label: `Message to ${chat.name}`, long: true, max: 4000 }],
      extra: [docs, el("div", { class: "acts" }, pick, el("label", { class: "btn", for: "pick" }, "Add a document"), el("button", { class: "btn", type: "button", onclick: () => { place.hidden = !place.hidden; if (!place.hidden) search.look(), $("records").focus(); } }, "Add a government record")), place],
      send: async (v) => {
        const data = new FormData();
        data.set("body", v.body);
        for (const f of files) data.append("file", f, f.name);
        for (const r of records) data.append("record", r.id);
        await api("POST", `/api/chats/${id}/send`, data);
        $("message-body").value = "";
        (files = []), (records = []), drawDocs();
        await reload();
      },
    });
    const more = el("div", { hidden: true });
    const tell = () => {
      more.replaceChildren(form({ id: "report", button: "Send the report", fields: [{ name: "reason", label: "What's wrong?", long: true, max: 1000 }], extra: el("p", { class: "note" }, `Officials of the ${DEPT.mail} will be able to read this whole conversation until they close the report. ${chat.name} isn't told.`), send: async (v) => { await api("POST", `/api/chats/${id}/report`, v); more.replaceChildren(el("p", { class: "note", role: "status" }, "Thank you. The report was sent.")); }, cancel: () => (more.hidden = true) }));
      more.hidden = false;
      $("report-reason").focus();
    };
    const block = el("button", { class: "btn", type: "button", onclick: () => busy(block, async () => { await api("POST", `/api/chats/${id}/block`, { blocked: !chat.blocked }); await show(); }) }, chat.blocked ? "Unblock" : "Block");
    return el("section", { class: "panel stack", "aria-labelledby": "chat-h" },
      el("div", { class: "month-head", style: "margin:0" }, el("div", {}, el("a", { href: "#mail" }, "← All mail"), el("h2", { id: "chat-h" }, chat.name)), el("div", { class: "acts" }, block, el("button", { class: "btn", type: "button", onclick: tell }, "Report"))),
      more, talk, chat.blocked ? el("p", { class: "note" }, `You blocked ${chat.name}. Neither of you can write here until you unblock them.`) : compose);
  });
}

function reportView(id) {
  return mailPage({ report: id }, async () => {
    const { report: r, messages } = await api("GET", `/api/reports/${id}`);
    const done = el("button", { class: "btn primary", type: "button", onclick: () => busy(done, async () => { await api("POST", `/api/reports/${id}/close`, {}); location.hash = "mail"; }) }, "Close the report");
    return el("section", { class: "panel stack" }, el("a", { href: "#mail" }, "← All mail"), el("h2", {}, `Report about ${r.about}`), el("p", { class: "mute" }, `From ${r.by_name}, ${whenExact(r.created)}`), prose(r.reason),
      el("div", { class: "talk", tabindex: "0", "aria-label": "The conversation" }, messages.map(bubble)), el("p", { class: "note" }, "Closing the report ends your access to this conversation."), el("div", { class: "acts" }, done));
  });
}

/** Looks for new messages every 15 seconds while the conversation is on screen. */
function watch(reload, node) {
  const timer = setInterval(() => {
    if (node.isConnected) node.dataset.on = "1";
    else if (node.dataset.on) return clearInterval(timer);
    if (node.isConnected && !document.hidden) reload().catch(() => {});
  }, 15e3);
}

// ---------- cards ----------

/** Opens CAP Cards on this site. `what`: "design" for a visitor's new card, "new" or a member number for the admin. */
function openCards(what) {
  if (globalThis.preview) return say("The card designer opens here once the site is live. It's the one from CAP Cards.");
  if (what) sessionStorage.setItem("cap-cards-open", what);
  location.assign("/cards/");
}
const cardButtons = () => [
  me && !me.admin && el("button", { class: "btn primary", type: "button", onclick: () => openCards() }, "Open my card"),
  !me && el("button", { class: "btn primary", type: "button", onclick: () => openCards("design") }, "Make a card"),
  !me && el("button", { class: "btn", type: "button", onclick: () => openCards() }, "Open my card"),
  me?.admin && el("button", { class: "btn primary", type: "button", onclick: () => openCards("new") }, "Make a card"),
  me?.admin && el("a", { class: "btn", href: "#cards" }, "See all cards"),
];


const STATUS = { approved: "Approved", pending: "Waiting for approval", rejected: "Rejected" };
const JOBS = { news: "Post news and run the calendar", distribution: "Send newsletters", mail: "Handle reported conversations" };
const RECORD_JOBS = { draft: "Draft documents", file: "File PDFs", seal: "Seal records", notarize: "Notarize", amend: "Open amendments" };

function memberCard(c, redraw) {
  const date = (d) => (d && isDay(d) ? dayText(d, { month: "short", day: "numeric", year: "numeric" }) : "None");
  const row = (k, v) => [el("dt", {}, k), el("dd", {}, v)];
  const jobs = el("p", { class: "small mute" });
  const drawJobs = () => (jobs.textContent = c.admin ? "Administrator" : [c.desks.length && "Official of the Bureau", c.records.length && (c.records === "founder" ? "Founder in Government Records" : "Official of Government Records")].filter(Boolean).join(" · "));
  drawJobs();
  const status = el("p", { class: "small", role: "status" });
  /** Checkboxes for one site's permissions. `key` is both where they are on the card and the address that saves them. */
  const group = (title, names, key, field, note) => el("fieldset", { class: "perms" }, el("legend", {}, title), Object.entries(names).map(([p, text]) => {
    const id = `${key}-${p}-${c.id}`;
    const input = el("input", { type: "checkbox", id, checked: c[key].includes(p), onchange: async () => {
      const wanted = input.checked ? [...c[key], p] : c[key].filter((x) => x !== p);
      for (const i of details.querySelectorAll("input")) i.disabled = true;
      try {
        c[key] = (await api("POST", `/api/cards/${c.id}/${key}`, { [field]: wanted }))[key];
        status.textContent = "Saved.";
      } catch (err) {
        input.checked = !input.checked;
        status.textContent = err.message;
      }
      for (const i of details.querySelectorAll("input")) i.disabled = false;
      drawJobs();
    } });
    return el("label", { class: "check small", for: id }, input, text);
  }), note && el("p", { class: "small mute" }, note));
  const permissions = () => {
    if (c.admin) return el("p", { class: "small" }, "Founders are admins. They can do everything on every site.");
    if (!c.ready) return el("p", { class: "small mute" }, "Available once the card is approved and its owner has chosen a PIN.");
    if (c.rank === "founder") return [
      el("p", { class: "small" }, "This founder's PIN is new. Ask them if they chose it themself, then turn on their admin tools."),
      el("button", { class: "btn", type: "button", onclick: (e) => busy(e.currentTarget, () => change(() => api("POST", `/api/cards/${c.id}/admin`))) }, "Turn on admin tools")];
    return [
      group("Bureau of Information", JOBS, "desks", "desks"),
      c.records === "founder" ? el("p", { class: "small mute" }, "In Government Records they are a Founder and can do everything.") : group("Government Records", RECORD_JOBS, "records", "perms", "Any of these also lets them see the private documents."),
      status];
  };
  const change = async (work) => { await work(); await redraw(); };
  const review = (decision, label) => el("button", { class: "btn", type: "button", onclick: (e) => busy(e.currentTarget, async () => {
    const ask = (anyway) => api("POST", "/cards/api/admin/review", { code: c.code, decision, anyway });
    const b = e.target;
    try {
      await change(() => ask(b.dataset.sure === "1"));
    } catch (err) {
      if (!err.unconfirmed) throw err;
      (b.dataset.sure = "1"), (b.textContent = "Approve anyway?"), (jobs.textContent = err.message);
    }
  }) }, label);
  let sure = false;
  const actions = el("div", { class: "acts" },
    c.status !== "approved" && review("approve", "Approve"),
    c.status === "pending" && review("reject", "Reject"),
    el("button", { class: "btn", type: "button", onclick: () => openCards(c.code) }, "Edit"),
    el("button", { class: "btn danger", type: "button", onclick: (e) => {
      const b = e.currentTarget;
      if (!sure) return (sure = true), (b.textContent = "Delete for good?");
      busy(b, () => change(() => api("POST", "/cards/api/admin/delete", { code: c.code })));
    } }, "Delete"));
  const details = el("details", {}, el("summary", {}, "Permissions"), permissions());
  return el("li", { class: "panel" },
    el("div", { class: "idcard" },
      c.photo ? el("img", { src: globalThis.preview ? "" : `/api/cards/${c.id}/photo`, alt: "", loading: "lazy" }) : face(c.name),
      el("div", {}, el("h3", {}, c.name), el("p", {}, RANKS[c.rank] ?? c.rank), el("p", { class: "number" }, c.code))),
    el("dl", {}, row("Status", STATUS[c.status] ?? c.status), row("Born", date(c.dob)), row("Issued", date(c.registered)), row("Renewed", date(c.renewed))),
    c.contact && el("a", { href: `#contact-${c.id}` }, "Contact details"), actions, jobs, details);
}

async function cardsView() {
  if (!me?.admin) return [el("div", { class: "wrap page" }, pageHead("CAP cards", "Make a member card, or open yours.", ...cardButtons().filter(Boolean)),
    !me && el("section", { class: "panel dept" }, el("h2", {}, "Card database"), el("p", {}, "Every card in one place, for the admin sign-in only."), el("button", { class: "btn", type: "button", onclick: (e) => busy(e.currentTarget, signIn) }, "Sign in as admin")))];
  let { cards } = await api("GET", "/api/cards");
  const redraw = async () => { ({ cards } = await api("GET", "/api/cards")); draw(); };
  const list = el("ul", { class: "cards" });
  const count = el("p", { class: "mute", role: "status" });
  const draw = () => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = cards.filter((c) => (!rank.value || c.rank === rank.value) && (!state.value || c.status === state.value) && words.every((w) => `${c.name} ${c.code}`.toLowerCase().includes(w)));
    count.textContent = `${found.length} of ${cards.length} cards`;
    list.replaceChildren(...found.map((c) => memberCard(c, redraw)));
  };
  const q = el("input", { type: "search", id: "cards-q", oninput: draw });
  const pick = (id, all, options) => el("select", { id, onchange: draw }, el("option", { value: "" }, all), Object.entries(options).map(([value, text]) => el("option", { value }, text)));
  const rank = pick("cards-rank", "All ranks", RANKS), state = pick("cards-state", "Any status", STATUS);
  draw();
  const field = (label, input) => el("div", { class: "field" }, el("label", { for: input.id }, label), input);
  return [el("div", { class: "wrap page" }, pageHead("Card database", "Every CAP card. Only the admin sign-in can see this page.", cardButtons()[3], el("button", { class: "btn", type: "button", onclick: () => openCards() }, "Print cards")),
    el("div", { class: "filters" }, field("Search by name or number", q), field("Rank", rank), field("Status", state)), count, list)];
}

// ---------- contact details, for the Founders ----------

function contactCard(c, founders) {
  const row = (k, v) => v && [el("dt", {}, k), el("dd", {}, v)];
  const place = el("div", { hidden: true });
  // Someone under 18 can be passed on only to a Founder under 18.
  const to = founders.filter((f) => f.young || !c.young);
  const share = () => {
    place.hidden = false;
    if (!to.length) return place.replaceChildren(el("p", { class: "note" }, "There's no other Founder you can share this with yet."));
    place.replaceChildren(form({
      id: `share-${c.id}`, button: "Share",
      fields: [{ name: "to", label: "Share with", options: Object.fromEntries(to.map((f) => [f.id, f.name])) }, { name: "body", label: "Note (optional)", long: true, max: 4000 }],
      send: async (v) => {
        const { id } = await api("POST", "/api/chats", { to: v.to });
        const data = new FormData();
        data.set("body", v.body);
        data.append("contact", c.id);
        await api("POST", `/api/chats/${id}/send`, data);
        place.replaceChildren(el("p", { class: "note", role: "status" }, `Shared with ${to.find((f) => f.id === v.to).name}. `, el("a", { href: `#chat-${id}` }, "Open the conversation")));
      },
      cancel: () => (place.hidden = true),
    }));
    $(`share-${c.id}-to`).focus();
  };
  const write = el("button", { class: "btn", type: "button", onclick: () => busy(write, async () => { const { id } = await api("POST", "/api/chats", { to: c.id }); location.hash = `chat-${id}`; }) }, "Send a message");
  return el("li", { class: "panel" },
    el("div", { class: "person" }, face(c.name), el("div", {}, el("h2", {}, c.name), el("p", { class: "small mute" }, RANKS[c.rank] ?? c.rank))),
    el("dl", {},
      row("Email", c.email && [el("a", { href: `mailto:${encodeURIComponent(c.email).replace("%40", "@")}` }, c.email), !c.confirmed && el("span", { class: "small mute" }, " (not confirmed)")]),
      row("Phone", c.phone && el("a", { href: `tel:${c.phone.replace(/[^+\d]/g, "")}` }, c.phone)),
      row("Other", c.other && el("span", { class: "lines" }, c.other))),
    me.card && el("div", { class: "acts" }, write, el("button", { class: "btn", type: "button", onclick: share }, "Share with a Founder")),
    place);
}

async function contactsView(only) {
  const head = pageHead("Members' contact details", "How to contact the members who let the Founders see this. Share it only with other Founders.", ...(only ? [el("a", { class: "btn", href: "#contacts" }, "See everyone")] : []));
  if (!me) return [el("div", { class: "wrap page" }, head, gate("Founders can see contact details"))];
  if (!me.admin) return [el("div", { class: "wrap page" }, head, el("p", { class: "empty" }, "Only Founders can see this page."))];
  const { contacts, founders } = await api("GET", "/api/contacts");
  if (only) {
    const c = contacts.find((x) => x.id === only);
    return [el("div", { class: "wrap page" }, head, c ? el("ul", { class: "cards" }, contactCard(c, founders)) : el("p", { class: "empty" }, "You can't see this member's contact details. They may have stopped sharing them."))];
  }
  const list = el("ul", { class: "cards" });
  const count = el("p", { class: "mute", role: "status" });
  const draw = () => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = contacts.filter((c) => words.every((w) => `${c.name} ${RANKS[c.rank] ?? ""} ${c.email} ${c.phone}`.toLowerCase().includes(w)));
    count.textContent = `${found.length} of ${contacts.length} members`;
    list.replaceChildren(...found.map((c) => contactCard(c, founders)));
  };
  const q = el("input", { type: "search", id: "contacts-q", oninput: draw });
  draw();
  return [el("div", { class: "wrap page" }, head,
    !me.card && el("p", { class: "note" }, "To send a message or share details, sign in with your own card. The admin sign-in has no mail."),
    contacts.length ? [el("div", { class: "filters" }, el("div", { class: "field" }, el("label", { for: "contacts-q" }, "Search"), q)), count, list]
      : el("p", { class: "empty" }, "Nobody shares their contact details yet. Members turn it on in Home, on their Information tab."),
    el("p", { class: "note" }, "Members under 18 are listed only for Founders who are under 18 too."))];
}

// ---------- moving between views ----------

const VIEWS = { news: newsView, documents: documentsView, cards: cardsView, contacts: () => contactsView(), "enter-cards": enterCards, calendar: calendarView, mail: mailView, distribution: distributionView };
/** CAP Cards sends people here to sign in, and gets them back. */
async function enterCards() {
  return me ? location.replace("/cards/") : signIn();
}
const viewName = () => {
  const h = location.hash.slice(1);
  return VIEWS[h] || /^(chat|report|contact|to|text)-[\w-]+$/.test(h) ? h : "news";
};

async function show({ moved = false, trouble = "" } = {}) {
  const mine = ++turn;
  const name = viewName();
  const [, kind, id] = /^(chat|report|contact|to|text)-(.+)$/.exec(name) ?? [];
  const section = kind === "contact" ? "contacts" : kind ? "mail" : name;
  for (const a of document.querySelectorAll(".tabs a")) a.hash === `#${section}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  let nodes;
  try {
    await refreshMe();
    nodes = await (kind === "to" ? toView(id) : kind === "text" ? textView(id) : kind === "chat" ? chatView(id) : kind === "contact" ? contactsView(id) : kind ? reportView(id) : VIEWS[name]());
  } catch (err) {
    nodes = [el("div", { class: "wrap page" }, el("h1", {}, "That didn't work"), el("p", {}, err.message), el("div", { class: "acts" }, el("button", { class: "btn primary", type: "button", onclick: () => show() }, "Try again"), el("a", { class: "btn", href: "#news" }, "Go to News")))];
  }
  if (mine !== turn || !nodes) return;
  app.replaceChildren(...nodes.filter(Boolean));
  document.title = name === "news" ? "Bureau of Information" : `${app.querySelector("h1").textContent} · Bureau of Information`;
  if (moved) scrollTo(0, 0), app.focus({ preventScroll: true });
  say(trouble);
}

addEventListener("hashchange", () => {
  if (location.hash === "#app") return app.focus(); // the skip link
  show({ moved: true });
});
if (globalThis.preview) globalThis.preview.show = show;
if (location.hash === "#cap") signIn(); // opened from Home: sign in at once
else show({ trouble: await arrive() });
