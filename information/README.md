# Bureau of Information: `information.capgov.workers.dev`

News, a calendar, member mail and newsletters. A Cloudflare Worker with its own D1 database (`cap-information`). **Not live yet.**

- `src/worker.js`: the server. `src/seal.js`: encryption of messages and documents.
- `src/app.js`, `src/app.css`, `src/index.html`: the page.
- `src/preview.js`: a pretend server with sample content, only for `dist/preview.html`.
- `mail/`: a second, tiny Worker at `mail.capgov.workers.dev` that opens the Department of Mail. (`mail.information.capgov.workers.dev` isn't possible: a workers.dev name can't contain a dot.)

## Who can do what

| | Visitor | Approved member | Official of the desk |
|---|---|---|---|
| News, and dates marked for everyone | read | read | `news`: write |
| Other dates | | read | `news`: write |
| Newsletters | | read | `distribution`: write |
| Mail | | write to members | `mail`: deal with reports |

Sign-in is Home's (`../home/README.md`). Officials are rows in `staff`, tied to the card's permanent id and its PIN epoch. A card's rank gives no powers. There is no page to manage officials yet; add one by hand:

```sql
INSERT INTO staff (card_id, epoch, desks, added) VALUES ('<card_id>', '<epoch in pins>', 'news,distribution,mail', 0);
```

## Mail

- Members are found by name in the Cards database. Only the name and rank are shown.
- **Under 18.** Adults can't find members under 18 or start a conversation with them, but can answer. Officials with the `mail` desk can write to anyone. The rule is `mayWriteToAll` in `src/worker.js`.
- **Encryption.** Text, file names and files are stored encrypted (AES-256-GCM) with the secret `MAIL_KEY`. This isn't end-to-end encryption: whoever controls the Worker and its key can read messages. Names, times and file sizes aren't encrypted.
- **Reports.** Either member can block the other or report the conversation. Officials with the `mail` desk can read it only while a report is open, and never handle one about a conversation they are in, so there should be at least two of them.
- After a PIN reset the member's old conversations can't be opened.
- Documents: up to 4 in a message, 5 MB each, always downloaded and never shown as a page of this site. Records are shared as links, and only public ones.
- Messages of a deleted card stay with the other member. Nothing is deleted by itself.

## First deploy

1. `wrangler d1 create cap-information`, put its id in `wrangler.jsonc`, and apply `migrations/`.
2. Set the secret `MAIL_KEY` (`openssl rand -base64 32`) and keep a copy somewhere safe: without it no message can be read.
3. Deploy Home from this branch, because it must know this site, then this Worker, then `mail/`.
4. Add the officials, and add the site to the list on Home.

## Test

Run `npm ci` in `../cards` and `../home` first.

```bash
npm test
```

```bash
npm run test:browser
```
