# Capital Government Records: `cap-records.capgov.workers.dev`

`src/worker.js` is the server, `src/index.html` the page and `src/shim.txt` the page's connection to the API. `lib-pdf*.txt` are the official pdf.js and pdf-lib files. The modules were recovered from Cloudflare on 2026-12-21 because the original build folder was lost; Sign in with CAP was added after that.

`node build.mjs` puts the modules to deploy in `dist/`: it fills in the hashes of the page's inline scripts and a new build id. The tests are in `../home/test/records*.mjs` and run the real Home, Cards and Records Workers together (`npm test` and `npm run test:browser` in `home/`).

Bindings: `DB` (cap-records), `CARDS_DB` (cap-cards, only read), `HOME` (service binding to the Worker `home`, entrypoint `Sso`) and the secrets `EDITOR_PASSCODE` and `SESSION_KEY`. Any redeploy must keep both secrets. The server adds missing tables and columns itself.

## Signing in

- **With CAP.** Home checks the member number and PIN and sends the member back with a single-use pass (`home/README.md`). The server then asks Home on every request, so signing out anywhere, a changed PIN or a withdrawn approval counts at once.
- **Who has powers.** An approved card that is connected to an official, and the card of an admin (`../home/README.md`: an approved founder an admin has vouched for), who is a Founder here. The rank alone gives nothing. Any other member just sees their name.
- **Connecting a card.** A Founder presses **Copy one-time link** on the Officials page. The official opens it, signs in with CAP and confirms. The link is then used up. One card belongs to one official. An admin can also set a card's permissions in the card database of the Bureau of Information, which makes its owner an official or, with none ticked, switches them off.
- **After a PIN reset** the card must be connected again with a new link, because whoever has the member number chooses the next PIN. Changing your own PIN keeps the connection.
- **The older ways** (an official's code, a permanent link, the recovery key) still work until every official has moved.

## Registration records, private records and printing

- **Registration records.** A Founder presses **Make registration records** on the Registry. Every CAP card that isn't rejected gets one unsigned draft with the name, rank and dates on the card. Member numbers and birth dates are never copied. The record's id comes from the card's permanent id, so pressing it again only adds new cards.
- **Officials only.** A record with `private: true` is left out of everything the server sends to anyone who isn't a signed-in official: the lists, its files, its earlier versions and the Notary book's lines that link to it. It is chosen when the record is made or filed. A Founder can change it later with **Make public** or **Make private** (`POST /api/visibility/:id`), and so can the Bureau of Information's admin sign-in, through the `Bureau` entrypoint. The change takes the record's earlier versions, files and Notary book lines with it, leaves the seal and the fingerprint as they are, and is written in the history. Copies people already saved can't be taken back. Registration records are always private.
- **Folders.** Officials who may draft or file press **New folder**; files ticked on the Registry can go straight in, and **Move to folder** moves them later. A record is in one folder at most. Which one is kept in the tables `folders` and `places`, never in the record, so moving a sealed record changes neither it nor its fingerprint. Deleting a folder keeps its records. The public sees a folder only while it holds a record they can see, and is never told about private records in it.
- **Printing.** Tick records on the Registry and press **Print selected**. Drafted records print as text and filed PDFs as page images, in one print job.
