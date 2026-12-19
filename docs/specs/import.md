# Import checklist: Base44 export → D1 and R2

Status: **DRAFT for review**, written before the export exists (review M9). This is the **one ordered checklist** that `scripts/import/` implements, for both rehearsals and the final run (PLAN Phase 8, and Phase 10 T0 step 2). It brings together the import rules that were spread over membership 15.6 (with §3.2, §6 and §12.10), auth 7.1, chat §7 and T1–T8, institutions 2.4 and 7.1, balances 3.4–3.5, contract 2.4 and 5, and data-model 2, 6 and 9 (T1–T17). On *how to import*, this file wins. On *how the app behaves afterwards*, those specs stay in charge.

Short names follow the review: contract, auth, membership, balances, chat, institutions, CallRoom, data-model, review. **Q n** means consolidated owner question n (review §4). **IMP-n** is a new owner question raised here (§10.2), to be added to review §4. Step ids (`1.4`, `5.3` …) are stable, so the script, its tests and the report can cite them.

**Decisions applied** (made by the lead; not reopened here):
- Review §2.1 conflicts are settled as recommended. For the import this means: `members.opening_granted_at` is a real column (I7). `trusted_sites` stores `api_key_sha256` and `api_key_enc`, never plaintext (I8). `institution_holdings` is a real table, back-filled here (I9). The reviewer column is `reviewed_by_id` (I19). `Promotion.code` is not stored (I23).
- Gaps M3 (a)–(f) are filled: `opening_granted_at`, `institution_holdings`, `uploads`, the key columns, `ledger_entries.site_id` and the auth tables. M9 is this file.
- **Auth = Better Auth on D1** (I10). Users become Better Auth `user` rows, and the **Base44 user ids are kept as the Better Auth ids**. No passwords, accounts, sessions or verification rows are imported (§2.3).
- **Files (M6/I12):** public files are served at `/media/public/<key>` and private files at `/media/private/<key>?exp=<unix>&sig=<hmac>`. The Worker's `run_worker_first` list is `/api/*`, `/functions/*`, `/media/*`, `/ws-user-apps/*`, `/parties/*`.
- **Money (I14):** strict `^-?\d+(\.\d{1,2})?$`, stored as integer cents. The one import exception is Q40 (§0.5 C1).

**What the importer is.** A Node 20+ TypeScript program in `scripts/import/`. The operator runs it on their own computer, like the export scripts. It reads **only the local export folder** and never calls Base44. Lazy password checks against Base44 belong to the Worker (auth 8), not to the import. It writes D1 with `wrangler d1 execute <DB> --remote --file` (PLAN Phase 8 step 3). It writes R2 through the bucket's S3-compatible endpoint, using a token scoped to that one bucket (`wrangler r2 object put` is fine while there are only a few files). Sub-commands: `preflight`, `plan`, `apply`, `reconcile` and `golive` (§9). Execution order is in §6. Sections 2–5 say *what* is written.

---

## 0. Inputs, outputs and rules for every step

### 0.1 Inputs

| Input | Written by | Used for |
|---|---|---|
| `exports/<ts>/<Entity>.ndjson` for User, Member, LedgerEntry, BalanceRequest, Institution, InstitutionEntry, Document, TrustedSite, Promotion, ChatArea, ChatMessage | `export-entities.ts` | the rows, one JSON object per line, sorted by `created_date` |
| `exports/<ts>/manifest.json` | same | `{app_id, exported_at, entities: {<Entity>: {exported, count}}, files: {public, private}}` |
| `exports/<ts>/files.ndjson` | same | every file reference `{entity, id, field, kind: "public"\|"private", value}`. `field` is a JSON path such as `photo_url` or `bans[0].photo`. |
| `exports/<ts>/files/` and `files/index.ndjson` | `export-files.ts` | local copies named `<first 32 hex of sha256(value)>-<sanitised last path segment>`. Index lines are `{value, kind, local, content_type?}`. |
| `--files-from <dir>` (repeatable) | earlier export folders | reuses copies downloaded in earlier runs. Each private copy cost one Base44 credit. |
| `exports/overrides.json` (git-ignored, because it sits under `exports/`) | operator, from the owner's answers | decisions for DECIDE items (§0.3), the admin list (Q4), owner-approved corrections |
| Phase 1 dashboard CSVs (optional) | owner | a second count source (PLAN Phase 8 step 4) |
| Target D1 state | `wrangler d1 export <DB> --remote --output …`, loaded into a local SQLite file | collision checks, idempotency (§7), reconciliation (§8) |
| Env vars (never written to disk) | operator | the R2 S3 token, and the trusted-site key encryption secret (institutions 7.1, needed by 4.5) |

`files/index.ndjson` lists only the files handled in the **last** `export-files.ts` run. A run that stopped on 402 leaves out later entries even when their files are already on disk, and entries for skipped files carry no `content_type`. So the importer works out each expected local name itself, with the same function `export-files.ts` uses, and looks for it in every files folder. It uses `index.ndjson` only for content-type hints. Local paths in the index are relative to wherever that export ran, so match on the file name only.

### 0.2 Outputs

- `exports/<ts>/import/<run-id>/`: `preflight.json`, `report.md` and `report.json` (§8), `sql/*.sql` (§6), `file-map.ndjson` (§5.6), `money-rounding.csv` (C1), and `owner/*.csv` (the lists sent to the owner, §8.9). Everything sits under `exports/`, which is git-ignored because it holds personal data. Console output gives counts only, never names, emails or keys.
- In D1: the imported rows, plus the bookkeeping tables of §7.1.
- In R2: objects under `public/b44-…` and `private/b44-…` (§5.3).

### 0.3 Severity of a finding

| Level | Rehearsal run | Final run (`--final`) |
|---|---|---|
| **BLOCK** | stops before any write | stops before any write |
| **DECIDE** | applies the default stated at that step and lists it in the report | stops unless `overrides.json` records a decision for that exact item (table + id + step) |
| **WARN** | listed in the report | listed in the report |
| **INFO** | counted in the report | counted in the report |

So rehearsals always get through on defaults, while the final run cannot quietly rely on a default the owner never saw.

### 0.4 Never

1. Never call Base44 or any `*.base44.*` / `supabase.co` host. Everything comes from the export folder.
2. Never change an id, a `created_date`, a `member_code`, an `institution_code` or a chat `code`. Exceptions: the deterministic code repair of 1.5, and an owner override.
3. Never use `INSERT OR REPLACE`. In SQLite it deletes the row and inserts it again, which breaks foreign keys from child rows. Upsert with `ON CONFLICT … DO UPDATE` (§6.2).
4. Never round money silently (C1), and never "fix" a row silently. Every changed value appears in the report (data-model 6 design notes).
5. Never write a TrustedSite key in plaintext: not to D1, not to a report, not to a log. Reports show only the last 4 characters.
6. Never write a row that cannot be traced to an export row, except the derived rows of §4 and owner-approved corrections. Each of these is recorded in `import_rows` with `source = 'derived:<step>:…'`.
7. Never update or delete a D1 row that the import did not write (a "native" row, §7.5).

### 0.5 Value codecs (used by every mapping in §2–§4)

