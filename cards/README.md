# CAP Cards: `cards.capgov.workers.dev`

A card designer for Cap Government member cards. One Cloudflare Worker serves the page and a small JSON API backed by D1. Everything fits the Workers **Free** plan.

## What it does

| Who | How they get in | What they can do |
|---|---|---|
| Anyone | "Design a card" | Make a card: photo, full name, rank, date of birth, registration date, optional renewal date, 13-digit member number, PIN, email. Saving emails them a link and a code, and either one signs them in to that card. The card **waits for the master's approval**. |
| A member | Their 13-digit member number and their own PIN | See their own card, and whether it is waiting, approved or rejected; add or change their photo; change their PIN. |
| The master | The master member number, then the PIN | See every card, search and filter by rank and status, **approve or reject** new cards, edit, delete, reset a member's PIN, change the master PIN, and **download PDFs**. |

Only the master can download PDFs, and only of approved cards. Until a card is approved, its preview is stamped "NOT APPROVED YET" (or "NOT APPROVED" once rejected), so a screenshot can't pass for a valid card. Cards the master makes are approved at once. With an email, the member is sent their number and a starter PIN. Someone who makes a card on the public page signs in with the link or 6-digit code emailed to them, and until then the master is asked before approving it. Home keeps the addresses and sends the emails (`home/README.md`, "Emails").

### The card

- **Layout:** copied from the example print sheet (`CAP-member-card-print-letter.pdf`, made with ReportLab). It uses the same coordinates, colours and Helvetica, Helvetica-Bold and Courier-Bold.
- **Barcode:** the member number in Code 128 (Start C, digit pairs, Code B for an odd last digit). Any phone or USB scanner reads it.
- **Expiry:** 6 months after "Renewed on", or 6 months after registration if the card was never renewed. Day-of-month is clamped, so Aug 31 becomes Feb 28 or 29.
- **Age:** worked out on the day the card is shown or printed.
- **Ranks:** the app's 12 ranks, Founder · Tier I to Resident · Tier XII, with the app's dot colours.

### PDFs (master only)

- **Single card:** a Letter page with the card at exactly 3.375 × 2.125 in (CR80), centred 1.5 in from the top, with crop marks.
- **Download all:** 8 cards per Letter page (2 × 4), with crop marks in the margins.
- **Two versions of each:** with and without the **EURion** pattern. The pattern is 3 constellations of 5 green rings, about 1.6 mm per ring. The geometry comes from the owner's reference image. The spots were chosen so the rings never touch the photo, the rank pill, the barcode or any text.
  - At this size and count the pattern is mostly decorative. Copiers look for ~1 mm rings repeated across the whole page.
- **Printing:** print at **100% / Actual size**. Some copiers, scanners and image editors refuse files with the EURion pattern, which is why the plain version exists.

## Layout of this folder

| Path | What |
|---|---|
| `src/worker.ts` | The Worker: page, API, rate limits, security headers |
| `src/auth.ts` | Signed sign-in tokens (HMAC) and the PIN hash (PBKDF2) |
| `src/shared/` | Shared by the Worker and the page: ranks, dates, card rules, Code 128, font widths, card layout, EURion, PDF writer |
| `web/` | The page: `app.ts` (views), `canvas.ts` (preview), `photo.ts` (crop), `api.ts`, `index.html`, `style.css` |
| `scripts/build-web.mjs` | Bundles `web/` into `src/generated/assets.ts` (git-ignored), so the Worker is a single file |
| `scripts/pin-hash.mjs` | Prints the SQL that stores a PIN hash; reads the PIN from standard input |
| `migrations/` | D1 schema (`0001`); photos in their own table, name search key and daily totals (`0002`); card status for approval (`0003`); permanent card ids and members' PINs (`0004`); unverified cards (`0006`); photo links (`0007`) |
| `test/` | Unit and API tests (Vitest in the Workers runtime) |
| `e2e/` | Browser test (Playwright) and PDF checker (size, barcode, EURion) |

## Secrets and data

Never commit any of these: this repository is public.

