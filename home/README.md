# CAP Home: `home.capgov.workers.dev`

The portal members sign in to. A Cloudflare Worker with its own D1 database (`cap-home`) that also reads the Cards database.

- `src/`: the modules as deployed. The original source was lost, so `worker.js`, the script and the styles are minified copies recovered from Cloudflare.
- `schema.sql`: the tables in `cap-home`.
- `test/`: API tests that use the real Cards schema from `../cards/migrations`, so a Cards change that Home can't read fails here.

Bindings: `DB` (cap-home), `CARDS_DB` (cap-cards), `CARDS` (the `cards` Worker) and the secret `SESSION_KEY`.

```bash
npm ci
```

```bash
npm test
```
