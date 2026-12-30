// The Bureau of Information in a real browser, signed in through Home.
//   npm run test:browser (in information/)
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { INFORMATION, MASTER, MASTER_PIN, RECORDS, start } from "./setup.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { mf, makeCard, cards, information, records, home } = await start();
const browser = await chromium.launch();
const errors = [];
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  await ctx.route("**/*", async (route) => {
    const q = route.request();
    if (!/\.capgov\.workers\.dev$/.test(new URL(q.url()).hostname)) return route.abort();
    const headers = await q.allHeaders();
    for (const k of Object.keys(headers)) if (k.startsWith(":")) delete headers[k];
    const res = await mf.dispatchFetch(q.url(), { method: q.method(), headers, body: q.postDataBuffer() ?? undefined, redirect: "manual" });
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
}
const ok = (name) => console.log(`PASS  ${name}`);
let failed = false;
try {
  for (const [name, code] of [["Ada Official", "5000000000001"], ["Ben Member", "5000000000002"]]) {
    assert.equal((await makeCard({ code, full_name: name, rank: "citizen", dob: "1990-02-03", registered: "2026-12-01", renewed: null, email: `${code}@example.com`, pin: "a-test-pin-1" })).status, 201);
  }
  await cards.prepare("UPDATE cards SET status = 'approved'").run();
  const ada = await cards.prepare("SELECT c.card_id, p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE full_name = 'Ada Official'").first();
  await information.prepare("INSERT INTO staff (card_id, epoch, desks, added) VALUES (?, ?, 'news,distribution,mail', 0)").bind(ada.card_id, ada.epoch).run();

  const enter = async (code, pin = "a-test-pin-1", view = "mail", done = "Write to a member", at = null) => {
    const p = await open();
    await p.goto(`${INFORMATION}/#${view}`);
    await p.getByRole("button", { name: /^Sign in (with CAP|as admin)$/ }).click();
    await p.getByText("Sign in to continue to Bureau of Information.").waitFor();
    await p.getByLabel("13-digit code").fill(code);
    await p.getByRole("button", { name: "Continue" }).click();
    await p.getByLabel("PIN or password", { exact: true }).fill(pin);
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    await p.getByRole("heading", { name: done }).waitFor();
    at ? assert.match(p.url(), at) : assert.equal(p.url(), `${INFORMATION}/#${view}`);
    return p;
  };
  const a = await enter("5000000000001"), b = await enter("5000000000002");
  ok("Home signs members in and brings them back to Mail");

  await a.getByLabel("Find a member by name").fill("ben");
  await a.getByRole("button", { name: /Ben Member/ }).click();
  await a.getByLabel("Message to Ben Member").fill("Here is <b>the plan</b>");
  await a.locator("#pick").setInputFiles({ name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("the plan") });
  await a.getByRole("button", { name: "Send", exact: true }).click();
  await a.getByRole("link", { name: /plan\.txt/ }).waitFor();
  assert.equal(await a.getByLabel("Message to Ben Member").inputValue(), "");
  await b.reload();
  await b.getByRole("link", { name: /Ada Official/ }).click();
  await b.getByText("Here is <b>the plan</b>").waitFor();
  const [saved] = await Promise.all([b.waitForEvent("download"), b.getByRole("link", { name: /plan\.txt/ }).click()]);
  assert.equal(saved.suggestedFilename(), "plan.txt");
  ok("a message with a document arrives");

  await a.goto(`${INFORMATION}/#news`);
  await a.getByRole("button", { name: "Post news" }).click();
  await a.getByLabel("Title").fill("First news");
  await a.getByLabel("Text", { exact: true }).fill("Read https://example.com/a.");
  await a.getByRole("button", { name: "Post for everyone" }).click();
  await a.getByRole("heading", { name: "First news" }).waitFor();
  await a.goto(`${INFORMATION}/#calendar`);
  await a.getByRole("button", { name: "Add a date" }).click();
  await a.getByLabel("Title").fill("Big vote");
  await a.getByLabel("What is it?").selectOption("vote");
  await a.getByLabel(/Show it to everyone/).check();
  await a.getByRole("button", { name: "Add to the calendar" }).click();
  await a.getByRole("heading", { name: "Big vote" }).waitFor();
  const visitor = await open();
  await visitor.goto(INFORMATION);
  await visitor.getByRole("link", { name: "Today: Big vote" }).waitFor();
  await visitor.getByRole("heading", { name: "First news" }).waitFor();
  assert.equal(await visitor.getByRole("button", { name: "Edit" }).count(), 0);
  ok("news and dates show for visitors");

  const boss = await enter(MASTER, MASTER_PIN, "cards", "Card database");
  await boss.getByText("2 of 2 cards").waitFor();
  await boss.getByLabel("Search by name or number").fill("ben");
  await boss.getByText("Permissions").click();
  await boss.getByLabel("Send newsletters").check();
  await boss.getByText("Saved.").waitFor();
  await boss.getByLabel("Seal records").check();
  await boss.getByText("Official of the Bureau · Official of Government Records").waitFor();
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/permissions.png`, fullPage: true });
  await b.goto(`${INFORMATION}/#distribution`);
  await b.getByRole("button", { name: "Write a newsletter" }).waitFor();
  await boss.getByRole("button", { name: "Make a card" }).click();
  await boss.getByRole("heading", { name: "New card" }).waitFor();
  assert.equal(boss.url(), `${INFORMATION}/cards/`);
  await boss.getByLabel("Full name").fill("Cam Newmember");
  await boss.getByLabel("Date of birth").fill("2001-01-01");
  await boss.getByRole("button", { name: "Save card" }).click();
  await boss.getByText("Saved Cam Newmember's card.").waitFor();
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/cards-at-bureau.png` });
  await boss.getByRole("link", { name: "Bureau", exact: true }).click();
  await boss.getByRole("link", { name: "See all cards" }).click();
  await boss.getByText("3 of 3 cards").waitFor();
  await boss.getByLabel("Search by name or number").fill("cam");
  await boss.getByRole("button", { name: "Edit" }).click();
  await boss.getByRole("heading", { name: "Edit Cam Newmember's card" }).waitFor();
  await boss.goto(`${INFORMATION}/#cards`);
  await boss.getByLabel("Search by name or number").fill("cam");
  await boss.getByRole("button", { name: "Delete" }).click();
  await boss.getByRole("button", { name: "Delete for good?" }).click();
  await boss.getByText("0 of 2 cards").waitFor();
  ok("the admin makes, opens and deletes a card without leaving the site");
  await b.goto(`${INFORMATION}/cards/`);
  await b.getByRole("heading", { name: "Ben Member's card" }).waitFor();
  await visitor.goto(`${INFORMATION}/cards/`);
  await visitor.getByRole("button", { name: "Sign in with CAP" }).click();
  await visitor.getByText("Sign in to continue to Bureau of Information.").waitFor();
  await visitor.getByLabel("13-digit code").fill("5000000000001");
  await visitor.getByRole("button", { name: "Continue" }).click();
  await visitor.getByLabel("PIN or password", { exact: true }).fill("a-test-pin-1");
  await visitor.getByRole("button", { name: "Sign in", exact: true }).click();
  await visitor.getByRole("heading", { name: "Ada Official's card" }).waitFor();
  // CAP Cards opened from Home (#cap): signed in at Home already, so nothing is asked.
  await visitor.goto("https://home.capgov.workers.dev/");
  await visitor.context().clearCookies({ name: "__Host-cap_information" });
  await visitor.goto(`${INFORMATION}/cards/#cap`);
  await visitor.getByRole("heading", { name: "Ada Official's card" }).waitFor();
  assert.equal(visitor.url(), `${INFORMATION}/cards/`);
  ok("members open their own card there with the same sign-in");
  ok("the admin sign-in opens the card database and makes an official");

  await mf.dispatchFetch(`${RECORDS}/api/session`); // makes the tables
  const d = { format: "drafted", status: "draft", private: true, name: "Quiet plan", kind: "Law", updated: 1 };
  await records.prepare("INSERT INTO records (col, id, data, updated) VALUES ('docs', 'quiet', ?, 1)").bind(JSON.stringify(d)).run();
  const seen = async (n) => { await visitor.goto(`${INFORMATION}/#news`); await visitor.goto(`${INFORMATION}/#documents`); await visitor.getByText(`${n} of ${n} documents`).waitFor(); };
  await boss.goto(`${INFORMATION}/#documents`);
  await boss.getByLabel("Who can see it").selectOption("private");
  await boss.getByText("Quiet plan").waitFor();
  await seen(0);
  await boss.getByRole("button", { name: "Make public: Quiet plan" }).click();
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/documents-admin.png` });
  await boss.getByRole("button", { name: "Yes, make public" }).click();
  await boss.getByRole("button", { name: "Make private: Quiet plan" }).waitFor();
  await seen(1);
  await boss.getByRole("button", { name: "Make private: Quiet plan" }).click();
  await boss.getByRole("button", { name: "Yes, make private" }).click();
  await boss.getByRole("button", { name: "Make public: Quiet plan" }).waitFor();
  await seen(0);
  ok("the admin makes a document public and private on the Documents page");

  await cards.prepare("UPDATE cards SET rank = 'founder' WHERE card_id = ?").bind(ada.card_id).run();
  await home.prepare("INSERT INTO admins (card_id, epoch, added) VALUES (?, ?, 0)").bind(ada.card_id, ada.epoch).run();
  assert.equal((await makeCard({ code: "5000000000003", full_name: "Dee Founder", rank: "citizen", dob: "1990-02-03", registered: "2026-12-01", renewed: null, email: "d@example.com", pin: "a-test-pin-1" })).status, 201);
  await cards.prepare("UPDATE cards SET status = 'approved'").run();
  await a.goto("https://home.capgov.workers.dev/");
  await a.getByRole("heading", { name: "Manage the list" }).waitFor();
  await a.getByText("ben member", { exact: false }).first().waitFor();
  if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/home-admin-card.png`, fullPage: true });
  await a.goto(`${INFORMATION}/#cards`);
  await a.getByText("3 of 3 cards").waitFor();
  await a.goto(`${INFORMATION}/#mail`);
  await a.getByRole("heading", { name: "Write to a member" }).waitFor();
  ok("a member whose card is an admin gets the admin tools and keeps their own mail");

  // A member agrees on Home; a Founder finds the details and passes them on to another Founder.
  await cards.prepare("UPDATE cards SET rank = 'founder' WHERE full_name = 'Dee Founder'").run();
  const dee = await cards.prepare("SELECT c.card_id, p.epoch FROM cards c JOIN pins p ON p.card_id = c.card_id WHERE full_name = 'Dee Founder'").first();
  await home.prepare("INSERT INTO admins (card_id, epoch, added) VALUES (?, ?, 0)").bind(dee.card_id, dee.epoch).run();
  assert.equal(await b.getByRole("link", { name: "Contacts", exact: true }).count(), 0);
  await b.goto("https://home.capgov.workers.dev/#information");
  await b.getByLabel("Phone number").fill("555 010 0200");
  await b.getByLabel(/^Let the Founders see this/).check();
  await b.getByRole("button", { name: "Save", exact: true }).click();
  await b.getByText(/^Saved/).waitFor();
  if (process.env.SHOTS) await b.screenshot({ path: `${process.env.SHOTS}/home-share.png`, fullPage: true });
  await a.goto("https://home.capgov.workers.dev/");
  await a.getByRole("link", { name: "Members' contact details" }).click();
  await a.getByRole("link", { name: "555 010 0200" }).waitFor();
  assert.equal(await a.getByRole("link", { name: "555 010 0200" }).getAttribute("href"), "tel:5550100200");
  assert.equal(await a.getByRole("link", { name: "Contacts", exact: true }).getAttribute("aria-current"), "page");
  await a.getByRole("button", { name: "Share with a Founder" }).click();
  await a.getByLabel("Share with").selectOption({ label: "Dee Founder" });
  await a.getByLabel("Note (optional)").fill("Please call Ben");
  if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/contacts.png`, fullPage: true });
  await a.getByRole("button", { name: "Share", exact: true }).click();
  await a.getByText("Shared with Dee Founder.").waitFor();
  const d2 = await enter("5000000000003");
  await d2.getByRole("link", { name: /Ada Official/ }).click();
  await d2.getByRole("link", { name: "Contact details: Ben Member" }).click();
  await d2.getByRole("link", { name: "555 010 0200" }).waitFor();
  await d2.setViewportSize({ width: 390, height: 844 });
  assert.ok(await d2.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a phone");
  if (process.env.SHOTS) await d2.screenshot({ path: `${process.env.SHOTS}/contact-phone.png`, fullPage: true });
  ok("a member shares contact details, and Founders see them and pass them on");

  // A member copies their links on Home; someone else opens them, signs in and writes.
  await b.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await b.goto("https://home.capgov.workers.dev/#home");
  await b.getByLabel("Let people text my phone").check();
  await b.getByText("Your text link is on.").waitFor();
  await b.getByRole("button", { name: "Copy mail link" }).click();
  await b.getByText("Copied.").waitFor();
  const mailLink = await b.evaluate(() => navigator.clipboard.readText());
  assert.equal(mailLink, await b.getByLabel("Mail link", { exact: true }).inputValue());
  const textLink = await b.getByLabel("Text link", { exact: true }).inputValue();
  if (process.env.SHOTS) await b.locator(".links").screenshot({ path: `${process.env.SHOTS}/home-links.png` });
  await b.goto(`${INFORMATION}/#mail`);
  assert.equal(await b.getByLabel("Text link", { exact: true }).inputValue(), textLink);
  if (process.env.SHOTS) await b.screenshot({ path: `${process.env.SHOTS}/mail-links.png` });
  const e = await enter("5000000000001", "a-test-pin-1", `to-${mailLink.split("/").at(-1)}`, "Ben Member", /#chat-/);
  await e.getByLabel("Message to Ben Member").fill("Found you by your link");
  if (process.env.SHOTS) await e.screenshot({ path: `${process.env.SHOTS}/mail-link-opened.png` });
  await e.getByRole("button", { name: "Send", exact: true }).click();
  await e.locator(".msg", { hasText: "Found you by your link" }).waitFor();
  await e.goto(`${INFORMATION}/#text-${textLink.split("/").at(-1)}`);
  await e.getByLabel("Text message to Ben Member").fill("Hi Ben & all, 5 o'clock?");
  assert.equal(await e.getByRole("link", { name: "Open in my texting app" }).getAttribute("href"), "sms:5550100200?&body=Hi%20Ben%20%26%20all%2C%205%20o'clock%3F");
  await e.setViewportSize({ width: 390, height: 844 });
  assert.ok(await e.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a phone");
  if (process.env.SHOTS) await e.screenshot({ path: `${process.env.SHOTS}/text-link-phone.png` });
  await b.setViewportSize({ width: 390, height: 844 });
  await b.goto("https://home.capgov.workers.dev/#home");
  await b.getByRole("button", { name: "Get new links" }).click();
  await b.getByRole("button", { name: "Stop the old links?" }).click();
  await b.getByText("These are your new links.").waitFor();
  assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a phone");
  await e.goto(`${INFORMATION}/#news`);
  await e.goto(`${INFORMATION}/#to-${mailLink.split("/").at(-1)}`);
  await e.getByText("This link doesn't work with your card.").waitFor();
  ok("a member's mail link and text link open a message to them, until they get new links");
  assert.deepEqual(errors, []);
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await browser.close();
  await mf.dispose();
}
process.exit(failed ? 1 : 0);
