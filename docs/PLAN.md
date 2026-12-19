# Plan: Move "Citizen Vault (Copy)" from Base44 to Cloudflare

## Decision: free forever (owner, 2026-12-19)

The owner chose to run on Cloudflare's **free plans only, with no payment card**. This overrides anything below that assumes Workers Paid, a domain, email or R2.

| Area | Free-forever choice | Why (Cloudflare Free-plan limit) |
|---|---|---|
| Hosting | Workers Free on `cap-vault.<subdomain>.workers.dev` | — |
| Sign-in | **Google only**, through Better Auth's Google provider, with Base44-shaped endpoints. `/auth/login`, `/auth/register`, `/auth/verify-otp`, `/auth/resend-otp`, `/auth/reset-password-request` and `/auth/reset-password` answer 400 `{error:"Please use Continue with Google."}`. No lazy password migration. Imported users are matched by verified Google email (Base44 ids kept). | Password hashing doesn't fit in 10 ms of CPU per request |
| Email | None: no domain, no email provider | Email Sending on Free reaches only verified addresses in the owner's account |
| Files | **Workers KV** (1 GB, 25 MiB values) behind the same `/media/public/*` and `/media/private/*?exp=&sig=` URLs, in place of R2 | R2 needs a card on file |
| Calls | `CallRoom` Durable Object on SQLite-backed storage (available on Free) | — |
| Schedules | No Cron Trigger (assessments only by button, consolidated Q32 default) | — |
| Budget | 100,000 requests/day. Chat polling (every 2 s, about 1,800/hour per open tab) is the main consumer. Keep every handler cheap: 10 ms CPU, 50 D1 queries per request. | Free daily request cap |

**Upgrade path:** Workers Paid ($5/month) plus a domain can be switched on later without a rebuild. That turns email/password sign-in, OTP and reset emails, R2 and the lazy password migration back on.

**Owner guide:** the setup steps are in the Claude Doc "Citizen Vault migration: your step-by-step setup".

**Questions now moot:** Q2, Q6, Q7, Q9 and Q10 in the questions sheet (passwords and email).

## Status (2026-12-19)

- Pushed to GitHub: `rwfarance/Cap-govt` (`main`). The repository is public by the owner's choice; never commit exports, keys or secrets.
- Done: Phases 1–2 and Phase 8 prep (mirrored frontend, Worker scaffold, specs in `docs/`, export scripts).
- Waiting on the owner: Key answers in the questions sheet, a free Cloudflare account, a workers.dev subdomain, a Google OAuth client, the real-members app, CSV exports and the logo. The next build session starts at Phase 3.

## Context
- **What exists:** `https://cap-govt.base44.app` (Base44 app id `6ac421a97b16077abb520671`, workspace on the **Free** plan). It is a member registry for the fictional "Cap Government":
  - member cards (13-digit member codes, PDF download, photo)
  - 12 ranks, Founder down to Resident
  - Cap Cash balances with a ledger, renewals and a monthly % assessment
  - balance requests and reviews; institutions (government/school/agency/bank) with their own balances
  - a document vault with private uploads
  - chat areas with ranks, stage passes and bans, plus voice/video/screen-share calls
  - "linked websites" that change balances through an API key
