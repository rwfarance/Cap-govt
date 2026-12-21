# Capital Government Records: `cap-records.capgov.workers.dev`

`src/` holds the modules as deployed on 2026-12-21, recovered from Cloudflare because the original build folder was lost. `worker.js` is the server, `index.html` the page and `shim.txt` the page's connection to the API. `lib-pdf*.txt` are the official pdf.js and pdf-lib files.

Bindings: `DB` (cap-records) and the secrets `EDITOR_PASSCODE` and `SESSION_KEY`. Any redeploy must keep both secrets.