| Codec | Applies to | Rule |
|---|---|---|
| **C1 Money** | `balance`, `amount`, `balance_after`, `current_balance`, `requested_balance` | (1) Missing or `null`: NULL where the column allows it; otherwise the step says what to do. (2) A JSON number becomes its shortest round-trip text, `String(v)`. If that text has an exponent (`1e-7`, `1e+21`), expand it to plain decimal digits by string manipulation, never by float maths. A string is trimmed. `NaN`, `Infinity`, booleans and other types are **BLOCK**. (3) Text that matches `^-?\d+(\.\d{1,2})?$` becomes cents from the digits, as a BigInt: `int × 100 + frac` padded to 2 digits, with the sign. The result must be a safe integer, else **BLOCK**. `-0` becomes `0`. (4) Text that matches `^-?\d+\.\d{3,}$` (fractions of a cent) is **DECIDE (Q40)**. Default: round half away from zero on the digit string, and write `table, id, field, original text, cents, delta` to `money-rounding.csv`. The original text goes to `extra._import.money_original.<field>`. (5) Anything else (`"1,000"`, `"+5"`, `".5"`, `"abc"`) is **BLOCK**. Strict parsing (I14) stays the rule for every API input. Q40 rounding exists only here, for values Base44 already stored. |
| **C2 Timestamp** | `created_date`, `updated_date`, `reviewed_date`, `last_used`, `chartered_on`, Better Auth `createdAt`/`updatedAt` | Accept ISO 8601 date-times with any number of fraction digits and an optional zone (`Z`, `±HH:MM`, `±HHMM`). Parse the fields by hand, because JavaScript reads a zone-less date-time as *local* time. **A value without a zone is treated as UTC** (data-model T2; contract 2.4). This covers the naive Base44 form `2026-12-19T02:19:00.123000`. Apply the offset, cut the fraction to milliseconds (truncate, never round, so order is kept), and output `YYYY-MM-DDTHH:MM:SS.sssZ` (24 characters, so text order is time order). A bare `YYYY-MM-DD` in a timestamp field: `chartered_on` keeps it as it is (institutions 2.1 says keep imported values, and the UI reads it as UTC midnight either way); any other field becomes midnight UTC + WARN. Epoch numbers are converted + WARN. Anything else is **BLOCK** for envelope fields, else NULL + WARN with the original in `extra._import`. |
| **C3 Calendar date** | `dob`, `renewed_until`, `tax_anchor`, `card_ordered_on` | Must end up as `YYYY-MM-DD` and a real calendar date (membership 1.6: anything else crashes the card). A date-time at exactly midnight with `Z` or no zone gives its date part + INFO. Any other time of day, or a non-UTC offset, is **DECIDE** (default: date part in UTC, listed). Empty string becomes NULL. Anything else is **BLOCK**. Nothing is filled in: a NULL `renewed_until` stays NULL and the UI's "created + 6 months" applies (membership 4.1; Q20 covers new cards only). |
| **C4 Code** | `member_code`, `institution_code` | A JSON number must be a safe integer and becomes its digits; if it is not safe the digits are lost: **BLOCK**. A string is kept verbatim. The result must be `^[0-9]{13}$`. Exactly 12 digits that came from a JSON number is **DECIDE**: default left-pad with one `0`, the leading zero lost to numeric storage (data-model T3). Anything else is **BLOCK**. Non-digits are never stripped silently. |
| **C5 Boolean** | `is_sample`, `allow_stage_pass`, `disabled` | `true`/`false`, `1`/`0`, `"true"`/`"false"` become 1/0. Missing values: see the step. |
| **C6 Enum** | rank, statuses, kinds, category, visibility, role | An exact match is kept. Anything else follows that field's rule in §3. Values are never re-cased into a valid key silently (3.1 explains why). |
| **C7 Text** | names, notes, bodies, titles … | Verbatim: no trimming, no length caps. Today's form limits are enforced by the API only (data-model 6), so old longer values still import. A NUL character is **BLOCK** (it cannot go into a SQL literal). A lone UTF-16 surrogate is replaced with U+FFFD + WARN. |
| **C8 Email** | `User.email`, `Member.email`, `created_by` lookups | Trim and lower-case (auth R20). There must be exactly one `@`, else **BLOCK** for users and NULL + WARN for `Member.email`. `created_by` itself is stored verbatim; only lookups normalise it. |
| **C9 extra** | every table's `extra` | Every exported field that has no column and is not used by a step, verbatim, keys sorted. The importer's own notes (original values, missing files, provenance) go under one key `_import`, so they never clash with exported names. Must be valid JSON and at most 64 KB, else **BLOCK** (§6.3). Fields consumed by a step (for example ChatArea ban arrays, 4.3) are **not** also copied into `extra`. |
| **C10 Reference id** | `user_id`, `member_id`, `area_id`, `institution_id`, `created_by_id`, `owner_*` | A string, kept verbatim. `""` becomes NULL. Same shape check as 1.2. |

**Envelope (every entity, data-model 2.1):** `id` (C10, required), `created_date` (C2, required), `updated_date` (C2; missing → `created_date` + INFO), `created_by` (C7), `created_by_id` (C10), `is_sample` (C5, missing → 0). These are written exactly as exported, so the "Issued" dates, sort order and cursors stay as they were.

---

## 1. Preflight (reads only; runs before every `plan` and `apply`)

- [ ] **1.0 Environment.** Node ≥ 20. `wrangler whoami` shows the right Cloudflare account. The `--env` name matches the target D1 database and R2 bucket. `wrangler d1 migrations list <DB> --remote` shows no pending migrations, including `0002_import.sql` (§7.1). The secrets 4.5 and §5 need are set. `--public-origin` is given (§5.3). Any failure is **BLOCK**.
- [ ] **1.1 Export integrity.** `manifest.json` exists and its `app_id` is `6ac421a97b16077abb520671`. A file exists for each of the 11 entities. For each entity, the line count = `exported`. If `count` is not null, `exported` = `count`, else **BLOCK**: the export script prints `MISMATCH` for this, and it means a partial read. A null `count` is WARN (DECIDE in the final run). Every line parses as a JSON object with a non-empty string `id`, and ids are unique within an entity, else **BLOCK**. If the dashboard CSVs exist, their row counts must match too (WARN otherwise). **Hidden entities (data-model T4, chat T1):** compare the dashboard's table list (Phase 1 CSVs) with the 11 names. Any other table means `ENTITIES` in `export-entities.ts` must be extended and the export run again (**BLOCK** in the final run). Its rows then go to `legacy_records` (3.11), and a known shape (bans, guests, passes) also feeds 4.3.
- [ ] **1.2 Id formats (data-model T1).** For every `id` and every reference field (C10), count how many values are 24 lowercase hex. Every value must be a string of 1–64 characters from `[A-Za-z0-9_-]`, else **BLOCK**. Values that are not 24-hex are INFO: they are kept verbatim. New ids from our code are 24-hex (data-model 2.1).
- [ ] **1.3 Timestamp formats (data-model T2).** Run C2 over every timestamp field. Report each distinct shape (for example `naive-6-fraction`, `Z-3-fraction`, `offset`) with counts. A parse failure is BLOCK or WARN, per C2. Also WARN for: `created_date` later than `exported_at` + 5 minutes, `updated_date` before `created_date`, and identical `created_date` values within one table, where order then falls back to `id`.
- [ ] **1.4 Calendar dates.** Run C3 over `dob`, `renewed_until`, `tax_anchor` and `card_ordered_on`. A missing `dob` is **BLOCK**: the column is NOT NULL and the card crashes without it. A `dob` outside 1900-01-01 … today is WARN.
- [ ] **1.5 Codes (data-model T3).** Run C4 over every `member_code` and `institution_code`. A duplicate `member_code` or duplicate `institution_code` is **BLOCK**: no number changes without the owner's OK (Q18), so it needs an override naming the new number. A `member_code` equal to an `institution_code` is WARN (Q107: never again for new codes). Institutions without a code are INFO (T12, IMP-4).
- [ ] **1.6 Duplicate last-five digits (Q18; membership 3.2 rule 3 and 12.10).** Group members by the last 5 digits of `member_code`. Every group with more than one card is WARN and goes to `owner/last-five-clashes.csv` (codes, names, account emails). These numbers are **kept unchanged**. After import, `codeLogin.lookup` answers 409 "Those digits match more than one card. Sign in with email or Google instead." for those digits (review M8), and new cards never take a used tail (membership 12.1 step 5). Changing a number needs the owner's OK and an override (Q18).
- [ ] **1.7 Users and emails.** Run C8 over every User email. Two Users whose emails are equal after C8 (they differ only in case or spaces) are **BLOCK** until an override says which account keeps the address (IMP-1). Better Auth's `user.email` is unique, so both cannot be stored. Also:
  - A User without an email is **BLOCK**, except service users (`is_service: true`), which are INFO and not imported (2.2).
  - A `role` other than `admin`/`user` is DECIDE: default `user`, listed.
  - More than one Member with the same `user_id` is **DECIDE (Q16)**: default keep the link on the oldest card (smallest `created_date`, then `id`); the others get `user_id` NULL with `extra._import.legacy_user_id`; listed.
  - A `Member.email` that differs from its User's email is INFO, listed. `codeLogin` shows `Member.email`.
  - Users whose export says `is_verified: false` are INFO, listed (see 2.2).
- [ ] **1.8 Orphans (references to rows that are not in the export).** For each reference, the result is:

  | Reference | If the parent is missing |
  |---|---|
  | `Member.user_id` → User | Normal path: a stub user from `Member.email`, if that address is free (INFO). Otherwise **DECIDE (Q5)**: default unlink (`user_id` NULL, `extra._import.legacy_user_id`), listed in `owner/unlinked-cards.csv`. |
  | `LedgerEntry.member_id` → Member | **DECIDE**: default move the line to `legacy_records` as `rejected:LedgerEntry` (3.11). Listed; the money check of §8.3 shows the effect. |
  | `BalanceRequest.member_id` / `member_code` → Member | `member_id` NULL (the column allows it), INFO. |
  | `InstitutionEntry.institution_id` → Institution | Match on `institution_name` if that is unique, INFO. Otherwise **DECIDE**: default `legacy_records`. |
  | `InstitutionEntry.member_id` → Member | `member_id` NULL + `extra._import.legacy_member_id`, WARN. Feeds 4.2. |
  | `Document.member_id` → Member | **DECIDE**: default `legacy_records`. The file is still copied (§5) so nothing is lost. |
  | `ChatMessage.area_id` → ChatArea | `legacy_records`, WARN. |
  | `Promotion.area_id` → ChatArea (`kind: 'chat'`) | **DECIDE**: default `legacy_records`. |
  | owner and author references (`owner_member_id`, message `member_id`, ban/guest member) | NULL, WARN. A ban or guest row without a member goes to `legacy_records`. |
  | `created_by_id`, `reviewed_by_id` → users | No foreign key (data-model 4). Counted only, INFO. |

