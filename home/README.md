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

The master login is carried only to the Bureau of Information, where `check` returns `{master, until}` and no card.

**Admin cards.** Every approved founder's card is an admin: it opens what the master login opens, on Home, the Bureau of Information, CAP Cards and Government Records (there `check` says `admin: true`). The rank alone isn't enough, because anyone can choose it for a new card. The card must also be in the table `admins` (`migrations/0005`) with the epoch of its present PIN, so a PIN reset ends it. `Sso.trustFounder` puts it there:

- by itself when an admin approves a founder's card, makes one, or gives a card the rank;
- after a PIN reset, or for a founder who chose a PIN later, when an admin presses **Turn on admin tools** in the Bureau's card database, once they have checked who chose the PIN;
- by itself for the card whose number is the master number (`ADMIN_CODE` on Cards), when it is opened with the master PIN. That number and PIN then open the card and the admin tools together, and changing the PIN on Home changes the master PIN.

Changing the rank ends it at once.

`check` also says whether the card is approved. Give powers to approved cards only.

`pin_epoch` changes when the master resets a PIN, but not when the member changes it. Whoever has the member number chooses the PIN after a reset, so a site that gives a card special powers must tie them to `pin_epoch` as well (Government Records does).

Never give powers for a card's `rank`: anyone can choose any rank when they make a card. Tie them to `card_id`, not to the code, which can be changed or reused.

Bindings: `DB` (cap-home), `CARDS_DB` (cap-cards) and `CARDS` (the `cards` Worker). Cards must be deployed, with its migrations up to 0006, before Home is of any use; but Home must exist with its `Sso` entrypoint before Cards can bind to it, so on a first deploy upload Home and then Cards straight after.

## The Information tab

Members write their contact details there (`contacts` in `cap-home`). Many members are under 18, so the details are private unless the member ticks **Let the Founders see this so they can contact me** (`contacts.shared`, `migrations/0006`). Details saved before there was a choice stay private until their owner ticks it.

The phone number is also shown to people with the member's text link, if they turned it on ("Contact links" below). Otherwise only `Sso.sharedContacts` returns shared details, only to a site with `master`, and only for an admin's sign-in. Someone under 18 is left out unless the Founder asking is under 18 too; the master login counts as an adult. The Bureau of Information shows them on its Contacts page.

(An email the office sends stays in its Gmail, so it can see that address.) Clearing every box deletes the row. After a PIN reset the old details are no longer shown, and they are erased, like those of deleted cards, as members sign in.

## Contact links

Every approved member has two links to give out, shown with a Copy button on Home and in the Bureau's Mail (`contact_links` in `cap-home`, `migrations/0007`):

- **Mail link**, `mail.capgov.workers.dev/to/<link>`: opens Mail with a message to them.
- **Text link**, `mail.capgov.workers.dev/text/<link>`: the visitor types a message, and it opens in their own texting app, addressed to the member's phone. Off until the member ticks **Let people text my phone**, because it shows the number. Nothing is sent from the site.

Both ask for a sign-in and an approved card, so a link that gets around shows nothing by itself. The two have different codes, so the mail link never leads to the number. **Get new links** ends the old ones, and so do a PIN reset and a deleted card. Removing the phone number turns the text link off.

**Under 18.** The mail link follows the rule of Mail: an adult can't start a conversation with someone under 18, link or not, unless they are an official of the Department of Mail. The number of someone under 18 is shown only to members under 18, with no exception. A refused link gives the same answer as one that doesn't exist.

`Sso.linkOwner` and `Sso.linkPhone` answer the Bureau, and `Sso.myLinks` gives it the member's own links.

## Emails

Home sends them itself, at once, from the Cap Government Gmail (`src/smtp.js`). Cards asks for them through `Sso`. Nothing is sent later or on a schedule: one email per new account, and another only when somebody presses a button.

| When | What the email has | The link |
|---|---|---|
| Someone makes a card on the public page | A link, a 6-digit code and their member number. Not the PIN or the name, because anyone can type any address there | `/#verify=`: signs them in. Link and code last 1 hour |
| The master makes a card with an email | Their code and a random starter PIN, told nowhere else | `/#confirm=`: confirms the address, 7 days |
| A member changes their email | Nothing secret | `/#confirm=` |

Until the link is opened or the code typed, a public card is `unverified` (table `cards`) and its PIN alone doesn't sign in. If the email can't be sent, the card isn't made. The master approving the card or resetting its PIN also ends `unverified`. The link can be opened again within its hour, because some mail services open links first to check them. Five wrong codes end a code.

Limits per day: 3 emails to one address, 5 for one card, 100 in all. `emails_sent` keeps the addresses for a day to count them. Emails, links and codes aren't stored; links and codes are kept as hashes.

Secrets on the Worker: `GMAIL_USER` (the address) and `GMAIL_APP_PASSWORD`, a Google [app password](https://support.google.com/accounts/answer/185833), which needs 2-Step Verification on that account. Without them no public card can be made.

First deploy: `cards/migrations/0006` on `cap-cards` and `migrations/0004` on `cap-home`, then the two secrets and Home, then Cards.

## Test

Run `npm ci` in `../cards` and here first.

```bash
npm test
```

```bash
npm run test:browser
```
