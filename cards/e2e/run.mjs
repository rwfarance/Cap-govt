// End-to-end test of the card site in Chromium (Playwright), against `npm run dev` or the live site.
//
//   BASE_URL=http://127.0.0.1:8787 ADMIN_CODE=... PIN=... node e2e/run.mjs
//
// On the live site add SKIP_PIN_CHANGE=1, so a failed run can never leave the PIN changed.
//
// Needs the Home stand-in that `npm run dev` starts: every emailed code is 123456.
// Covers: designing and saving a card, the duplicate-number error, opening a card by number,
// both Letter PDFs, the master login (wrong PIN, right PIN), editing, "download all", deleting,
// and changing the PIN (and back). Downloads and screenshots go to e2e/out/; then run
// `python3 e2e/check_pdf.py e2e/out` to measure each PDF and decode its barcode.

import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Playwright is preinstalled globally in the dev container; require() finds it there (and in node_modules).
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const ADMIN_CODE = process.env.ADMIN_CODE;
const PIN = process.env.PIN;
if (!ADMIN_CODE || !PIN) throw new Error("Set ADMIN_CODE and PIN");
const MPIN = "member-test-pin"; // the PIN of every card this test makes
const OUT = join(dirname(fileURLToPath(import.meta.url)), "out");
mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

/** A 600 x 800 test portrait: a PNG with a face-like pattern, made without any image library. */
function testPhoto() {
  const w = 600, h = 800;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const head = (x - 300) ** 2 / 150 ** 2 + (y - 320) ** 2 / 190 ** 2 < 1;
      const body = y > 520 && Math.abs(x - 300) < 80 + (y - 520) * 0.9;
      const [r, g, b] = head ? [226, 186, 160] : body ? [40, 60, 110] : [120 + y / 10, 150, 170];
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  const file = join(OUT, "test-photo.png");
  writeFileSync(file, png);
  return file;
}

function randomCode() {
  let s = "";
  while (s.length < 13) s += Math.floor(Math.random() * 10);
  return s;
}

async function download(page, buttonName, file) {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: buttonName }).first().click()]);
  await dl.saveAs(join(OUT, file));
  return dl.suggestedFilename();
}

const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;
const browser = await chromium.launch(proxy ? { proxy } : {});
const errors = [];
const watch = (page) => {
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  // Expected 4xx answers (wrong PIN, taken number…) show up as "Failed to load resource"; those aren't page errors.
  page.on("console", (m) => m.type() === "error" && !/fonts\.g|Failed to load resource/.test(m.text()) && errors.push(`console: ${m.text()}`));
};