- [ ] **1.9 Money.** Run C1 over every money field and write the rounding list (Q40). Also:
  - A negative `Member.balance` or `Institution.balance` is **DECIDE (Q35)**. The schema has `CHECK (balance_cents >= 0)` (institutions 4 `deposit` step 5), so the row cannot be stored as it is. Rehearsal default: store 0 and write one owner-approved correction line (4.7). Final run: an override must say what to do with each one. Listed in `owner/negative-balances.csv`.
  - A negative `requested_balance` is **BLOCK** (CHECK ≥ 0).
  - A missing `Member.balance` becomes 0 + WARN (the Base44 card showed "NaN").
  - A missing `LedgerEntry.amount`/`balance_after` or `InstitutionEntry.amount`/`balance_after` is **BLOCK**: the columns are NOT NULL and there is no reliable way to rebuild them.
- [ ] **1.10 Enumerations (data-model T17, T6).** List every distinct value, with counts, of: `Member.rank`, `ChatArea.rank_min`, `ChatArea.visibility`, `BalanceRequest.status`, `Document.status`, `Document.category`, `Institution.kind`, `Promotion.kind`, `TrustedSite.status` and `User.role`. Values outside the lists of §3 follow each field's rule there. The free-form `LedgerEntry.kind`, `InstitutionEntry.kind` and `LedgerEntry.period` are INFO only: their distinct values and shapes are listed for the docs (no CHECK; kept verbatim).
- [ ] **1.11 Structure.**
  - Required text (`full_name`, `Institution.name`, `ChatArea.name`, `ChatArea.code`, `Document.title`, `TrustedSite.name`, `ChatMessage.body`, `Promotion.title`) must not be blank, else the rule of §3 applies.
  - A duplicate `ChatArea.code` is **BLOCK**. Chat codes get a shape summary (data-model T10, chat T2).
  - A duplicate TrustedSite `api_key` is **BLOCK** (`api_key_sha256` is unique). A key that does not match `^cap_[0-9a-f]{48}$` is WARN; it still imports, because look-up is by hash.
  - A `website_url` that is not an http(s) origin is WARN; 3.7 normalises it.
  - A `Promotion.priority` that is not an integer is **BLOCK** (data-model T16): the column type must change to REAL before import, which is a schema decision, not an owner question.
  - A `ChatArea.member_count` that is not a non-negative integer is WARN.
  - A Promotion that breaks `kind='chat' ⇒ area_id`, `kind='link' ⇒ url` follows 3.10.
- [ ] **1.12 Unknown fields (data-model T5, T4, T8, T9, T11).** For each entity, list every field name that has no column, with counts. They go to `extra` (C9). Flag the names that could be links which the mapping should use:
  - owner or author fields: `owner_id`, `owner_member_id`, `member_id`, `author_id`, `user_id` on ChatArea, ChatMessage or Promotion;
  - `member_id` on InstitutionEntry;
  - `site_id` or `trusted_site_id` on LedgerEntry;
  - `email` on Member;
  - a grant flag on Member (`opening_granted*`, `granted*`);
  - `code` on Promotion;
  - arrays on ChatArea (`bans`, `banned`, `guests`, `whitelist`, `passes`, `stage_passes`, `participants` …).

  The first rehearsal pins the names actually found into the mapping config (`scripts/import/mapping.ts`). From then on an unexpected new field name is WARN.
