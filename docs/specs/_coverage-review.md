# Coverage and consistency review of the backend specs

Critic pass over the eight spec files written for the Cloudflare rewrite of **Citizen Vault (Copy)**:

| Short name used below | File |
|---|---|
| contract | `docs/contract.md` |
| auth | `docs/specs/auth.md` |
| membership | `docs/specs/portalAction-membership.md` |
| balances | `docs/specs/portalAction-balances-documents.md` |
| chat | `docs/specs/chatAction.md` |
| institutions | `docs/specs/institutions-and-partner-api.md` |
| CallRoom | `docs/specs/CallRoom.md` |
| data-model | `docs/data-model.md` |

**Method.** The inventory in section 1 was rebuilt from the bundle itself, not from the specs: every occurrence of `Z.functions.invoke(`, `Z.entities.`, `Z.integrations.`, `Z.auth.`, `Z.actors` and `Z.app` in `public/assets/index-DzLh3DQ7.js` was listed with its character offset (Python `s.find()` loop, plus `grep -oE 'Z\.[a-z]+\.[A-Za-z]+\.[a-zA-Z]+'` counts), and every action passed as a variable was traced back to its callers. Each spec was then read in full and compared with that list and with the other specs. Claims were checked against the bundle, the SDK 0.8.67 `dist/` files and the CLI 0.3.13 dev server. No network requests were made.

**Notation.** `bundle @N` = character offset in the bundle. `file:N` = line N of a spec file (for example `chat:98`). Confidence: **high** = shown directly by the bundle/SDK, **medium** = strong inference, **low** = our judgement.

**Headline.** At the action level coverage is complete: all 32 function call sites (37 distinct actions), all 24 entity call sites, all 5 integration calls, all 12 auth methods, the public-settings call, both actor connections and the partner API have a spec. The problems are (1) five places where two specs assume opposite answers to the same owner question, (2) chat fees that skip the Cap Government treasury, (3) a D1 schema that is missing columns and tables other specs rely on, and (4) three different URL layouts for stored files.

---

## 1. Missing coverage

### 1.1 Inventory built directly from the bundle

#### Backend functions: 32 call sites, 37 distinct actions

| # | bundle @ | Function | Action as sent | Resolved action(s) | Spec section |
|---|---|---|---|---|---|
| 1 | 428408 | portalAction | `` `enroll` `` (overview form `V_`) | enroll | membership 12.1, auth 5.14 |
| 2 | 452022 | portalAction | `` `photo` `` | photo | membership 12.4 |
| 3 | 458618 | portalAction | `` `balance` `` | balance | balances 2 |
| 4 | 463556 | portalAction | `` `renew` `` | renew | membership 12.6 |
| 5 | 463821 | portalAction | `` `assess` `` | assess | membership 12.8 |
| 6 | 532092 | portalAction | `` `rank` `` | rank | membership 12.5 |
| 7 | 534643 | portalAction | `` `reviewRequest` `` | reviewRequest | balances 2 |
| 8 | 543781 | institutionAction | `` `balance` `` | balance | institutions 4 |
| 9 | 546545 | institutionAction | `` `create` `` | create | institutions 4 |
| 10 | 551379 | institutionAction | **variable `i`** | `deposit`, `withdraw` | institutions 4 |
| 11 | 553419 | institutionAction | `` `list` `` | list | institutions 4 |
| 12 | 555584 | portalAction | `` `roster` `` | roster | membership 12.9 |
| 13 | 558971 | portalAction | `` `review` `` | review | balances 2 |
| 14 | 561156 | portalAction | `` `submit` `` | submit | balances 2 |
| 15 | 563520 | portalAction | `` `documents` `` | documents | balances 2 |
| 16 | 570447 | portalAction | `` `orderCard` `` | orderCard | membership 12.3 |
| 17 | 571998 | portalAction | `` `accrue` `` | accrue | membership 12.7 |
| 18 | 572247 | portalAction | `` `openingGrant` `` | openingGrant | membership 12.2 |
| 19 | 599652 | portalAction | `` `request` `` | request | balances 2 |
| 20 | 602476 | codeLogin | `` `lookup` `` | lookup | membership 12.10, auth 5.13 |
| 21 | 602790 | portalAction | `` `enroll` `` (`/signin`) | enroll | membership 12.1, auth 5.14 |
| 22 | 611647 | chatAction | `` `create` `` | create | chat 5 |
| 23 | 613603 | chatAction | `` `promotions` `` | promotions | chat 5 |
| 24 | 613735 | chatAction | **whole object `e`** (helper `v`) | `promote`, `boost` | chat 5 |
| 25 | 619986 | chatAction | `` `direct` `` | direct | chat 5 |
| 26 | 621131 | chatAction | `` `list` `` | list | chat 5 |
| 27 | 623563 | chatAction | `` `post` `` | post | chat 5 |
| 28 | 630525 | chatAction | **variable `e`** (helper `c` in `lD`) | `view` only | chat 5 |
| 29 | 632184 | chatAction | **whole object `e`** (retry helper `fD`) | `customize`, `ban`, `whitelist`, `unban`, `unwhitelist` | chat 5 |
| 30 | 636828 | chatAction | `` `moderation` `` | moderation | chat 5 |
| 31 | 648597 | chatAction | `` `get` `` | get | chat 5 |
| 32 | 648835 | chatAction | `` `setStagePass` `` | setStagePass | chat 5 |

How the variable actions resolve (all verbatim):

- #10: `` Z.functions.invoke(`institutionAction`,{action:i,institution_id:e.id,amount:n}) `` is reached only through `` onClick:()=>c(`deposit`) `` (@552727) and `` onClick:()=>c(`withdraw`) `` (@552943).
- #24: `` async function v(e){d(!0),p(``);try{await Z.functions.invoke(`chatAction`,e) `` is called only as `` v({action:`promote`,title:t.get(`title`),… `` (@614094) and `` v({action:`boost`,promotion_id:h.id}) `` / `` v({action:`boost`,promotion_id:e.id}) `` (@615798 and the tile button).
- #28: `` Z.functions.invoke(`chatAction`,{action:e,area_id:o.id,allow:!0}) `` is reached only through `` onClick:()=>c(`view`) `` (@631581).
- #29: `` async function fD(e,t=3){for(let n=1;;n++)try{return await Z.functions.invoke(`chatAction`,e)} `` receives `` fD({action:`customize`,area_id:e.id,...n}) ``, `` fD({action:`customize`,area_id:e.id,[n]:r}) `` (with `n` = `` `logo_url` `` or `` `background_url` ``), and, through the moderation wrapper `f`, `` f({action:`ban`,area_id:e.id,member_code:n,reason:i}) ``, `` f({action:`whitelist`,area_id:e.id,member_code:n}) ``, `` f({action:`unban`,area_id:e.id,ban_id:t.id}) ``, `` f({action:`unwhitelist`,area_id:e.id,guest_id:t.id}) ``.

