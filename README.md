# Citizen Vault on Cloudflare

This project moves the Base44 app `cap-govt.base44.app` to Cloudflare without its source code.

- **Frontend:** the original compiled bundle, mirrored into `public/` and served unchanged.
- **Backend:** a Cloudflare Worker that answers the same `/api/apps/<appId>/…` paths the bundled Base44 SDK calls, backed by D1 (database), R2 (files) and Durable Objects (calls).

The full migration plan (phases, owners, risks) is in [`docs/PLAN.md`](docs/PLAN.md).

**Also in this repository:** [`cards/`](cards/README.md), the member-card designer at `cards.capgov.workers.dev`. It is a separate Worker with its own D1 database. It designs CAP cards, opens them by member number, and gives the master login print-ready Letter PDFs with and without the EURion pattern.

## Status

| Phase | State |
|---|---|
| 1. Frontend mirrored (`public/`) | Done: 7 files, partner-API URL patched to this site |
| 1. Contract and behaviour specs (`docs/`) | Done and cross-checked (`docs/specs/_coverage-review.md`). Waiting on the owner's answers to 119 questions, each with a default |
| 2. Worker scaffold | Done: the UI runs locally, pixel-identical to Base44 on `/login` and `/signin`, with no requests to Base44 |
| 3–7. Data, auth, functions, files, calls | Not started. API calls answer "not available yet". The realtime socket already declines correctly |
| 8. Data export | Scripts ready in `scripts/export/` (the owner runs them); import checklist in `docs/specs/import.md` |

## Run locally

```bash
npm install
```

```bash
npm run dev
```

Then open http://127.0.0.1:8787. Pages render; signing in and data aren't wired up yet.

## Refresh the mirrored frontend

```bash
npm run mirror
```

This downloads the live bundle and every chunk it loads, then applies `scripts/patches.json`. The build fails if a required patch no longer matches.

## Never commit exported data

Base44 exports (CSV/NDJSON) contain members' personal data. Keep them in `data/` or `exports/`, which `.gitignore` excludes.

## Still needed from the owner

- `public/icons/logo.png` (180×180) and `public/icons/logo-og.png` (1200×630): save the app's logo there. The originals are on `media.base44.com`.
- The Phase 0 items in the plan: a Cloudflare account on Workers Paid, a domain for email, a Google OAuth client, and which Base44 app holds the real members.
