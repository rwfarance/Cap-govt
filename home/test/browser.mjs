// Sign in with CAP in a real browser: Home and Cards at their live addresses, served by the local Workers.
//   npm run test:browser
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CARDS, HOME, start } from "./setup.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { mf } = await start();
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
  await p.getByLabel("PIN", { exact: true }).fill(pin);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
};
let failed = false;
try {
  const code = "3000000000001";
  const made = await mf.dispatchFetch(`${CARDS}/api/cards`, { method: "POST", body: JSON.stringify({ code, full_name: "Shared Person", rank: "citizen", dob: "2001-02-03", registered: "2026-12-01", renewed: null, pin: "shared-pin-1" }) });
  assert.equal(made.status, 201);
  await mf.dispatchFetch(`${HOME}/api/me`);

  const p = await open();
  await p.goto(CARDS);
  await p.getByRole("button", { name: "Sign in with CAP" }).click();
  await p.getByText("Sign in to continue to CAP Cards.").waitFor();
  await signInOnHome(p, code, "wrong-pin-00");
  await p.locator("#pin-err").getByText("That PIN isn't right.").waitFor();
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/home-pin.png` });
  await p.getByLabel("PIN", { exact: true }).fill("shared-pin-1");
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.getByRole("heading", { name: "Shared Person's card" }).waitFor();
  assert.equal(p.url(), `${CARDS}/`);
  ok("Cards sends you to Home, and back signed in");

  await p.goto(HOME);
  await p.getByRole("heading", { name: /Shared\.$/ }).waitFor();
  ok("Home is signed in too");
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/home-member.png`, fullPage: true });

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
} catch (e) {
  failed = true;
  console.log("FAIL ", e.message, errors);
} finally {
  await browser.close();
  await mf.dispose();
}
process.exit(failed ? 1 : 0);