- **Goal (decided):** a **full migration**: frontend, data, logins, files, chat and calls all on Cloudflare, then Base44 is cancelled. **Real users and data move.** Start on a free `*.workers.dev` address.
- **Constraint (decided):** no source-code export (it needs a paid Base44 plan), so we **rebuild without source**.
- **Found during planning (shapes everything below):**
  1. **The live frontend can be reused as-is.** The compiled bundle (`/assets/index-DzLh3DQ7.js`) talks only to its own origin (`serverUrl: ''` → `/api/apps/{appId}/...`). A Cloudflare Worker that answers those same paths runs the *exact* current UI with zero frontend changes.
  2. **The bundle shows the whole backend contract.**
     - 10 entities, and the operations each uses:
       - Member: list, filter, get, count, aggregate
       - LedgerEntry: list, filter, count
       - BalanceRequest: filter, count
       - Institution: list, count
       - InstitutionEntry: list
       - Document: filter, aggregate
       - TrustedSite: list, create, update, delete
       - Promotion: count
       - ChatArea: count
       - ChatMessage: filter, subscribe
     - Filters are equality-only (`member_id`, `status`, `user_id`, `area_id`), with sort `-created_date`, limit, cursor, and `aggregate({groupBy})`.
     - 4 functions with about 25 actions:
       - `portalAction`: enroll, openingGrant, orderCard, photo, rank, renew, accrue, assess, balance, request, review, reviewRequest, roster, documents, submit
       - `chatAction`: list, get, create, post, direct, moderation, promotions, setStagePass
       - `institutionAction`: list, create, balance
       - `codeLogin`: lookup
     - The partner API `siteBalanceApi`: `POST`, header `x-api-key: cap_…`, body `{member_code, balance | change, note}`.
     - File integrations: `UploadPublicFile` (photos), `UploadPrivateFile` and `CreateFileSignedUrl` (documents).
     - Auth: email/password, register with OTP, reset, Google, `setToken`.
     - The `CallRoom` actor: browser-to-browser WebRTC, STUN only, coordinated through a `partysocket` WebSocket opened after `/actors/CallRoom/connection-token`.
  3. **Hidden logic must be reconstructed.** Exact formulas, permission checks and code generation run on Base44's servers. The UI text gives most of the rules: the 50 CAP renewal fee, a % assessment every 30 days, "Managed by a Treasurer or above", "only ban someone ranked below you", a default renewal 6 months after enrolment, and the 12-rank table. The gaps get written up as specs you confirm.
  4. **The live app is partly down right now.** Its functions return HTTP 402 "integration credits limit reached" (Free plan, about 100 credits a month). So:
     - Enrolment, balances, chat and code login are failing for users until the credits reset, which makes the move more urgent.
     - Side-by-side behaviour testing against the live app is limited.
     - **Private document downloads during export need credits** (see Phase 8).
  5. **Email needs a domain.** Neither Cloudflare Email Sending nor any third-party sender can send from `workers.dev`, and OTP and password-reset emails are essential once users move. So we **buy a cheap domain** (about $10/yr, Cloudflare Registrar). It is needed for email at minimum, even if the app stays on workers.dev.
  6. **The copy is still tied to the original.** The bundle hard-codes the partner API as `https://cap-vault.base44.app/functions/siteBalanceApi`, the *original* app. So partner sites may be changing the *other* app's data. To confirm in Phase 0.

## Approach: two stages
- **Stage A (this plan, up to cutover):** use the original compiled frontend unchanged on Cloudflare, plus our own Base44-compatible backend.
  - A Worker serves the mirrored frontend as static assets.
  - Behind the same URL paths, it implements only the Base44 API subset the bundle uses, backed by D1 (database), R2 (files) and Durable Objects (calls, optional live chat).
  - Business logic is written fresh as typed, tested TypeScript.
  - No proxy-to-Base44 phase: we build, rehearse against exported data, then do one cutover.
- **Stage B (after cutover, optional):** rebuild readable React source from the bundle, page by page, so the UI can be changed easily. Add TURN for calls, instant chat and a custom domain. Not needed to leave Base44.

## Target architecture (one Worker: `cap-vault`)
| Base44 piece | Cloudflare replacement |
|---|---|
| Hosting / SPA | Workers Static Assets: `not_found_handling: "single-page-application"`, `run_worker_first: ["/api/*", "/functions/*", "/parties/*", "/ws-user-apps/*", "/media/*"]` |
| Entities | **D1**, one typed table per entity, with Base44 ids kept as primary keys, envelope columns (`id`, `created_date`, `updated_date`, `created_by`, `created_by_id`), integer money and an `extra` JSON column. Uses Drizzle schema and migrations. |
| Entity permissions (RLS) | An explicit per-entity policy module (rank and ownership), enforced in SQL `WHERE` clauses and covered by tests. Base44's default is allow-all, so nothing is copied blindly. |
| Backend functions | Hono routes `POST /api/apps/:appId/functions/:name` that dispatch on `action`. Money changes use a single conditional `UPDATE` plus a ledger insert in `db.batch()`. |
| Partner API | `POST /functions/siteBalanceApi`, with the `x-api-key` checked against TrustedSite, CORS limited to the linked origin, and a rate limit |
| Auth | **Better Auth** on D1: email+password, email OTP, Google and the admin plugin. It sits behind Base44-shaped endpoints that mint a Bearer JWT tied to a revocable D1 session. |
| Password carry-over | Lazy migration: on a user's first login, the password is checked once against Base44's `/auth/login` and re-hashed locally. Email OTP or reset is the fallback. |
| Files | **R2** private bucket. Upload endpoints are compatible with Base44's. Public files are served from `/media/public/*`; private files use HMAC-signed `/media/private/*?exp=&sig=` URLs. |
| Calls | **Durable Object `CallRoom`** (partyserver), using the same message protocol: `you`, `denied`, `callers`, `signal`, `leave` |
| Live chat | The UI already polls every 2 s, so it works as-is. Optional: a socket.io-compatible Durable Object hub. |
| Email | Cloudflare Email Sending (`send_email` binding) from `mail.<domain>`, with a pluggable provider (Resend as fallback) |
| Schedules | A Cron Trigger (daily, idempotent) for due assessments, if confirmed in Phase 1 |
| Ops | Workers Paid ($5/mo, required), Workers Logs, Workers Builds from GitHub, separate staging and production environments |

