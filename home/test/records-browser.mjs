// Sign in with CAP on Government Records in a real browser, with the real Home, Cards and Records Workers.
//   npm run test:browser
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CARDS, HOME, RECORDS, RECOVERY, start } from "./setup.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { mf, cards, home } = await start();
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
    const h = Object.fromEntries(res.headers);
    if (res.headers.getSetCookie().length) h["set-cookie"] = res.headers.getSetCookie().join("\n");
    await route.fulfill({ status: res.status, headers: h, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => /Content Security Policy/.test(m.text()) && !/fonts\./.test(m.text()) && errors.push(m.text()));
  return page;
}
const shot = (p, n) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
const ok = (name) => console.log(`PASS  ${name}`);
const signInOnHome = async (p, code, pin) => {
  await p.getByLabel("13-digit code").fill(code);
  await p.getByRole("button", { name: "Continue" }).click();
  await p.getByLabel("PIN or password", { exact: true }).fill(pin);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
};
const makeCard = async (code, full_name) => {
  const r = await mf.dispatchFetch(`${CARDS}/api/cards`, { method: "POST", body: JSON.stringify({ code, full_name, rank: "citizen", dob: "2001-02-03", registered: "2026-12-01", renewed: null, email: "member@example.com", pin: "shared-pin-1" }) });
  assert.equal(r.status, 201);
  await cards.prepare("UPDATE cards SET status = 'approved' WHERE code = ?").bind(code).run();
};
let failed = false;
try {
  await makeCard("3000000000001", "Olive Official");
  await makeCard("3000000000002", "Mel Member");
  await mf.dispatchFetch(`${HOME}/api/me`);
  await home.prepare("INSERT INTO links (id, name, url, pos, created, updated) VALUES ('rec', 'Records', 'https://cap-records.capgov.workers.dev', 9, 1, 1)").run();

  // A Founder adds an official and gets a one-time link from the page.
  const boss = await open();
  await boss.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: RECORDS });
  await boss.goto(RECORDS);
  assert.equal(await boss.getByRole("link", { name: "Home", exact: true }).getAttribute("href"), `${HOME}/`);
  ok("the header links to Home");
  await boss.getByRole("button", { name: "Official sign-in" }).click();
  await boss.waitForTimeout(100);
  await shot(boss, "records-signin");
  await boss.getByLabel("Your code").fill(RECOVERY);
  await boss.getByLabel("Your code").press("Enter");
  await boss.locator("#cgwho").getByText("Founder (recovery key)").waitFor();
  ok("Enter in the code box still signs in with the code");
  const made = await boss.evaluate(async () => (await window.claude.use("officials")).create({ name: "Olive O.", role: "Notary Public", perms: ["draft"] }));
  await boss.goto(`${RECORDS}/#officials`);
  await boss.reload();
  const card = boss.locator(`.ofc[data-id="${made.id}"]`);
  await card.getByText("No CAP card connected").waitFor();
  await card.getByRole("button", { name: "Copy one-time link", exact: true }).click();
  await card.getByText("One-time link copied").waitFor();
  const url = await boss.evaluate(() => navigator.clipboard.readText());
  assert.match(url, /\/l\/[a-f0-9]{32}$/);
  await shot(boss, "records-officials");
  ok("a Founder copies a one-time link on the Officials page");

  // The official opens it, signs in on Home and comes back to connect the card.
  const p = await open();
  await p.goto(url);
  await shot(p, "records-link");
  await p.getByRole("button", { name: "Connect my CAP card" }).click();
  await p.getByText("Sign in to continue to Government Records.").waitFor();
  await signInOnHome(p, "3000000000001", "shared-pin-1");
  await p.getByRole("heading", { name: "Connect Olive Official’s CAP card?" }).waitFor();
  assert.equal(p.url(), `${RECORDS}/`);
  await shot(p, "records-connect");
  await p.getByRole("button", { name: "Connect this card" }).click();
  await p.locator("#cgwho").getByText("Olive O.").waitFor();
  assert.equal(await p.locator("#cgnote").count(), 0);
  ok("the official connects their card and is signed in as that official");

  await p.goto(HOME);
  const tile = p.locator('a.tile[href="https://cap-records.capgov.workers.dev/#cap"]');
  await tile.first().waitFor();
  await p.goto(RECORDS);
  await p.getByRole("button", { name: "Sign out" }).click();
  await p.getByRole("button", { name: "Sign in with CAP" }).waitFor();
  await p.goto(HOME);
  await signInOnHome(p, "3000000000001", "shared-pin-1");
  await tile.first().click();
  await p.locator("#cgwho").getByText("Olive O.").waitFor();
  assert.equal(p.url(), `${RECORDS}/`);
  ok("opening Records from Home signs the official in with no second sign-in");

  await boss.reload();
  await card.getByText("Connected CAP card: Olive Official").waitFor();
  await card.getByRole("button", { name: "Disconnect card" }).click();
  await boss.locator("dialog[open]").getByRole("button", { name: "Disconnect card" }).click();
  await card.getByText("Card disconnected.").waitFor();
  await p.reload();
  await p.getByText("Only officials can change records").waitFor();
  ok("a Founder sees the connected card and can disconnect it");

  const m = await open();
  await m.goto(RECORDS);
  await m.getByRole("button", { name: "Sign in with CAP" }).click();
  await signInOnHome(m, "3000000000002", "shared-pin-1");
  await m.locator("#cgwho").getByText("Mel Member").waitFor();
  await m.getByText("Only officials can change records").waitFor();
  await shot(m, "records-member");
  ok("a member who isn't an official sees their name and is told why nothing can be changed");

  const x = await open();
  await x.goto(`${RECORDS}/#pass=${"A".repeat(43)}`);
  await x.getByText("That sign-in has run out").waitFor();
  assert.equal(x.url(), `${RECORDS}/`);
  await x.goto("about:blank");
  await x.goto(`${RECORDS}/#officials`);
  await x.locator("#ofl").waitFor();
  ok("a pass this browser didn't ask for is refused, and the page's own addresses still work");
  assert.ok(!urls.some((u) => /pass=|\d{13}/.test(u)), "no pass or code in any address a server sees");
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