Totals: portalAction 15 actions, institutionAction 5, chatAction 16, codeLogin 1. **Every action has a per-action spec** that follows the template. `codeLogin.lookup` and the identity part of `enroll` are specified twice (membership and auth); the two copies agree except for one error wording (I21).

#### Entity calls: 24 call sites

| Entity | Methods (bundle @) | Spec |
|---|---|---|
| Member | `filter` 571872, `get` 464076, `list` 566333, `count` 568399, `aggregate` 531911 | contract 3.3 #1–5, data-model E1–E5 |
| LedgerEntry | `filter` 461466, `list` 566272, `count` 568571 | contract #6–8, balances 3.2 |
| BalanceRequest | `filter` 534503, `count` 568604 | contract #9–10, balances 3.3 |
| Institution | `list` 549839 (Charters), `list` 553332 (Bank), `count` 568477 | contract #11–13, institutions 3 |
| InstitutionEntry | `list` 549981 | contract #14, institutions 3.2 |
| Document | `filter` 563624, `aggregate` 568427 | contract #15–16, balances 3.3 |
| TrustedSite | `list` 539609, `create` 540065, `update` 542005, `delete` 542108 | contract #17–20, institutions 5 |
| ChatArea | `count` 568510 | contract #21, chat 6.3 |
| Promotion | `count` 568540 | contract #22, chat 6.3 |
| ChatMessage | `filter` 623016 (polled every 2 s), `subscribe` 623167 | contract #23–24 and section 4, chat 6.1–6.2 |

All covered. No entity call uses `skip`, `fields`, `distinct`, the positional array form or any bulk method (checked).

#### Integrations, auth, app, actors

| Call | Sites (bundle @) | Spec |
|---|---|---|
| `Core.UploadPublicFile` | 451969 (photo), 613928 (promotion picture), 632926 (chat logo/background) | contract I1, membership 8, chat 7 |
| `Core.UploadPrivateFile` | 561102 | contract I2, balances 3.4 |
| `Core.CreateFileSignedUrl` | 558783 | contract I3, balances 3.5 |
| `auth.me` ×5, `logout` ×3, `loginWithProvider` ×4, `redirectToLogin`, `loginViaEmailPassword`, `register`, `verifyOtp`, `resendOtp`, `setToken`, `resetPasswordRequest`, `resetPassword`, `isAuthenticated` (×1 each) | 415413 … 648480 | auth 5.2–5.11 (the counts in auth:270 match the bundle) |
| `app.getPublicSettings` | AuthProvider boot | contract A1, auth 5.1 |
| `actors.CallRoom(e).connect({id:s})` | 643651 | CallRoom 3–7 |
| ``actors.CallRoom(e).connect({id:`listen-${t}`})`` | 648114 | CallRoom 3–7 |
| Non-SDK: `` var ZT=(location.origin+`/functions/siteBalanceApi`) `` (patched) | Linked sites page | contract 6.4, institutions 6 |
| Non-SDK: socket.io `/ws-user-apps/socket.io/` (opened by `subscribe`) | SDK | contract 4 |
| Non-SDK: lazy PDF assets `html2canvas-…`, `jspdf.es.min-…`, `typeof-…` | card "Download card PDF" | membership 11.4 |

All covered.

### 1.2 Gaps and partial specifications

| # | Gap | Severity | Evidence | What to add, and where |
|---|---|---|---|---|
| M1 | **Chat fees do not credit the Cap Government treasury and have no ledger `kind`.** chat:95 defines the fee line as `{ member_id, amount: -fee, balance_after, note }` only. institutions 4.1 (institutions:320-326) and membership 12.3 (membership:477-478) credit the `kind:'government'` Institution and write an `InstitutionEntry` for every fee. The chat page itself says the fees go there. | important | `` a stage pass is `,gE.stageView,` CAP. Those fees go to the Cap Government. `` (@622404); `` `Promote a chat area or a link: `,gE.promotion,` CAP, then `,gE.boost,` CAP per boost. Fees go to the Cap Government.` `` | chat `create`, `view`, `promote`, `boost`: credit the treasury, write `InstitutionEntry {kind:'funding'}`, create the government institution if missing, and pick a ledger `kind` (any value other than `tax`/`renewal`/`adjustment` shows as "Charge": `` _y[e.kind]||`Charge` ``). Use one shared "charge fee" helper with membership 12.3. |
| M2 | **Losing access during a call is never pushed to the CallRoom actor.** CallRoom:458 says `chatAction` `ban` / `unwhitelist` / `customize` (and rank changes) push a recheck to the Durable Object. None of those action specs (chat 5, membership 12.5 `rank`) lists it as a side effect. | medium | CallRoom 9.3 row "Access lost during a call … Pushed by `chatAction` …" | Add "notify the CallRoom DO for that area (`recheck`)" to the side effects of chat `ban`, `unwhitelist`, `customize` (visibility change), `setStagePass` (if passes are revoked, Q78) and membership `rank`. |
| M3 | **The D1 schema (data-model 6) lacks storage that other specs require.** (a) `members.opening_granted_at` (membership:177, §6); (b) `institution_holdings` (institutions:124); (c) an upload record `file_uri → uploader` (balances:460, contract:627); (d) `trusted_sites.api_key_sha256` + encrypted key (institutions:485); (e) `ledger_entries.site_id` (institutions:437); (f) the auth tables (auth:578 lists its own; data-model:374 defers to Better Auth). | important | `CREATE TABLE members (…)` and `CREATE TABLE trusted_sites (…)` in data-model 6 have none of these columns; no `CREATE TABLE` exists for holdings or uploads | Revise migration `0001_init.sql` once I7–I10 are decided. |
| M4 | **How many treasury lines `accrue`, `assess` and `renew` write is not specified.** membership 12.7 says "possibly the treasury credit (Q6)" (membership:578) and 12.6 says "credit the government Institution and write an InstitutionEntry, as in 12.3". `assess` covers every member and every overdue period, so "one InstitutionEntry per period" could mean thousands of rows; the Charters history shows only the 8 newest. | medium | `` InstitutionEntry.list({sort:`-created_date`,limit:8}) `` (@549981) | Decide: one InstitutionEntry per member per collection (recommended), or one summary line per `assess` run. Keep the balance update and the line in the same batch. |
| M5 | **The realtime socket decline is unresolved.** contract 4.3 recommends opening the socket and answering `44{…}` so the client stops for good, and calls a 404 "not recommended" (contract:572). The scaffold does `app.all("/ws-user-apps/*", (c) => c.body(null, 404));` (`src/index.ts:28`), and chat:667 and auth:72 present that as fine. | medium | `` reconnectionAttempts(t.reconnectionAttempts||1/0) `` and `` case X.CONNECT_ERROR:this.destroy() `` in the bundle | Implement contract 4.3 (a) before launch; update chat 6.2 and auth 3.2 to point to it. |
| M6 | **Three different file URL layouts.** contract: `/media/public/<key>` and `/media/private/<key>?exp=&sig=` (contract:636, 643). balances: `/files/<key>?exp=<unix>&sig=<hmac>` (balances:472). chat: key `public/<uuid>.<ext>` "served by the Worker" (chat:697). The SPA fallback exclusion list (contract A6) names `/media/*` but not `/files/*`, so the balances layout would return `index.html` for documents. | important | contract A6 "Never fall back for `/api/*`, `/functions/*`, `/media/*`, `/ws-user-apps/*` or `/parties/*`." | Adopt contract's `/media/...` everywhere; fix balances 3.5 and chat 7. |
| M7 | **A refused presence listener never comes back.** CallRoom 5.1 step 6 answers a listener without access with 403, which the SDK treats as final. The listener hook re-runs only when the area id changes (`SD` effect deps `[e]`), so a member who then buys a stage pass or is added to the guest list sees no "… is calling" pop-up until they reload. | low | `` Z.actors.CallRoom(e).connect({id:`listen-${t}`}) `` (@648114) inside `SD`; SDK `modules/actors.js` 400/403/404 = close for good | Accept it (document it in CallRoom 11) or let the listener mint succeed and send nothing until access is granted. |
| M8 | **`codeLogin.lookup` has no response defined for two matching cards.** membership 12.10 finds "the one Member" and relies on the last five digits being unique; auth Q10 says the page should say "matches more than one card". Existing data may already have clashes (membership Q17). | medium | `` Z.functions.invoke(`codeLogin`,{action:`lookup`,digits:r});u(e.member) `` | Specify `409 {"error":"…matches more than one card…"}` in both copies of the spec. |
| M9 | **No single import specification.** Import rules are spread over membership 15.6, auth 7.1, chat T1–T8, data-model 9 (T1–T17): keep ids, codes, dates; set the grant marker; copy photos/documents/chat images into R2 and rewrite URLs; detect last-five clashes; rebuild users from `Member.user_id`/`email`. | medium | — | Write `docs/specs/import.md` before the Base44 export arrives, collecting these rules in one ordered checklist. |