## Repo layout (new private GitHub repo, e.g. `cap-vault-cloudflare`)
- `wrangler.jsonc`: assets, D1 `DB`, R2 `FILES`, Durable Objects `CALL_ROOM` (and `CHAT_HUB`), `send_email`, cron, `env.staging`
- `public/`: the mirrored frontend (`index.html` cleaned of Base44 analytics, visitor tracking, demo banner and consent hooks, with `<meta name="base44-analytics" content="off">`), `assets/*` (every chunk, including the jspdf and html2canvas lazy chunks), `manifest.json`, logo
- `scripts/mirror-frontend.mjs` + `scripts/patches.json`: download the bundle and its chunks, then apply small string patches (the partner-API URL, later the ICE servers)
- `scripts/export/*.ts`: Base44 export scripts **you** run with `base44 exec`
- `scripts/import/*`: CSV/NDJSON → SQL batches; files → R2; URL rewrite map
- `src/index.ts`: the Hono app, `scheduled()`, Durable Object exports
- `src/compat/`: the Base44 wire contract: `entities.ts`, `auth.ts`, `integrations.ts`, `functions.ts`, `actors.ts`, `app.ts` (public-settings, app-logs/analytics → 204)
- `src/domain/`: `ranks.ts` (the 12-rank table copied from the bundle), `members.ts`, `ledger.ts`, `assessments.ts`, `documents.ts`, `institutions.ts`, `chat.ts`, `partnerSites.ts`
- `src/functions/`: `portalAction.ts`, `chatAction.ts`, `institutionAction.ts`, `codeLogin.ts`, `siteBalanceApi.ts`
- `src/policy/`, `src/db/schema.ts`, `migrations/`, `src/do/CallRoom.ts`, `src/auth/*`, `src/email/*`
- `docs/contract.md` (every SDK call → endpoint → request/response shape), `docs/specs/<function>.md` (rebuilt behaviour for you to review)
- `test/`: vitest + `@cloudflare/vitest-pool-workers` (contract, policy and money tests); Playwright e2e against staging

Reference material (MIT, read-only): `@base44/sdk@0.8.67` source for exact wire shapes, and the `base44` CLI's local dev server (entity queries, RLS evaluator, auth routes).

## Phases (owner in brackets)

### Phase 0: Accounts and decisions (1–2 days)
1. [You] Create a Cloudflare account and turn on **Workers Paid ($5/mo)** and R2 (R2 needs a card on file).
2. [You] **Buy a domain** on Cloudflare Registrar, used for email (`mail.<domain>`). Recommended: also attach `app.<domain>` to the Worker from day one. That avoids a second address change and re-login later, plus Google OAuth trouble with workers.dev. Otherwise launch on workers.dev as chosen.
3. [You] Create a Google OAuth client (Google Cloud console) with redirect `https://<host>/api/auth/callback/google`, so Google sign-in keeps working.
4. [You] Confirm which app holds the real members: `cap-govt` (this one) or the original `cap-vault`. Say whether any partner websites call the balance API today, and which ones.
5. [Claude] Create the GitHub repo (you approve its creation). [You] Install Deno and the Base44 CLI on your computer, then run `npx base44 login`.