| What | Where it lives |
|---|---|
| Master member number | Worker secret `ADMIN_CODE` |
| Token signing key | Worker secret `SESSION_KEY` (random) |
| Master PIN | Only as a salted PBKDF2 hash, in D1 table `meta`. Change it from the master view (at least 12 characters). Changing it signs out every other master session. |
| Members' PINs | Only as salted PBKDF2 hashes, in table `pins`, tied to the card's permanent `card_id` (never its number). Changing or resetting one ends its sessions. |
| Photos and birthdays | Only in the D1 database `cap-cards` |

A member number alone opens nothing: the PIN (at least 8 characters) is needed too. A card without a PIN, such as an older card or one whose PIN the master reset, lets whoever signs in first with its number choose one. The API keeps numbers out of URLs, allows 5 wrong PINs per card per 15 minutes, and limits each IP address (each /64 network for IPv6) to:

- 10 wrong numbers or PINs per 15 minutes;
- 20 new cards per day.

Every sign-in and every card a visitor tries to make counts as a try until it succeeds; a card refused by a limit stays counted. Once an address has 10 tries in 15 minutes it is refused before anything is written, so one address can't use up the Free plan's daily D1 quota by retrying. (Many addresses together still could: the Free plan offers no other per-visitor limit on a workers.dev site.)

Public cards together are limited to 300 a day and 40 MB of photos a day (a photo is at most 250 KB), and they stop altogether once the database reaches 400 MB, so sign-ins and the master's edits keep working on the Free plan's 500 MB. Photos are kept in their own table, so listing and searching cards never reads them.

## Photo reminders

A daily Claude scheduled task (4 PM Arizona time) emails each approved member whose card has no photo, from the Cap Government Gmail. Nothing on Cloudflare sends these. For each email it makes a random token, adds its SHA-256 to `photo_links` with the card's `card_id`, the PIN's `epoch` and an expiry 7 days ahead, and sends `https://cards.capgov.workers.dev/#photo=<token>`. The link signs the member in to their card, on the photo upload, as often as they like until it expires or the master resets the PIN. The addresses are in the sender's instructions, not in this repository.

## Run it locally

```bash
npm install
```

```bash
printf 'ADMIN_CODE=5550100200300\nSESSION_KEY=%s\n' "$(openssl rand -hex 32)" > .dev.vars
```

```bash
npx wrangler d1 migrations apply cap-cards --local
```

```bash
printf '%s' 'a-local-test-pin' | node scripts/pin-hash.mjs > /tmp/pin.sql && npx wrangler d1 execute cap-cards --local --file /tmp/pin.sql
```

```bash
npm run dev
```

Then open http://127.0.0.1:8787.

## Test

```bash
npm test
```

```bash
npm run typecheck
```

With `npm run dev` running (it starts a stand-in for Home, `test/home-stub.js`, where every emailed code is 123456):

```bash
ADMIN_CODE=5550100200300 PIN=a-local-test-pin node e2e/run.mjs
```

```bash
python3 e2e/check_pdf.py e2e/out
```

`check_pdf.py` needs `pip install pillow zxing-cpp` and poppler (`pdfinfo`, `pdftoppm`). If an earlier run locked you out, clear the local rate-limit tables:

```bash
npx wrangler d1 execute cap-cards --local --command "DELETE FROM fails; DELETE FROM made"
```

## Deploy

1. Create the D1 database `cap-cards` and put its id in `wrangler.jsonc`.
2. Apply the schema:

   ```bash
   npx wrangler d1 migrations apply cap-cards --remote
   ```

3. Set the master number:

   ```bash
   npx wrangler secret put ADMIN_CODE
   ```

4. Set the signing key:

   ```bash
   npx wrangler secret put SESSION_KEY
   ```

5. Store the PIN hash:

   ```bash
   printf '%s' 'the-pin' | node scripts/pin-hash.mjs > /tmp/pin.sql && npx wrangler d1 execute cap-cards --remote --file /tmp/pin.sql
   ```

6. Deploy:

   ```bash
   npm run deploy
   ```

The Worker is named `cards`. On the account's `capgov` workers.dev subdomain, that gives `https://cards.capgov.workers.dev`.
