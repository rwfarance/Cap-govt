# CAP Home: `home.capgov.workers.dev`

The portal members sign in to. A Cloudflare Worker with its own D1 database (`cap-home`) that also reads the Cards database.

Everyone signs in here once, with their CAP code and their PIN or password. A card has one such secret: setting a password on Home (`POST /api/password`, saved by Cards) replaces the PIN, and keeps `pin_epoch`. Other CAP sites send people to Home, which sends them back with a pass.

- `src/worker.js`: the server, and the `Sso` entrypoint other CAP Workers use through a service binding. It isn't reachable from the web.
- `src/app.js`, `src/app.css`: the page. Recovered from the live site after the original source was lost, so most names in them are still minified.
- `migrations/`: the tables in `cap-home`.
- `build.mjs`: puts the modules to deploy in `dist/`. It bundles the page with the card drawing from `../cards`, so a card opened from a photo looks the same as in CAP Cards. Redeploy Home when that drawing changes.
- `test/`: Home and the real Cards and Records Workers run together.

## How a sign-in is carried to another site

1. The site makes a random `verifier`, keeps it in the tab, and opens `home…/#to=<site>&c=<sha256 of the verifier>`.
2. Once the member is signed in, Home sends the browser to `<site>/#pass=<pass>`. The pass works once, for 60 seconds. It travels in the fragment, so it reaches no server log.
3. The site's Worker calls `HOME.redeem(site, pass, verifier)` and keeps the `ref` it gets.
4. On every request the site calls `HOME.check(site, ref)`. Signing out anywhere, changing or resetting the PIN, or deleting the card ends it at once.

`check` also says whether the card is approved. Give powers to approved cards only.

`pin_epoch` changes when the master resets a PIN, but not when the member changes it. Whoever has the member number chooses the PIN after a reset, so a site that gives a card special powers must tie them to `pin_epoch` as well (Government Records does).

Never give powers for a card's `rank`: anyone can choose any rank when they make a card. Tie them to `card_id`, not to the code, which can be changed or reused.

Bindings: `DB` (cap-home), `CARDS_DB` (cap-cards) and `CARDS` (the `cards` Worker). Cards must be deployed, with its migrations up to 0005, before Home is of any use; but Home must exist with its `Sso` entrypoint before Cards can bind to it, so on a first deploy upload Home and then Cards straight after.

## The Information tab

Members write their contact details there (`contacts` in `cap-home`). Many members are under 18, so the details are returned only to the member who wrote them, never by an admin route or by `Sso`. (An email the office sends stays in its Gmail, so it can see that address.) Clearing every box deletes the row. After a PIN reset the old details are no longer shown, and they are erased, like those of deleted cards, as members sign in.

## Emails

Cards calls `Sso.welcome` for each new card with an email. Home saves the address as the member's contact and puts their sign-in email in `outbox` (`cap-home`), with a link that confirms the address (`/#confirm=<token>`, 7 days). A card the master makes with an email gets a random starter PIN, told only in that email. A card made on the public page needs an email, and its email repeats neither the PIN nor the name, because anyone can type any address there. A changed email is confirmed again. Limits: 3 emails a day per address, 5 per card, 100 in all.

**Nothing on Cloudflare sends these.** An hourly Claude scheduled task sends them from the Cap Government Gmail:

1. Claim: `UPDATE outbox SET claimed = <now ms> WHERE sent IS NULL AND (claimed IS NULL OR claimed < <now - 3 hours>) RETURNING id, email, subject, body`
2. Send each `body` as plain text, exactly as written, to its `email` only.
3. After each one: `UPDATE outbox SET sent = <now ms>, body = '' WHERE id = ?`, so no starter PIN stays in the database.

Rows are erased after 7 days, sent or not. If the task stops, members keep seeing the reminder on Home and nothing else breaks.

## Test

Run `npm ci` in `../cards` and here first.

```bash
npm test
```

```bash
npm run test:browser
```