### Phase 1: Inventory and rebuilt specs (3–5 days)
1. [Claude] Mirror the frontend into `public/` and write `docs/contract.md`. That means every call in the bundle, with exact shapes taken from the SDK 0.8.67 source, including these traps:
   - positional `list()`/`filter()` default to 5,000 rows
   - `count()` returns `{count}`
   - `aggregate` returns `{rows}`
   - `functions.invoke` returns an axios-style `{data}`, and the UI reads `e.response.data.error`
2. [You] On the Base44 dashboard: Data → export CSV for **every table, plus Users**, and upload the files here. They give the field lists and record counts. Don't commit them to git, because they contain personal data.
3. [Claude] Write `docs/specs/<function>.md` for each action: inputs, the response fields the UI reads, the rule, who may call it (rank), side effects (ledger lines), and **open questions**. Examples: the assessment %, the opening grant amount, how CAP codes are generated, the stage-pass fee, what `promotions` and `direct` do, and whether assessments ran on a schedule.
4. [You] Review the specs and answer the open questions. **This is the main accuracy step, given there is no source.**
5. [Claude] Draft the per-entity permissions matrix (who can read and write each table by rank and ownership) for you to approve.

### Phase 2: Scaffold and infrastructure (1–2 days)
- [Claude] Set up `wrangler.jsonc`, D1 and R2 for staging and production, the Durable Object classes, secrets (`JWT_SECRET`, `FILE_SIGNING_SECRET`, `GOOGLE_*`, `BETTER_AUTH_SECRET`), Workers Builds CI (main → production, PRs → preview against staging), and observability.
- [Claude] Serve the mirrored UI and add stub compat endpoints.
- **Done when:** the staging workers.dev URL renders the same as Base44 and the browser makes **no requests to any base44 host**.

### Phase 3: Data layer (3–4 days)
- Drizzle schema for the 10 entities, users and the Better Auth tables, with indexes for every filter used:
  - `ledger(member_id, created_date)`
  - `documents(member_id, status, created_date)`
  - `balance_requests(status)`
  - `members(user_id)`, `members(member_code UNIQUE)`
  - `chat_messages(area_id, created_date)`
- Compat entity endpoints for exactly the operations listed above: an opaque cursor of (sort value, id), `count`, `aggregate groupBy`, and admin-only TrustedSite CRUD. Policy filters go into SQL.

### Phase 4: Auth (3–4 days)
- Better Auth (emailAndPassword, emailOTP, Google, admin plugin), wrapped in the Base44 endpoints:
  - `/auth/login`, `/auth/register`, `/auth/verify-otp`, `/auth/resend-otp`, `/auth/reset-password-request`, `/auth/reset-password`
  - `GET`/`PUT /entities/User/me`
  - provider login redirect, which returns `?access_token=`
  - `/api/apps/auth/logout`
- JWTs are signed with jose and checked against D1 sessions, so they can be revoked.
- Lazy password migration through Base44 `/auth/login`, for as long as Base44 stays published. Mention it in the privacy notice.
- Email templates for OTP and reset, sent through `send_email`. Rate limits on all auth endpoints and on `codeLogin` (it looks members up by code, so it must not allow enumeration).