Nothing else is missing. Items checked and found covered: anonymous `portalAction.request` and `codeLogin.lookup` (no token), `?access_token=` / `?clear_access_token=` handling, the `Member.get` `{data:t}` quirk, idempotency for the retried chat actions, the Bank-tab "empty list, not error" rule, partner CORS and preflight, the unused SDK endpoints (auth 5.12, contract A2–A5), the 404 page admin note (no backend), static assets and missing icons.

---

## 2. Inconsistencies

### 2.1 Conflicts between files

| # | Topic | One file says | The other says | Recommended resolution | Files to change |
|---|---|---|---|---|---|
| I1 | **What "Held" on the Bank tab shows** | contract Q2 (contract:870): every member sees each institution's code and balance, "as the app shows today". data-model:222: "The Bank tab shows the institution's **total** `balance` as 'Held'". | institutions 3.1 Option A and Q1: members get the `list` action, which returns **their own holding**; totals stay private. | institutions Option A (medium): the tab is titled `` `Your accounts, in one place.` `` (@573290) and the bundle reads `Institution` first and falls back to the function only on an empty list (`` return e.length?e:(await Z.functions.invoke(`institutionAction`,{action:`list`})).data.institutions||[] ``, @553401), which suggests members could not read the entity. Owner question Q98. | contract Q2, data-model 3.4 and 7.3 |
| I2 | **Treasurer editing their own balance** | balances Q1 (balances:599): allowed. | data-model Q3 (data-model:890): refused. | Refuse for non-admin Treasurer-and-above; administrators may edit any card. The UI shows the button on any shown card (`` (0,L.jsx)(ly,{member:p,admin:f,onChange:h},p.id) ``, @575896), so the refusal appears as an error. Owner question Q42. | balances `balance` step 2 and Q1 |
| I3 | **Renew / Order card on another member's card** | membership 12.3, 12.6 and Q13 (membership:742): owner, staff or admin. | data-model 7.3 and Q4 (data-model:891): only the member or an administrator. contract 6.2 only records the UI gate ("any viewer of the card"). | data-model's rule (these spend the member's money). The UI renders `` p&&(0,L.jsx)(by,{member:p,admin:d,… `` and `` p&&(0,L.jsx)(_E,{member:p,onChange:h} `` with no extra gate. Owner question Q46. | membership 12.3, 12.6, Q13 |
| I4 | **Administrators and private chats** | chat 3 `can_read` = `!is_banned && (is_admin \|\| is_owner \|\| …)` (chat:176) and Q21 (chat:831): admins enter, moderate and change every area. | data-model Q6 (data-model:893): private areas and direct chats only if the admin is owner or guest. | data-model's privacy-preserving default; drop `is_admin` from `can_read` for private areas and direct chats (keep it for public ones). CallRoom reuses the chat helper, so it follows automatically. Owner question Q71. | chat 3, Q21 |
| I5 | **Can promotions be removed?** | chat Q17 (chat:823): they "stay up until an administrator removes them". | data-model Q11 (data-model:898): they never end and there is no remove button. | No removal feature; we remove one directly in the database on request. Owner question Q88. | chat Q17 wording |
| I6 | **Chat fees and the treasury** | chat:95-98: ledger line on the payer only. | institutions 4.1, membership 12.3: credit the treasury. | See M1 and W1. | chat |
| I7 | **Opening-grant marker** | membership: column `opening_granted_at` (membership:177). | data-model: "(in `extra`, or derived from the ledger)" (data-model:139); no column in `CREATE TABLE members`. | Add the column; set it on import. | data-model 3.1 and 6 |
| I8 | **Partner key storage** | institutions 7.1: `api_key_sha256` (unique, for look-up) + the key encrypted with AES-GCM. | data-model schema: `api_key TEXT NOT NULL` + `CREATE UNIQUE INDEX sites_api_key_uq ON trusted_sites(api_key)` (plaintext), while its own Q18 answer (data-model:905) says "Keys are stored encrypted". | institutions' design; the entity layer decrypts `api_key` for admin reads. | data-model 3.7 and 6 |
| I9 | **Per-member bank holdings** | institutions 2.4: table `institution_holdings`, updated with guarded `UPDATE … WHERE amount >= ?`. | data-model T14 (data-model:927): derive from `institution_entries` grouped by member and institution; no table. | A real table (a guarded update needs one row to test); back-fill it from entries on import. | data-model 6 |
| I10 | **Auth implementation** | auth 8: own JWT (HS256), PBKDF2 hashes, tables `users`, `user_credentials`, `pending_registrations`, `password_resets`, `sessions` (auth:578). | PLAN.md:62 and data-model:374: "Better Auth on D1 … behind Base44-shaped endpoints". | Decide once. If Better Auth stays, auth 8 must map R6–R21 onto its tables and plugins; the wire behaviour in auth 5 is unaffected. | auth 8 or PLAN.md |
| I11 | **Realtime socket** | contract 4.3: open + `44`, never 404. | chat:667, auth:72 accept the scaffold's 404. | contract (see M5). | chat 6.2, auth 3.2, `src/index.ts` |
| I12 | **File URLs** | contract `/media/...` | balances `/files/...`, chat `public/<uuid>` | contract (see M6). | balances 3.5, chat 7 |
| I13 | **`public-settings` body** | contract A1: `{"id":…,"public_settings":{}}` (contract:792, 851). | auth 5.1: `"public_settings":"public_without_login"` (auth:279). | auth: SDK `modules/app.types.d.ts:19,30` types `public_settings` as a string (`"private_with_login" \| "public_with_login" \| "public_without_login" \| "workspace_with_login" \| string`). Harmless today because nothing reads it. | contract A1, 8 |
| I14 | **Parsing money strings** | balances 0.4 rule 4 (balances:107) and data-model 2.2: strict `^-?\d+(\.\d{1,2})?$`, reject anything else with 400. | institutions: "round to cents" for `balance`, `deposit`, `withdraw` and the partner `change`/`balance` (institutions:250, 280, 417-418). | Strict rule everywhere. This matters on the Bank tab: deposit/withdraw are button clicks, not a form submit, so the browser's `step=0.01` is not enforced (institutions:272) and `1.005` can arrive. Rounding it silently would move a different amount than typed. | institutions 4, 6 |
| I15 | **Status code for "not enough CAP"** | membership `orderCard`/`renew` and chat `create`: 400 (membership:476, chat:309). | institutions deposit (institutions:281) and partner API: 409. | Any non-2xx shows the same red text, so this is cosmetic. Use 409 for "not enough CAP" and 400 for malformed input. | membership, chat |
| I16 | **Which `TrustedSite` fields an update may change** | contract E11 (contract:500): `name` and `status`. | data-model 7.3 (data-model:853): `status` only (reject `name`, `website_url`). institutions 5: accept `status`, refuse `api_key`, `request_count`, `last_used` (silent on `name`). | `status` only; the bundle sends nothing else (`` TrustedSite.update(e.id,{status:e.status===`active`?`paused`:`active`}) ``). | contract E11, institutions 5 |
| I17 | **Staff reading `Document` through the entity API** | contract E10 (contract:486): "restrict `member_id` to the caller's own member unless the caller is staff or admin". | data-model 7.2 (data-model:803) and balances 7: staff use `portalAction.documents` only. | data-model (least privilege); the UI never makes that call for staff (`` t?(await Z.functions.invoke(`portalAction`,…)).data:Z.entities.Document.filter(…) ``). | contract E10 |
| I18 | **Entity calls without a token** | contract:369: answer 401. | data-model 7.1 rule 1 (data-model:786): default deny returns an empty list / 404 / 403. | 401 for a missing or invalid token (contract, auth R3–R4); the default-deny rules apply to signed-in callers. | data-model 7.1 |
| I19 | **Reviewer audit field names** | balances 4.2/4.3: `reviewed_by`, `reviewed_date` (balances:508, 525). | data-model schema: `reviewed_by_id` (data-model:541). | `reviewed_by_id` (matches `created_by_id`). The UI reads neither. | balances 4 |
| I20 | **Ledger lines per balance change** | data-model:178: "exactly one LedgerEntry". | membership 5.2: one line per assessment period, none for a 0 charge; balances `balance`: none when the delta is 0. | Reword data-model to "every balance change writes its ledger line(s) in the same batch". | data-model 3.2 |
| I21 | **`codeLogin` bad-digits message** | membership 12.10 (membership:660): "Enter the last five digits of your 13-digit CAP code." (the page's own hint) | auth 5.13 (auth:457): "Enter the last five digits of your CAP code." | membership (it reuses the page text). | auth 5.13 |
| I22 | **Unknown-action error text** | contract:739 "Unknown action" | institutions:185 "Unknown action.", chat:219 "Unknown chat action." | Cosmetic; one helper, one text. | any |
| I23 | **`Promotion.code`** | chat 9.3 (chat:767): copied from the area by the server. | data-model 3.8 (data-model:295): not stored, joined from `chat_areas.code`. | data-model (join). | chat 9.3 |
| I24 | **Photo CORS rationale** | contract I1: same-origin URL, or send `Access-Control-Allow-Origin`. | membership 8 (membership:329): "It must send `Access-Control-Allow-Origin: *`." | Both work. Serve same-origin and send the header as well (it also covers imported cross-origin URLs). See W3. | membership 8 wording |

### 2.2 Checked and consistent

- **Rank thresholds.** Every file uses the same ladder (`ny`, index 0 = founder), the same level function (`iy`, unknown rank = 0), **staff = `User.role==='admin'` or `iy(rank) >= iy('treasurer')` (= 6)**, admin = `User.role==='admin'`, and rank changes by administrators only. The chat moderation and stage-pass gates reuse the Treasurer threshold; chat labels that low and asks the owner (Q80, Q82). No file uses another cut-off.
- **Money.** All files store integer cents in D1 (`*_cents`) and send JSON decimal numbers with at most two decimals (balances 0.4, data-model 2.2, institutions 2.4, membership 2). No file sends integers or strings to the UI. Only input parsing differs (I14).
- **Fees and rates.** The same numbers appear everywhere, all taken from the bundle: `` var gE={start:20,join:1,stageView:3e4,promotion:250,boost:300,card:80} ``, renewal 50, 3% every 30 days (`var uy=.03,dy=2592e6`), opening balance 10,000, photo 5 MB, document 20 MB.
- **Dates.** `dob`, `renewed_until`, `tax_anchor`, `card_ordered_on` are `YYYY-MM-DD` everywhere; envelope timestamps and `chartered_on`/`last_used` are ISO 8601 UTC with `Z`.
- **Codes.** `member_code` and `institution_code` are 13-digit strings everywhere.
- **Error bodies.** All proposals are compatible with one body `{"error": "...", "message": "..."}` (plus optional `detail`/`code`), which `src/compat/errors.ts` already produces. Every file agrees that failures must be non-2xx.
- **Response unwrapping.** All files agree: entity/integration/auth/app responses are bare bodies; function responses are read as `response.data`; `Member.get` must return the bare record.
- **Shared defaults.** The "if no answer" assumptions for negative balances (refuse), one card per account, masked email on the card lookup, one Cap Government, stage passes on by default and permanent, document approvers (Treasurer and above plus admins), file-view link lifetime (5 minutes), chat image limit (5 MB) and the opening grant as new money agree across every file that raises them.

---

## 3. Wrong claims

### 3.1 Spot-check of high-confidence claims

| # | Claim (file:line) | Bundle / SDK evidence | Verdict |
|---|---|---|---|
| 1 | "Renew — 50 CAP" is disabled when the balance is under 50 (membership:229, contract 6.2). | `h=Number(e.balance)>=50` (@463330) and `` onClick:v,disabled:r||!h,children:r?`Renewing…`:`Renew — 50 CAP` `` (@465535) | correct |
| 2 | The printed-card button is never disabled for a low balance, so the server must refuse (membership:311). | `` onClick:s,disabled:n,children:n?`Charging…`:o?`Restore card — ${gE.card} CAP`:`Order card — ${gE.card} CAP` `` (@571344); `n` is only the "busy" flag | correct |
| 3 | The member photo is drawn with `crossOrigin="anonymous"` (contract I1, membership 8). | `` src:e.photo_url,alt:`${e.full_name} portrait`,crossOrigin:`anonymous` `` (@455966) | correct (see W3 for the consequence drawn from it) |
| 4 | The card's "+6 months" (`W_`) clamps at the end of a short month, unlike the dues panel's `setMonth` (membership:234). | `` function W_(e,t){…i.setMonth(n.getMonth()+t+1,0),r>=i.getDate()?i:(n.setFullYear(i.getFullYear(),i.getMonth(),r),n)} `` (@430187) vs `n.setMonth(n.getMonth()+6)` in `my` | correct |
| 5 | The divider on `/login` reads "This is fake" (auth:185). | `` className:`bg-card px-3 text-muted-foreground`,children:`This is fake` `` (@579505) | correct |
| 6 | Actor heartbeat is 1 s ping / 3 s dead, and ICE is STUN only (CallRoom 4.3, 9.2). | `var e_=1e3,t_=3e3` (@408807); `` var vD={iceServers:[{urls:`stun:stun.l.google.com:19302`}]} `` (@641053) | correct |
| 7 | The incoming-call pop-up is rendered on every branch of the area page, banned and locked views included (CallRoom 2). | `` …:(0,L.jsx)(lD,{access:c,onChange:m}),(0,L.jsx)(_D,{callers:p,joined:E,onAccept:()=>f.start(`audio`)}) `` (@655287): `_D` sits after the banned/readable/locked ternary | correct |
| 8 | The Bank tab calls `institutionAction.list` only when `Institution.list` returns no items, so a denied read must be `200` with an empty list (institutions 3.1, contract E9, data-model 2.4). | `` let{items:e}=await Z.entities.Institution.list({sort:`-created_date`,limit:100});return e.length?e:(await Z.functions.invoke(`institutionAction`,{action:`list`})).data.institutions||[] `` (@553332–553401) | correct |
| 9 | Settings tab only for `can_moderate \|\| is_owner`; stage-pass toggle only for `can_waive` on non-private areas (chat 2.2). | `w=c.can_moderate||c.is_owner` (@649813); `c.can_waive&&!C` (@654379) with `` C=(b.visibility||`public`)===`private` `` | correct |
| 10 | The public request page shows success for any truthy body; `full_name` is optional (balances `request`). | `` children:u?(0,L.jsxs)(`div`,… `` and `` [`Request received`,u.full_name?` for ${u.full_name}`:``] `` (@600323) | correct |
| 11 | After "Run assessments now", `let{data:t}=await Z.entities.Member.get(e.id)` yields `undefined`, which the refresh callback ignores (contract E3, membership 12.8, data-model 2.4). | @464058 (snippet as quoted); `function h(e){e&&n?.id===e.id&&r(e),…` (@572760); SDK `utils/axios-client.js:234` `return response.data;` | correct |
| 12 | Seat numbers must be JSON numbers (CallRoom 1). | `` let t=e.from;if(typeof t!=`number` `` in the signal handler | correct |

All twelve high-confidence claims checked hold. The claims below are the ones that are wrong or overstated.

### 3.2 Claims that are wrong or overstated

| # | Claim (file:line) | What the evidence shows | Impact | Fix |
|---|---|---|---|---|
| W1 | chat:97-98: "There is no Government balance on any screen". (No confidence label, but it is the reason chat fees skip the treasury.) | **Wrong.** The Charters tab draws the `kind:'government'` institution as the "Government treasury" card with its balance: `` let s=r.find(e=>e.kind===`government`) `` and `` children:u?`Government treasury`:`Institutional balance` `` (@544907). | Chat fees would never reach the treasury that the admin sees, although the chat page says "Those fees go to the Cap Government." (@622404). | Delete the sentence; implement M1. |
| W2 | contract:792 and 851 (high): minimal public-settings answer `{"id":…,"public_settings":{}}`. | **Wrong type.** SDK `modules/app.types.d.ts:30` `public_settings: AppPublicSettings;` where `AppPublicSettings` is a string union (`:19`). | None today (no consumer reads it), but a future SDK that checks the value would misbehave. | Use `"public_without_login"` as auth 5.1 does. |
| W3 | membership:329 (high): the photo route "must send `Access-Control-Allow-Origin: *`. … Without that header the browser refuses to show the image at all". | **Overstated.** With `crossOrigin:'anonymous'` the header is needed only when the image URL is cross-origin. contract I1 proposes a same-origin `/media/public/<key>`, which loads without it. | None if the header is sent anyway. | Reword: "same-origin URL; also send the header so imported cross-origin URLs keep working". Keep the header. |
| W4 | data-model:222: "The Bank tab shows the institution's **total** `balance` as 'Held'", stated as fact. | **Not shown by the bundle.** For non-admins the value comes from `institutionAction.list`, whose meaning is the open question institutions Q1. Only admins (who can read the entity) certainly see totals. | It hard-codes one side of conflict I1. | Reword as "admins see the total; what members see is Q98". |
| W5 | chat:667 (high): with the scaffold's 404 on `/ws-user-apps/*`, "the chat still works through polling". auth:72 says the same. | **Incomplete.** Chat does work, but a 404 on the WebSocket upgrade makes the socket.io manager retry forever every 1–5 s (`` reconnectionAttempts(t.reconnectionAttempts||1/0) ``) with a console error each time, on every open chat page. Only a CONNECT_ERROR packet stops it (`` case X.CONNECT_ERROR:this.destroy() ``), as contract 4.3 explains. | Wasted requests and noisy consoles. | See M5. |

---

## 4. Consolidated owner questions

These merge the open questions of all eight files: 153 questions collapse into 119. Each one says what we will build if we hear nothing. **CONFLICT** marks a question where two specs had assumed opposite answers; the assumption shown is the recommended one, and the specs listed in section 2.1 must be aligned to it. Source tags: `contract Qn`, `auth Qn`, `membership Qn`, `balances Qn`, `chat Qn`, `institutions Qn`, `CallRoom Qn`, `data-model Qn`.

### A. Signing in and accounts

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q1 | Should people still be able to sign in with "Continue with Google"? (We must register the new website address with Google.) | Keep Google sign-in. | auth Q1 |
| Q2 | Should email + password sign-in keep working? On the Log in page the line between the Google button and the form reads "This is fake" (the Create account page says "or"). Was that intended? | Keep email + password; leave the text as it is. | auth Q2 |
| Q3 | Can anyone create an account, or only people you invite? | Anyone can, as today. | auth Q3 |
| Q4 | Which email addresses should be administrators? | Only yours, once you tell us. | auth Q4 |
| Q5 | Can you download the list of existing accounts (email, name, admin or not) from Base44? | Rebuild accounts from the member cards; add administrators without a card by hand. | auth Q5 |
| Q6 | Passwords cannot be copied from Base44. Is it OK that email users click "Forgot password?" once? | Yes, and we send no announcement unless you ask. | auth Q6 |
| Q7 | Which sender name and address should sign-up codes and reset links come from? Do you already have an email service? | A "no-reply" address on the new domain, through a service we set up. | auth Q7 |
| Q8 | How long should someone stay signed in? ("Sign out" only signs out that browser.) | 360 days, like Base44's test server. | auth Q8 |
| Q9 | How long should a sign-up code and a password-reset link stay valid? | Sign-up code 10 minutes; a short reset-link time that we tell you before launch. | auth Q8b |
| Q10 | Must a password have at least 8 characters? | Yes, 8 minimum, no other rules. | auth Q12 |
| Q11 | If someone made an email account and later uses Google with the same email, is that the same account? | Yes, when Google confirms the email. | auth Q13 |
| Q12 | Do you need to block particular people from signing in? | No screen; we can block someone in the database on request. | auth Q14 |

### B. Limits against guessing and flooding

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q13 | How many wrong tries (card digits, passwords, sign-up codes) before someone has to wait? | A small limit per minute, adjusted if real users hit it. | auth Q11, membership Q22 |
| Q14 | May we limit how many balance requests one device can send in a short time? | Yes; we tell you the number before launch. | balances Q9 |
| Q15 | How many calls per minute may one linked website make? | A cautious limit, changeable without a redeploy. | institutions Q24 |

### C. Member cards and member numbers

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q16 | Can one account hold more than one member card? If someone presses "Issue my CAP code" again, refuse or show their existing code? | One card per account; refuse with "You already have a member card." | membership Q15, data-model Q16 |
| Q17 | Does the 13-digit number mean anything (prefix, year, check digit), or is it random? | Random digits, never starting with 0. | membership Q16 |
| Q18 | People sign in with the last five digits, so up to 100,000 cards can be told apart. Is that enough? What if two existing cards share their last five digits? | Enough. New cards get unused last-five digits. For existing clashes the sign-in page says the code matches more than one card and asks the person to use email or Google; we send you the list and change no number without your OK. | membership Q17, auth Q10, data-model Q15 |
| Q19 | Is there a minimum age for opening a card? | No minimum. | membership Q20 |
| Q20 | May we store each card's end date when it is opened, so the card and the dues panel always show the same date? | Yes. | membership Q23 |
| Q21 | On the card sign-in page, typing five digits shows the owner's name, rank and email, even to strangers. Hide part of the email? | Show name and rank; show the email partly hidden (for example `w•••@gmail.com`). | membership Q22, auth Q9, data-model Q5 |
| Q22 | When someone orders a printed card (80 CAP), does anyone need to be told so it gets printed? | Nobody is told; we record the date and take the fee. | membership Q12 |
| Q23 | Should anyone besides administrators (for example a Founder) be able to change ranks? | Administrators only. | membership Q21 |
| Q24 | How many members per page in the member directory, and in what order? | 30 per page, newest first. | membership Q18 |
| Q25 | About how many members are there? The admin "Transactions" list can name only the 200 newest. | Fewer than 200, so it does not matter yet. | contract Q8 |

### D. Renewal and the monthly assessment

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q26 | When a member pays 50 CAP to renew, how much longer does the membership last? | 6 months. | membership Q1 |
| Q27 | Is early renewal added to the current end date? And for a lapsed membership? | Added to the current end date; a lapsed one counts from the renewal day. | membership Q2 |
| Q28 | Does a lapsed membership lose anything (chats, bank, rank, partner websites), or is "Lapsed" only a label? | Only a label; partner websites keep working for lapsed members. | membership Q3, institutions Q27 |
| Q29 | Should memberships renew by themselves when the balance allows? | No, only when someone presses "Renew". | membership Q4 |
| Q30 | If several 30-day periods were missed, is each 3% taken from what is left after the previous one, or 3% of today's balance each time? | From what is left after the previous one. | membership Q7 |
| Q31 | Who may press "Run assessments now": administrators only, or also Treasurers and above? | Administrators only. | membership Q8 |
| Q32 | Should assessments also be collected automatically (for example daily) for members who never log in? | No automatic schedule. | membership Q9 |
| Q33 | Does anyone (administrators, high ranks) not pay the assessment and renewal? | Everyone pays. | membership Q10 |
| Q34 | If an assessment is collected late (day 40), is the next one on day 60 or day 70? | Day 60 (original schedule). | membership Q24 |

### E. Money rules, fees and the Cap Government treasury

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q35 | Can any balance go below zero: a member's (fee, partner website change, a Treasurer typing a negative number) or an institution's? | No. Anything that would go below zero is refused. | membership Q14, balances Q3, chat Q19, institutions Q7, Q18, Q19, data-model Q7 |
| Q36 | Is there a highest balance anyone may have? | No limit. | balances Q4 |
| Q37 | Do all fees go into the Cap Government treasury: renewal (50), monthly assessment (3%), printed card (80), new chat area (20), promotion (250), boost (300), stage pass (30,000)? The screens say so for the card and chat fees, not for renewal and assessment. | Yes, all of them are added to the treasury balance. | membership Q5, Q6, institutions Q12; review M1 |
| Q38 | Is the 10,000 CAP opening balance new money, or paid out of the treasury? | New money; the treasury is not touched. | membership Q11, institutions Q13 |
| Q39 | Did every existing member already receive their 10,000 CAP on the old site? | Yes; nobody imported gets it again. | membership Q19 |
| Q40 | If old balances have fractions of a cent, may we round to the nearest cent? | Yes, and we send you a list of every balance that changed. | data-model Q17 |
| Q41 | Members ranked Treasurer and above can change any member's balance ("Managed by a Treasurer or above"). Is that right, or administrators only? | Treasurer and above, plus administrators. | data-model Q1 |
| Q42 | **CONFLICT.** May a Treasurer (or higher) change **their own** balance? The screen lets them. | No: another Treasurer-or-above or an administrator must do it. Administrators may change any balance. | balances Q1 (had assumed yes), data-model Q3 (no) |
| Q43 | May a Treasurer change the balance of someone ranked above them (a Governor, the Founder)? | Yes, as the screen allows. | balances Q2 |
| Q44 | When a balance is changed by hand, should a line appear in the member's "Charge history"? | Yes, an "Adjustment" line with the difference and the new balance. | balances Q5 |
| Q45 | What should that line say? (The form has no reason box.) | Nothing; the app then shows the date in Charge history and its own wording in Transactions. | balances Q6 |
| Q46 | **CONFLICT.** A Treasurer looking at someone else's card sees "Renew — 50 CAP", "Order card — 80 CAP" and "Add document". Renewing and ordering spend that member's money. Should a Treasurer be able to do these for another member? | Renew and Order card: only the member themselves or an administrator. Add document: the member, Treasurers and above, and administrators. | membership Q13 (had assumed all allowed), data-model Q4 (this answer) |
| Q47 | When a Treasurer or higher (not an administrator) opens another member's card, may they see that member's charge history? | Yes. | contract Q1 |

### F. Balance-change requests (the public page)

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q48 | The public "Balance Request" page tells anyone who types a member number that member's full name. Acceptable? | Keep it, but never show the balance there. | balances Q7 |
| Q49 | May one member have several requests waiting at once? | Yes. | balances Q8 |
| Q50 | Who may approve requests: administrators only, or also Treasurers and above? | Administrators only. | balances Q10 |
| Q51 | If the balance changed between asking and approval, does approval set exactly the requested figure? | Yes, exactly the requested figure. | balances Q11 |
| Q52 | What should the charge-history line say when a request is approved? | The member's reason, or nothing. | balances Q12 |
| Q53 | Should a member number typed with spaces or dashes be accepted? | Yes. | balances Q23 |
| Q54 | Should members be told (for example by email) when a request or a document has been decided? | No notifications. | balances Q21 |

### G. Documents and stored files

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q55 | Who may approve or reject documents? The buttons show for Treasurers and above, but the upload box says "All submissions require administrator approval." | Treasurers and above, plus administrators, as the buttons do. | balances Q13, data-model Q2 |
| Q56 | May someone approve a document they uploaded themselves? | Yes. | balances Q14 |
| Q57 | Can an approval or rejection be changed later? | No, decisions are final. | balances Q15 |
| Q58 | Can members delete or replace their documents? | No. | balances Q16 |
| Q59 | Is 20 MB the right maximum for a document? | Yes. | balances Q17 |
| Q60 | Who may open a member's private documents? | The member, Treasurers and above, and administrators. | contract Q10, balances Q18 |
| Q61 | How long should a document's "View" link keep working? | 5 minutes. | contract Q4, balances Q19 |
| Q62 | Does approving a document (for example a "Capital record") change anything else, such as a balance or a rank? | No. | balances Q20 |
| Q63 | How many documents per page in "All documents"? | 20. | balances Q22 |
| Q64 | What size limit for chat logos, chat backgrounds and promotion pictures? (Photos are limited to 5 MB.) | Images only, 5 MB. | contract Q5, chat Q20 |
| Q65 | Do you have copies of the photos and documents members uploaded to Base44 (for example in a data export)? | We import what the export contains; anything missing shows as missing and must be uploaded again. | contract Q6 |

### H. Chat areas and messages

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q66 | Is it OK if new chat messages appear within about 2 seconds instead of instantly? | Yes. | contract Q3 |
| Q67 | When opening an area, may a member pick a minimum rank above their own? | No. | chat Q5 |
| Q68 | In what order should areas appear in the directory? | Newest first. | chat Q23 |
| Q69 | What does the "members" number on an area count? | Different members who opened the area at least once; old numbers are kept. | chat Q18 |
| Q70 | Can someone who is signed in but has no member card use the chat areas? | No; they are asked to open a card first. | chat Q22 |
| Q71 | **CONFLICT.** Should administrators be able to enter, moderate and change every chat area, including private areas and one-to-one chats? | Every public area, yes. Private areas and direct chats only if they own them or are on the guest list. | chat Q21 (had assumed yes to all), data-model Q6 (this answer) |
| Q72 | What should someone see when they open a link to a private area they were not invited to? | "This area is private. Ask its owner to add you to the guest list." | chat Q10 |
| Q73 | Do direct (one-to-one) chats cost anything, and can anyone message anyone regardless of rank? | Free, and anyone can message anyone. | chat Q13 |
| Q74 | In a direct chat, who controls its look and guest list? | The person who started it; neither person can be removed. | chat Q14 |
| Q75 | Should owners or moderators be able to delete chat messages? (There is no button today.) | No. | chat Q25, data-model Q12 |
| Q76 | The app's price list has a "join: 1 CAP" price that no screen shows. Was there ever a 1 CAP charge (joining an area, a message, a call)? | No; joining, messaging and calls are free. | chat Q4, CallRoom Q3 |

### I. Stage passes

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q77 | A stage pass is shown as 30,000 CAP (a new area costs 20). Is 30,000 right? | Charge exactly 30,000, as shown. | chat Q1 |
| Q78 | How long does a stage pass last, and does it stay valid if stage passes are later switched off? | Forever, and it stays valid. | chat Q2, data-model Q19 |
| Q79 | Can stage-pass holders write messages, or only read? | Read only, as the chat box says. | chat Q3 |
| Q80 | Who may switch stage passes on or off for an area? Can an owner ranked below Treasurer do it? | Treasurers and above, and administrators. | chat Q7, data-model Q12 |
| Q81 | Are stage passes on or off when a new area is opened? | On. | chat Q8, data-model Q13 |

### J. Moderation

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q82 | Besides the area's owner, who can ban members and add guests? | Treasurers and above, and administrators. | chat Q6 |
| Q83 | Can a guest enter even if their rank is below the area's minimum? | Yes; a ban still keeps them out. | chat Q9 |
| Q84 | Can a moderator ban the area's owner? | No. | chat Q11 |
| Q85 | Who can lift a ban? | The owner, or a moderator ranked above the banned member. | chat Q12 |

### K. Promotions (Spotlight)

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q86 | Can a member promote any chat area, or only their own? | Any public area, or their own private one. | chat Q15 |
| Q87 | How does boosting work, and can anyone boost someone else's promotion? | Each 300 CAP boost adds one point; most-boosted first; anyone may boost any promotion. | chat Q16 |
| Q88 | Do promotions ever end, and can they be removed? | They never end and there is no remove button; we can remove one directly on request. (chat had assumed administrators remove them; data-model had assumed no removal at all.) | chat Q17, data-model Q11 |

### L. Voice and video calls

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q89 | Can stage-pass holders join an area's calls? | Yes, anyone who can open the area can join its calls. | CallRoom Q1, chat Q24 |
| Q90 | Is there a maximum number of people on one call? | No limit. | CallRoom Q2 |
| Q91 | If someone loses access during a call (banned, taken off the guest list, area made private), are they dropped at once? | Yes, with a short message saying why. | CallRoom Q4 |
| Q92 | Can one member be on the same call twice (phone and laptop)? | Yes; they appear twice with the same name. | CallRoom Q5 |
| Q93 | Should people who cannot open an area still see its "… is calling" pop-up? | No. | CallRoom Q6 |
| Q94 | Do you want a paid relay server so calls work on strict office, school or mobile networks? | No relay; calls work as they did on Base44. | CallRoom Q7 |
| Q95 | Should the app keep any record of calls (who joined, a chat line)? | No records. | CallRoom Q8 |
| Q96 | Are the refusal messages in CallRoom section 10.1 worded the way you want? | Use them as written. | CallRoom Q9 |
| Q97 | Which name should others see on a call? | The registry's full name. | CallRoom Q10 |

### M. Institutions and the Bank tab

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q98 | **CONFLICT.** On the Bank page each institution shows a "Held" amount. Should a member see **their own** money in it, or the institution's **total**? | Members see their own money; administrators see totals. | institutions Q1 (this answer), contract Q2 and data-model 3.4 (had assumed totals for everyone) |
| Q99 | Can a member withdraw more than they put into an institution? | No. | institutions Q2, data-model Q9 |
| Q100 | If an administrator lowers an institution's balance below what members put in, can members still withdraw? | Only if the institution has enough; otherwise a clear refusal. | institutions Q3 |
| Q101 | The Bank page also lists the Cap Government treasury. May members deposit into it and withdraw from it? | Yes; withdrawals limited to their own deposits. | institutions Q4 |
| Q102 | Is there a fee, minimum or maximum for deposits and withdrawals? | None (amount above 0, and the member must have it). | institutions Q5 |
| Q103 | Does a new institution start with 0 CAP? | Yes. | institutions Q6 |
| Q104 | Should there be exactly one "Cap Government" institution? | Yes; a second one is refused. | institutions Q8, data-model Q8 |
| Q105 | Besides administrators, may anyone (for example Treasurers and above) charter institutions or set their balances? | Administrators only. | institutions Q9 |
| Q106 | The form says the 13-digit code "is issued on approval". Is there an approval step? | No; the code is given immediately. | institutions Q10 |
| Q107 | May an institution's code ever equal a member's number? | Never. | institutions Q11 |
| Q108 | Should members see a history of their own deposits and withdrawals? | No change: only administrators see that history. | data-model Q10 |
| Q109 | Should administrators be able to rename, close or delete institutions, member cards or chat areas? | No; nothing is deleted (there is no button for it). | institutions Q14, data-model Q14 |

### N. Linked websites and the balance API

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q110 | Besides administrators, should anyone (for example the Founder) be able to link websites? | Administrators only. | institutions Q15 |
| Q111 | Does any outside website already use the balance link? If so, what reply does it expect? | Nobody depends on it; we reply with `ok`, the member number, the balance and, for changes, the old balance and the change. Imported keys keep working once the site switches to the new address. | contract Q7, institutions Q16, Q17 |
| Q112 | What if a website sends both "balance" and "change"? | Refuse it as unclear. | institutions Q20 |
| Q113 | How should a website's change appear in the member's history? | "<website name>: <their note>", or just the website name. | institutions Q21 |
| Q114 | Should the API tell the website the member's name? | No, only the member number and the balance. | institutions Q22 |
| Q115 | Is there a largest single change a website may make? | No limit. | institutions Q23 |
| Q116 | Should just reading a balance count towards the "N calls" counter? | Yes, every accepted call counts. | institutions Q25 |
| Q117 | If a shop sends the same order twice, should the member be charged twice? | No, when the shop sends an order reference; without one, each call counts. | institutions Q26 |
| Q118 | Website keys can be shown and copied by administrators at any time. Keep that, or show a key only once? | Keep it (the screen needs it); keys are stored encrypted. | data-model Q18 |

### O. Other

| Q | Question | If no answer, we will… | Sources |
|---|---|---|---|
| Q119 | Do you want any visitor statistics? (Base44 offered them; this copy has them off.) | No, analytics stay off. | contract Q9 |

---

## 5. Ready for implementation?

| Area | Verdict | What blocks it, or must be done first |
|---|---|---|
| Wire contract: paths, headers, unwrapping, error bodies (contract 1–2, 6.1) | **Ready** | Use `"public_settings":"public_without_login"` (W2/I13). |
| Generic entity API: `v2/list`, `count`, `aggregate`, `get`, TrustedSite CRUD (contract 3, data-model 7) | **Ready** | Align I16 (update fields), I17 (staff Document reads), I18 (no-token = 401). |
| Realtime socket (contract 4) | **Ready for the decline stub** | Replace the scaffold's 404 with the contract 4.3 (a) handshake (M5). Full live delivery can come later. |
| File uploads and serving (contract 5, balances 3.4–3.5, chat 7) | **Ready after a fix** | One URL layout (M6/I12) and an upload-record table (M3c). |
| Auth (auth.md) | **Ready for email/password, `/me`, logout, `codeLogin`** | Decide Better Auth vs own tables (I10). Google needs OAuth credentials (Q1); email needs a sender (Q7). |
| `portalAction` membership and dues (membership.md) | **Ready with defaults** | Align I3 (staff renew/order card), add `opening_granted_at` (I7), define treasury lines for `accrue`/`assess`/`renew` (M4), and the `codeLogin` duplicate answer (M8). |
| `portalAction` balances, requests, documents (balances.md) | **Ready after a fix** | Align I2 (self-edit), I14 (keep strict parsing), I19 (field names), file URLs (M6). |
| `chatAction` (chat.md) | **Not ready** | Fee handling (M1/W1), admin access to private areas (I4), CallRoom recheck side effects (M2), `Promotion.code` (I23). Access-flag rules are otherwise complete. |
| `institutionAction` and the Bank tab (institutions.md 2–4) | **Partly ready** | `create`, `balance` and admin reads can be built now. `list`, `deposit`, `withdraw` wait for Q98 (I1) and the holdings table (I9); parsing must follow I14. |
| `siteBalanceApi` and Linked sites (institutions 5–7) | **Ready with proposed reply** | Key storage columns (I8); reply format is our proposal until Q111 is answered. |
| CallRoom Durable Object (CallRoom.md) | **Ready** | Depends on the shared access helper from `chatAction get` (final once I4 is settled); note M7. |
| D1 schema (data-model 6) | **Needs revision** | Add the storage in M3 after I7–I10 are decided; reword I20. |
| Data import from the Base44 export | **Not ready** | Needs the export itself and one import checklist (M9); Q5, Q18, Q39, Q40, Q65. |

### Edits needed per file (summary)

- **contract.md:** A1 and 8 public-settings value (W2); Q2 rewritten per Q98 (I1); E10 staff rule (I17); E11 update fields (I16).
- **auth.md:** 3.2 socket note (W5); 5.13 error wording and duplicate-match answer (I21, M8); 8 storage decision (I10).
- **portalAction-membership.md:** 12.3/12.6/Q13 gate (I3); 12.6–12.8 treasury lines (M4); 12.5 CallRoom recheck (M2); 12.10 duplicate match (M8); 8 CORS wording (W3).
- **portalAction-balances-documents.md:** `balance` self-edit (I2); 3.5 file URL (M6); 4.2/4.3 field names (I19).
- **chatAction.md:** 1.2 fee section (M1, W1); 3 `can_read` for admins (I4); 5 side effects for ban/unwhitelist/customize/setStagePass (M2); 6.2 socket note (W5); 7 file URL (M6); 9.3 `code` (I23); Q17 and Q21 wording (I5, I4).
- **institutions-and-partner-api.md:** strict money parsing (I14); 5 update fields (I16).
- **CallRoom.md:** document the permanent listener refusal (M7).
- **data-model.md:** 3.1/3.7/6 columns and tables (M3, I7, I8, I9); 3.2 wording (I20); 3.4 "Held" wording (W4); 7.1 no-token rule (I18).
