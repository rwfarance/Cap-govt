// Creating files, registration records and printing only the selected records, in a real browser.
//   npm run test:browser
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CARDS, RECORDS, RECOVERY, start } from "./setup.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { mf, makeCard, cards } = await start();
const browser = await chromium.launch();
const errors = [];
async function open(viewport = { width: 1200, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(() => { window.printed = 0; window.print = () => { window.printed++; }; });
  await ctx.route("**/*", async (route) => {
    const q = route.request();
    if (!/\.capgov\.workers\.dev$/.test(new URL(q.url()).hostname)) return route.abort();
    const headers = await q.allHeaders();
    for (const k of Object.keys(headers)) if (k.startsWith(":")) delete headers[k];
    const res = await mf.dispatchFetch(q.url(), { method: q.method(), headers, body: q.postDataBuffer() ?? undefined, redirect: "manual" });
    const h = Object.fromEntries(res.headers);
    if (res.headers.getSetCookie().length) h["set-cookie"] = res.headers.getSetCookie().join("\n");
    await route.fulfill({ status: res.status, headers: h, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => /Content Security Policy/.test(m.text()) && !/fonts\./.test(m.text()) && errors.push(m.text()));
  return page;
}
const shot = (p, n) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
const ok = (name) => console.log(`PASS  ${name}`);
// Each page's size in points and its text, read with the site's own pdf.js.
const pagesOf = (p, pdf) => p.evaluate(async (b64) => {
  if (!window.pdfjsLib) await new Promise((done) => { const s = document.createElement("script"); s.src = "/lib/pdfjs-3.11.174/pdf.min.js"; s.onload = done; document.head.append(s); });
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/lib/pdfjs-3.11.174/pdf.worker.min.js";
  const d = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise, out = [];
  for (let i = 1; i <= d.numPages; i++) { const g = await d.getPage(i); out.push({ size: g.view.slice(2).map(Math.round), text: (await g.getTextContent()).items.map((x) => x.str).join(" ") }); }
  return out;
}, pdf.toString("base64"));
let failed = false;
try {
  for (const [i, full_name] of ["Olive Official", "Mel Member"].entries()) {
    const r = await makeCard({ code: `300000000000${i}`, full_name, rank: "bureau-director", dob: "2001-02-03", registered: "2026-12-01", renewed: null, email: `m${Math.random()}@example.com`, pin: "shared-pin-1" });
    assert.equal(r.status, 201);
  }
  await cards.prepare("UPDATE cards SET status = 'approved'").run();

  const p = await open();
  await p.goto(RECORDS);
  await p.getByRole("button", { name: "Official sign-in" }).click();
  await p.getByLabel("Your code").fill(RECOVERY);
  await p.getByLabel("Your code").press("Enter");
  await p.locator("#cgwho").waitFor();

  await p.getByRole("button", { name: "Make 2 registration records" }).click();
  await p.getByText("Made 2 registration records.").waitFor();
  await p.locator(".cardw").nth(1).waitFor();
  assert.equal(await p.locator(".cardw").count(), 2);
  await shot(p, "files-registry");
  await p.getByRole("link", { name: /Mel Member/ }).click();
  await p.getByText("Visible to").waitFor();
  await p.locator(".a4pg img").first().waitFor();
  await shot(p, "files-registration");
  assert.doesNotMatch(await p.locator("#pages").textContent(), /Signature|Notary|2001|300000/);
  ok("a Founder makes the registration records: unsigned, with no birth date or member number");

  await p.getByRole("button", { name: "Create a file" }).click();
  await shot(p, "files-create");
  await p.getByRole("button", { name: /^Plain file/ }).click();
  await p.getByLabel("Title lines").fill("MEETING NOTES");
  await p.locator("#e-body").fill("First line of the notes.");
  await p.getByText("All changes saved.").waitFor();
  assert.equal(await p.locator("#e-num").inputValue(), "CG-FILE-001");
  await shot(p, "files-editor");
  ok("a plain file is created and edited");

  // A filed PDF in US Letter, two pages.
  await p.goto(`${RECORDS}/#registry`);
  const src = await browser.newPage();
  await src.setContent('<h1>Filed one</h1><h1 style="break-before:page">Filed two</h1>');
  const letter = await src.pdf({ format: "Letter" });
  await p.evaluate(async (b64) => {
    const c = window.claude, up = await (await c.use("assets")).upload(new Blob([Uint8Array.from(atob(b64), (x) => x.charCodeAt(0))], { type: "application/pdf" }));
    await (await c.use("db")).doc("docs/filed1").set({ format: "file", status: "draft", kind: "Act", name: "Filed act", title: "FILED ACT", num: "CG-X-1", date: "2026-12-02", file: { asset: up.id, name: "a.pdf", size: up.sizeBytes, sha: up.sha, thumb: null, pages: 2, a4: false } });
  }, letter.toString("base64"));
  await p.locator('[data-pick="filed1"]').waitFor();
  assert.equal(await p.locator(".cardw").count(), 4);
  assert.ok(await p.getByRole("button", { name: "Print selected" }).isDisabled());

  await p.locator('[data-pick="filed1"]').check();
  await p.getByLabel(/Select .*Mel Member/).check();
  await p.getByLabel(/Select CG-FILE-001/).check();
  await p.getByText("3 selected").waitFor();
  await p.getByLabel("Search records").fill("meeting");
  await p.getByText("3 selected (2 hidden by the filters)").waitFor();
  await p.getByLabel("Search records").fill("");
  await shot(p, "files-selected");
  await p.getByRole("button", { name: "Print selected" }).click();
  await p.waitForFunction(() => window.printed === 1);
  const out = await p.pdf({ preferCSSPageSize: true, printBackground: true });
  if (process.env.SHOTS) (await import("node:fs")).writeFileSync(`${process.env.SHOTS}/printed.pdf`, out);
  const pages = await pagesOf(p, out), all = pages.map((x) => x.text).join("\n");
  assert.equal(pages.length, 4, JSON.stringify(pages));
  for (const g of pages) assert.ok(Math.abs(g.size[0] - 595) < 2 && Math.abs(g.size[1] - 842) < 2, `A4: ${g.size}`);
  assert.match(all, /Mel Member/);
  assert.match(all, /First line of the notes/);
  assert.doesNotMatch(all, /Olive|Print selected|Official records/);
  const scans = await p.evaluate(() => [...document.querySelectorAll(".pimg")].length);
  assert.equal(scans, 2);
  ok("only the three ticked records print, each from a new A4 page");

  // Leaving the list ends the printing set, and one record prints on its own as before.
  await p.getByRole("link", { name: /Olive Official/ }).click();
  await p.locator(".a4pg img").first().waitFor();
  assert.equal(await p.locator("#printout").count(), 0);
  const single = await pagesOf(p, await p.pdf({ preferCSSPageSize: true }));
  assert.equal(single.length, 1);
  assert.match(single[0].text, /Olive Official/);
  ok("printing one record from its own page still works");

  // Folders: tick files, name a folder, done.
  await p.goto(`${RECORDS}/#registry`);
  await p.locator(".cardw").first().waitFor();
  await p.locator('[data-sel="none"]').click();
  await p.locator('[data-pick="filed1"]').check();
  await p.getByLabel(/Select .*Mel Member/).check();
  await p.getByRole("button", { name: "New folder" }).click();
  await p.getByLabel("Name", { exact: true }).fill("Meetings & notes");
  await shot(p, "folder-new");
  await p.getByLabel("Name", { exact: true }).press("Enter");
  await p.getByRole("heading", { name: "Meetings & notes" }).waitFor();
  await p.locator(".cardw").nth(1).waitFor();
  assert.equal(await p.locator(".cardw").count(), 2);
  await shot(p, "folder-open");
  await p.getByRole("button", { name: "Create a file" }).click();
  assert.equal(await p.getByLabel("Folder", { exact: true }).locator("option:checked").textContent(), "Meetings & notes");
  await p.getByRole("button", { name: /^Plain file/ }).click();
  await p.getByLabel("Title lines").fill("INSIDE THE FOLDER");
  await p.getByText("All changes saved.").waitFor();
  await p.getByRole("link", { name: "Done" }).click();
  await p.getByRole("link", { name: "Meetings & notes" }).click();
  await p.locator(".cardw").nth(2).waitFor();
  await p.getByRole("link", { name: "← All records" }).click();
  await p.locator("#folders li").waitFor();
  assert.match(await p.locator("#folders li").textContent(), /Meetings & notes\s*3 files/);
  assert.equal(await p.locator(".cardw").count(), 2);
  await shot(p, "folder-registry");
  await p.getByLabel("Search records").fill("inside the");
  await p.getByText("In Meetings & notes").waitFor();
  await p.getByLabel("Search records").fill("");
  await p.getByLabel(/Select CG-FILE-001/).check();
  await p.getByRole("button", { name: "Move to folder" }).click();
  await shot(p, "folder-move");
  await p.locator("dialog").getByRole("button", { name: "Meetings & notes" }).click();
  await p.getByText("4 files").waitFor();
  await p.getByRole("link", { name: /Meetings & notes/ }).click();
  await p.getByRole("button", { name: "Rename folder" }).click();
  await p.getByLabel("Name", { exact: true }).fill("Notes");
  await p.getByRole("button", { name: "Rename", exact: true }).click();
  await p.getByRole("heading", { name: "Notes", exact: true }).waitFor();
  ok("a folder is made from ticked files, takes new and moved files, and can be renamed");

  const w = await open({ width: 390, height: 844 });
  await w.goto(RECORDS);
  await w.locator("#folders li").waitFor();
  assert.match(await w.locator("#folders li").textContent(), /Notes\s*3 files/);
  assert.ok(await w.locator('[data-sel="move"]').isHidden());
  await shot(w, "folder-visitor");
  await w.getByRole("link", { name: /Notes/ }).click();
  await w.locator(".cardw").nth(2).waitFor();
  assert.ok(await w.locator("#fobar").isHidden());
  assert.equal(await w.getByText("Mel Member").count(), 0);
  assert.ok(await w.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  ok("a visitor opens the folder and is not told of the private file in it");

  // The Founder makes the first file in the folder private, then public again; the visitor's list follows.
  await p.locator(".cardw a.card").first().click();
  await p.getByRole("button", { name: "Make private" }).click();
  await shot(p, "visibility");
  await p.locator("dialog").getByRole("button", { name: "Make private" }).click();
  await p.getByText("Private: only officials", { exact: true }).waitFor();
  await w.reload();
  await w.locator(".cardw").first().waitFor();
  assert.equal(await w.locator(".cardw").count(), 2);
  await p.getByRole("button", { name: "Make public" }).click();
  await p.locator("dialog").getByRole("button", { name: "Make public" }).click();
  await p.getByText("Public: anyone", { exact: true }).waitFor();
  await w.reload();
  await w.locator(".cardw").nth(2).waitFor();
  await p.goBack();
  await p.locator("#fobar").waitFor();
  ok("a Founder makes a file private and public again");

  await p.setViewportSize({ width: 390, height: 844 });
  await shot(p, "folder-phone");
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await p.setViewportSize({ width: 1200, height: 900 });
  await p.getByRole("button", { name: "Delete folder" }).click();
  await p.locator("dialog").getByRole("button", { name: "Delete folder" }).click();
  await p.locator(".cardw").nth(4).waitFor();
  assert.equal(await p.locator(".cardw").count(), 5);
  await p.getByRole("link", { name: /INSIDE THE FOLDER/i }).click();
  await p.getByRole("button", { name: "Delete draft" }).click();
  await p.locator("dialog button.pri, dialog button.danger, dialog button[value=ok]").first().click();
  await p.locator(".cardw").nth(3).waitFor();
  ok("deleting the folder keeps its files");

  const v = await open({ width: 390, height: 844 });
  await v.goto(RECORDS);
  await v.locator(".cardw").first().waitFor();
  assert.equal(await v.locator(".cardw").count(), 2);
  assert.equal(await v.getByText("Mel Member").count(), 0);
  assert.ok(await v.locator("#regbar").isHidden());
  assert.ok(await v.locator("#macts").isHidden());
  await v.getByRole("button", { name: "Select all shown" }).click();
  await v.getByText("2 selected").waitFor();
  await shot(v, "files-visitor");
  assert.ok(await v.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await v.goto(`${RECORDS}/#registry`);
  ok("a visitor sees no registration records, can't create files, and can still print the public ones");
  assert.deepEqual(errors, []);
  ok("no page errors, and nothing blocked by the page's security policy");
} catch (e) {
  failed = true;
  console.log("FAIL ", e.message, errors);
} finally {
  await browser.close();
  await mf.dispose();
}
process.exit(failed ? 1 : 0);