### Phase 5: Business logic (1.5–2 weeks)
- Build all the actions from the approved specs:
  - **Money:** integer amounts, conditional updates (`… SET balance = balance - ? WHERE id = ? AND balance >= ?`, then check `meta.changes`), always paired with a ledger row in one `batch()`.
  - **Idempotency:** `accrue`, `assess` and `renew` are keyed by member and period, so repeats are harmless (`accrue` runs every time a member's page loads).
- Partner API `siteBalanceApi`: patch the hard-coded URL in the bundle to the new host. Keep the existing `cap_…` keys, encrypted at rest.
- Cron Trigger for assessments, if confirmed.

### Phase 6: Files (2 days)
- `UploadPublicFile`: images only, under 5 MB (same as the UI's check), returns `file_url`.
- `UploadPrivateFile`: returns an `r2:` `file_uri`.
- `CreateFileSignedUrl`: an HMAC URL valid 60–3600 s, issued only if the caller owns the file or is Archivist or above.

### Phase 7: Calls and live chat (3–5 days)
- `CallRoom` Durable Object implementing the protocol seen in the bundle: listen and presence connections, seats, `signal` relay for offer/answer/candidate, `denied` reasons, rank and area gating, stage passes, and the "closed by Treasurer" state.
- `/actors/CallRoom/connection-token` returns `{websocket_url, token}`.
- Keep STUN-only as today. Cloudflare Realtime TURN comes in Stage B.
- Chat works through the existing 2 s polling. A socket.io-compatible hub is optional; without one, the `/ws-user-apps/*` path just declines the connection.

### Phase 8: Data migration (rehearsal ×2, then final)
1. [You] Run `scripts/export/export-entities.ts` with `base44 exec --privileged --data-env prod`, SDK pinned to 0.8.67. It writes NDJSON per table (User included), with ids and `created_by_id` kept. If exec is refused on the Free plan, we use the CSVs.
2. **Files:**
   - Public photo URLs download directly.
   - **Private documents need one `CreateFileSignedUrl` per file, which uses integration credits** (currently exhausted). Run it right after the monthly credit reset. If there are more documents than credits, take **Base44 Starter for one month (about $20)** for the export window.
3. [Claude] Transform and load: SQL batches via `wrangler d1 execute --remote --file` (staging first), files to R2, then rewrite `photo_url` and `file_uri` using a mapping table.
4. **Reconcile:**
   - record counts match the CSVs for every table
   - the total of all balances and each member's ledger total agree
   - every file reference resolves
   - 20 records spot-checked against Base44

### Phase 9: Test and harden (3–4 days)
- Contract, policy and money unit tests, including concurrent balance changes.
- Playwright on staging with seeded users at several ranks, covering:
  - register with OTP, login (lazy password), Google, forgot password
  - enrol, then CAP code login and the `/c/:code` card page; card PDF download; photo upload
  - document upload and download
  - balance request and review; renewal and assessments
  - institutions
  - chat: post, ban, stage pass
  - a two-browser call
  - the partner API via `curl` (set, change, read, wrong key, wrong origin)
- Security pass: CSP `connect-src 'self'`, no base44 hosts, rate limits, secrets.

### Phase 10: Cutover (1 day + 72 h of close monitoring)
- **T-7d:** [You] use the Base44 editor's AI chat (Free plan message credits) to add a "We're moving on <date>" banner, and tell partner sites the new API URL.
- **T0:**
  1. Freeze writes on Base44. Add a maintenance flag through the editor chat; most writes already fail with the 402.
  2. Final export, then import and reconcile.
  3. Smoke test on production.
  4. Publish the Base44 redirect: `window.location.replace(NEW_ORIGIN + location.pathname + location.search)`, placed before any login check, plus a canonical link.
- **Rollback:** within 24–48 h, unpublish the redirect. After that, fix forward.
- Keep the Base44 app published (Free plan) with the redirect for 60–90 days; lazy password migration works during this window. Then take a final CSV archive, delete the app, and cancel.

### Stage B (after cutover, optional)
- Rebuild readable React source from the bundle (shadcn/ui and Tailwind, same CSS) behind the same API.
- Then add TURN for calls, WebSocket chat and the custom domain.

## Verification (end to end)
- **Parity:** screenshot-diff each route (`/`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/request`, `/signin`, `/c/:code`) between Base44 and staging, at desktop and mobile sizes.
- **Contract:** each endpoint in `docs/contract.md` has a test asserting the response shape the bundle reads.
- **Data:** a reconciliation report (counts, balance totals, ledger totals, file references) is green before go-live.
- **Behaviour:** the Playwright suite in Phase 9 passes on staging and then on production. The spec questions you answered in Phase 1 are turned into tests.
- **Platform:** Workers Logs show no 5xx errors over 24 h of hypercare. The browser network log shows zero requests to `*.base44.*`.

## Costs
- **$0 under the free-forever decision** (Workers Free, D1, KV, Durable Objects).
- Possibly Base44 Starter for one month (about $20) for the private-file export, if documents exceed the free integration credits.
- If upgraded later: Workers Paid $5/mo plus a domain about $10–15/yr.

## Main risks
- **Rebuilt business rules differ subtly:** mitigated by spec review, your answers and tests.
- **Private files locked behind Base44 credits:** schedule the export, or upgrade for one month.
- **Google OAuth on workers.dev:** use `app.<domain>` instead.
- **Lazy password migration depends on Base44 staying published:** the OTP or reset fallback covers anyone it misses.
- **Calls on restrictive networks without TURN:** same as today; fixed in Stage B.
- **The live app degrading before cutover:** prioritise Phases 0–1.