try {
  const photo = testPhoto();
  const code = randomCode();
  const name = "Ada Test Member";

  // ---- A. Design and save a card (public) ----
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, deviceScaleFactor: 1 });
  const a = await ctxA.newPage();
  watch(a);
  await a.goto(BASE);
  check("home loads", (await a.getByRole("heading", { level: 1 }).textContent()) === "CAP member cards");
  check(
    "visitor sees no Sign out and no PIN field",
    !(await a.getByRole("button", { name: "Sign out" }).isVisible()) && !(await a.getByLabel("PIN or password", { exact: true }).isVisible()),
  );
  // Back and Forward keep an unsaved design.
  await a.getByRole("button", { name: "Design a card" }).click();
  await a.getByLabel("Full name").fill("Draft Keeper");
  await a.goBack();
  await a.getByRole("heading", { name: "CAP member cards" }).waitFor();
  await a.goForward();
  await a.getByRole("heading", { name: "Design a card" }).waitFor();
  check("Back/Forward keeps the draft", (await a.getByLabel("Full name").inputValue()) === "Draft Keeper");
  await a.getByRole("button", { name: "Cancel" }).click();
  await a.getByRole("heading", { name: "CAP member cards" }).waitFor();
  await a.getByRole("button", { name: "Design a card" }).click();
  check("Cancel drops the draft", (await a.getByLabel("Full name").inputValue()) === "");
  await a.getByLabel("Photo").setInputFiles(photo);
  await a.getByLabel("Full name").fill(name);
  await a.getByLabel("Rank", { exact: true }).selectOption("governor");
  await a.getByLabel("Date of birth").fill("2012-05-17");
  await a.getByLabel("Registration date").fill("2026-11-11");
  await a.getByLabel("Renewed on (optional)").fill("2027-05-11");
  check("expiry follows renewal", (await a.locator("#expires-note").textContent()).includes("Nov 11, 2027"));
  await a.getByLabel("Member number (13 digits)").fill(code);
  await a.getByLabel("Choose a PIN").fill(MPIN);
  await a.getByLabel("Email", { exact: true }).fill("member@example.com");
  await a.getByLabel("Enter it again").fill(MPIN);
  await a.getByLabel("Zoom").fill("1.3");
  await a.getByLabel("Show the EURion pattern").check();
  await a.waitForTimeout(400);
  await a.screenshot({ path: join(OUT, "designer.png"), fullPage: true });
  check("the public designer's preview is stamped NOT APPROVED YET", ((await a.locator("canvas.card-canvas").first().getAttribute("aria-label")) ?? "").includes("not approved yet"));
  await a.getByRole("button", { name: "Save card" }).click();
  await a.getByRole("heading", { name: "Check your email" }).waitFor();
  await a.getByLabel("6-digit code").fill("123456");
  await a.getByRole("button", { name: "Sign in", exact: true }).click();
  await a.getByRole("heading", { name: `${name}'s card` }).waitFor();
  check("saved card opens", true);
  check("a new public card waits for approval", ((await a.locator("#saved-note").textContent()) ?? "").includes("Waiting for approval"));
  check("its preview is stamped NOT APPROVED YET", ((await a.locator("canvas.card-canvas").first().getAttribute("aria-label")) ?? "").includes("not approved yet"));
  await a.waitForTimeout(400);
  await a.screenshot({ path: join(OUT, "my-card.png"), fullPage: true });
  check("card creator gets no download buttons", (await a.getByRole("button", { name: /Letter PDF|Download/ }).count()) === 0);

  // ---- B. Same number again is refused ----
  await a.getByRole("button", { name: "Sign out" }).click();
  await a.getByRole("button", { name: "Design a card" }).click();
  await a.getByLabel("Full name").fill("Copy Cat");
  await a.getByLabel("Date of birth").fill("2011-01-01");
  await a.getByLabel("Member number (13 digits)").fill(code);
  await a.getByLabel("Choose a PIN").fill(MPIN);
  await a.getByLabel("Email", { exact: true }).fill("member@example.com");
  await a.getByLabel("Enter it again").fill(MPIN);
  await a.getByRole("button", { name: "Save card" }).click();
  await a.locator("#code-error").waitFor({ state: "visible" });
  check("duplicate number refused", (await a.locator("#code-error").textContent()).includes("already taken"));
  await a.getByLabel("Member number (13 digits)").fill(ADMIN_CODE);
  await a.getByLabel("Choose a PIN").fill(MPIN);
  await a.getByLabel("Email", { exact: true }).fill("member@example.com");
  await a.getByLabel("Enter it again").fill(MPIN);
  await a.getByRole("button", { name: "Save card" }).click(); // clears the earlier error at once
  await a.locator("#code-error").waitFor({ state: "visible" });
  check("master number can't be claimed", (await a.locator("#code-error").textContent()).includes("already taken"));

  // ---- C. Open a card by its number in a fresh session ----
  const ctxC = await browser.newContext({ ...devices["iPhone 13"], acceptDownloads: true });
  const c = await ctxC.newPage();
  watch(c);
  await c.goto(BASE);
  await c.screenshot({ path: join(OUT, "phone-home.png"), fullPage: true });
  await c.getByLabel("Your 13-digit member number").fill("1111111111111");
  await c.getByRole("button", { name: "Open" }).click();
  await c.getByText("No card has that number").waitFor();
  check("unknown number refused", true);
  await c.getByLabel("Your 13-digit member number").fill(code.replace(/(\d{4})(\d{4})/, "$1 $2 "));
  await c.getByRole("button", { name: "Open" }).click();
  await c.getByLabel("PIN or password", { exact: true }).fill("not-their-pin");
  await c.getByRole("button", { name: "Open" }).click();
  await c.getByText("That PIN or password isn't right").waitFor();
  check("member's number alone doesn't open the card", true);
  await c.getByLabel("PIN or password", { exact: true }).fill(MPIN);
  await c.getByRole("button", { name: "Open" }).click();
  await c.getByRole("heading", { name: `${name}'s card` }).waitFor();
  check("member opens own card (spaces allowed)", true);
  check("opening a waiting card says so", ((await c.locator("#saved-note").textContent()) ?? "").includes("Waiting for approval"));
  await c.waitForTimeout(500);
  await c.screenshot({ path: join(OUT, "phone-card.png"), fullPage: true });
  check("member gets no download buttons", (await c.getByRole("button", { name: /Letter PDF|Download/ }).count()) === 0);
  const expected = {};

  // ---- D. Master: wrong PIN, right PIN, list, edit, download all, delete ----
  const ctxD = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const d = await ctxD.newPage();
  watch(d);
  d.on("dialog", (dlg) => dlg.accept());
  await d.goto(BASE);
  await d.getByLabel("Your 13-digit member number").fill(ADMIN_CODE);
  await d.getByRole("button", { name: "Open" }).click();
  await d.getByLabel("PIN or password", { exact: true }).waitFor();
  check("master number asks for PIN", true);
  await d.getByLabel("PIN or password", { exact: true }).fill("wrong-pin-000000");
  await d.getByRole("button", { name: "Open" }).click();
  await d.getByText("That PIN isn't right").waitFor();
  check("wrong PIN refused", true);
  await d.getByLabel("PIN or password", { exact: true }).fill(PIN);
  await d.getByRole("button", { name: "Open" }).click();
  await d.getByRole("heading", { name: "All cards" }).waitFor();
  const cardsList = d.getByRole("list", { name: "All cards" });
  await cardsList.getByRole("listitem").filter({ hasText: code }).waitFor();
  check("master sees all cards", (await cardsList.getByRole("listitem").count()) >= 1, `${await cardsList.getByRole("listitem").count()} cards`);
  check("rank overview shows 12 ranks", (await d.getByRole("list", { name: "Ranks" }).getByRole("listitem").count()) === 12);
  await d.getByLabel("Search").fill("ada-test mem");
  await cardsList.getByRole("listitem").filter({ hasText: code }).waitFor();
  check("search ignores spaces and hyphens", (await cardsList.getByRole("listitem").count()) >= 1);
  await d.getByLabel("Search").fill("");
  await d.waitForTimeout(600);
  await d.waitForTimeout(600);
  await d.screenshot({ path: join(OUT, "master.png"), fullPage: true });

  // The new card waits for approval: the "waiting" button shows every waiting card (clearing other
  // filters), and the card has no PDF buttons yet.
  await d.getByLabel("Rank", { exact: true }).selectOption("founder");
  await d.getByRole("button", { name: /waiting for approval/ }).click();
  await d.getByText(/^\d+ cards? match$/).waitFor(); // the filtered list has arrived
  check("the waiting button clears the other filters", (await d.getByLabel("Rank", { exact: true }).inputValue()) === "" && (await d.getByLabel("Status").inputValue()) === "pending");
  await cardsList.getByRole("listitem").filter({ hasText: code }).waitFor();
  check("the master's Waiting filter shows the new card", (await cardsList.getByText("Waiting for approval").count()) === (await cardsList.getByRole("listitem").count()));
  check("a waiting card has no PDF buttons", (await cardsList.getByRole("listitem").filter({ hasText: code }).getByRole("button", { name: /Letter PDF/ }).count()) === 0);
  await cardsList.getByRole("listitem").filter({ hasText: code }).getByRole("button", { name: "Approve" }).click();
  await d.getByText(`Approved ${name}'s card.`).waitFor();
  await d.getByLabel("Status").selectOption("");
  await cardsList.getByRole("listitem").filter({ hasText: code }).getByRole("button", { name: "Letter PDF, with EURion" }).waitFor();
  check("approving a card gives it PDF buttons", true);
  await c.reload();
  await c.getByRole("heading", { name: `${name}'s card` }).waitFor();
  await c.waitForTimeout(500);
  check("the member sees the card approved after reloading", (await c.locator("#saved-note").count()) === 0);

  // Only the master downloads: one card, both versions.
  {
    const it = cardsList.getByRole("listitem").filter({ hasText: code });
    const names = [];
    for (const [label, file] of [["Letter PDF, with EURion", "member-eurion.pdf"], ["Letter PDF, no EURion", "member-plain.pdf"]]) {
      const [dl] = await Promise.all([d.waitForEvent("download"), it.getByRole("button", { name: label }).click()]);
      await dl.saveAs(join(OUT, file));
      names.push(dl.suggestedFilename());
      expected[file] = code;
    }
    check("master downloads one card", names[0] === `CAP-card-${code}-eurion.pdf` && names[1] === `CAP-card-${code}.pdf`, names.join(", "));
  }

  // Clicking a card's picture opens it large, with the photo; Escape and a click outside close it.
  {
    const open = d.getByRole("button", { name: `Open ${name}'s card` });
    await open.click();
    const dialog = d.getByRole("dialog", { name: `${name}'s card` });
    await dialog.waitFor();
    await d.waitForTimeout(600); // the photo
    const w = await dialog.locator("canvas").evaluate((el) => el.clientWidth);
    check("clicking a card's picture opens it large", w >= 600, `${w} px`);
    await d.screenshot({ path: join(OUT, "open-card.png") });
    await d.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    check("closing the open card returns to its picture", await open.evaluate((el) => el === document.activeElement));
    await open.click();
    await d.mouse.click(5, 5);
    await dialog.waitFor({ state: "detached" });
    check("a click outside closes the open card", true);
  }

  // Edit: change rank and renewal.
  const item = cardsList.getByRole("listitem").filter({ hasText: code });
  await item.getByRole("button", { name: "Edit" }).click();
  await d.getByRole("heading", { name: `Edit ${name}'s card` }).waitFor();
  await d.getByLabel("Rank", { exact: true }).selectOption("treasurer");
  await d.getByLabel("Renewed on (optional)").fill("");
  await d.getByRole("button", { name: "Save changes" }).click();
  await d.getByText(`Saved ${name}'s card.`).waitFor();
  check("master edits a card", (await cardsList.getByRole("listitem").filter({ hasText: code }).textContent()).includes("Treasurer"));
  check("expiry back to registration + 6 months", (await cardsList.getByRole("listitem").filter({ hasText: code }).textContent()).includes("May 11, 2027"));

  // Master creates the Founder card with the master number.
  const founderExists = (await cardsList.getByRole("listitem").filter({ hasText: ADMIN_CODE }).count()) > 0;
  if (!founderExists) {
    await d.getByRole("button", { name: "New card" }).click();
    await d.getByRole("heading", { name: "New card" }).waitFor();
    await d.getByLabel("Photo").setInputFiles(photo);
    await d.getByLabel("Full name").fill("Founder Test");
    await d.getByLabel("Rank", { exact: true }).selectOption("founder");
    await d.getByLabel("Date of birth").fill("2012-03-08");
    await d.getByLabel("Registration date").fill("2026-11-11");
    await d.getByLabel("Renewed on (optional)").fill("2027-11-11");
    await d.getByLabel("Member number (13 digits)").fill(ADMIN_CODE);
    await d.getByRole("button", { name: "Save card" }).click();
    await d.getByText("Saved Founder Test's card.").waitFor();
  }
  check("master can use the master number for a card", (await cardsList.getByRole("listitem").filter({ hasText: ADMIN_CODE }).count()) === 1);
  await d.getByLabel("Search").fill(ADMIN_CODE.slice(0, 6));
  {
    const founderItem = cardsList.getByRole("listitem").filter({ hasText: ADMIN_CODE });
    const [dl] = await Promise.all([d.waitForEvent("download"), founderItem.getByRole("button", { name: "Letter PDF, with EURion" }).click()]);
    await dl.saveAs(join(OUT, "founder-eurion.pdf"));
  }
  expected["founder-eurion.pdf"] = ADMIN_CODE;
  await d.getByLabel("Search").fill("");

  const allName = await download(d, "Download all, with EURion", "all-eurion.pdf");
  check("download all", /^CAP-cards-\d+-eurion\.pdf$/.test(allName), allName);
  await download(d, "Download all, no EURion", "all-plain.pdf");

  // Delete the test card.
  await cardsList.getByRole("listitem").filter({ hasText: code }).getByRole("button", { name: "Delete" }).click();
  await d.getByText(`Deleted ${name}'s card.`).waitFor();
  check("master deletes a card", (await cardsList.getByRole("listitem").filter({ hasText: code }).count()) === 0);

  // The member's session for the deleted card stops working.
  await c.reload();
  await c.getByRole("heading", { name: "CAP member cards" }).waitFor();
  check("deleted card's session ends", true);

  // ---- F. History, drafts, late answers, broken photos (cleans up after itself) ----
  {
    // "Skip to content" pressed while a reload is still signing in doesn't leave the page blank.
    await d.route("**/api/me", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue().catch(() => undefined);
    }, { times: 1 });
    await d.reload();
    await d.locator("a.skip").focus();
    await d.keyboard.press("Enter");
    await d.getByRole("heading", { name: "All cards" }).waitFor({ timeout: 10_000 });
    check("the skip link during a reload doesn't blank the page", true);

    const zName = "Zoë Ångström-Review";
    const zCode = randomCode();
    await d.getByRole("button", { name: "New card" }).click();
    await d.getByRole("heading", { name: "New card" }).waitFor();
    await d.getByLabel("Full name").fill(zName);
    await d.getByLabel("Date of birth").fill("2011-04-04");
    await d.getByLabel("Member number (13 digits)").fill(zCode);
    await d.getByRole("button", { name: "Save card" }).click();
    await d.getByText(`Saved ${zName}'s card.`).waitFor();
    await d.goBack();
    await d.getByRole("heading", { name: "CAP member cards" }).waitFor();
    check("Back after a save leaves the list (no second list entry)", true);
    await d.goForward();
    await d.getByRole("heading", { name: "All cards" }).waitFor();

    await d.getByLabel("Search").fill("ANGSTROM");
    await cardsList.getByRole("listitem").filter({ hasText: zCode }).waitFor();
    check("search folds accents and case", true);
    await d.getByLabel("Search").fill("");
    await d.waitForTimeout(600);

    // An unsaved New card survives opening (and leaving) another card's editor.
    await d.getByRole("button", { name: "New card" }).click();
    await d.getByRole("heading", { name: "New card" }).waitFor();
    await d.getByLabel("Full name").fill("Draft Keeper");
    await d.goBack();
    await d.getByRole("heading", { name: "All cards" }).waitFor();
    await cardsList.getByRole("listitem").filter({ hasText: zCode }).getByRole("button", { name: "Edit" }).click();
    await d.getByRole("heading", { name: `Edit ${zName}'s card` }).waitFor();
    await d.goBack();
    await d.getByRole("heading", { name: "All cards" }).waitFor();
    await d.getByRole("button", { name: "New card" }).click();
    await d.getByRole("heading", { name: "New card" }).waitFor();
    check("a New card draft survives opening another card", (await d.getByLabel("Full name").inputValue()) === "Draft Keeper");
    await d.getByRole("button", { name: "Cancel" }).click();
    await d.getByRole("heading", { name: "All cards" }).waitFor();

    // A stored photo that passes the server's header check but won't decode.
    const { fakeJpeg, toBase64 } = await import("../test/jpeg-fixture.ts");
    void toBase64;
    const bCode = randomCode();
    const made = await ctxD.request.post(`${BASE}/api/cards`, {
      data: { code: bCode, full_name: "Broken Photo Test", rank: "citizen", dob: "2011-04-04", registered: "2026-11-11", renewed: null, email: "member@example.com", pin: MPIN, photo: toBase64(fakeJpeg()) },
    });
    check("server stores a photo that only breaks past its header", made.status() === 201, String(made.status()));
    await d.getByLabel("Search").fill("Broken Photo Test");
    const bItem = cardsList.getByRole("listitem").filter({ hasText: bCode });
    await bItem.waitFor();
    await bItem.getByRole("button", { name: "Edit" }).click();
    await d.getByRole("heading", { name: "Edit Broken Photo Test's card" }).waitFor();
    check("Edit opens a card whose photo won't decode, and says so", ((await d.locator("#photo-error").textContent()) ?? "").includes("can't be opened"));
    await d.getByRole("button", { name: "Cancel" }).click();
    await d.getByRole("heading", { name: "All cards" }).waitFor();
    await d.getByLabel("Search").fill("Broken Photo Test");
    await bItem.waitFor();
    await bItem.getByRole("button", { name: "Approve" }).click();
    await d.getByText("Approved Broken Photo Test's card.").waitFor();
    await Promise.all([d.waitForEvent("download"), bItem.getByRole("button", { name: "Letter PDF, no EURion" }).click()]);
    await bItem.getByText("couldn't be printed").waitFor();
    check("a PDF of that card reports the photo", true);
    // The broken photo can be removed without picking another.
    await bItem.getByRole("button", { name: "Edit" }).click();
    await d.getByRole("heading", { name: "Edit Broken Photo Test's card" }).waitFor();
    await d.getByRole("button", { name: "Remove photo" }).click();
    await d.getByRole("button", { name: "Save changes" }).click();
    await d.getByText("Saved Broken Photo Test's card.").waitFor();
    await d.getByLabel("Search").fill("Broken Photo Test");
    await bItem.waitFor();
    await Promise.all([d.waitForEvent("download"), bItem.getByRole("button", { name: "Letter PDF, no EURion" }).click()]);
    await bItem.getByText("PDF downloaded").waitFor();
    check("a broken stored photo can be removed", true);
    // Picking a broken picture file is refused at once, not saved as a blank photo.
    await d.getByRole("button", { name: "New card" }).click();
    await d.getByRole("heading", { name: "New card" }).waitFor();
    await d.getByLabel("Photo").setInputFiles({ name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from(fakeJpeg()) });
    await d.locator("#photo-error").getByText("can't be opened").waitFor();
    check("a broken picture file is refused when picked", true);
    await d.getByRole("button", { name: "Cancel" }).click();
    await d.getByRole("heading", { name: "All cards" }).waitFor();
    await d.getByLabel("Search").fill("Broken Photo Test");
    await bItem.waitFor();
    await bItem.getByRole("button", { name: "Delete" }).click();
    await d.getByText("Deleted Broken Photo Test's card.").waitFor();
    await d.getByLabel("Search").fill("");
    await d.waitForTimeout(600);

    // A list answer that was on its way during a Delete doesn't bring the card back.
    let release;
    const held = new Promise((r) => (release = r));
    await d.route("**/api/admin/cards", async (route) => {
      const resp = await route.fetch();
      await held;
      await route.fulfill({ response: resp });
    }, { times: 1 });
    await d.getByLabel("Search").fill("review");
    await d.waitForTimeout(700);
    await cardsList.getByRole("listitem").filter({ hasText: zCode }).getByRole("button", { name: "Delete" }).click();
    await d.getByText(`Deleted ${zName}'s card.`).waitFor();
    release();
    await d.waitForTimeout(1200);
    check("a late list answer doesn't bring back a deleted card", (await cardsList.getByRole("listitem").filter({ hasText: zCode }).count()) === 0);
    check("focus stays in the list after a delete", await d.evaluate(() => !!document.activeElement?.closest("ul.card-list")));
    await d.unroute("**/api/admin/cards");
    await d.getByLabel("Search").fill("");
    await d.waitForTimeout(600);

    // Sign out: a slow Edit doesn't open afterwards, and no draft is left for the next person.
    const ctxF = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const f = await ctxF.newPage();
    watch(f);
    await f.route("**/api/admin/photo", async (route) => {
      await new Promise((r) => setTimeout(r, 2500));
      await route.continue().catch(() => undefined);
    });
    await f.goto(BASE);
    await f.getByRole("button", { name: "Design a card" }).click();
    await f.getByLabel("Full name").fill("Private Person Name");
    await f.goBack();
    await f.getByLabel("Your 13-digit member number").fill(ADMIN_CODE);
    await f.getByRole("button", { name: "Open" }).click();
    await f.getByLabel("PIN or password", { exact: true }).fill(PIN);
    await f.getByRole("button", { name: "Open" }).click();
    await f.getByRole("heading", { name: "All cards" }).waitFor();
    await f.getByLabel("Search").fill(ADMIN_CODE);
    const fItem = f.getByRole("list", { name: "All cards" }).getByRole("listitem").filter({ hasText: ADMIN_CODE });
    await fItem.waitFor();
    await fItem.getByRole("button", { name: "Edit" }).click();
    await f.getByRole("button", { name: "Sign out" }).click();
    await f.waitForTimeout(3500);
    check("a slow Edit doesn't open after Sign out", (await f.getByRole("heading", { level: 1 }).textContent()) === "CAP member cards");
    await f.getByRole("button", { name: "Design a card" }).click();
    check("Sign out clears the public draft", (await f.getByLabel("Full name").inputValue()) === "");
    await ctxF.close();

    // Back pressed during a slow public save: the new card (and its number) is still shown.
    const ctxG = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const g = await ctxG.newPage();
    watch(g);
    await g.route("**/api/cards", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue().catch(() => undefined);
    });
    const lCode = randomCode();
    await g.goto(BASE);
    await g.getByRole("button", { name: "Design a card" }).click();
    await g.getByLabel("Full name").fill("Late Save Test");
    await g.getByLabel("Date of birth").fill("2011-04-04");
    await g.getByLabel("Member number (13 digits)").fill(lCode);
    await g.getByLabel("Choose a PIN").fill(MPIN);
    await g.getByLabel("Email", { exact: true }).fill("member@example.com");
    await g.getByLabel("Enter it again").fill(MPIN);
    await g.getByRole("button", { name: "Save card" }).click();
    await g.waitForTimeout(300);
    await g.goBack();
    await g.getByRole("heading", { name: "Check your email" }).waitFor({ timeout: 10_000 });
    check("a save finished after Back still shows the new card's number", (await g.locator("#verify-number").textContent()) === lCode);
    await g.getByLabel("6-digit code").fill("123456");
    await g.getByRole("button", { name: "Sign in", exact: true }).click();
    await g.getByRole("heading", { name: "Late Save Test's card" }).waitFor();
    await d.getByLabel("Search").fill(lCode);
    const lItem = cardsList.getByRole("listitem").filter({ hasText: lCode });
    await lItem.waitFor();
    await lItem.getByRole("button", { name: "Reject" }).click();
    await d.getByText("Rejected Late Save Test's card.").waitFor();
    check("a rejected card is marked in the list", (await lItem.getByText("Rejected").count()) === 1);
    await g.unroute("**/api/cards");
    await g.reload();
    await g.getByRole("heading", { name: "Late Save Test's card" }).waitFor();
    check("the member sees the card wasn't approved", ((await g.locator("#saved-note").textContent()) ?? "").includes("wasn't approved"));
    check("a rejected card is stamped NOT APPROVED", ((await g.locator("canvas.card-canvas").first().getAttribute("aria-label")) ?? "").includes("not approved"));
    await ctxG.close();
    await lItem.getByRole("button", { name: "Delete" }).click();
    await d.getByText("Deleted Late Save Test's card.").waitFor();
    await d.getByLabel("Search").fill("");
    await d.waitForTimeout(600);
  }

  // ---- E. Change the PIN and back (skipped on the live site: SKIP_PIN_CHANGE=1) ----
  if (process.env.SKIP_PIN_CHANGE !== "1") {
  const temp = `temporary-pin-${Date.now()}`;
  await d.getByText("Change the master PIN").click();
  await d.getByLabel("Current PIN").fill(PIN);
  await d.getByLabel("New PIN or password", { exact: true }).fill(temp);
  await d.getByLabel("Enter it again").fill(temp);
  await d.getByRole("button", { name: "Save", exact: true }).click();
  await d.getByText("Saved. Use the new one").waitFor();
  const ctxE = await browser.newContext();
  const e = await ctxE.newPage();
  await e.goto(BASE);
  await e.getByLabel("Your 13-digit member number").fill(ADMIN_CODE);
  await e.getByRole("button", { name: "Open" }).click();
  await e.getByLabel("PIN or password", { exact: true }).fill(PIN);
  await e.getByRole("button", { name: "Open" }).click();
  await e.getByText("That PIN isn't right").waitFor();
  await e.getByLabel("PIN or password", { exact: true }).fill(temp);
  await e.getByRole("button", { name: "Open" }).click();
  await e.getByRole("heading", { name: "All cards" }).waitFor();
  check("new PIN works, old PIN doesn't", true);
  await e.getByText("Change the master PIN").click();
  await e.getByLabel("Current PIN").fill(temp);
  await e.getByLabel("New PIN or password", { exact: true }).fill(PIN);
  await e.getByLabel("Enter it again").fill(PIN);
  await e.getByRole("button", { name: "Save", exact: true }).click();
  await e.getByText("Saved. Use the new one").waitFor();
  // The first master tab used an older PIN version, so it is signed out on its next request.
  await d.reload();
  await d.getByRole("heading", { name: "CAP member cards" }).waitFor();
  check("PIN change signs out older master sessions", true);

  // A Change PIN answer that arrives after Sign out never hands the master login to the next person.
  {
    const temp2 = `temporary-pin-b-${Date.now()}`;
    const mCode = randomCode();
    const madeCard = await ctxE.request.post(`${BASE}/api/cards`, { data: { code: mCode, full_name: "Next Person Test", rank: "citizen", dob: "2011-04-04", registered: "2026-11-11", renewed: null, email: "member@example.com", pin: MPIN } });
    if (madeCard.status() !== 201) throw new Error(`couldn't make the member card: ${madeCard.status()}`);
    await ctxE.request.post(`${BASE}/api/login`, { data: { code: mCode, pin: MPIN, emailCode: "123456" } });
    let releasePin;
    const heldPin = new Promise((r) => (releasePin = r));
    await e.route("**/api/admin/pin", async (route) => {
      const resp = await route.fetch();
      await heldPin;
      await route.fulfill({ response: resp });
    }, { times: 1 });
    await e.getByLabel("Current PIN").fill(PIN);
    await e.getByLabel("New PIN or password", { exact: true }).fill(temp2);
    await e.getByLabel("Enter it again").fill(temp2);
    await e.getByRole("button", { name: "Save", exact: true }).click();
    await e.waitForTimeout(1500); // the server has changed the PIN; the answer is held
    await e.getByRole("button", { name: "Sign out" }).click();
    await e.getByLabel("Your 13-digit member number").fill(mCode);
    await e.getByRole("button", { name: "Open" }).click();
    await e.getByLabel("PIN or password", { exact: true }).fill(MPIN);
    await e.getByRole("button", { name: "Open" }).click();
    await e.getByRole("heading", { name: "Next Person Test's card" }).waitFor();
    releasePin();
    await e.waitForTimeout(1000);
    await e.reload();
    await e.getByRole("heading", { name: "Next Person Test's card" }).waitFor();
    check("a late Change PIN answer doesn't sign the next person in as master", (await e.getByRole("heading", { name: "All cards" }).count()) === 0);
    // Put the PIN back and remove the member card.
    const back = await ctxE.request.post(`${BASE}/api/login`, { data: { code: ADMIN_CODE, pin: temp2 } });
    const masterTok = (await back.json()).token;
    const restored = await ctxE.request.post(`${BASE}/api/admin/pin`, { headers: { Authorization: `Bearer ${masterTok}` }, data: { current: temp2, next: PIN } });
    const t2 = (await restored.json()).token;
    await ctxE.request.post(`${BASE}/api/admin/delete`, { headers: { Authorization: `Bearer ${t2}` }, data: { code: mCode } });
    check("PIN restored after the late-answer check", restored.status() === 200, String(restored.status()));
  }
  await ctxE.close();
  }

  writeFileSync(join(OUT, "expected.json"), JSON.stringify(expected, null, 2));
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (err) {
  check("e2e run", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
