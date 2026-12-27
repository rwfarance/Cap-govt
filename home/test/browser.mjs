// Sign in with CAP in a real browser: Home and Cards at their live addresses, served by the local Workers.
//   npm run test:browser
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CARDS, HOME, MASTER, MASTER_PIN, start } from "./setup.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { mf, makeCard } = await start();
const browser = await chromium.launch();
const errors = [];
const urls = [];
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route("**/*", async (route) => {
    const q = route.request();
    if (!/\.capgov\.workers\.dev$/.test(new URL(q.url()).hostname)) return route.abort();
    urls.push(q.url());
    const headers = await q.allHeaders();
    for (const k of Object.keys(headers)) if (k.startsWith(":")) delete headers[k];
    const res = await mf.dispatchFetch(q.url(), { method: q.method(), headers, body: q.postData() ?? undefined, redirect: "manual" });
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
}
const ok = (name) => console.log(`PASS  ${name}`);
const signInOnHome = async (p, code, pin) => {
  await p.getByLabel("13-digit code").fill(code);
  await p.getByRole("button", { name: "Continue" }).click();
  await p.getByLabel("PIN or password", { exact: true }).fill(pin);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
};
let failed = false;
try {
  const code = "3000000000001";
  const made = await makeCard({ code, full_name: "Shared Person", rank: "citizen", dob: "2001-02-03", registered: "2026-12-01", renewed: null, email: `m${Math.random()}@example.com`, pin: "shared-pin-1" });
  assert.equal(made.status, 201);
  await mf.dispatchFetch(`${HOME}/api/me`);

  const p = await open();
  await p.goto(CARDS);
  await p.getByRole("button", { name: "Sign in with CAP" }).click();
  await p.getByText("Sign in to continue to CAP Cards.").waitFor();
  await signInOnHome(p, code, "wrong-pin-00");
  await p.locator("#pin-err").getByText("That PIN or password isn't right.").waitFor();
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/home-pin.png` });
  await p.getByLabel("PIN or password", { exact: true }).fill("shared-pin-1");
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.getByRole("heading", { name: "Shared Person's card" }).waitFor();
  assert.equal(p.url(), `${CARDS}/`);
  ok("Cards sends you to Home, and back signed in");

  await p.goto(HOME);
  await p.getByRole("heading", { name: /Shared\.$/ }).waitFor();
  ok("Home is signed in too");
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/home-member.png`, fullPage: true });

  await p.getByText("Set a password", { exact: true }).click();
  await p.getByLabel("Current PIN or password").fill("shared-pin-1");
  await p.getByLabel("New password", { exact: true }).fill("password1");
  await p.getByLabel("New password again").fill("password1");
  await p.getByRole("button", { name: "Save password" }).click();
  await p.locator("#pw-next-err").getByText("too easy to guess").waitFor();
  await p.getByLabel("New password", { exact: true }).fill("three quiet green boats");
  await p.getByLabel("New password again").fill("three quiet green boats");
  if (process.env.SHOTS) await p.locator("details.password").screenshot({ path: `${process.env.SHOTS}/home-password.png` });
  await p.getByRole("button", { name: "Save password" }).click();
  await p.getByText("Saved. Use it from now on").waitFor();
  await p.reload();
  await p.getByRole("heading", { name: /Shared\.$/ }).waitFor();
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/home-member.png`, fullPage: true });
  ok("a member swaps the PIN for a password on Home and stays signed in");

  const fresh = await p.context().newPage(); // a new tab has no Cards sign-in of its own
  await fresh.goto(HOME);
  await fresh.getByRole("link", { name: "Open your card in CAP Cards" }).click();
  await fresh.getByRole("heading", { name: "Shared Person's card" }).waitFor();
  ok("opening Cards from Home needs no second sign-in");

  await fresh.getByRole("button", { name: "Sign out" }).click();
  await fresh.getByRole("heading", { name: "CAP member cards" }).waitFor();
  await fresh.waitForTimeout(300);
  await p.goto(HOME);
  await p.getByRole("heading", { name: "Sign in" }).waitFor();
  await signInOnHome(p, code, "three quiet green boats");
  await p.getByRole("heading", { name: /Shared\.$/ }).waitFor();
  await p.getByRole("button", { name: "Sign out" }).click();
  await p.getByRole("heading", { name: "Sign in" }).waitFor();
  ok("the password signs in on Home");
  await p.goto(CARDS);
  await p.getByRole("button", { name: "Sign in with CAP" }).waitFor();
  ok("signing out on Cards signs you out of Home and the other tab");
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/cards-home.png`, fullPage: true });

  await p.goto(`${CARDS}/#pass=${"A".repeat(43)}`);
  await p.reload();
  await p.goto("about:blank");
  await p.goto(`${CARDS}/#pass=${"A".repeat(43)}`);
  await p.getByText("That sign-in link has run out").waitFor();
  ok("a pass this browser didn't ask for is refused, and says so");
  assert.ok(!urls.some((u) => /pass=|\d{13}/.test(u)), "no pass or code in any address a server sees");
  assert.deepEqual(errors, []);
  ok("no pass or code reaches a server log, and no page errors");

  // ---- clicking a photo opens the card ----
  const maker = await open();
  await maker.goto(CARDS);
  const photo = await maker.evaluate(() => {
    const c = Object.assign(document.createElement("canvas"), { width: 624, height: 800 });
    const g = c.getContext("2d");
    g.fillStyle = "#c81e1e", g.fillRect(0, 0, 624, 800);
    return c.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  const withPhoto = { code: "3000000000002", full_name: "Photo Person", rank: "governor", dob: "2001-02-03", registered: "2026-12-01", renewed: null, email: `m${Math.random()}@example.com`, pin: "photo-pin-01", photo };
  assert.equal((await makeCard(withPhoto)).status, 201);
  // The middle of the photo frame and of the card's background, as drawn on the open card.
  const drawn = (page) => page.locator("dialog canvas").evaluate((c) => {
    const at = (x, y) => [...c.getContext("2d").getImageData(Math.round((c.width * x) / 243), Math.round((c.height * y) / 153), 1, 1).data];
    return { photo: at(35, 45), background: at(125, 145), width: c.clientWidth };
  });
  const isRed = ([r, g, b]) => r > 170 && g < 70 && b < 70;
  const redPhoto = async (page) => {
    for (let i = 0; i < 40; i++) {
      if (isRed((await drawn(page)).photo)) return true;
      await page.waitForTimeout(50);
    }
    return false;
  };

  const desk = await open();
  await desk.goto(HOME);
  await signInOnHome(desk, MASTER, MASTER_PIN);
  const opener = desk.getByRole("button", { name: "Open Photo Person's card" });
  await opener.click();
  await desk.getByRole("dialog", { name: "Photo Person's card" }).waitFor();
  assert.ok(await redPhoto(desk), "the card shows the member's photo");
  const seen = await drawn(desk);
  assert.equal(seen.background[3], 255, "the card itself is drawn");
  assert.ok(seen.width >= 600, `the card is large (${seen.width})`);
  if (process.env.SHOTS) await desk.screenshot({ path: `${process.env.SHOTS}/home-open-card.png` });
  await desk.keyboard.press("Escape");
  await desk.locator("dialog").waitFor({ state: "detached" });
  assert.ok(await opener.evaluate((el) => el === document.activeElement), "focus returns to the photo");
  await desk.getByRole("button", { name: "Open Shared Person's card" }).click();
  await desk.getByRole("dialog", { name: "Shared Person's card" }).waitFor();
  assert.ok(!isRed((await drawn(desk)).photo));
  if (process.env.SHOTS) await desk.screenshot({ path: `${process.env.SHOTS}/home-open-card-no-photo.png` });
  await desk.mouse.click(5, 5);
  await desk.locator("dialog").waitFor({ state: "detached" });
  if (process.env.SHOTS) await desk.screenshot({ path: `${process.env.SHOTS}/home-founder.png`, fullPage: true });
  ok("on the founder's page, a member's photo or initials open their card");

  const own = await open();
  await own.setViewportSize({ width: 390, height: 780 });
  await own.goto(HOME);
  await signInOnHome(own, withPhoto.code, withPhoto.pin);
  await own.getByRole("button", { name: "Open your card" }).click();
  await own.getByRole("dialog", { name: "Photo Person's card" }).waitFor();
  assert.ok(await redPhoto(own));
  const fits = await own.locator("dialog").evaluate((d) => { const r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; });
  assert.ok(fits, "the open card fits a phone screen");
  if (process.env.SHOTS) await own.screenshot({ path: `${process.env.SHOTS}/home-own-card-phone.png` });
  await own.getByRole("button", { name: "Close" }).click();
  await own.locator("dialog").waitFor({ state: "detached" });
  if (process.env.SHOTS) await own.screenshot({ path: `${process.env.SHOTS}/home-own-phone.png` });
  ok("a member's own photo opens their card, also on a phone");

  // ---- the Information tab ----
  const shot = (name) => process.env.SHOTS && own.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
  await own.getByRole("link", { name: "Information", exact: true }).click();
  await own.getByRole("heading", { name: "Your information" }).waitFor();
  assert.ok(!(await own.getByRole("heading", { name: "Your account" }).isVisible()));
  await own.getByLabel("Email", { exact: true }).fill("nope");
  await own.getByRole("button", { name: "Save", exact: true }).click();
  await own.getByText("Enter an email address like").waitFor();
  assert.ok(await own.getByLabel("Email", { exact: true }).evaluate((el) => el === document.activeElement));
  await shot("info-error-phone");
  await own.getByLabel("Email", { exact: true }).fill("photo@example.com");
  await own.getByLabel("Phone number").fill("555 010 0200");
  assert.ok(!(await own.getByLabel(/^Let the Founders see this/).isChecked()));
  await own.getByLabel(/^Let the Founders see this/).check();
  await own.getByRole("button", { name: "Save", exact: true }).click();
  await own.getByText(/^Saved\. We sent photo@example\.com/).waitFor();
  await shot("info-phone");
  assert.ok(await own.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a phone");
  await own.goBack();
  await own.getByRole("heading", { name: "Your account" }).waitFor();
  await shot("info-home-phone");
  await own.goForward();
  await own.reload();
  await own.waitForFunction(() => document.getElementById("info-email")?.value === "photo@example.com");
  assert.ok(await own.getByLabel(/^Let the Founders see this/).isChecked());
  await own.setViewportSize({ width: 1200, height: 900 });
  await shot("info-desktop");
  await own.emulateMedia({ colorScheme: "dark" });
  await shot("info-dark");
  await own.getByRole("button", { name: "Sign out" }).click();
  await own.getByRole("heading", { name: "Sign in" }).waitFor();
  assert.equal(await own.getByLabel("Email", { exact: true }).count(), 0);
  ok("the Information tab saves contact details, checks them and keeps them after a reload");
  assert.deepEqual(errors, []);
} catch (e) {
  failed = true;
  console.log("FAIL ", e.message, errors);
} finally {
  await browser.close();
  await mf.dispose();
}
process.exit(failed ? 1 : 0);
