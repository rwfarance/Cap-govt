// Only for dist/preview.html: a pretend server that keeps everything in this page, with sample content.
{
  const HOUR = 3600e3, DAY = 24 * HOUR, now = Date.now();
  const day = (n) => new Date(now - 7 * HOUR + n * DAY).toISOString().slice(0, 10);
  let next = 1;
  const id = () => `s${next++}`;
  const names = { visitor: null, member: "Sample Member", official: "Sample Official", admin: "Founder's office" };
  let role = "admin";
  const post = (desk, ago, title, body, pinned = false) => ({ id: id(), desk, title, body, pinned, by_name: names.official, created: now - ago * DAY, updated: null });
  let posts = [
    post("news", 0.1, "The Bureau of Information is open", "Official news from the Cap Government now has its own place. Anyone can read it here, and members can sign in with their CAP card for messages and newsletters.\n\nThe calendar lists the meetings, votes and deadlines that are coming up.", true),
    post("news", 2, "Add a photo to your CAP card", "Members can now add or change the photo on their own card.\n\nSign in at https://cards.capgov.workers.dev/ and choose the photo."),
    post("news", 4, "One sign-in for every site", "Your 13-digit CAP code and your PIN now open Home, CAP Cards and Government Records. Sign in once, and you are signed in on all of them."),
    post("distribution", 1, "Newsletter: what's new this month", "Three things changed for members this month.\n\nHome has an Information tab for your own contact details. Government Records has folders. And your card can have a photo."),
  ];
  const event = (n, kind, title, time, place, details, open) => ({ id: id(), day: day(n), kind, title, time, place, details, open });
  let events = [
    event(3, "vote", "Vote on the new charter page", "17:00", "Online", "Every approved member has one vote.", true),
    event(8, "meeting", "Monthly members' meeting", "18:30", "Online", "Send questions for the meeting by mail before it starts.", false),
    event(16, "deadline", "Last day to send in newsletter stories", "", "", "", true),
  ];
  const people = [["Avery Sample", "citizen"], ["Jordan Sample", "archivist"], ["Morgan Example", "registrar"], ["Riley Example", "resident"]].map(([name, rank]) => ({ id: id(), name, rank }));
  const records = [["Cap Law: Law Section 1", "CG-LW-001", "Law", "2026-12-18"], ["Document Custody, Creation, and Integrity Charter", "CG-DC-001", "Charter", "2026-12-17"], ["North Yasin Korea", "CG-NYK-001", "Act of Recognition", "2026-12-15"], ["Biltmore University School of Trade and Economics", "CG-BU-FA-003", "Act of Recognition", "2026-10-06"], ["Founder Representation and Signing Authorization", "CG-FA-001", "Authorization", "2026-08-15"]].map(([name, num, kind, date]) => ({ id: num.toLowerCase(), name, num, kind, date, private: num === "CG-FA-001", fixed: false }));
  const cards = people.map((p, i) => ({ ...p, code: `00000000000${i + 10}`, dob: `${1980 + i * 8}-03-1${i}`, registered: "2026-12-01", renewed: null, status: i === 3 ? "pending" : "approved", photo: false, ready: i !== 3, desks: i === 2 ? ["news"] : [], records: i === 2 ? ["draft"] : [], admin: p.rank === "founder", contact: i < 2 }));
  const contacts = people.slice(0, 2).map((p, i) => ({ ...p, young: false, email: `${p.name.split(" ")[0].toLowerCase()}@example.com`, confirmed: !i, phone: i ? "" : "+1 (555) 010-0200", other: i ? "Best by email, after school hours." : "", updated: now }));
  const msg = (mine, name, ago, text, extra = {}) => ({ id: id(), mine, name, created: now - ago * HOUR, text, files: [], records: [], ...extra });
  const chats = [
    { id: id(), to: people[1].id, name: people[1].name, unread: 1, blocked: false, messages: [msg(true, "", 5, "Hi Jordan, do you have the mail rules?"), msg(false, people[1].name, 3, "Yes, here is the record.", { records: [records[0]] })] },
  ];
  let reports = [{ id: id(), by_name: people[3].name, about: people[2].name, reason: "They keep asking for my PIN.", created: now - 6 * HOUR, messages: [msg(false, people[2].name, 8, "Can you send me your PIN?"), msg(false, people[3].name, 7, "No, please stop asking.")] }];

  const fail = (status, message, fields) => { throw Object.assign(new Error(message), { status, fields }); };
  const need = (v, rules) => {
    const fields = Object.fromEntries(Object.entries(rules).filter(([k]) => !String(v[k] ?? "").trim()));
    if (Object.keys(fields).length) fail(400, "Please fix the highlighted fields.", fields);
  };
  const put = (list, v, item) => (v ? list.map((x) => (x.id === v ? { ...x, ...item } : x)) : [...list, { id: id(), ...item }]);

  async function api(method, path, v) {
    const url = new URL(path, "https://preview.invalid");
    const q = url.searchParams;
    const [, , what, key, act] = url.pathname.split("/");
    const chat = what === "chats" && chats.find((c) => c.id === key);
    switch (`${method} ${what}${key ? "/:id" : ""}${act ? `/${act}` : ""}`) {
      case "GET me":
        return { me: role === "visitor" ? null : { name: names[role], approved: true, admin: role === "admin", card: role !== "admin", desks: role !== "member" ? ["news", "distribution", "mail"] : [], newMail: role === "admin" ? 0 : chats.reduce((n, c) => n + c.unread, 0), newIssues: 0, reports: role !== "member" ? reports.length : 0 } };
      case "POST logout":
        return setRole("visitor", false);
      case "GET posts":
        return { posts: posts.filter((p) => p.desk === q.get("desk")).sort((a, b) => b.pinned - a.pinned || b.created - a.created), more: false };
      case "POST posts":
      case "POST posts/:id":
        need(v, { title: "Give it a title.", body: "Write something first." });
        return (posts = put(posts, key, key ? { ...v, updated: Date.now() } : { ...v, by_name: names[role], created: Date.now(), updated: null }));
      case "POST posts/:id/delete":
        return (posts = posts.filter((p) => p.id !== key));
      case "GET events":
        return { events: events.filter((e) => e.day >= q.get("from") && e.day <= (q.get("to") ?? "9999") && (e.open || role !== "visitor")).sort((a, b) => (a.day + a.time < b.day + b.time ? -1 : 1)) };
      case "POST events":
      case "POST events/:id":
        need(v, { title: "Give it a title.", day: "Choose a date." });
        return (events = put(events, key, v));
      case "POST events/:id/delete":
        return (events = events.filter((e) => e.id !== key));
      case "GET people":
        return { people: people.filter((p) => p.name.toLowerCase().includes(q.get("q").toLowerCase())) };
      case "GET records":
        return { records: records.filter((r) => (role === "admin" || !r.private) && r.name.toLowerCase().includes(q.get("q").toLowerCase())) };
      case "POST records/:id": {
        const record = records.find((r) => r.id === decodeURIComponent(key));
        record.private = v.private;
        return { record: { ...record } };
      }
      case "GET chats":
        return { chats: chats.filter((c) => c.messages.length).map((c) => ({ ...c, updated: c.messages.at(-1).created })).sort((a, b) => b.updated - a.updated) };
      case "POST chats": {
        let c = chats.find((x) => x.to === v.to);
        if (!c) chats.push((c = { id: id(), to: v.to, name: people.find((p) => p.id === v.to).name, unread: 0, blocked: false, messages: [] }));
        return { id: c.id };
      }
      case "GET links":
        return { links: { mail: "https://mail.capgov.workers.dev/to/SampleLinkOnly00", text: "https://mail.capgov.workers.dev/text/SampleLinkOnly00" } };
      case "GET chats/:id":
        chat || fail(404, "That conversation isn't here.");
        chat.unread = 0;
        return { chat, messages: [...chat.messages] };
      case "POST chats/:id/send": {
        const files = v.getAll("file").map((f) => ({ id: "", name: f.name, size: f.size }));
        const shared = v.getAll("record").map((r) => records.find((x) => x.id === r));
        if (!files.length && !shared.length) need({ body: v.get("body") }, { body: "Write something or add a document." });
        return chat.messages.push({ ...msg(true, "", 0, v.get("body").trim(), { files, records: shared }), created: Date.now() });
      }
      case "POST chats/:id/block":
        return (chat.blocked = v.blocked);
      case "POST chats/:id/report":
        need(v, { reason: "Say what's wrong." });
        return {};
      case "POST api/:id/review": // /cards/api/admin/review
        Object.assign(cards.find((c) => c.code === v.code), { status: v.decision === "approve" ? "approved" : "rejected", ready: v.decision === "approve" });
        return {};
      case "POST api/:id/delete":
        return cards.splice(cards.findIndex((c) => c.code === v.code), 1);
      case "GET contacts":
        return { contacts, founders: [] };
      case "GET cards":
        return { cards: [...cards] };
      case "POST cards/:id/desks":
        return { desks: (cards.find((c) => c.id === key).desks = v.desks) };
      case "POST cards/:id/records":
        return { records: (cards.find((c) => c.id === key).records = v.perms) };
      case "GET reports":
        return { reports };
      case "GET reports/:id": {
        const report = reports.find((r) => r.id === key) ?? fail(404, "That report isn't here.");
        return { report, messages: report.messages };
      }
      case "POST reports/:id/close":
        return (reports = reports.filter((r) => r.id !== key));
      default:
        return fail(404, "Not found.");
    }
  }

  const bar = document.createElement("div");
  bar.className = "wrap preview-bar";
  bar.innerHTML = `<span>Preview with sample content. Nothing here is sent or kept.</span><label for="as">See it as</label><select id="as"><option value="admin">the admin</option><option value="official">an official</option><option value="member">a member</option><option value="visitor">a visitor</option></select>`;
  document.body.prepend(bar);
  const css = document.createElement("style");
  css.textContent = `.preview-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding-block:8px;font-size:14px}.preview-bar span{flex:1 1 260px;color:var(--mute)}.preview-bar select{width:auto;min-height:44px;padding-block:6px}`;
  document.head.append(css);
  const pick = bar.querySelector("select");
  const setRole = (r, redraw = true) => ((role = r), (pick.value = r), redraw ? globalThis.preview.show() : {});
  pick.addEventListener("change", () => setRole(pick.value));
  // Links to files and to the calendar file need the real server.
  addEventListener("click", (e) => {
    const a = e.target.closest?.('a[href^="/api/"]');
    if (!a) return;
    e.preventDefault();
    a.textContent = "Works once the site is live";
  });
  globalThis.preview = { api, signIn: () => setRole("member") };
}
