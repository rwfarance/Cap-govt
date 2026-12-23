// New members' emails in a real browser: designing a card, the confirmation link, the reminder and the master's side.
//   npm run test:browser
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CARDS, HOME, MASTER, MASTER_PIN, start } from "./setup.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { mf, home } = await start();
const browser = await chromium.launch();
const errors = [];
const ok = (name) => console.log(`PASS  ${name}`);
const shot = async (p, name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
  await ctx.route("**/*", async (route) => {
    const q = route.request();
    if (!/\.capgov\.workers\.dev$/.test(new URL(q.url()).hostname)) return route.abort();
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
const mails = async () => (await home.prepare("SELECT * FROM outbox ORDER BY created").all()).results;
let failed = false;
try {
  const p = await open();
  await p.goto(CARDS);
  await p.getByRole("button", { name: /Design a card/i }).first().click();
  await p.getByLabel("Full name").fill("Jamie Tester");
  await p.getByLabel("Date of birth").fill("2001-02-03");
  await p.getByLabel("Choose a PIN or password").fill("jamie-pin-01");
  await p.getByLabel("Enter it again").fill("jamie-pin-01");
  await p.getByRole("button", { name: "Save card" }).click();
  await p.locator("#email-error").getByText("Enter an email address").waitFor();
  await p.locator("#f-email").fill("jamie@example.com");
  await shot(p, "cards-design");
  await p.getByRole("button", { name: "Save card" }).click();
  await p.getByText("Look for our email within about an hour").waitFor();
  const [mail] = await mails();
  assert.equal(mail.email, "jamie@example.com");
  ok("designing a card asks for an email and says what comes next");

  const m = await open();
  await m.goto(CARDS);
  await m.locator("#open-code, input[name=code]").first().fill(MASTER);
  await m.getByRole("button", { name: /Open|Continue/ }).first().click();
  await m.locator("#open-pin").fill(MASTER_PIN);
  await m.getByRole("button", { name: /Open|Continue|Sign in/ }).last().click().catch(() => {});
  const approve = m.getByRole("button", { name: "Approve", exact: true });
  await approve.waitFor();
  let asked = "";
  m.once("dialog", (d) => ((asked = d.message()), d.dismiss()));
  await approve.click();
  await m.waitForFunction(() => !document.querySelector("button[disabled]"));
  assert.match(asked, /hasn't confirmed their email/);
  assert.equal(await approve.count(), 1);
  ok("the master is asked before approving an unconfirmed member, and Cancel leaves the card waiting");

  const h = await open();
  await h.goto(HOME);
  await h.getByLabel("13-digit code").fill(/Code: (\d{13})/.exec(mail.body)[1]);
  await h.getByRole("button", { name: "Continue" }).click();
  await h.getByLabel("PIN or password", { exact: true }).fill("jamie-pin-01");
  await h.getByRole("button", { name: "Sign in", exact: true }).click();
  await h.getByRole("heading", { name: "Confirm your email" }).waitFor();
  await h.getByRole("button", { name: "Email me a new link" }).click();
  await h.getByText("within about an hour.", { exact: false }).last().waitFor();
  assert.equal((await mails()).length, 1);
  await shot(h, "home-reminder");
  ok("Home reminds a member who hasn't confirmed");

  const phone = await open();
  await phone.setViewportSize({ width: 390, height: 800 });
  await phone.goto(/https:\S+#confirm=\S+/.exec(mail.body)[0]);
  assert.equal(phone.url(), `${HOME}/`);
  await phone.getByRole("button", { name: "Confirm my email" }).click();
  await phone.getByText("Your email is confirmed.").waitFor();
  await shot(phone, "home-confirmed");
  await phone.getByRole("button", { name: "Continue to Home" }).click();
  await phone.getByRole("heading", { name: "Sign in" }).waitFor();
  await h.reload();
  await h.getByText("Your CAP account").waitFor();
  assert.equal(await h.getByRole("heading", { name: "Confirm your email" }).count(), 0);
  ok("the link confirms, on another device and without signing in");

  await approve.click();
  await m.getByText("Approved Jamie Tester's card.").waitFor();
  ok("then the master approves without being asked");

  await m.getByRole("button", { name: /New card/i }).first().click();
  await m.getByLabel("Full name").fill("Robin Tester");
  await m.getByLabel("Date of birth").fill("2001-02-03");
  await m.getByLabel("Member's email (optional)").fill("robin@example.com");
  await shot(m, "cards-master-new");
  await m.getByRole("button", { name: "Save card" }).click();
  await m.getByText("Their sign-in email will go to robin@example.com").waitFor();
  const last = (await mails()).at(-1);
  assert.match(last.body, /^Hello Robin Tester,[\s\S]*Starter PIN: \d{8}\n/);
  ok("a card the master makes emails its member a starter PIN");
  assert.deepEqual(errors, []);
} catch (err) {
  failed = true;
  console.error("FAIL", err);
} finally {
  await browser.close();
  await mf.dispose();
}
process.exit(failed ? 1 : 0);
