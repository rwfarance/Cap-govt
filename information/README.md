# Bureau of Information: `information.capgov.workers.dev`

News, the public documents of Government Records, a calendar, member mail, newsletters and the admin's card database. A Cloudflare Worker with its own D1 database (`cap-information`). Live since December 24, 2026.

- `src/worker.js`: the server. `src/seal.js`: encryption of messages and documents.
- `src/app.js`, `src/app.css`, `src/index.html`: the page.
- `src/preview.js`: a pretend server with sample content, only for `dist/preview.html`.
- `mail/`: a second, tiny Worker at `mail.capgov.workers.dev` that opens the Department of Mail and the links members give out. (`mail.information.capgov.workers.dev` isn't possible: a workers.dev name can't contain a dot.)

## Who can do what

| | Visitor | Approved member | Official of the desk |
|---|---|---|---|
| News, and dates marked for everyone | read | read | `news`: write |
| Other dates | | read | `news`: write |
| Newsletters | | read | `distribution`: write |
| Mail | | write to members | `mail`: deal with reports |

Sign-in is Home's (`../home/README.md`). Officials are rows in `staff`, tied to the card's permanent id and its PIN epoch. A card's rank gives no powers.

**The admin sign-in** is the master login of CAP Cards, which Home carries only to this site. It has every desk, sets everyone's permissions and is the only one that can open the card database (every card, with photo, number and birth date). It also sees the private documents of Government Records and can make a document public or private (the `Bureau` entrypoint of `cap-records`, which must be deployed first). It has no card, so it can't use mail. A founder's card (`../home/README.md`) opens the same and keeps its own mail; the rule about under-18s still holds for it.

**Permissions** are set under each card in the card database: the departments of this site (`staff`), and what the member may do in Government Records (its `officials`, through its `Bureau` entrypoint). Both are tied to the card's present PIN.

**CAP Cards is shown here too**, under `/cards/`: the same pages and API as `cards.capgov.workers.dev`, through the `Bureau` entrypoint of the `cards` Worker, with this site's sign-in. The variable `MOVED_TO` = `https://information.capgov.workers.dev/cards/` on `cards` makes the old address open here: keep it when you deploy Cards. **Never delete the `cards` Worker or its database**: Home checks every PIN with it, and all the cards are in it.

## Contacts

Admins see how to contact the members who agreed to it on Home's Information tab, and can pass a member on to another Founder. Home keeps the details and decides who may see them (`Sso.sharedContacts`, `../home/README.md`), so deploy Home first.

- Passing on sends a mail message with the member's name and a link, never the details. They are asked for again when the link is opened, so nothing is left behind when a member stops sharing or their PIN is reset.
- Only an admin can pass a member on, and only to another approved Founder with admin tools.
- **Under 18.** They are listed only for Founders under 18, and can be passed on only between them.

## Mail

- **Links.** `#to-<link>` opens a conversation with the member who gave out the link, and `#text-<link>` a page to write them a text message. `mail/` turns the short addresses into these. Home makes the links and says whose they are (`../home/README.md`, "Contact links"), so deploy Home first, with its migration 0007, then this site, then `mail/`.
- Members are found by name in the Cards database. Only the name and rank are shown.
- **Under 18.** Adults can't find members under 18 or start a conversation with them, but can answer. Officials with the `mail` desk can write to anyone. The rule is `mayWriteToAll` in `src/worker.js`.
- **Encryption.** Text, file names and files are stored encrypted (AES-256-GCM) with the secret `MAIL_KEY`. This isn't end-to-end encryption: whoever controls the Worker and its key can read messages. Names, times and file sizes aren't encrypted.
- **Reports.** Either member can block the other or report the conversation. Officials with the `mail` desk can read it only while a report is open, and never handle one about a conversation they are in. The admin sign-in sees every open report.
- After a PIN reset the member's old conversations can't be opened.
- Documents: up to 4 in a message, 5 MB each, always downloaded and never shown as a page of this site. Records are shared as links, and only public ones.
- Messages of a deleted card stay with the other member. Nothing is deleted by itself.

## First deploy (done)

1. `wrangler d1 create cap-information`, put its id in `wrangler.jsonc`, and apply `migrations/`.
2. Set the secret `MAIL_KEY` (`openssl rand -base64 32`) and keep it on every later deploy: without it no message can be read. Cloudflare holds the only copy, so never delete this Worker.
3. Deploy Home and Cards from this branch, because they must know this site, then this Worker, then `mail/`.
4. Sign in with the master login, open **Cards** and choose the officials. Add the site to the list on Home.

## Test

Run `npm ci` in `../cards` and `../home` first.

```bash
npm test
```

```bash
npm run test:browser
```