- [ ] **1.13 Files (Q65).** Join `files.ndjson` with the local folders (0.1). For each unique `value`, check whether a local copy exists, its size (0 bytes counts as missing), its sha256 and its sniffed type (§5.2). Report:
  - missing public files, and missing private files (by `export-files.ts`'s own count: "Private files still to fetch");
  - rejected types (5.2);
  - references in fields that §5.6 does not rewrite (free text, `extra`).

  Missing files are WARN in rehearsals. In the final run they are **DECIDE (Q65)**: default import without them (5.6 says how each field looks), listed in `owner/missing-files.csv`. To limit credit use, copy the previous export's `files/` folder into the new export folder before running `export-files.ts` for the final export. It then skips the files it already has (same reference, same name) and spends credits only on documents uploaded since.
- [ ] **1.14 Target state (apply and plan only).** Load the current target dump.
  - The tables and columns of 0001/0002 exist, else **BLOCK**: `opening_granted_at`, `institution_holdings`, `uploads`, `api_key_sha256`/`api_key_enc`, `ledger_entries.site_id`, the Better Auth tables (auth 8) and §7.1.
  - `import_meta.go_live_at` is unset, else **BLOCK** (§7.8).
  - Count the native rows (rows not in `import_rows`, §7.5) per table.
  - Any unique value in the export that a native row already uses is **BLOCK**: `member_code`, the last-five tail where a native card has it, `user.email`, `members.user_id`, `chat_areas.code`, `institution_code`, `api_key_sha256`.
- [ ] **1.15 Decisions.** List every DECIDE item with its default and whether `overrides.json` covers it. In a final run, any uncovered item stops the run. Write `preflight.json`. If anything is BLOCK, exit with a non-zero code.

---

## 2. Users: Better Auth `user` rows

- [ ] **2.1 Pick the source.** If `User.ndjson` is non-empty and 1.1 passed for it, use the **normal path** (2.2). If the User export is missing, empty, or was refused by Base44 (count unavailable and 0 rows), use the **fallback** (2.4). The report says which path ran (Q5).
- [ ] **2.2 Normal path: mapping.** Rows go to Better Auth's `user` model. The importer takes physical table and column names from `src/db/schema.ts`, which auth.md 8 defines. That is also where the `users` columns of data-model 6 end up, as Better Auth fields or `additionalFields`. So the logical names below never drift from what the Worker reads.

  | Base44 User field | Better Auth `user` field | Rule |
  |---|---|---|
  | `id` | `id` | Verbatim: the Base44 id **is** the Better Auth id (I10), so `Member.user_id`, `created_by_id` and the uploads' uploader ids keep pointing at the right account (auth 7.1 #1). |
  | `email` | `email` | C8, required (1.7). |
  | `full_name` | `name` | Verbatim. NULL becomes `''`, because Better Auth requires a name; `/me` sends `''` back as `null` (auth 8). |
  | — | `emailVerified` | `true` for every imported user (auth 7.1 #4). Resetting a password or using Google proves ownership of the email anyway. The export's `is_verified` is kept in `extra`; users with `false` are listed (1.7). |
  | `role` | `role` (admin plugin) | `admin` → `admin`. Anything else, or missing, → `user` (1.7). **Never derived from rank**: rank-based staff powers are computed per request (auth 6.2). |
  | `disabled` | `banned`, `banReason` | `true` → `banned = true`, `banReason = 'Disabled on Base44'`, `banExpires` NULL (Q12). |
  | — | `image` | NULL. The bundle never reads it. A picture URL from the export stays in `extra`. |
  | `created_date`, `updated_date` | `createdAt`, `updatedAt` | C2, written in the storage format the Better Auth schema uses. |
  | `created_by`, `created_by_id`, `is_sample` | envelope `additionalFields` (data-model 2.1) | Verbatim. |
  | every other field (`app_id`, `_app_role`, `is_service`, …) | `extra` | C9. |

  Users with `is_service: true` are not imported (INFO).
- [ ] **2.3 No credentials, accounts, sessions or verification rows.** The import writes **zero** rows to Better Auth's `account`, `session` and `verification` tables:
  - Passwords cannot be exported (auth 7.1 #3; Q6). An email user gets a local password through the lazy check against Base44 (`admin.setUserPassword`) or through "Forgot password?" (auth R10: works for accounts with no password). Both create the `credential` account row at that moment (auth 8).
  - Google users get their `google` account row the first time they sign in with Google. It is linked by verified email (Q11, Q1).
  - Base44 tokens are not valid on the new site, so every user signs in once after the move. Our JWT is tied to a fresh D1 `session` row (auth 8).
- [ ] **2.4 Fallback without a User export (auth 7.1 #2; Q5).** Rebuild users from:
  1. each distinct `Member.user_id`: email = `Member.email` (C8), `name` = `Member.full_name`, `createdAt` = that member's `created_date`;
  2. every `(created_by_id, created_by)` pair across all entities (the envelope carries the creator's id and email), which also finds people without a card, such as administrators who chartered institutions or linked websites.

  Rules:
  - If the two sources give the same id with different emails, Member wins, WARN.
  - If one email maps to two ids, **BLOCK** (IMP-1).
  - A `Member.user_id` with no email anywhere is **DECIDE (Q5)**: default unlink the card (as in 1.8), listed.
  - Every rebuilt user has `role = 'user'` and `emailVerified = true`.
- [ ] **2.5 Administrators (Q4).** `overrides.json` → `admins: [{email, added_on}]` lists the administrator emails the owner names.
  - If the email exists, set `role = 'admin'`.
  - If not, create a user with a deterministic id (8 hex of the Unix seconds of `added_on`, then the first 16 hex of `sha256('admin:' + email)`), `role = 'admin'`, `source = 'derived:2.5'`.

  The report lists the final admin set, so the owner can confirm it. Without an override, the admins are whatever the export says (normal path), or nobody (fallback). The fallback with no admins is DECIDE in the final run.
- [ ] **2.6 Cross-checks.** After 2.2–2.5:
  - every non-NULL `members.user_id` resolves to a `user.id`;
  - no two members share a `user_id` (1.7);
  - every `user.email` is lower-case and unique.

  Report users without a card (INFO) and cards without a user (WARN, `owner/unlinked-cards.csv`).

---

## 3. Entity field mappings (export field → D1 column)

Every table also gets the envelope columns (§0.5) and `extra` (C9). "→ legacy" means the row is stored in `legacy_records` as `entity = 'rejected:<Entity>'`, `data = {record, reason, step}` (3.11) instead of its table.

- [ ] **3.1 Member → `members`** (data-model 3.1; membership 2 and 15.6: keep `member_code`, `created_date`, `renewed_until`, `tax_anchor`, `card_ordered_on` and `rank` as they are).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `user_id` | `user_id` | C10; 1.7, 1.8, 2.6 |
  | `full_name` | `full_name` | C7; blank → **BLOCK** (the directory crashes on it) |
  | `dob` | `dob` | C3, required |
  | `member_code` | `member_code` | C4, required, unique; last-five clashes kept (1.6) |
  | `rank` | `rank` | Exact rank key → kept. Missing or `''` → `resident`, as the UI shows it. Any other value (including case variants such as `Treasurer`) → **DECIDE (IMP-5)**: default `resident`, with the original in `extra._import.legacy_rank`. Base44's UI matched keys exactly (`ny.find(t=>t.key===e)`), so such a card was shown as Resident with Resident powers. Re-casing it to `treasurer` would quietly make the person staff. Administrators can set the intended rank after import (Q23). |
  | `balance` | `balance_cents` | C1; 1.9 |
  | `photo_url` | `photo_url` | §5.6 rewrite |
  | `renewed_until`, `tax_anchor`, `card_ordered_on` | same | C3, nullable, never filled in |
  | `email` | `email` | C8, nullable. If the export has no such field, NULL, and the Worker joins `user.email` (data-model T8). |
  | — | `opening_granted_at` | 4.1 |
  | — | `code_tail` (if the migration makes it a plain column instead of a generated one, membership 15.7) | last 5 digits of `member_code`; nothing to write if it is generated |

  Overdue assessment periods are **not** collected by the import. `tax_anchor` is kept, so a member who had periods awaiting collection on Base44 is charged for all of them at their first page load after the move, compounding per Q30. Base44's functions were failing with 402 for a while, so this can be several periods at once. The report lists members with more than one period due (INFO, Q30, Q32).
- [ ] **3.2 LedgerEntry → `ledger_entries`** (append-only; data-model 3.2).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `member_id` | `member_id` | C10, required; 1.8 |
  | `kind` | `kind` | verbatim (T6), even if it equals one of our new kinds |
  | `amount`, `balance_after` | `amount_cents`, `balance_after_cents` | C1, required |
  | `note`, `period` | same | C7 |
  | `site_id` / `trusted_site_id` if present | `site_id` | C10, else NULL (no foreign key, institutions 6 step 9) |

  The import adds no ledger lines of its own, except owner-approved corrections (4.7).
- [ ] **3.3 BalanceRequest → `balance_requests`** (data-model 3.3).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `member_code` | `member_code` | verbatim text (C7; a JSON number becomes its digits as in C4) |
  | `member_id` if present | `member_id` | C10. Otherwise resolve: strip non-digits from `member_code`; if exactly 13 digits match a member, use that id; else NULL (INFO). |
  | `full_name`, `note`, `review_note` | same | C7 |
  | `current_balance` | `current_balance_cents` | C1, nullable |
  | `requested_balance` | `requested_balance_cents` | C1, required, ≥ 0 (1.9) |
  | `status` | `status` | `pending`/`approved`/`rejected` kept. `approve` → `approved` and `reject`, `declined`, `denied` → `rejected` (INFO). Missing → `pending`. Anything else → **DECIDE**: default `pending`, listed (it then shows again in the admin queue). |
  | `reviewed_by_id`, or `reviewed_by` (an email) | `reviewed_by_id` (I19) | C10. An email is looked up in `user` (C8), with the original kept in `extra`. |
  | `reviewed_date` | `reviewed_date` | C2, nullable |
- [ ] **3.4 Institution → `institutions`** (data-model 3.4; institutions 2.1).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `name` | `name` | C7; blank → **BLOCK** |
  | `kind` | `kind` | `government`/`school`/`agency`/`bank`/`other` kept. Missing or other values → **DECIDE**: default `other`, original in `extra._import.legacy_kind`. |
  | `institution_code` | `institution_code` | C4, nullable (T12; IMP-4) |
  | `balance` | `balance_cents` | C1; 1.9 |
  | `note` | `note` | C7 |
  | `chartered_on` | `chartered_on` | C2 (a date-only value is kept, see C2) |

  More than one `kind = 'government'` row is WARN (Q104). All of them are kept. Fees credit the newest one, which is the one the Charters tab shows (chat 1.3), and the optional `inst_one_government` index is not created. If there is none, nothing is created: the fee helper creates it on the first fee (chat 1.3).
- [ ] **3.5 InstitutionEntry → `institution_entries`** (data-model 3.5).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `institution_id` | `institution_id` | C10, required. If missing, match `institution_name` (1.8). |
  | `institution_name`, `note` | same | C7 |
  | `member_id` (or the candidate found in 1.12) | `member_id` | C10, nullable; 1.8 |
  | `kind` | `kind` | verbatim |
  | `amount`, `balance_after` | `amount_cents`, `balance_after_cents` | C1, required |
- [ ] **3.6 Document → `documents`** (data-model 3.6; balances 3.4–3.5).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `member_id` | `member_id` | C10, required; 1.8 |
  | `title` | `title` | C7. Blank → **DECIDE**: default `file_name`, else `Document`. |
  | `category` | `category` | `Government ID`/`Paperwork`/`Capital record`/`Other` kept. Any other value → **DECIDE**: default `Other`, with the original in `extra._import.legacy_category`. |
  | `file_uri` | `file_uri` | §5.6 rewrite, required |
  | `file_name`, `review_note` | same | C7 |
  | `status` | `status` | `pending`/`approved`/`rejected`, else as in 3.3. Decisions are final (Q57) and are kept as they are. |
  | `reviewed_by_id` / `reviewed_by`, `reviewed_date` | `reviewed_by_id`, `reviewed_date` | as in 3.3 |
- [ ] **3.7 TrustedSite → `trusted_sites`** (data-model 3.7; institutions 2.3 and 7.1).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `name` | `name` | C7; blank → `website_url` + WARN |
  | `website_url` | `website_url` | Must parse as an http(s) URL, else **BLOCK**. If it is not already an origin, store `new URL(v).origin` + WARN. The UI always stored an origin, and the Origin check compares exact origins. |
  | `api_key` | `api_key_sha256`, `api_key_enc` | 4.5. Never stored in plaintext; never put in `extra`. |
  | `status` | `status` | `active`/`paused` kept. Anything else → **DECIDE**: default `paused` (the safe choice), listed. |
  | `request_count` | `request_count` | integer ≥ 0; missing → 0 |
  | `last_used` | `last_used` | C2, nullable |

  Imported keys keep working once each partner switches to the new URL (Q111). Admins can still reveal them (Q118).
- [ ] **3.8 ChatArea → `chat_areas`** (data-model 3.9; chat 9.1).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `code` | `code` | verbatim, required, unique (chat T2: existing links keep working) |
  | `name` | `name` | C7; blank → `code` + WARN |
  | `purpose`, `theme_color` | same | C7 |
  | `rank_min` | `rank_min` | as `rank` in 3.1 (missing or other → `resident`, the UI's fallback; DECIDE for other values) |
  | `visibility` | `visibility` | `private` → `private`. Anything else, or missing, → `public`, which is how the UI treated it (`` (e.visibility\|\|`public`)===`private` ``). INFO. |
  | `logo_url`, `background_url` | same | §5.6 rewrite |
  | `allow_stage_pass` | `allow_stage_pass` | C5. Missing → **DECIDE**: default **0**, because the settings toggle showed "Stage passes off" for a missing value (`` b.allow_stage_pass?`on`:`off` ``). Q81 ("on") applies to *new* areas only. |
  | `member_count` | `member_count` | integer ≥ 0; missing → 0. Old numbers are kept (Q69, T7). |
  | owner field from 1.12 | `owner_member_id` | C10. If there is none: the member whose `user_id` = `created_by_id`. This is used only when the `created_by_id` values across areas are not all one single id. A single id would mean a service account created them (chat T4), and then the column is left NULL + WARN. |
  | direct-chat marker | `kind`, `direct_key` | 4.4 |
  | ban/guest/pass arrays | — | 4.3 (consumed, not copied to `extra`) |
- [ ] **3.9 ChatMessage → `chat_messages`** (data-model 3.10).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `area_id` | `area_id` | C10, required; orphan → legacy |
  | `body` | `body` | C7, verbatim; blank → legacy. **Never rewritten**, even if it contains a Base44 URL (§5.7). |
  | `member_name` | `member_name` | C7 |
  | author field from 1.12 | `member_id` | C10. If there is none: the member whose `user_id` = `created_by_id` (same service-account test as 3.8), else NULL. |
- [ ] **3.10 Promotion → `promotions`** (data-model 3.8; chat 9.3).

  | Export field | Column | Codec / rule |
  |---|---|---|
  | `kind` | `kind` | `chat`/`link`; anything else → legacy (DECIDE) |
  | `title` | `title` | C7; blank → legacy (DECIDE) |
  | `blurb`, `owner_name` | same | C7 |
  | `image_url` | `image_url` | §5.6 rewrite |
  | `url` | `url` | verbatim. A link to the old app's own address (`https://cap-govt.base44.app/…`) → **DECIDE (IMP-6)**: default rewrite the origin to `--public-origin` and keep the path. Links to any other site (including the original `cap-vault.base44.app`, PLAN finding 6) are kept. |
  | `area_id` | `area_id` | C10. If `kind = 'chat'` and `area_id` is missing but a `code` is present, resolve the area by code. Still none → legacy (DECIDE). |
  | `priority` | `priority` | integer (1.11; chat T3) |
  | owner field from 1.12 | `owner_member_id` | as in 3.8 |
  | `code` | — | not stored (I23). It goes to `extra` and the response joins the live area code (T11). |

  Promotions never end (Q88), so all of them are imported.
- [ ] **3.11 Everything else → `legacy_records`.** Rows of entities that are not modelled (1.1) are stored as `(entity = '<Entity>', id, data = <the row as exported>, imported_date)`. Rows of known entities that could not be placed are stored as `entity = 'rejected:<Entity>'`. Rows deleted on Base44 are archived as `entity = 'deleted:<Entity>'` (7.4). The report counts each kind.

---

## 4. Derived rows (written by the import, traceable to the export)

- [ ] **4.1 `members.opening_granted_at` (Q39; I7; membership 6 and 12.2).** Set it on **every imported member**, so that `openingGrant` never pays an imported member again.
  - The value is the `created_date` of that member's first ledger line that looks like the grant (`amount_cents = 1000000` and `kind = 'adjustment'`, or a note matching `/opening|welcome|grant/i`). If there is none, it is the member's own `created_date`. An export grant flag (1.12) is used if one exists, and kept in `extra`.
  - **Q39 default (yes, everyone already had it):** the marker is set for all members, including those with no grant-like line.
  - Members with no such line **and** a balance below 10,000 are listed in `owner/opening-grant-check.csv` (INFO). These may be people whose grant failed while Base44 was out of credits.
  - Only an override `opening_grant_not_received: [member ids]` leaves the marker NULL. `openingGrant` then pays those members 10,000 CAP at their next page load (membership 12.2).
- [ ] **4.2 `institution_holdings` back-fill (I9; institutions 2.4; Q98–Q101).** Fill the table from the imported `institution_entries`, once per run. Until go-live the table is wholly owned by the import, so each run recomputes it from all imported entries (7.6). After go-live it is the only source of truth and is never rebuilt (institutions 2.4).
  1. Use only lines that have a `member_id`. If **no** imported line has one (T14), every holding starts at 0: write no rows and send the owner `owner/institutions-holding-money.csv` (institution, balance), as institutions 2.4 requires.
  2. Classify each line:
     - `kind = 'funding'` → a deposit;
     - `kind = 'spending'` → a withdrawal;
     - `adjustment` and every other kind → skipped.
  3. **Fee credits are not deposits.** For the `government` institution, a funding line is a fee credit, and is skipped, when either:
     - its note matches `/fee|assessment|renewal|card|chat area|stage pass|promotion|boost/i`; or
     - a ledger line of the same member exists within ±5 s with `amount = −(this amount)` and a fee-like `kind` or note.

     Every other funding line counts as a deposit. Members could deposit into the treasury (Q101).
  4. Holding = Σ deposits − Σ withdrawals per `(member_id, institution_id)`, with `updated_at` = the newest line's `created_date`. A total below 0 is stored as 0 + WARN (institutions 2.4). Rows with a total of 0 are not written.
  5. The classification table (line → deposit/withdrawal/fee/skipped) goes into the report. Its rule may be tightened once the first export shows the real notes (institutions §9).
  6. If an institution's holdings add up to more than its balance, that is WARN (Q100).
- [ ] **4.3 Chat bans, guests and stage passes (data-model 3.9.1 and T4; chat T1).** The tables are data-model's `chat_area_bans`, `chat_area_guests` and `chat_area_passes` (chat T1 calls them `chat_bans`, `chat_guests`, `chat_passes`: the same tables).
  - **Source A, arrays on ChatArea (1.12).** Each element becomes one row:
    - `area_id` = the area;
    - `member_id` = the element's `member_id`, else the member found by its `member_code`;
    - `member_code` and `member_name` from the element, else from that member;
    - `reason` (bans) and `banned_by_member_id` if present;
    - `paid_cents` (passes) = the element's amount via C1, else 3,000,000;
    - envelope dates from the element, else the area's.
  - **Source B, a hidden entity** (1.1). Map it the same way.
  - Row `id` = the element's own id when it passes 1.2, else deterministic: 8 hex of the Unix seconds of the row's `created_date`, then the first 16 hex of `sha256('<table>:<area_id>:<member_id>')`. Reruns then produce the same ids.
  - Duplicate `(area_id, member_id)` → keep the oldest, WARN. A member that cannot be resolved → legacy.
  - **Stage passes with no stored record (DECIDE, Q78).** If neither source shows passes, derive them from ledger lines that look like a stage-pass purchase: `amount_cents = −3000000`, plus a `kind` or note that mentions a stage pass and names an area by code or name. Each such line gives `chat_area_passes(area, member, paid_cents = 3000000, created_date = the line's)`. Default: create them, because passes last forever (Q78), so a member who paid 30,000 keeps access. Listed.
- [ ] **4.4 Direct chats (chat T5; data-model 3.9 A10).** If the export marks one-to-one areas (a `kind`/`type`/`direct` field, or a participants pair), set `kind = 'direct'` and `direct_key` = the two member ids, sorted and joined with `:`. Otherwise every imported area is `kind = 'area'`, and the report lists likely direct chats (private areas with exactly two people between the owner and the guests), INFO. If one of those two later presses "Open direct chat", they may get a new area instead of the old one. That is acceptable, because the old one keeps its messages.
- [ ] **4.5 Trusted-site keys (I8; institutions 7.1).**
  - `api_key_sha256` = lowercase hex SHA-256 of the exact exported key.
  - `api_key_enc` = `v1:` + base64(12-byte random IV ‖ AES-GCM ciphertext and tag), under the Worker's site-key secret.
  - The importer **imports the same encrypt function from `src/`** (WebCrypto works in Node), so there is one implementation. It reads the secret from an env var and never writes it to disk.
  - **Idempotency:** the IV is random, so `api_key_enc` differs on every run. The row hash (§7.2) therefore covers `api_key_sha256` and not `api_key_enc`, and an unchanged key is not rewritten.
  - **Self-check:** decrypt what was just produced, and compare its SHA-256 with `api_key_sha256`.
- [ ] **4.6 Nothing else is derived.** The import does not:
  - write ledger lines (except 4.7);
  - create the treasury (3.4);
  - fill `renewed_until` (Q20, C3);
  - collect assessments (3.1; Q30, Q32);
  - credit fees to the treasury retroactively (Q37);
  - touch `member_count`.
- [ ] **4.7 Owner-approved corrections.** Only from `overrides.json` → `corrections: [{table, id, field, value, reason, question}]`. A money correction sets the new balance and writes one ledger line in the same SQL file:
  - `kind = 'adjustment'`, `amount` = new − old, `balance_after` = new;
  - `note = 'Import correction approved by the owner (<question>)'`;
  - a deterministic id as in 4.3;
  - `source = 'derived:4.7'`.

  In rehearsals the 1.9 default writes the same kind of line. A correction that would create a last-five clash or a duplicate unique value is **BLOCK**.

---

## 5. Files: R2 objects, the `uploads` table and the URL rewrite

The file steps run **before** any row is written (§6.1), so no row ever points at an object that is not there yet.

- [ ] **5.1 Inventory.** Take the unique `value`s of `files.ndjson`. For each one, find its local copy (0.1, 1.13) and every reference `(entity, id, field)` to it. One value referenced by several records (a promotion reusing an area logo, two cards sharing a photo) gives one object and one `uploads` row, with many references.
- [ ] **5.2 Check each copy.**
  - Size > 0; compute the sha256 of the content.
  - Sniff the type from the first bytes: PNG `89 50 4E 47`, JPEG `FF D8 FF`, GIF `GIF8`, WEBP `RIFF….WEBP`, PDF `%PDF-`, DOCX `PK 03 04` (a zip with `word/`), DOC `D0 CF 11 E0`, TXT (valid UTF-8 without NUL).
  - **Public files** must be PNG, JPEG, GIF or WEBP. Anything else (SVG, HTML …) is `rejected` (WARN): it would be served from our own origin, so it is treated as missing (5.6) unless an override accepts it.
  - **Private files** are always copied (they are members' documents). A type outside balances 3.5's allowlist is stored as `application/octet-stream`, and the serving route then forces a download.
  - Size above today's upload limit (5 MB photo, 20 MB document) is WARN only: limits apply to new uploads.
- [ ] **5.3 Key layout (M6/I12).**
  - R2 key = `<visibility>/b44-<sha32><ext>`. `<visibility>` is `public` or `private`. `<sha32>` is the first 32 hex of sha256 of the **old value**, the same prefix `export-files.ts` uses for its local names. `<ext>` comes from the sniffed type (`.png .jpg .gif .webp .pdf .docx .doc .txt`), else from the old name if it is in that list, else nothing.
  - The key depends only on the old reference, so every run, staging or production, rehearsal or final, gives the same key.
  - URL path = `/media/` + R2 key. A public file is served at `<origin>/media/public/b44-…`. A private file's `file_uri` *is* its R2 key (`private/b44-…`), and its signed URL is `/media/private/b44-…?exp=<unix>&sig=<hmac>` (balances 3.5: `/media/<file_uri>?exp=…&sig=…`).
  - The `b44-` prefix marks imported objects, so they are never confused with new uploads (`<uuid><ext>`).
- [ ] **5.4 Copy to R2.** For each checked file:
  1. `HeadObject`.
  2. If the object exists with the same size and the same `sha256` custom metadata → skip (INFO).
  3. If it exists with different content → overwrite + WARN. The source changed under the same reference; the newest export wins.
  4. Otherwise `PutObject` with `Content-Type`, `Cache-Control` (public: the long cache `/media/public` uses, contract 5; private: `private, no-store`) and custom metadata `sha256`, `source=base44` and `old_sha32`.
  5. Then `HeadObject` again and compare the size.

  Staging rehearsals write to the staging bucket, and the final run writes to production.
- [ ] **5.5 `uploads` rows (M3c; balances 3.4).** One row per copied file, so that `CreateFileSignedUrl` and the customize/promote checks (chat 7: only keys we issued) recognise imported keys:

  | Column | Value |
  |---|---|
  | `file_uri` | the R2 key (`public/b44-…` or `private/b44-…`) |
  | `visibility` | `public` / `private` |
  | `uploader_user_id` | the owner's account: the member's `user_id` for photos and documents, the owner member's `user_id` for area pictures and promotion images. Else the first referencing record's `created_by_id`. Else the literal `base44-import` (no foreign key; WARN). |
  | `uploader_member_id` | the owning member, else NULL |
  | `size_bytes` | the real size (> 0) |
  | `content_type` | as stored in 5.4 |
  | `original_name` | `Document.file_name` if set, else the old value's last path segment, capped at 255 characters |
  | `created_date` | the first referencing record's `created_date` (C2) |

  Missing and rejected files get no `uploads` row.
- [ ] **5.6 Rewrite map and field values.** Write `file-map.ndjson`, and the same data to D1 `import_file_map` (§7.1). The map is **kept** after cutover. Each entry is `{old_value, kind, r2_key, new_value, status: copied|missing|rejected, sha256, size_bytes, content_type, first_ref}`. The D1 fields are then set from the map:

  | Field | `copied` | `missing` or `rejected` (Q65) |
  |---|---|---|
  | `members.photo_url`, `chat_areas.logo_url`, `chat_areas.background_url`, `promotions.image_url` | `<public-origin>/media/<r2_key>` | NULL, with the old value in `extra._import.missing_file.<field>`. The UI then shows "Upload your photo" or no picture, instead of a broken image. |
  | `documents.file_uri` | `<r2_key>` (`private/b44-…`) | still `<r2_key>`. The Document row stays and the object is simply absent, so its "View" link answers 404. If the file arrives in a later export, copying it to that same key fixes the row with no D1 change. Listed per member in `owner/missing-files.csv`, so those members can upload again. |

  `<public-origin>` is `--public-origin`, a required parameter:
  - the staging Worker's origin for rehearsals;
  - for the final run, the production origin chosen in Phase 0 (`app.<domain>` recommended, else the `workers.dev` address).

  That is the absolute same-origin form UploadPublicFile returns (contract I1). `/media/public/*` also sends `Access-Control-Allow-Origin: *` (I24), so a stored URL still works when the page is opened from another of our hostnames. The map holds the key, not the URL, so a delta run with a different `--public-origin` re-renders every value. That is allowed only before go-live.
- [ ] **5.7 What is not rewritten.** These are reported (WARN) and left as they are:
  - ChatMessage `body`, every `note`, `purpose` and `blurb` (members' own text);
  - `TrustedSite.website_url` (a partner's origin);
  - references found only inside `extra`.

  The files they point at are still copied, so nothing is lost and the map can serve a later fix. The report counts each field that still holds a Base44 or Supabase host. For the rewritten fields of 5.6 that count must be 0 (§8.5).
- [ ] **5.8 Stray objects.** Report every R2 object under `public/b44-` or `private/b44-` that is not in the current map (INFO; for example left over from an earlier export). They are deleted only with `--deletions=apply` and never if any row references them.

---

## 6. Order of writes, statement shape and D1 limits

- [ ] **6.1 Order.** One run:
  1. writes `import_runs` (status `running`);
  2. does the file work of §5 (R2 objects first);
  3. **phase A, deletions** (7.4) in **reverse** order;
  4. **phase B, upserts** in this order, which every foreign key needs (data-model 4):
     1. `user` (Better Auth)
     2. `members`
     3. `institutions`
     4. `trusted_sites`
     5. `chat_areas`
     6. `ledger_entries` (with the 4.7 corrections)
     7. `balance_requests`
     8. `institution_entries`
     9. `institution_holdings`
     10. `documents`
     11. `uploads`
     12. `chat_area_bans`, `chat_area_guests`, `chat_area_passes`
     13. `chat_messages`
     14. `promotions`
     15. `legacy_records`
     16. `import_file_map`
  5. writes `import_runs` (status `applied`).

  Deletions come first so that a number or code freed by a deleted row can be taken by a new one. A swap of unique values between two existing rows (A's email moves to B) cannot be ordered safely and is **BLOCK**, to be done by hand. Do not rely on `PRAGMA defer_foreign_keys` (D1 always enforces foreign keys): the order above means no deferral is needed. No table references itself.
- [ ] **6.2 Statement shape.**
  - Insert many rows per statement with `INSERT INTO <t> (<cols>) VALUES (…),(…) ON CONFLICT(<pk>) DO UPDATE SET <col> = excluded.<col>, …`. Set every mapped column except the primary key.
  - The keys: `id` for every entity table; `(member_id, institution_id)` for `institution_holdings`; `file_uri` for `uploads`; `(entity, id)` for `legacy_records`; `old_value` for `import_file_map`.
  - Rows whose hash did not change are left out of the SQL entirely (7.2).
  - **Never `INSERT OR REPLACE`** (0.4).
- [ ] **6.3 D1 limits.**
  - **Statement size: at most 100 KB.** The generator adds rows to a statement until the next row would take it past 90,000 bytes of UTF-8, and puts at most 50 rows in one statement. A single row over 90,000 bytes is **BLOCK** (C9 caps `extra` at 64 KB, and a message body is at most a few KB).
  - **Bound parameters: at most 100 per statement.** The `.sql` files write values as SQL literals, so this limit does not apply to them. Any statement the importer sends with bound parameters is capped at ⌊100 / columns⌋ rows; for example `members` has about 20 columns, so 5 rows. That covers `wrangler d1 execute --command` reads with parameters, the D1 REST `query` endpoint, or a Worker `db.batch()` if one is ever used.
  - **Batches:** each `.sql` file holds at most 500 statements and only one table. Names are `NNN-<phase>-<table>-<part>.sql`, so they sort into the order of 6.1. Files contain **no `BEGIN`/`COMMIT`/`SAVEPOINT`**, which D1 rejects in imported files. Every statement can be repeated, so a file that stops part-way is simply run again (§7).
  - Other limits: a row may be at most 2 MB, a single query may run for at most 30 s, and a table may have at most 100 columns. None of these is near.
- [ ] **6.4 Literals.**
  - Text: `'…'` with each `'` doubled. SQLite has no backslash escapes. NUL characters are already refused by C7.
  - Integers as digits, `NULL` as `NULL`, booleans as `0`/`1`.
  - JSON (`extra`, `legacy_records.data`): `JSON.stringify` with sorted keys, then quoted as text.
  - Files are UTF-8 without a BOM.
  - A unit test feeds the generator values containing quotes, newlines, emoji and SQL keywords, then loads the file into local SQLite and compares the round trip.
- [ ] **6.5 Execution.**
  - Each file runs with `wrangler d1 execute <DB> --remote --env <env> --file <f> --yes`. Check the exit code, then re-query that table's count for the ids just written.
  - The last statement of each file upserts its rows' entries in `import_rows` and the file's own line in `import_files`, so bookkeeping lands together with the data.
  - Order: staging first, always. Production runs only after a green staging rehearsal of the same importer version.
  - Before the final production apply, record a D1 Time Travel bookmark (`wrangler d1 time-travel info <DB> --env production`) in the report. If reconciliation fails and cannot be fixed by running again, `wrangler d1 time-travel restore` returns the database to that bookmark. R2 objects are additive (`b44-` keys) and can stay.
  - A remote file import may hold the database while it runs, so run it while Base44 is frozen and before users are sent to the new site.

---

## 7. Idempotency: the final delta run can be repeated

- [ ] **7.1 Bookkeeping tables** (migration `0002_import.sql`; they may be dropped after the 60–90 day window of PLAN Phase 10, once no import can run again):

  ~~~sql
  CREATE TABLE import_runs (
    run_id       TEXT PRIMARY KEY,            -- e.g. '2026-12-20T10-00-00Z-final'
    export_stamp TEXT NOT NULL,               -- exports/<ts> folder name
    exported_at  TEXT NOT NULL,               -- manifest.exported_at
    mode         TEXT NOT NULL CHECK (mode IN ('rehearsal','final')),
    started_at   TEXT NOT NULL,
    finished_at  TEXT,
    status       TEXT NOT NULL CHECK (status IN ('running','applied','reconciled','failed')),
    summary      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(summary))
  );
  CREATE TABLE import_rows (                  -- every row the import owns
    tbl          TEXT NOT NULL,
    id           TEXT NOT NULL,               -- primary key; composite keys joined with ':'
    source       TEXT NOT NULL,               -- '<Entity>:<base44 id>' or 'derived:<step>:<key>'
    row_hash     TEXT NOT NULL,               -- sha256 of the canonical row as written (7.2)
    first_run_id TEXT NOT NULL,
    last_run_id  TEXT NOT NULL,
    PRIMARY KEY (tbl, id)
  );
  CREATE TABLE import_file_map (              -- the old→new map, kept (5.6)
    old_value    TEXT PRIMARY KEY,
    kind         TEXT NOT NULL CHECK (kind IN ('public','private')),
    r2_key       TEXT NOT NULL,
    new_value    TEXT,                        -- what the D1 field holds (URL, key, or NULL)
    status       TEXT NOT NULL CHECK (status IN ('copied','missing','rejected')),
    sha256       TEXT,
    size_bytes   INTEGER,
    content_type TEXT,
    first_ref    TEXT NOT NULL,               -- '<Entity>.<field>:<id>'
    last_run_id  TEXT NOT NULL
  );
  CREATE TABLE import_files (                 -- which generated .sql files were applied
    run_id TEXT NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL,
    PRIMARY KEY (run_id, name)
  );
  CREATE TABLE import_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);   -- 'go_live_at'
  ~~~

- [ ] **7.2 Row hash.** `row_hash` = sha256 over the canonical mapped row: every written column in schema order, after the codecs and the file rewrite, NULL encoded distinctly. Leave out the columns the app changes by itself (Better Auth's `user.updatedAt`) and the randomised `api_key_enc` (4.5). The `plan` step compares each new hash with `import_rows`:
  - not present → insert;
  - different → update;
  - equal → skip.

  **Running the same export twice therefore writes nothing.** That is the acceptance test for idempotency, and rehearsal 3 checks it (§9).
- [ ] **7.3 Upsert by id, with a conflict guard.** Before updating a row that exists in D1, recompute that row's hash from the target dump and compare it with `import_rows.row_hash`. If they differ, the row was changed in D1 after the import wrote it (a smoke test, or an early login of an imported admin). That is **BLOCK** in a final run, unless `--prefer-base44` is given (allowed on staging). Rows not in `import_rows` are never touched (7.5).
- [ ] **7.4 Deletion detection (id-set diff).** For each table, the ids in `import_rows` whose `source` is no longer in the current export (and derived rows whose source disappeared) are candidates for deletion. Rules:
  1. If more than 2% of a table's imported rows **and** more than 5 rows would go, **BLOCK**. That usually means a partial export (1.1 should already have caught it). A single revoked website or a few removed rows still pass.
  2. **Default `--deletions=report`.** With `--deletions=apply`, each row is first copied into `legacy_records` as `deleted:<Entity>` and then deleted, in reverse order (6.1).
  3. If rows that are **not** deleted still reference the row, **BLOCK**: someone must look.
  4. A `user` row is never deleted. It is set `banned = true`, `banReason = 'Deleted on Base44'`, WARN.
  5. A deleted ledger line or institution entry is always DECIDE, because append-only data should not vanish.
  6. Derived rows follow their source: bans, guests and passes follow the area's arrays, holdings are recomputed (7.6), and an R2 object follows 5.8.
- [ ] **7.5 Native rows are left alone.** Rows that the Worker created (smoke tests, an admin who signed in early, Better Auth `account`/`session` rows) are not in `import_rows`. The importer never updates or deletes them. It checks them only for unique collisions (1.14). Their counts per table are taken before and after `apply`. A change during `apply` means someone wrote to production during the import, and the run is marked `failed`.
- [ ] **7.6 Derived recomputation.** Each run recomputes 4.1–4.5 from the full current export, not from a diff, and upserts the result through the same hash check:
  - `opening_granted_at` is unchanged unless an override changes it;
  - holdings are rebuilt for every pair (4.2);
  - bans, guests and passes are diffed by deterministic id.
- [ ] **7.7 Files are idempotent too.** The keys are deterministic (5.3), and 5.4 skips an object that has the same sha256. A file that was missing and arrives in a later export is copied, and its fields change from NULL (public) or stay on the same key (private) through the normal upsert.
- [ ] **7.8 Go-live lock.** `golive` sets `import_meta.go_live_at` once the Base44 redirect is published (PLAN Phase 10 T0 step 4). After that, `apply` refuses to run (1.14). Base44 is then no longer the source of truth, and an upsert would overwrite real activity. Any later fix-up is a reviewed one-off SQL file, not this importer.

---

## 8. Reconciliation report (`reconcile`; `report.md` + `report.json`)

It runs against two views of the target: aggregate queries sent to the remote database (`wrangler d1 execute --remote --json --command …`), and a fresh `wrangler d1 export` dump loaded into local SQLite for row-level checks. The two must agree on every count and sum before anything else is checked. The report opens with **GREEN** or **RED**. GREEN needs 8.1–8.7 without a failure and all 20 spot-checks of 8.8 ticked. The run status then becomes `reconciled`.

- [ ] **8.1 Counts per table.** For each entity, a row of: export rows (= manifest `exported` = `count`, and the CSV count if available), imported, legacy (`rejected:` with reasons), skipped (service users), and D1 rows owned by import (`import_rows`), with native rows on a separate line. For each derived table (holdings, bans, guests, passes, uploads, admins added): rows by source. **Pass:** for every entity, export = imported + legacy + skipped, and the count of import-owned D1 rows equals the count in `import_rows`, both in the dump and remotely.
- [ ] **8.2 Sum of balances.**
  - Σ `Member.balance` in the export, added up as exact decimals from the text of C1, against Σ `members.balance_cents` / 100.
  - The same for institutions, plus Σ holdings per institution.

  **Pass:** each difference equals exactly the sum of that field's rounding deltas in `money-rounding.csv` (Q40) plus the approved corrections (4.7).
- [ ] **8.3 Per-member ledger totals against the balance.** For each member, on **both** sides (export decimals and D1 cents), compute:
  - S = Σ `amount`;
  - L = `balance_after` of the newest line (by `created_date`, then `id`);
  - B = the balance;
  - k = the number of chain breaks, where `balance_after[i] ≠ balance_after[i−1] + amount[i]`.

  Classify each member as:
  - `ok`: B = L and k = 0;
  - `no-ledger`: there are no lines;
  - `source-mismatch`: the export itself disagrees;
  - `rounding`: the mismatch exists only in cents and is within the rounded values;
  - `import-error`: a mismatch in D1 that the export does not have.

  Also report B − S, which is 10,000 for a member whose grant has no line.

  **Pass:** no `import-error`, and every member is in the same class on both sides, apart from `rounding`. Pre-existing mismatches are not fixed. They go to `owner/ledger-mismatches.csv` (IMP-3). The same check runs for institutions against `institution_entries`.
- [ ] **8.4 Holdings and the treasury.** List holdings clamped to 0, institutions whose holdings exceed their balance (Q100), and the number of government institutions (Q104). Informational, unless 4.2's rules were broken (a negative row, or a holding without its member or institution), which fails the check.
- [ ] **8.5 Every file reference resolves.** For every non-NULL `members.photo_url`, `chat_areas.logo_url`, `chat_areas.background_url`, `promotions.image_url` and every `documents.file_uri`:
  - the value has the 5.3/5.6 layout (`<public-origin>/media/public/…` or `private/…`);
  - its key is in `import_file_map`, or it is a native upload;
  - `HeadObject` finds the object, with the size and sha256 in the map;
  - the `uploads` row exists.

  Missing documents pass only as listed `missing` entries (5.6). **Pass:** there are no other failures, and **no rewritten field contains a `base44` or `supabase.co` host** (5.7). Hosts left in free text are counted, not failed. The report also gives the list of missing files for Q65.
- [ ] **8.6 Identity.**
  - Every `members.user_id` resolves to a `user.id` (2.6), and emails are unique and lower-case.
  - The admin list is shown for Q4.
  - The lists of last-five clashes (Q18), unlinked cards (Q5, Q16) and users without a card are produced.
  - Better Auth `account`, `session` and `verification` hold no import-owned rows (2.3).
- [ ] **8.7 Markers and keys.**
  - Every imported member has `opening_granted_at` set, except the override list (4.1, Q39).
  - Every trusted site has a 64-hex `api_key_sha256` and a `v1:` `api_key_enc` that passed the 4.5 self-check.
  - No column or report contains a `cap_` key: grep the dump and the output folder.
- [ ] **8.8 Twenty random spot-checks.** The sample is seeded, and the report prints the seed so the same sample can be drawn again. It is stratified:
  - 6 members: one admin's card, one with a photo, one last-five clash if any, one with `renewed_until` set;
  - 4 ledger lines;
  - 2 balance requests;
  - 2 documents, one with a file;
  - 1 institution and 1 institution entry;
  - 1 trusted site;
  - 2 chat areas, one with a logo or bans;
  - 1 chat message or promotion.

  For each one the report shows:
  1. **automatically**, the export record next to the D1 row, compared field by field after the codecs;
  2. **for the operator**, where to find the record in the Base44 dashboard (Data tab, entity, id) and the values to compare. The operator ticks it. This is the "20 records spot-checked against Base44" of PLAN Phase 8;
  3. **for the operator**, the same record in the new UI on the target: the card, the charge history, a document's "View" link, the chat area, the Linked sites row (masked key).
- [ ] **8.9 Owner pack.** These go to the owner together with the report summary:
  - `last-five-clashes.csv` (Q18)
  - `money-rounding.csv` (Q40)
  - `negative-balances.csv` (Q35)
  - `missing-files.csv` (Q65)
  - `opening-grant-check.csv` (Q39)
  - the admin list (Q4)
  - `unlinked-cards.csv` (Q5, Q16)
  - `email-collisions.csv` (IMP-1)
  - `ledger-mismatches.csv` (IMP-3)
  - `institutions-holding-money.csv` or the holdings classification (Q98–Q101)
  - members with several assessment periods due (Q30, Q32)

  Every file holds personal data: send them privately and never commit them.

---

## 9. Run sequence

| Run | Target | Export | Purpose and pass condition |
|---|---|---|---|
| Rehearsal 1 | staging, empty after migrations | first full export (credits permitting, private files included) | Settle the mapping config (1.12), defaults and DECIDE list. Reconcile GREEN, except owner items. |
| Rehearsal 2 | staging, **on top of** rehearsal 1 | a newer export | Delta path: updates, inserts and deletion detection (7.4) behave. Reconcile GREEN. |
| Rehearsal 3 | staging, again | the **same** export as rehearsal 2 | `plan` produces zero statements and zero R2 writes (7.2, 7.7). |
| Production pre-load (optional, T−1 day) | production, empty | a fresh export | Most of the volume loads before the freeze, so T0 is a small delta. `--final` decisions must already be in `overrides.json`. |
| **Final (T0)** | production | export taken **after** the Base44 freeze (PLAN Phase 10 T0 step 1), then `export-files.ts` with the previous `files/` copied in (1.13) | `preflight --final` → `apply --final` → `reconcile` GREEN → smoke test → publish the Base44 redirect → `golive`. A failed step can be repeated as it is (§7) until `golive`. |

---

## 10. Open items

### 10.1 Owner questions this import depends on (consolidated numbers)

| Q | What it decides here | Default used | Steps |
|---|---|---|---|
| Q4 | Who is an administrator | the export's roles plus `overrides.admins` | 2.5, 8.6 |
| Q5 | Whether a full account list exists | normal path if `User.ndjson` has rows, else rebuild from cards and envelopes; unlink cards whose owner has no email | 2.1, 2.4, 1.8 |
| Q6, Q11, Q1 | How existing users get back in | no passwords imported; lazy check, reset, or Google linked by verified email | 2.3 |
| Q12 | Disabled accounts | imported as banned | 2.2 |
| Q16 | One card per account | keep the oldest card linked, unlink the rest, list | 1.7 |
| Q18 | Existing last-five clashes | kept unchanged, listed, `codeLogin` answers 409; numbers changed only with an override | 1.5, 1.6 |
| Q20 | Storing the end date | imported NULLs stay NULL | C3, 3.1 |
| Q23 | Rank fixes | unknown ranks import as Resident; admins fix them in the UI | 3.1 |
| Q30, Q32 | Overdue periods at first login | collected by `accrue` after the move; listed | 3.1 |
| Q35 | Negative balances | rehearsal: 0 plus a correction line; final: owner override required | 1.9, 4.7 |
| Q37 | Old fees and the treasury | no retroactive treasury credits | 4.6 |
| **Q39** | Whether everyone already got the opening grant | yes: `opening_granted_at` set on every imported member; doubtful cases listed | 4.1 |
| **Q40** | Fractions of a cent | rounded half away from zero, every changed value listed | C1, 8.2 |
| **Q65** | Files missing from the export | imported without them: public fields NULL, document rows kept on their key, listed | 1.13, 5.6, 8.5 |
| Q69 | `member_count` | old numbers kept | 3.8 |
| Q78 | Stage passes last forever | passes imported or derived from ledger lines stay valid | 4.3 |
| Q81 | Stage passes on by default | new areas only; a missing value imports as off (what the toggle showed) | 3.8 |
| Q88 | Promotions never end | all imported | 3.10 |
| Q98–Q101 | Bank holdings | back-filled from member-linked entries; fee credits excluded; treasury deposits allowed | 4.2, 8.4 |
| Q104 | One Cap Government | existing duplicates kept and listed; fees go to the newest | 3.4, 8.4 |
| Q107 | Institution code = member code | existing equal codes listed, not changed | 1.5 |
| Q111, Q118 | Partner keys | imported keys keep working (hashed + encrypted) and can still be shown | 3.7, 4.5 |

### 10.2 New owner questions raised by the import (to be added to review §4)

| # | Question | If no answer, we will… |
|---|---|---|
| IMP-1 | Two accounts have the same email address apart from capital letters or spaces. Which one should keep it? | Keep the account that owns a member card (the older one if both or neither do), leave the other out, and send you the list first. |
| IMP-2 | Some records may be marked as Base44 sample data (`is_sample`). Bring them over, or leave them out? | Bring them over unchanged, and list them. |
| IMP-3 | For some members the charge history may not add up to their balance on the old site. Correct those balances, or keep them as they are? | Keep them as they are, add no correction lines, and send you the list. |
| IMP-4 | Some institutions may have no 13-digit code. Should we issue codes for them? | Leave them without a code. |
| IMP-5 | Some cards may carry a rank the app does not recognise (for example "Treasurer" with a capital letter). The old site showed them as Resident. Keep that, or set the intended rank? | Keep Resident (no new powers appear on their own), and send you the list so an administrator can change them. |
| IMP-6 | Some Spotlight links may point at the old site's address. Should they point at the new address? | Yes: same page, new address. Links to other sites are not touched. |

### 10.3 Technical unknowns and where they are settled

| Unknown | Settled at |
|---|---|
| data-model T1 (id format) | 1.2: kept verbatim |
| T2 (timestamp format) | C2, 1.3 |
| T3 (codes as numbers, lost zeros) | C4, 1.5 |
| T4 / chat T1 (where bans, guests and passes live) | 1.1, 1.12, 4.3 |
| T5 / chat T4 (owner and author fields) | 1.12, 3.5, 3.8–3.10 |
| T6 (ledger kinds, `period` format) | 1.10, 3.2: kept verbatim |
| T7 (`member_count`) | 3.8 |
| T8 (`Member.email`) | 3.1 |
| T9 (grant record) | 4.1 |
| T10 / chat T2 (chat code format) | 1.11, 3.8: kept verbatim |
| T11 (`Promotion.code`) | 3.10: goes to `extra` |
| T12 (institutions without a code) | 1.5, IMP-4 |
| T13 (institutions hidden from members) | nothing to import |
| T14 (holdings) | 4.2: a real table now (I9) |
| T15 / chat T8 (file hosts and prefixes) | §5 |
| T16 / chat T3 (`priority`) | 1.11, 3.10 |
| T17 (enumeration values) | 1.10, §3 |
| chat T5 (direct chats) | 4.4 |
| chat T6, T7 (error texts, realtime filtering) | not import matters |
| Holding classification against the real notes (institutions §9) | 4.2 step 3, tightened after rehearsal 1 |
| Better Auth physical columns and date storage | taken from `src/db/schema.ts` (auth 8), 2.2 |

### 10.4 Follow-ups for other files (not edited here)

These are notes only; this file changes no other spec:

- **data-model 6:** add `0002_import.sql` (§7.1). Its note "any value that changes by more than 0.005 is reported" should read "every value that changes is reported" (Q40; C1).
- **balances 3.5:** consider answering "This file was not carried over from the old site. Please upload it again." when `CreateFileSignedUrl` is asked for a key that has no R2 object, instead of a 404 in a new tab (5.6, Q65).
