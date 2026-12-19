# Data model and draft permissions matrix

Citizen Vault (Copy) / "Cap Government" member registry, moving from Base44 to Cloudflare (Worker + D1 + R2 + Durable Objects).

Status: **DRAFT for review.** Everything below comes from the compiled frontend bundle and the Base44 SDK/CLI reference code. We do not have the original server code or entity schemas, so anything the bundle does not show is marked *inferred* with a confidence level, or listed as a question.

---

## 0. How to read this document

**Evidence references**

| Notation | Meaning |
|---|---|
| `B@571872` | Character offset in `public/assets/index-DzLh3DQ7.js`, read as UTF-8 text. To view it: `python3 -I -c "s=open('public/assets/index-DzLh3DQ7.js',encoding='utf-8').read();print(s[571872-200:571872+400])"`. Byte offsets are about 100 higher in this part of the file because of earlier non-ASCII characters. Every snippet quoted is a verbatim substring, so `grep -F` finds it too. |
| `SDK entities.js:76-94` | `@base44/sdk` 0.8.67, `dist/modules/entities.js`, lines 76-94 (`ref/sdk/package/dist/...`) |
| `CLI entities-router.ts:147-151` | Base44 CLI 0.3.13 local backend, `src/cli/dev/dev-server/routes/entities/entities-router.ts` (`ref/cli/...`) |

**Confidence:** **H** = high (the bundle shows it directly). **M** = medium (strongly implied: the UI would break or make no sense otherwise). **L** = low (a reasonable guess that needs checking against the data export or the owner).

**Roles used in the permissions matrix**

| Role | Definition | Evidence |
|---|---|---|
| **Anon** | No valid sign-in token. The `/request` (balance-change request) and `/signin` (card-code lookup) pages are reachable without signing in. | `B@656055` `` path:`/request`,element:(0,L.jsx)(ZE,{}) ``. The routes `/`, `/c` and `/c/:code` sit inside the guard `` unauthenticatedElement:(0,L.jsx)(tc,{to:`/signin` `` (`B@656191`) |
| **User** | Any signed-in account (`auth.me()` succeeds), with or without a member card. | `B@571753` `queryFn:()=>Z.auth.me()` |
| **Self** | Signed-in user whose own Member record (`members.user_id = user.id`) is the record in question, or is the `member_id` of the record. | `B@571872` `Z.entities.Member.filter({user_id:s.id},{limit:1})`; `B@572699` `` m=!!c&&p?.id===c.id `` |
| **Staff** | Signed-in user whose own card's rank is **Treasurer or higher**: founder, governor, chancellor, magistrate, bureau-director, treasurer. In the UI, admins also count as staff. | `B@572699` `f=d\|\|(c?iy(c.rank)>=ay:!1)`; `B@454384` ``var ay=iy(`treasurer`)``; `iy` returns `ny.length-1-index` (unknown rank → 0) |
| **Admin** | `User.role === 'admin'` (the Base44 app role). | `B@572676` ``let d=s.role===`admin` ``; `B@422611` ``e.role===`admin`?[[`institutions`,`Institutions`,jn],[`sites`,`Linked sites`,Nn]]:[]`` |
| **Partner** | A linked website calling `POST /functions/siteBalanceApi` with header `x-api-key: cap_…` (no user). | `B@543009` `{ "member_code": "1234567890123", "change": -25, "note": "Order #1043" }` |
| **Server** | Our own Worker code acting on someone's behalf inside a backend function (the Base44 "service role"). | — |

---

## 1. Summary of decisions

1. **11 entities** become 11 D1 tables (`users`, `members`, `ledger_entries`, `balance_requests`, `institutions`, `institution_entries`, `documents`, `trusted_sites`, `promotions`, `chat_areas`, `chat_messages`). There are also 3 **new helper tables** for chat moderation and stage passes (`chat_area_bans`, `chat_area_guests`, `chat_area_passes`), because the UI shows that data but not where Base44 kept it. A catch-all `legacy_records` table holds any export rows from entities we don't know about.
2. **Money is stored as INTEGER cents.** The UI always shows two decimals and accepts cents (`step:0.01`), so whole-number storage would lose data. The API still sends and receives plain decimal numbers (`balance: 12.34`).
3. **Base44 envelope fields are kept on every table:** `id` (24-hex string, kept exactly as exported), `created_date`, `updated_date`, `created_by`, `created_by_id`, `is_sample`. Every table also gets an `extra` JSON column for unknown exported fields.
4. **Least privilege:** the bundle writes through the generic entity API **only for TrustedSite** (admin screen). Every other write goes through a backend function, so for every other entity the generic API is **read-only**, and even reads are limited to the patterns listed in section 2.3. Anything not listed is denied. Base44's default for entities without rules is "allow everyone" (`CLI rls.ts:157-168`). We do **not** copy that default.

---

## 2. Conventions shared by every entity

### 2.1 Envelope fields (on every record)

| Field | API type | D1 column | Null | Rule | Evidence | Conf. |
|---|---|---|---|---|---|---|
| `id` | string | `id TEXT PRIMARY KEY` | no | Imported ids are kept exactly as they are. We generate new ones as 24 lowercase hex characters: 8 hex of the Unix time in seconds, then 16 random hex (ObjectId style), so old and new ids look alike. | App id is 24-hex: `B@415062` `` appId:`6ac421a97b16077abb520671` ``; SDK `entities.types.d.ts:290-303` (`id: string`) | M (record id format must be checked in the export, see T1) |
| `created_date` | string (ISO 8601) | `TEXT NOT NULL` | no | Always written in UTC as `YYYY-MM-DDTHH:MM:SS.sssZ`, so sorting the text sorts by time. The bundle sorts by it everywhere (`sort:'-created_date'`) and shows it as "Issued", the ledger date, and so on. | SDK `entities.types.d.ts:293-294`; `B@461466` `` sort:`-created_date` `` | H |
| `updated_date` | string | `TEXT NOT NULL` | no | Set on every write. The bundle never reads it. | SDK `entities.types.d.ts:295-296`; CLI `entities-router.ts:322-325` | H |
| `created_by` | string (email) | `TEXT` | yes | Email of the user who caused the record. NULL for anonymous, partner and system writes. | SDK `entities.types.d.ts:297-298`; CLI `entities-router.ts:101-104` | H |
| `created_by_id` | string | `TEXT` | yes | `users.id` of the same user. No foreign key, because users who were deleted on Base44 may still be referenced. | same | H |
| `is_sample` | boolean | `INTEGER NOT NULL DEFAULT 0` | no | Always `false` for new rows. Kept from the export. | SDK `entities.types.d.ts:301-302` | H |
| *(unknown exported fields)* | — | `extra TEXT NOT NULL DEFAULT '{}'` (JSON) | no | Holds any export field that has no column. **Not** sent to the browser by default (least privilege). Used for audit and later backfills. | task requirement | — |

### 2.2 Serialisation rules (API ↔ D1)

| Kind | In D1 | In API JSON | Notes |
|---|---|---|---|
| Money | `INTEGER` cents, column suffix `_cents` | JSON number with up to 2 decimals (cents / 100) | The UI shows 2 decimals (`B@459442` `` Number(e.balance).toLocaleString(`en-US`,{minimumFractionDigits:2,maximumFractionDigits:2}) ``), accepts cents (`B@459785` `` name:`balance`,defaultValue:e.balance,type:`number`,step:`0.01` ``) and rounds to cents (`B@461252` `Math.round(Math.max(0,Number(e?.balance)\|\|0)*uy*100)/100`). Form values arrive as **strings** (`B@458685` ``balance:new FormData(t.currentTarget).get(`balance`)``), so parse the decimal string to cents exactly (regex `^-?\d+(\.\d{1,2})?$`, no float multiplication). **H** |
| Calendar dates | `TEXT 'YYYY-MM-DD'` | same string | The bundle adds `T00:00:00` itself: `B@454611` `` new Date(e.dob+`T00:00:00`) ``. Fields: `dob`, `renewed_until`, `tax_anchor`, `card_ordered_on`. **H** |
| Timestamps | `TEXT` ISO 8601 UTC with `Z` | same | `last_used`, `chartered_on` (see notes), envelope dates. **M** |
| Booleans | `INTEGER 0/1` | JSON `true`/`false` | `allow_stage_pass`, `is_sample`. **H** |
| Enumerations | `TEXT` + `CHECK` | same string | Values listed per entity. |
| Codes (member/institution) | `TEXT` of 13 digits | JSON **string** | Never a number, so leading zeros survive. The partner example sends a string (`"member_code": "1234567890123"`, `B@543009`), and the bundle always wraps the value as `String(e.member_code)` (`B@457857`). **M** |

**Field names:** the API uses the Base44 field names (`balance`, `amount`, …). Only money columns are renamed in D1 (`balance` ↔ `balance_cents`, `amount` ↔ `amount_cents`, `balance_after` ↔ `balance_after_cents`, `current_balance` ↔ `current_balance_cents`, `requested_balance` ↔ `requested_balance_cents`). The entity layer needs one small field map per table (API name → column + codec). Filtering or sorting on a field that isn't in the map returns `400`; the bundle never does it.

### 2.3 Every entity-API call the bundle makes

This list drives both the indexes (section 5) and the permissions (section 7). The bundle only ever uses **top-level equality filters**, only ever sorts by **`-created_date`** (or sends no sort), and only uses `cursor` for Documents.

| # | Call (as in bundle) | Screen / when | Shown to | Filter | Sort | Limit | Evidence |
|---|---|---|---|---|---|---|---|
| E1 | `Member.filter` | Workspace load (`vE`) | User | `{user_id: me.id}` | — | 1 | `B@571872` |
| E2 | `Member.get(id)` | Dues → "Run assessments now", then reload | Admin | id | — | — | `B@464058` |
| E3 | `Member.list` | Admin stats → Transactions (name lookup) | Admin | — | (none sent) | 200 | `B@566272` |
| E4 | `Member.count({})` | Admin stats tiles | Admin | `{}` | — | — | `B@568399` |
| E5 | `Member.aggregate({groupBy:'rank'})` | Ranks tab member counts (`enabled:t`, admin only) | Admin | — | — | — | `B@531911` |
| E6 | `LedgerEntry.filter` | "Charge history" under any card shown | Self, Staff, Admin | `{member_id}` | `-created_date` | 8 | `B@461466` |
| E7 | `LedgerEntry.list` | Admin stats → Transactions | Admin | — | `-created_date` | 60 | `B@566272` |
| E8 | `LedgerEntry.count({})` | Admin stats | Admin | `{}` | — | — | `B@568571` |
| E9 | `BalanceRequest.filter` | Admin "Balance change requests" | Admin | `{status:'pending'}` | `-created_date` | 10 | `B@534503` |
| E10 | `BalanceRequest.count` | Admin stats | Admin | `{status:'pending'}` | — | — | `B@568604` |
| E11 | `Institution.list` | Institutions tab (admin) **and** Bank tab (every member) | Admin; User (falls back to a function, see 7.3) | — | `-created_date` | 100 | `B@549839`, `B@553394` |
| E12 | `Institution.count({})` | Admin stats | Admin | `{}` | — | — | `B@568477` |
| E13 | `InstitutionEntry.list` | Institutions tab → "Charter balance history" | Admin | — | `-created_date` | 8 | `B@549981` |
| E14 | `Document.filter` | Documents section for a non-staff member | Self | `{member_id[, status]}` | `-created_date` | 20 + `cursor` | `B@563624` |
| E15 | `Document.aggregate({groupBy:'status'})` | Admin stats | Admin | — | — | — | `B@568427` |
| E16 | `TrustedSite.list` | Linked sites tab | Admin | — | `-created_date` | 100 | `B@539609` |
| E17 | `TrustedSite.create` | "Add website" | Admin | — | — | — | `B@540065` |
| E18 | `TrustedSite.update(id,{status})` | Pause / Resume | Admin | — | — | — | `B@542005` |
| E19 | `TrustedSite.delete(id)` | Revoke | Admin | — | — | — | `B@542108` |
| E20 | `Promotion.count({})` | Admin stats ("Promotions running") | Admin | `{}` | — | — | `B@568540` |
| E21 | `ChatArea.count({})` | Admin stats | Admin | `{}` | — | — | `B@568510` |
| E22 | `ChatMessage.filter` | Chat panel, **polled every 2 s** | Readers of that area | `{area_id}` | `-created_date` | 60 | `B@623016`, `B@623094` `refetchInterval:2e3` |
| E23 | `ChatMessage.subscribe` (realtime) | Chat panel | Readers of that area | client keeps `type==='create' && data.area_id===area.id` | — | — | `B@623167` |
| E24 | `auth.me()` (User) | Every page | User | — | — | — | `B@571753` |

The bundle never calls `bulkCreate`, `bulkUpdate`, `updateMany`, `deleteMany`, `upsert`, `importEntities`, `distinct`, `fields` or `skip`. **Deny all of them** for non-server callers.

### 2.4 Response shapes and denial behaviour the bundle relies on

- Base path: `/api/apps/6ac421a97b16077abb520671/entities/{Entity}`. Source: SDK `entities.js:59` and the client's `` serverUrl:`` `` (`B@415214`). **H**
- `list({…})` / `filter(q,{…})` → `GET …/v2/list?q=<json>&sort=&limit=&cursor=` → `{items, next_cursor, has_more}`. Sources: SDK `entities.js:76-94`, `entities.types.d.ts:96-102`. The bundle reads `.items` (`B@534503`), and `has_more` / `next_cursor` for Documents (`B@563624` region). When no `sort` is sent (E1, E3), order by `-created_date` (the SDK's documented default, `entities.types.d.ts:61`), then `-id`. The cursor is opaque and carries the query and sort; the SDK says that passing different parameters with a cursor is an error (`entities.types.d.ts:66-69`). The bundle re-sends the same query with the cursor (`B@563624`), so accept a cursor together with identical parameters. **H**
- `count(q)` → `GET …/count?q=` → `{count: n}` (the SDK returns `.count`, `entities.js:135-141`). **H**
- `aggregate(spec)` → `POST …/aggregate` → `{rows:[{<groupField>, count}], truncated}`. Sources: `entities.js:143-145`, `entities.types.d.ts:152-157`. The bundle reads `rows[].rank` / `rows[].status` and `rows[].count` (`B@531983` ``let n=e.rank||`resident` ``, `B@568727`). **H**
- `get(id)` → the bare record (the SDK unwraps `response.data`). The bundle does `` let{data:t}=await Z.entities.Member.get(e.id);n(t) `` (`B@464058`), which yields `undefined`. That is harmless, because the callback ignores falsy values (`B@572760` `function h(e){e&&n?.id===e.id&&r(e)`). **Keep the SDK contract** (return the bare record). **H**
- **Denied reads are filtered, not errors.** Base44 removes rows the caller may not read and returns the rest, possibly an empty list (`CLI entities-router.ts:179-183`). A forbidden `get` returns `404` (`:147-151`), a forbidden create returns `403` (`:216-218`), and a forbidden update or delete returns `404` (`:311-316`, `:373-378`). This matters: the Bank tab **relies on an empty list** to fall back to `institutionAction.list` (`B@553394` ``return e.length?e:(await Z.functions.invoke(`institutionAction`,{action:`list`})).data.institutions||[]``). A `403` there would show an error instead. **H**
- Backend functions return Member records in the same JSON shape as the entity API. `enroll`, `rank`, `balance`, `photo`, `renew` and `orderCard` responses are passed to `onChange` and used as the displayed member (`B@573060` `function g(e){h(e),a(!1),d&&r(e)}`; `B@463630` ``` `Renewed through `+py(new Date(t.renewed_until+`T00:00:00`)) ```). `chatAction.post` returns the new ChatMessage (`B@623638`). **H**

---

## 3. Entities and their fields

Each table lists every field the bundle reads or sends, plus *probable* fields the backend must have kept but the bundle never shows (marked "not in bundle"). "Stored" means the record must hold the field itself, because the UI reads it straight from the entity API, where no join is possible.

### 3.1 Member (the member card)

Purpose: one card per person, with a 13-digit number, a rank, a balance in CAP and membership dates.

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `id` | string | `id` | no | envelope | — | H |
| `user_id` | string → `User.id` | `user_id TEXT REFERENCES users(id)` | yes (imported cards whose user no longer exists) | one card per account (see Q16) | M1 | H |
| `full_name` | string | `full_name TEXT NOT NULL` | no | 1–120 characters (the enrol form's limit; the API enforces it, not the DB) | M2 | H |
| `dob` | `'YYYY-MM-DD'` | `dob TEXT NOT NULL` | no | 1900-01-01 … today (enrol form) | M3 | H |
| `member_code` | string, 13 digits | `member_code TEXT NOT NULL UNIQUE` | no | `^[0-9]{13}$`; people sign in with the last 5 digits | M4 | H |
| `rank` | string | `rank TEXT NOT NULL DEFAULT 'resident'` | no | one of the 12 rank keys; missing or unknown shows as Resident | M5 | H |
| `balance` | number (2 dp) | `balance_cents INTEGER NOT NULL DEFAULT 0` | no | below zero? see Q7 | M6 | H |
| `photo_url` | string (public URL) | `photo_url TEXT` | yes | image, up to 5 MB, public file | M7 | H |
| `renewed_until` | `'YYYY-MM-DD'` | `renewed_until TEXT` | yes | NULL means "created_date + 6 months" | M8 | H |
| `tax_anchor` | `'YYYY-MM-DD'` | `tax_anchor TEXT` | yes | NULL means "created_date". Start of the 30-day assessment periods; probably moved forward each time periods are charged | M9 | H (field) / M (moves forward) |
| `card_ordered_on` | `'YYYY-MM-DD'` | `card_ordered_on TEXT` | yes | NULL = printed card never ordered | M10 | H |
| `email` | string | `email TEXT` | yes | Probably the account email copied onto the card. It could instead be joined from User in the function response. | M11 | L |
| `created_date` | envelope | — | no | shown as "Issued"; default anchor for renewal and assessment | M12 | H |
| *opening-grant marker* | not in bundle | (in `extra`, or derived from the ledger) | — | `openingGrant` returns `granted` only once, so something records that the grant was paid | M13 | M (exists) / L (shape) |

Evidence:
- M1 `B@571872` `Z.entities.Member.filter({user_id:s.id},{limit:1})`
- M2 `B@429228` ``name:`full_name`,required:!0,maxLength:120``. The directory crashes without a name: `B@557538` `n.full_name.slice(0,2).toUpperCase()`
- M3 `B@454611` `` new Date(e.dob+`T00:00:00`) ``; `B@429448` `` min:`1900-01-01`,max:new Date().toISOString().slice(0,10) ``. The card's date formatter throws on an invalid date, so `dob` must always be present.
- M4 `B@457857` `String(e.member_code).slice(-5)`; `B@619891` ``n.length!==13){a(`Enter the 13-digit member number.`)``; `B@608651` `children:d.member_code`
- M5 `B@454248` `function ry(e){return ny.find(t=>t.key===e)||ny[ny.length-1]}`; `B@531983` ``let n=e.rank||`resident` ``; 12 keys in `ny` (`B@452740` region): founder, governor, chancellor, magistrate, bureau-director, treasurer, registrar, archivist, schoolmaster, chartered-member, citizen, resident
- M6 `B@459442`, `B@459785` (see 2.2); renewal needs `B@463330` `h=Number(e.balance)>=50`
- M7 `B@452057` ``action:`photo`,member_id:e.id,photo_url:n``; `B@451947` `let{file_url:n}=await Z.integrations.Core.UploadPublicFile({file:a})`; `B@451634` `var ey=5242880`, `B@451900` ``` `Keep the photo under 5 MB.` ```
- M8 `B@454523` ``e.renewed_until?new Date(e.renewed_until+`T00:00:00`):W_(i,6)``; `B@460867` `n.setMonth(n.getMonth()+6)`
- M9 `B@461043` ``let t=e?.tax_anchor?new Date(e.tax_anchor+`T00:00:00`)``. Overdue periods are counted as `floor((now − anchor)/30 days)` with `dy=2592e6` (`B@460495`), so the anchor must move forward after charging, or the same periods would show as overdue forever.
- M10 `B@570374` `!!e.card_ordered_on`; `B@571115` ``e.card_ordered_on+`T00:00:00` ``
- M11 `B@606317` ``` `This card is yours. The vault opens with the Cap account on `,l.email ``` (from `codeLogin.lookup`'s `member`); `B@556307` ``` `Search name, email or member number` ```
- M12 `B@454523` region `i=new Date(e.created_date)`
- M13 `B@572339` `e&&t?.granted&&`; `B@428996` "opens with a 10,000 CAP balance"

**Roster records are full Member records.** When a Staff user picks someone in the directory, the roster item itself becomes the member shown (`B@572699` `p=d?n:f&&n||c`), and it is passed to the card, balance, dues and printed-card components. Those read `dob`, `renewed_until`, `tax_anchor`, `card_ordered_on`, `balance`, `photo_url`, `member_code`, `rank`, `created_date` and `full_name`. So `portalAction.roster` must return every Member field above. **H**

### 3.2 LedgerEntry (a member's money movements)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `member_id` | string → Member.id | `member_id TEXT NOT NULL REFERENCES members(id)` | no | | L1 | H |
| `kind` | string | `kind TEXT` | yes (server always sets it) | known: `tax` (shown "Assessment"), `renewal`, `adjustment`. Other kinds exist and show as "Charge". | L2 | H (3 values) / M (others exist) |
| `amount` | number, signed | `amount_cents INTEGER NOT NULL` | no | negative = money out of the member | L3 | H |
| `balance_after` | number | `balance_after_cents INTEGER NOT NULL` | no | member balance after this line | L4 | H |
| `note` | string | `note TEXT` | yes | free text. A note containing "Cap Government" is shown as a payment to the Cap Government. | L5 | H |
| `period` | string | `period TEXT` | yes | label of the assessment period; format unknown (T6) | L6 | M |
| `created_date` | envelope | | | sort key | L1 | H |

Evidence:
- L1 `B@461466` ``Z.entities.LedgerEntry.filter({member_id:e},{sort:`-created_date`,limit:8})``; `B@566272` name lookup `e.names[t.member_id]`
- L2 `B@461310` ``var _y={tax:`Assessment`,renewal:`Renewal`,adjustment:`Adjustment`}``; `B@462145` ``_y[e.kind]||`Charge` ``
- L3 `B@462469` ``Number(e.amount)<0?`−`:`+` ``
- L4 `B@462695` `fy(e.balance_after)`
- L5 `B@565982` `/cap government/i.test(r)` in `pE`, which turns a line into "member → Cap Government", "just a change" or "Registry office → member"
- L6 `B@462243` `e.note||e.period||py(new Date(e.created_date))`

The ledger is **append-only**: no screen edits or deletes a line. Every balance change in any function must write exactly one LedgerEntry in the same `db.batch()` as the balance update (PLAN.md, "Money").

### 3.3 BalanceRequest (anonymous "please change my balance" requests)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `member_code` | string | `member_code TEXT NOT NULL` | no | the form takes up to 20 characters; the server keeps the 13 digits | R1 | H |
| `full_name` | string | `full_name TEXT` | yes | copy of the member's name, shown to the admin | R2 | H (stored) |
| `current_balance` | number | `current_balance_cents INTEGER` | yes | copy of the balance when the request was made | R3 | H (stored) |
| `requested_balance` | number | `requested_balance_cents INTEGER NOT NULL CHECK (>= 0)` | no | the form sets `min 0`, `step 0.01` | R3, R4 | H |
| `note` | string | `note TEXT` | yes | up to 500 characters | R5 | H |
| `status` | string | `status TEXT NOT NULL DEFAULT 'pending'` | no | `pending`, `approved`, `rejected` | R6 | H (`pending`) / M (other two) |
| `review_note` | string | `review_note TEXT` | yes | sent with the decision | R7 | H (sent) / M (stored) |
| `member_id` | not in bundle | `member_id TEXT REFERENCES members(id)` | yes | the member resolved from the code | — | M |
| `reviewed_by_id`, `reviewed_date` | not in bundle | new columns (our design, for audit) | yes | | — | new |

Evidence:
- R1 `B@599687` ``action:`request`,member_code:e,requested_balance:n,note:i``; `B@600991` ``placeholder:`13 digits from your CAP card` `` (`maxLength:20`)
- R2 `B@535537` ``e.full_name||`Member` ``; the request page echoes it: `B@600322` ``` `Request received`,u.full_name? ```
- R3 `B@535734` ``fy(e.current_balance),` → `,fy(e.requested_balance)``
- R4 `B@601279` ``id:`requested`,type:`number`,step:`0.01`,min:`0` ``
- R5 `B@601623` `… maxLength:500`
- R6 `B@534503` ``Z.entities.BalanceRequest.filter({status:`pending`},…)``. The decision is sent as a verb, `approve`/`reject` (`B@534678`), so the stored past-tense values are inferred.
- R7 `B@534678` ``action:`reviewRequest`,request_id:n.id,decision:a,review_note:i[n.id]`` (followed by an empty-string fallback)

### 3.4 Institution (schools, agencies, banks, the Cap Government treasury)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `name` | string | `name TEXT NOT NULL` | no | up to 120 characters | I1 | H |
| `kind` | string | `kind TEXT NOT NULL DEFAULT 'school'` | no | `government`, `school`, `agency`, `bank`, `other`. The first `government` record is shown as the treasury. | I2 | H |
| `institution_code` | string, 13 digits | `institution_code TEXT` + unique index | yes (only if the export has codeless rows, T12) | "A 13-digit code is issued on approval." | I3 | H |
| `balance` | number | `balance_cents INTEGER NOT NULL DEFAULT 0` | no | | I4 | H |
| `note` | string | `note TEXT` | yes | up to 300 characters | I5 | H |
| `chartered_on` | string | `chartered_on TEXT` | yes | parsed **without** `T00:00:00`, so it is probably a timestamp. A date-only value would show as the day before in US time zones. | I6 | M |

Evidence:
- I1 `B@547335` ``placeholder:`e.g. Capitol School of Letters`,maxLength:120``
- I2 `B@543312` ``var eE={government:{label:`Cap Government` …``; options `B@547662` … `B@547871`; `B@550177` ``let s=r.find(e=>e.kind===`government`)``
- I3 `B@544598` `e.institution_code`; `B@547163` ``` `A 13-digit code is issued on approval.` ```
- I4 `B@544931` ``` `Institutional balance`}),… fy(e.balance) ```; Bank tab `B@552321` ``` `Held`}),… fy(e.balance) ```
- I5 `B@547994` ``placeholder:`Purpose or charter note (optional)`,maxLength:300``
- I6 `B@546155` ``e.chartered_on?py(new Date(e.chartered_on)):`—` ``

The Bank tab shows the institution's **total** `balance` as "Held" (`B@552321`). There is no per-member holding field in the bundle. See Q9 and T14.

### 3.5 InstitutionEntry (an institution's money movements)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `institution_id` | not in bundle | `institution_id TEXT NOT NULL REFERENCES institutions(id)` | no | if the export lacks it, the importer matches on `institution_name` | — | M |
| `institution_name` | string | `institution_name TEXT` | yes | copy of the name (stored, because the list comes straight from the entity API) | N1 | H |
| `member_id` | not in bundle | `member_id TEXT REFERENCES members(id)` | yes | set for member deposits and withdrawals | — | L |
| `kind` | string | `kind TEXT` | yes | known: `funding`, `spending`, `adjustment` (others possible) | N2 | H (3 values) |
| `amount` | number, signed | `amount_cents INTEGER NOT NULL` | no | | N3 | H |
| `balance_after` | number | `balance_after_cents INTEGER NOT NULL` | no | institution balance after the line | N3 | H |
| `note` | string | `note TEXT` | yes | up to 300 characters ("Reason") | N4 | H |

Evidence:
- N1 `B@548899` `e.institution_name||rE[e.kind]`
- N2 `B@548318` ``var rE={funding:`Funding`,spending:`Spending`,adjustment:`Adjustment`}``
- N3 `iE` uses the same `Number(e.amount)<0` and `` `bal `,fy(e.balance_after) `` pattern as the member ledger (`B@548899` region)
- N4 `B@543821` ``action:`balance`,institution_id:e.id,balance:i.get(`balance`),note:i.get(`note`)``; `B@545449` ``placeholder:`Reason (optional)`,maxLength:300``

### 3.6 Document (private uploaded paperwork waiting for approval)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `member_id` | string → Member.id | `member_id TEXT NOT NULL REFERENCES members(id)` | no | | D1 | H |
| `title` | string | `title TEXT NOT NULL` | no | up to 160 characters | D2 | H |
| `category` | string | `category TEXT NOT NULL` | no | `Government ID`, `Paperwork`, `Capital record`, `Other` (the option text is the value) | D3 | H |
| `file_uri` | string (private R2 key) | `file_uri TEXT NOT NULL` | no | up to 20 MB; types `.pdf .png .jpg .jpeg .webp .doc .docx .txt` | D4 | H |
| `file_name` | string | `file_name TEXT` | yes | original file name | D5 | H (sent) / M (stored) |
| `status` | string | `status TEXT NOT NULL DEFAULT 'pending'` | no | `pending`, `approved`, `rejected` | D6 | H |
| `review_note` | string | `review_note TEXT` | yes | up to 1000 characters | D7 | H |
| `reviewed_by_id`, `reviewed_date` | not in bundle | new columns (audit) | yes | | — | new |

Evidence:
- D1 `B@563624` ``Z.entities.Document.filter({member_id:e.id,...i===`all`?{}:{status:i}},{sort:`-created_date`,limit:20,...o?{cursor:o}:{}})``
- D2 `B@562258` ``name:`title`,required:!0,maxLength:160``
- D3 `B@562574` `` `Government ID` `` (an `<option>` with no `value`, so the text is sent); shown at `B@559589` ``e.category,` · ` ``
- D4 `B@561080` `let{file_uri:n}=await Z.integrations.Core.UploadPrivateFile({file:a})`; `B@561014` `a.size>20971520`; `B@562840` ``accept:`.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.txt` ``; viewed via `B@558783` `Z.integrations.Core.CreateFileSignedUrl({file_uri:e.file_uri})`
- D5 `B@561191` ``action:`submit`,member_id:e.id,title:r.get(`title`),category:r.get(`category`),file_uri:n,file_name:a.name``
- D6 `B@564544` ``[`all`,`pending`,`approved`,`rejected`]``; `B@559884` ``e.status===`pending`?`Awaiting approval`:e.status``
- D7 `B@560328` ``placeholder:`Optional review note`,maxLength:1e3``; `B@560061` `e.review_note&&`; `B@559006` ``action:`review`,document_id:e.id,status:t,review_note:s``

### 3.7 TrustedSite (linked partner websites and their API keys)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `name` | string | `name TEXT NOT NULL` | no | 1–80 characters | S1 | H |
| `website_url` | string | `website_url TEXT NOT NULL` | no | an **origin** only (`https://host[:port]`, no path), http or https, up to 300 characters; checked against the browser `Origin` | S2 | H |
| `api_key` | string | `api_key TEXT NOT NULL UNIQUE` | no | `cap_` + 48 lowercase hex (52 characters), made in the browser from 24 random bytes. **Secret.** | S3 | H |
| `status` | string | `status TEXT NOT NULL DEFAULT 'active'` | no | `active`, `paused` | S4 | H |
| `request_count` | integer | `request_count INTEGER NOT NULL DEFAULT 0` | no | ≥ 0; created as 0; the partner API increases it | S5 | H |
| `last_used` | timestamp | `last_used TEXT` | yes | NULL = "never used" | S6 | H |

Evidence:
- S1 `B@541117` ``id:`site-name`,value:t.name,maxLength:80``; ``` `Give the website a name you will recognise.` ```
- S2 `B@541355` ``id:`site-url`,value:t.website_url,maxLength:300``; `B@539898` `a=e.origin` after `/^https?:$/.test(e.protocol)`; `B@543160` ``` `Calls from a browser are only allowed from the address you linked. ```
- S3 `B@539346` ``return`cap_`+Array.from(e,e=>e.toString(16).padStart(2,`0`)).join(``)`` over `crypto.getRandomValues(new Uint8Array(24))`
- S4 `B@542005` ``Z.entities.TrustedSite.update(e.id,{status:e.status===`active`?`paused`:`active`})``
- S5 `B@540065` ``Z.entities.TrustedSite.create({name:r,website_url:a,api_key:QT(),status:`active`,request_count:0})``; `B@538808` `Number(e.request_count)||0`
- S6 `B@538884` ``e.last_used?`last used `+py(new Date(e.last_used)):`never used` ``

The admin screen lets admins reveal and copy the key at any time, so the key must be stored in a form we can read back. Hashing it would break the screen. Storing it encrypted is optional (see Q18).

### 3.8 Promotion (paid "Spotlight" entries for a chat area or a link)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `kind` | string | `kind TEXT NOT NULL` | no | `chat`, `link` | P1 | H |
| `title` | string | `title TEXT NOT NULL` | no | up to 80 characters | P1 | H |
| `blurb` | string | `blurb TEXT` | yes | up to 240 characters | P1 | H |
| `image_url` | string (public URL) | `image_url TEXT` | yes | public upload | P1 | H |
| `url` | string | `url TEXT` | yes (required when `kind='link'`) | opened in a new tab | P1, P4 | H |
| `area_id` | string → ChatArea.id | `area_id TEXT REFERENCES chat_areas(id)` | yes (required when `kind='chat'`) | | P1 | H |
| `code` | string | *(not stored: joined from `chat_areas.code`)* | — | the chat link is `/c/{code}` | P4 | M (stored copy or join is unknown, T11) |
| `priority` | number | `priority INTEGER NOT NULL DEFAULT 0` | no | shown as "rank #N"; presumably raised by each boost | P2 | H (field) / M (meaning) |
| `owner_name` | string | `owner_name TEXT` | yes | shown "· {owner_name}" | P3 | H |
| `owner_member_id` | not in bundle | `owner_member_id TEXT REFERENCES members(id)` | yes | who paid | — | M |

Evidence:
- P1 `B@614097` ``action:`promote`,title:t.get(`title`),blurb:t.get(`blurb`),image_url:o,kind:i,url:t.get(`url`),area_id:t.get(`area_id`)``; limits `B@618939` (80) and `B@619052` (240)
- P2 `B@615281` ``` `Top of the spotlight · rank #`,Number(h.priority)||0 ```; boost `B@615801` ``action:`boost`,promotion_id:h.id``
- P3 `B@615701` ``h.owner_name||`member` ``
- P4 `B@613140` ``e.kind===`chat`?(0,L.jsxs)(`a`,{href:`/c/${e.code}` ``; `B@613262` ``href:e.url,target:`_blank` ``

Promotions are shown to members only through `chatAction.promotions` (`B@613636`), sorted with the top entry first. The entity API is used only for the admin count. No expiry field is visible (Q11).

### 3.9 ChatArea (chat rooms, including one-to-one direct chats)

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `code` | string | `code TEXT NOT NULL UNIQUE` | no | used in the URL `/c/{code}`; format unknown (T10) | A1 | H |
| `name` | string | `name TEXT NOT NULL` | no | up to 80 characters | A2 | H |
| `purpose` | string | `purpose TEXT` | yes | up to 200 characters | A2 | H |
| `rank_min` | string | `rank_min TEXT NOT NULL DEFAULT 'resident'` | no | one of the 12 rank keys | A3 | H |
| `visibility` | string | `visibility TEXT NOT NULL DEFAULT 'public'` | no | `public`, `private` (missing = public) | A4 | H |
| `theme_color` | string | `theme_color TEXT` | yes | the UI offers `#2F6D5B #1F3A5F #7A3E5C #4B3B76 #8A5A24 #265A63`; missing = `#2F6D5B` | A5 | H |
| `logo_url` | string (public URL) | `logo_url TEXT` | yes | | A6 | H |
| `background_url` | string (public URL) | `background_url TEXT` | yes | | A6 | H |
| `allow_stage_pass` | boolean | `allow_stage_pass INTEGER NOT NULL DEFAULT 1` | no | default on (Q13) | A7 | H (field) / L (default) |
| `member_count` | number | `member_count INTEGER NOT NULL DEFAULT 0` | no | shown next to a people icon; whether it is stored or worked out per request is unknown (T7) | A8 | M |
| `owner_member_id` | not in bundle | `owner_member_id TEXT REFERENCES members(id)` | yes | needed to work out `is_owner` | A9 | M |
| `kind`, `direct_key` | not in bundle | **new**: `kind IN ('area','direct')`; `direct_key` = the two member ids, sorted and joined by `:` | | lets `chatAction.direct` reuse the same one-to-one area | A10 | new (our design) |

Fields worked out **per request** (by `chatAction.list` / `get`) and **not stored**: `can_enter`, `is_owner`, `can_read`, `can_post`, `can_moderate`, `can_waive`, `is_banned`, `ban_reason`, `stage_gap`, `can_pass` (A11). `chatAction.list` also returns the caller's `balance` (`B@622742` `balance:a?.balance`).

Evidence:
- A1 `B@609483` ``to:`/c/${e.code}` ``; `B@648630` ``action:`get`,code:e})).data``
- A2 `B@612301` (80), `B@612781` (200)
- A3 `B@611680` ``action:`create`,name:n.get(`name`),purpose:n.get(`purpose`),rank_min:n.get(`rank_min`)``; `B@612417` ``name:`rank_min`,defaultValue:`resident` ``; `B@612623` `ny.slice().reverse().map(…)`
- A4 `B@609425` ``(e.visibility||`public`)===`private` ``; `B@636022` ``` `Private — guest list only` ```
- A5 `B@632454` `` var mD=[`#2F6D5B`,`#1F3A5F`,`#7A3E5C`,`#4B3B76`,`#8A5A24`,`#265A63`] ``; `B@609398` ``e.theme_color||`#2F6D5B` ``; save: `B@636155` ``f({purpose:o,theme_color:c,visibility:u},`all`)``
- A6 `B@634197` ``onChange:e=>p(`logo_url`,…)``, `B@635070` ``p(`background_url`,…)``, then `B@632979` ``fD({action:`customize`,area_id:e.id,[n]:r})``
- A7 `B@648868` ``action:`setStagePass`,area_id:c.area.id,allow:!c.area.allow_stage_pass``; `B@654566` ``` `Stage passes `,b.allow_stage_pass?`on`:`off` ```
- A8 `B@610749` `Number(e.member_count)||0`
- A9 `B@611042` `e.is_owner&&`; `B@654761` `c.is_owner&&(0,L.jsx)(hD,…)`
- A10 `B@620019` ``action:`direct`,member_code:n``; `B@620458` ``` `Their 13-digit member number opens a private one-to-one area with calling built in.` ```
- A11 `B@610904` `e.can_enter`; `B@649813` `w=c.can_moderate||c.is_owner`; `B@654379` `c.can_waive&&!C`; `B@653452` `c.is_banned?`; `B@653724` `c.ban_reason&&`; `B@631109` `e.stage_gap>1`; `B@631207` `e.stage_gap===1?e.can_pass`; `B@651162` `canPost:c.can_post`

#### 3.9.1 Chat moderation and stage-pass records (where Base44 kept them is unknown)

The UI shows bans, a guest list and stage passes, all with their own ids. None of the 11 known entities obviously holds them, so they were probably arrays inside ChatArea or a hidden entity (T4). We store them in **new child tables**:

| Record | API shape seen | Proposed table | Ev. | Conf. |
|---|---|---|---|---|
| Ban | `{id, member_name, member_code, reason}`; removed by `ban_id` | `chat_area_bans(area_id, member_id, member_code, member_name, reason ≤200, banned_by_member_id)`, unique `(area_id, member_id)` | `B@637013` `let p=u?.bans\|\|[],m=u?.guests\|\|[]`; `B@637887` ``action:`ban`,area_id:e.id,member_code:n,reason:i``; `B@639033` ``action:`unban`,area_id:e.id,ban_id:t.id``; `B@637752` reason `maxLength:200` | H (shape) |
| Guest | `{id, member_name, member_code}`; removed by `guest_id` | `chat_area_guests(area_id, member_id, member_code, member_name)`, unique `(area_id, member_id)` | `B@639862` ``action:`unwhitelist`,area_id:e.id,guest_id:t.id``; ``` `Private areas disappear from the directory. Add members by their 13-digit number under Moderation.` ``` (`B@636424`) | H (shape) |
| Stage pass | not shown; bought with `view` | `chat_area_passes(area_id, member_id, paid_cents)`, unique `(area_id, member_id)` | `B@631207` ``e.stage_gap===1?e.can_pass``; ``` `You hold a stage pass for this area — reading only.` ``` (`B@625175`) | M |

### 3.10 ChatMessage

| Field | API type | D1 column | Null | Allowed values / limits | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `area_id` | string → ChatArea.id | `area_id TEXT NOT NULL REFERENCES chat_areas(id)` | no | | C1 | H |
| `body` | string | `body TEXT NOT NULL` | no | 1–1000 characters, trimmed | C2 | H |
| `member_name` | string | `member_name TEXT` | yes | copy of the author's name (realtime events carry the record, so it must be stored) | C3 | H |
| `member_id` | not in bundle | `member_id TEXT REFERENCES members(id)` | yes | author | — | M |

Evidence:
- C1 `B@623016` ``Z.entities.ChatMessage.filter({area_id:e.id},{sort:`-created_date`,limit:60})``; `B@623167` `t.data?.area_id===e.id`
- C2 `B@623596` ``action:`post`,area_id:e.id,body:n`` (after `r.trim()`); `B@624941` ``placeholder:`Write a message…`,maxLength:1e3``
- C3 `B@624285` ``(e.member_name||`M`).slice(0,2).toUpperCase()``

### 3.11 User (built-in Base44 account)

| Field | API type | D1 column | Null | Allowed values | Ev. | Conf. |
|---|---|---|---|---|---|---|
| `id` | string | `id TEXT PRIMARY KEY` | no | kept from export (Member.user_id points to it) | U1 | H |
| `email` | string | `email TEXT NOT NULL UNIQUE COLLATE NOCASE` | no | | U2 | H |
| `full_name` | string | `full_name TEXT` | yes | shown in the header | U2 | H |
| `role` | string | `role TEXT NOT NULL DEFAULT 'user'` | no | `admin`, `user` | U3 | H |
| `is_verified`, `disabled` | not in bundle | `INTEGER 0/1` | no | Base44 built-in user fields | U4 | M |

Passwords and sessions are **not** in this table. They live in the auth tables (Better Auth, PLAN.md) and cannot be exported from Base44 anyway.

Evidence:
- U1 `B@571872` (`s.id` used as `user_id`)
- U2 `B@424299` ``(e.full_name||e.email||`M`)``
- U3 `B@572676`; CLI `current-user.ts:13-19` (`role: "admin" | "user"`)
- U4 CLI `auth-router.ts:190-198`, `database.ts:49-59`

---

## 4. Relations (foreign keys)

| From | To | Cardinality | Evidence / reason | Conf. |
|---|---|---|---|---|
| `members.user_id` | `users.id` | 0..1 card per user (unique) | E1 `{user_id:s.id},{limit:1}`; "Create my member card" appears only when you have none (`B@575691` `i\|\|!d&&!c?(0,L.jsx)(V_,…)`) | H (link) / M (unique, Q16) |
| `ledger_entries.member_id` | `members.id` | many per member | E6 | H |
| `balance_requests.member_id` | `members.id` | many per member | resolved from `member_code` | M |
| `institution_entries.institution_id` | `institutions.id` | many per institution | | M |
| `institution_entries.member_id` | `members.id` | many per member (deposits/withdrawals) | `B@551419` ``action:i,institution_id:e.id,amount:n`` | L |
| `documents.member_id` | `members.id` | many per member | E14 | H |
| `promotions.area_id` | `chat_areas.id` | 0..many per area (kind = chat) | P1 | H |
| `promotions.owner_member_id` | `members.id` | | | M |
| `chat_areas.owner_member_id` | `members.id` | | `is_owner` | M |
| `chat_messages.area_id` | `chat_areas.id` | many per area | E22 | H |
| `chat_messages.member_id` | `members.id` | | | M |
| `chat_area_bans/guests/passes.area_id` | `chat_areas.id` | many per area | 3.9.1 | H |
| `chat_area_bans/guests/passes.member_id` | `members.id` | one per (area, member) | | M |
| `created_by_id`, `reviewed_by_id` | `users.id` | **no FK** (deleted users) | | — |

D1 enforces foreign keys by default. Importing in dependency order with `PRAGMA defer_foreign_keys = on` per batch is supported (Cloudflare D1 docs, "Define foreign keys"). Order: users → members → institutions → chat_areas → everything else.

Deletes: no screen deletes a member, institution, area, promotion, message, document or request (only TrustedSite). All FKs therefore use the default `NO ACTION`, so a parent with children cannot be deleted by mistake.

---

## 5. Indexes

Every list query gets an index ending in `(created_date DESC, id DESC)`, so cursor paging (`next_cursor` = last `created_date` + `id`) is a pure index range scan.

| Index | Serves | Evidence |
|---|---|---|
| `members(member_code)` UNIQUE | partner API, balance request, direct chat, ban/whitelist by number | `B@543009`, `B@599687`, `B@620019`, `B@637887` |
| `members(substr(member_code,-5))` | code sign-in by the last 5 digits (`codeLogin.lookup`); **not unique** (Q15) | `B@602508` ``action:`lookup`,digits:r}`` |
| `members(user_id)` UNIQUE WHERE NOT NULL | E1 | `B@571872` |
| `members(created_date DESC, id DESC)` | E3, roster first page | `B@566272` |
| `members(rank, created_date DESC, id DESC)` | E5 group-by, roster rank filter | `B@531911`, `B@555619` ``action:`roster`,search:n,rank:i`` |
| `members(full_name COLLATE NOCASE)` | roster search by name (prefix match) | `B@556307` |
| `ledger_entries(member_id, created_date DESC, id DESC)` | E6 | `B@461466` |
| `ledger_entries(created_date DESC, id DESC)` | E7 | `B@566272` |
| `balance_requests(status, created_date DESC, id DESC)` | E9, E10 | `B@534503`, `B@568604` |
| `balance_requests(member_id, created_date DESC)` | duplicate-request checks (server) | — |
| `institutions(institution_code)` UNIQUE WHERE NOT NULL | code lookups | `B@547163` |
| `institutions(created_date DESC, id DESC)` | E11 | `B@549839` |
| `institutions(kind)` | find the `government` treasury (fees go to it) | `B@550177` |
| `institution_entries(created_date DESC, id DESC)` | E13 | `B@549981` |
| `institution_entries(institution_id, created_date DESC, id DESC)` | per-institution history (server) | — |
| `institution_entries(member_id, institution_id)` | "how much has this member deposited here" (Q9) | — |
| `documents(member_id, status, created_date DESC, id DESC)` | E14 with a status tab | `B@563624` |
| `documents(member_id, created_date DESC, id DESC)` | E14 "All documents" | `B@563624` |
| `documents(status, created_date DESC, id DESC)` | E15 group-by; staff review queue (`portalAction.documents`) | `B@568427`, `B@563555` |
| `documents(created_date DESC, id DESC)` | staff "All documents" | `B@563555` |
| `documents(file_uri)` | signed-URL permission check (which document owns this file?) | `B@558783` |
| `trusted_sites(api_key)` UNIQUE | partner API key lookup | `B@540065` |
| `trusted_sites(created_date DESC, id DESC)` | E16 | `B@539609` |
| `promotions(priority DESC, created_date DESC, id DESC)` | Spotlight order | `B@615281` |
| `promotions(area_id)` | promotions for an area | P1 |
| `chat_areas(code)` UNIQUE | `/c/:code` | `B@648630` |
| `chat_areas(direct_key)` UNIQUE WHERE NOT NULL | reuse one-to-one areas | `B@620019` |
| `chat_areas(visibility, created_date DESC, id DESC)` | `chatAction.list` (public directory) | `B@636424` |
| `chat_areas(owner_member_id)` | "Yours" badge, owner checks | `B@611042` |
| `chat_messages(area_id, created_date DESC, id DESC)` | E22 (every 2 s per open panel) | `B@623016` |
| `chat_area_bans(area_id, member_id)` UNIQUE, `chat_area_guests(area_id, member_id)` UNIQUE, `chat_area_passes(area_id, member_id)` UNIQUE | access checks on every chat read/post | 3.9.1 |

Roster search by "email or member number": the number is an exact or prefix match on `member_code` (covered by the unique index). Email search joins `users.email` (unique index) or uses `members.email`. Name search is a `LIKE 'x%'` prefix match. A contains-match (`'%x%'`) cannot use an index. That is acceptable at the registry's current size (the export gives the real record counts); revisit if the member list grows large.

---

## 6. Proposed D1 schema (migration `0001_init.sql`)

Design notes:
- **CHECK constraints only cover structural rules** (enumerations, formats, non-empty values). Length limits (for example name ≤ 120) are enforced in API validation, so older exported values that break today's form limits can still be imported.
- Before inserting, the importer checks every row against these CHECKs and **reports** rows that fail. It never silently "fixes" them.
- Money columns end in `_cents`. Imported decimal values are rounded to the nearest cent, and any value that changes by more than 0.005 is reported (Q17).
- `extra` holds every exported field without a column.

```sql
-- ============================================================
-- 0001_init.sql  —  Cap Registry (D1 / SQLite)
-- ============================================================

-- ---------- users (built-in Base44 User) ----------
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL COLLATE NOCASE,
  full_name     TEXT,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  is_verified   INTEGER NOT NULL DEFAULT 0 CHECK (is_verified IN (0,1)),
  disabled      INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  created_date  TEXT NOT NULL,
  updated_date  TEXT NOT NULL,
  created_by    TEXT,
  created_by_id TEXT,
  is_sample     INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX users_email_uq ON users(email);

-- ---------- members (Member) ----------
CREATE TABLE members (
  id              TEXT PRIMARY KEY,
  user_id         TEXT REFERENCES users(id),
  full_name       TEXT NOT NULL CHECK (length(trim(full_name)) >= 1),
  dob             TEXT NOT NULL CHECK (dob GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  member_code     TEXT NOT NULL CHECK (length(member_code) = 13 AND member_code NOT GLOB '*[^0-9]*'),
  rank            TEXT NOT NULL DEFAULT 'resident' CHECK (rank IN (
                    'founder','governor','chancellor','magistrate','bureau-director','treasurer',
                    'registrar','archivist','schoolmaster','chartered-member','citizen','resident')),
  balance_cents   INTEGER NOT NULL DEFAULT 0,
  photo_url       TEXT,
  renewed_until   TEXT CHECK (renewed_until   IS NULL OR renewed_until   GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  tax_anchor      TEXT CHECK (tax_anchor      IS NULL OR tax_anchor      GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  card_ordered_on TEXT CHECK (card_ordered_on IS NULL OR card_ordered_on GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  email           TEXT,                                   -- probable (M11); may stay NULL
  created_date    TEXT NOT NULL,
  updated_date    TEXT NOT NULL,
  created_by      TEXT,
  created_by_id   TEXT,
  is_sample       INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX members_member_code_uq ON members(member_code);
CREATE UNIQUE INDEX members_user_id_uq     ON members(user_id) WHERE user_id IS NOT NULL;
CREATE INDEX members_code_last5            ON members(substr(member_code, -5));
CREATE INDEX members_created               ON members(created_date DESC, id DESC);
CREATE INDEX members_rank_created          ON members(rank, created_date DESC, id DESC);
CREATE INDEX members_full_name             ON members(full_name COLLATE NOCASE);

-- ---------- ledger_entries (LedgerEntry) — append-only ----------
CREATE TABLE ledger_entries (
  id                  TEXT PRIMARY KEY,
  member_id           TEXT NOT NULL REFERENCES members(id),
  kind                TEXT,                 -- 'tax' | 'renewal' | 'adjustment' | others (see T6)
  amount_cents        INTEGER NOT NULL,     -- signed; negative = out of the member
  balance_after_cents INTEGER NOT NULL,
  note                TEXT,
  period              TEXT,
  created_date        TEXT NOT NULL,
  updated_date        TEXT NOT NULL,
  created_by          TEXT,
  created_by_id       TEXT,
  is_sample           INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra               TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE INDEX ledger_member_created ON ledger_entries(member_id, created_date DESC, id DESC);
CREATE INDEX ledger_created        ON ledger_entries(created_date DESC, id DESC);

-- ---------- balance_requests (BalanceRequest) ----------
CREATE TABLE balance_requests (
  id                      TEXT PRIMARY KEY,
  member_id               TEXT REFERENCES members(id),
  member_code             TEXT NOT NULL,
  full_name               TEXT,
  current_balance_cents   INTEGER,
  requested_balance_cents INTEGER NOT NULL CHECK (requested_balance_cents >= 0),
  note                    TEXT,
  status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  review_note             TEXT,
  reviewed_by_id          TEXT,             -- new (audit)
  reviewed_date           TEXT,             -- new (audit)
  created_date            TEXT NOT NULL,
  updated_date            TEXT NOT NULL,
  created_by              TEXT,
  created_by_id           TEXT,
  is_sample               INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra                   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE INDEX balreq_status_created ON balance_requests(status, created_date DESC, id DESC);
CREATE INDEX balreq_member_created ON balance_requests(member_id, created_date DESC);

-- ---------- institutions (Institution) ----------
CREATE TABLE institutions (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL CHECK (length(trim(name)) >= 1),
  kind             TEXT NOT NULL DEFAULT 'school' CHECK (kind IN ('government','school','agency','bank','other')),
  institution_code TEXT CHECK (institution_code IS NULL OR (length(institution_code) = 13 AND institution_code NOT GLOB '*[^0-9]*')),
  balance_cents    INTEGER NOT NULL DEFAULT 0,
  note             TEXT,
  chartered_on     TEXT,
  created_date     TEXT NOT NULL,
  updated_date     TEXT NOT NULL,
  created_by       TEXT,
  created_by_id    TEXT,
  is_sample        INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra            TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX inst_code_uq ON institutions(institution_code) WHERE institution_code IS NOT NULL;
CREATE INDEX inst_created        ON institutions(created_date DESC, id DESC);
CREATE INDEX inst_kind           ON institutions(kind);
-- Only if the owner confirms Q8 (exactly one Cap Government treasury):
-- CREATE UNIQUE INDEX inst_one_government ON institutions(kind) WHERE kind = 'government';

-- ---------- institution_entries (InstitutionEntry) — append-only ----------
CREATE TABLE institution_entries (
  id                  TEXT PRIMARY KEY,
  institution_id      TEXT NOT NULL REFERENCES institutions(id),
  institution_name    TEXT,
  member_id           TEXT REFERENCES members(id),   -- probable: set for member deposits/withdrawals
  kind                TEXT,                           -- 'funding' | 'spending' | 'adjustment' | others
  amount_cents        INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  note                TEXT,
  created_date        TEXT NOT NULL,
  updated_date        TEXT NOT NULL,
  created_by          TEXT,
  created_by_id       TEXT,
  is_sample           INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra               TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE INDEX instent_created      ON institution_entries(created_date DESC, id DESC);
CREATE INDEX instent_inst_created ON institution_entries(institution_id, created_date DESC, id DESC);
CREATE INDEX instent_member_inst  ON institution_entries(member_id, institution_id);

-- ---------- documents (Document) ----------
CREATE TABLE documents (
  id             TEXT PRIMARY KEY,
  member_id      TEXT NOT NULL REFERENCES members(id),
  title          TEXT NOT NULL CHECK (length(trim(title)) >= 1),
  category       TEXT NOT NULL DEFAULT 'Other' CHECK (category IN ('Government ID','Paperwork','Capital record','Other')),
  file_uri       TEXT NOT NULL,
  file_name      TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  review_note    TEXT,
  reviewed_by_id TEXT,                      -- new (audit)
  reviewed_date  TEXT,                      -- new (audit)
  created_date   TEXT NOT NULL,
  updated_date   TEXT NOT NULL,
  created_by     TEXT,
  created_by_id  TEXT,
  is_sample      INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra          TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE INDEX docs_member_status_created ON documents(member_id, status, created_date DESC, id DESC);
CREATE INDEX docs_member_created        ON documents(member_id, created_date DESC, id DESC);
CREATE INDEX docs_status_created        ON documents(status, created_date DESC, id DESC);
CREATE INDEX docs_created               ON documents(created_date DESC, id DESC);
CREATE INDEX docs_file_uri              ON documents(file_uri);

-- ---------- trusted_sites (TrustedSite) ----------
CREATE TABLE trusted_sites (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL CHECK (length(trim(name)) >= 1),
  website_url   TEXT NOT NULL CHECK (website_url GLOB 'http://*' OR website_url GLOB 'https://*'),
  api_key       TEXT NOT NULL CHECK (api_key GLOB 'cap_*'),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  last_used     TEXT,
  created_date  TEXT NOT NULL,
  updated_date  TEXT NOT NULL,
  created_by    TEXT,
  created_by_id TEXT,
  is_sample     INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX sites_api_key_uq ON trusted_sites(api_key);
CREATE INDEX sites_created           ON trusted_sites(created_date DESC, id DESC);

-- ---------- chat_areas (ChatArea) ----------
CREATE TABLE chat_areas (
  id               TEXT PRIMARY KEY,
  code             TEXT NOT NULL CHECK (length(code) >= 1),
  name             TEXT NOT NULL CHECK (length(trim(name)) >= 1),
  purpose          TEXT,
  rank_min         TEXT NOT NULL DEFAULT 'resident' CHECK (rank_min IN (
                     'founder','governor','chancellor','magistrate','bureau-director','treasurer',
                     'registrar','archivist','schoolmaster','chartered-member','citizen','resident')),
  visibility       TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  theme_color      TEXT,
  logo_url         TEXT,
  background_url   TEXT,
  allow_stage_pass INTEGER NOT NULL DEFAULT 1 CHECK (allow_stage_pass IN (0,1)),
  member_count     INTEGER NOT NULL DEFAULT 0,
  owner_member_id  TEXT REFERENCES members(id),                         -- probable
  kind             TEXT NOT NULL DEFAULT 'area' CHECK (kind IN ('area','direct')),  -- new (our design)
  direct_key       TEXT,                                                -- new: '<memberIdA>:<memberIdB>' sorted
  created_date     TEXT NOT NULL,
  updated_date     TEXT NOT NULL,
  created_by       TEXT,
  created_by_id    TEXT,
  is_sample        INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra            TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX areas_code_uq          ON chat_areas(code);
CREATE UNIQUE INDEX areas_direct_uq        ON chat_areas(direct_key) WHERE direct_key IS NOT NULL;
CREATE INDEX areas_visibility_created      ON chat_areas(visibility, created_date DESC, id DESC);
CREATE INDEX areas_owner                   ON chat_areas(owner_member_id);

-- ---------- chat_area_bans / guests / passes (new helper tables, see 3.9.1) ----------
CREATE TABLE chat_area_bans (
  id                  TEXT PRIMARY KEY,
  area_id             TEXT NOT NULL REFERENCES chat_areas(id),
  member_id           TEXT NOT NULL REFERENCES members(id),
  member_code         TEXT NOT NULL,
  member_name         TEXT,
  reason              TEXT,
  banned_by_member_id TEXT REFERENCES members(id),
  created_date        TEXT NOT NULL,
  updated_date        TEXT NOT NULL,
  created_by          TEXT,
  created_by_id       TEXT,
  is_sample           INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra               TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX bans_area_member_uq ON chat_area_bans(area_id, member_id);

CREATE TABLE chat_area_guests (
  id            TEXT PRIMARY KEY,
  area_id       TEXT NOT NULL REFERENCES chat_areas(id),
  member_id     TEXT NOT NULL REFERENCES members(id),
  member_code   TEXT NOT NULL,
  member_name   TEXT,
  created_date  TEXT NOT NULL,
  updated_date  TEXT NOT NULL,
  created_by    TEXT,
  created_by_id TEXT,
  is_sample     INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX guests_area_member_uq ON chat_area_guests(area_id, member_id);

CREATE TABLE chat_area_passes (
  id            TEXT PRIMARY KEY,
  area_id       TEXT NOT NULL REFERENCES chat_areas(id),
  member_id     TEXT NOT NULL REFERENCES members(id),
  paid_cents    INTEGER NOT NULL DEFAULT 0,
  created_date  TEXT NOT NULL,
  updated_date  TEXT NOT NULL,
  created_by    TEXT,
  created_by_id TEXT,
  is_sample     INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE UNIQUE INDEX passes_area_member_uq ON chat_area_passes(area_id, member_id);

-- ---------- chat_messages (ChatMessage) ----------
CREATE TABLE chat_messages (
  id            TEXT PRIMARY KEY,
  area_id       TEXT NOT NULL REFERENCES chat_areas(id),
  member_id     TEXT REFERENCES members(id),   -- probable
  member_name   TEXT,
  body          TEXT NOT NULL CHECK (length(trim(body)) >= 1),
  created_date  TEXT NOT NULL,
  updated_date  TEXT NOT NULL,
  created_by    TEXT,
  created_by_id TEXT,
  is_sample     INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra))
);
CREATE INDEX msgs_area_created ON chat_messages(area_id, created_date DESC, id DESC);

-- ---------- promotions (Promotion) ----------
CREATE TABLE promotions (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('chat','link')),
  title           TEXT NOT NULL CHECK (length(trim(title)) >= 1),
  blurb           TEXT,
  image_url       TEXT,
  url             TEXT,
  area_id         TEXT REFERENCES chat_areas(id),
  priority        INTEGER NOT NULL DEFAULT 0,
  owner_member_id TEXT REFERENCES members(id),   -- probable
  owner_name      TEXT,
  created_date    TEXT NOT NULL,
  updated_date    TEXT NOT NULL,
  created_by      TEXT,
  created_by_id   TEXT,
  is_sample       INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0,1)),
  extra           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra)),
  CHECK ((kind = 'chat' AND area_id IS NOT NULL) OR (kind = 'link' AND url IS NOT NULL))
);
CREATE INDEX promos_priority ON promotions(priority DESC, created_date DESC, id DESC);
CREATE INDEX promos_area     ON promotions(area_id);

-- ---------- legacy_records: any exported entity we do not model ----------
CREATE TABLE legacy_records (
  entity        TEXT NOT NULL,
  id            TEXT NOT NULL,
  data          TEXT NOT NULL CHECK (json_valid(data)),
  imported_date TEXT NOT NULL,
  PRIMARY KEY (entity, id)
);
```

### 6.1 API ↔ column map (only the fields that differ)

| Entity | API field | D1 column | Codec |
|---|---|---|---|
| Member | `balance` | `balance_cents` | cents ↔ number (2 dp) |
| LedgerEntry | `amount`, `balance_after` | `amount_cents`, `balance_after_cents` | same |
| BalanceRequest | `current_balance`, `requested_balance` | `current_balance_cents`, `requested_balance_cents` | same |
| Institution | `balance` | `balance_cents` | same |
| InstitutionEntry | `amount`, `balance_after` | `amount_cents`, `balance_after_cents` | same |
| ChatArea | `allow_stage_pass` | `allow_stage_pass` | 0/1 ↔ boolean |
| all | `is_sample` | `is_sample` | 0/1 ↔ boolean |
| Promotion | `code` (response only) | join `chat_areas.code` on `area_id` | — |
| (new columns) | `owner_member_id`, `kind`/`direct_key` (areas), `reviewed_*`, `member_id` on messages/requests | — | server-side only. Leave them out of browser responses unless a spec needs them. |

---

## 7. DRAFT permissions matrix

### 7.1 Ground rules

1. **Default deny.** Any entity or operation not listed below returns an empty list (reads), `404` (get, update, delete) or `403` (create), matching Base44's denial behaviour (section 2.4). Unknown entity names return `404`.
2. **Staff is worked out on the server** from the caller's own Member rank (`members.user_id = caller.id`), never from anything the browser sends. An unknown or missing rank is *not* staff (`iy` returns 0 for unknown keys, `B@454248` region).
3. **Admin** = `users.role = 'admin'`. Admins pass every Staff check (`f=d||…`, `B@572699`). Admins do not need a member card.
4. **The generic entity API is read-only** for every entity except TrustedSite. Every other change goes through a backend function, which enforces the rules in the "real writes" column and in the function specs (`docs/specs/*.md`).
5. **Field-level rule:** `TrustedSite.api_key` is returned only to Admin and is never included in realtime events, logs or any other response.

### 7.2 Matrix (generic entity API: `/api/apps/{appId}/entities/{Entity}`)

"—" = nobody (denied). (H/M/L) = confidence. "Read all" covers list/filter/get of other people's records plus `count` and `aggregate`.

| Entity | Read own | Read all | Create | Update | Delete | Real writes happen in |
|---|---|---|---|---|---|---|
| **Member** | Self: `filter({user_id: me})` and `get(own id)` (H) | Admin (H). Staff: **not via entity API**; they use `portalAction.roster` (H) | — (H) | — (H) | — (M, Q14) | `portalAction` enroll, photo, balance, rank, renew, orderCard, accrue, openingGrant, assess, reviewRequest; `institutionAction` deposit/withdraw; `chatAction` fees; `siteBalanceApi` |
| **LedgerEntry** | Self: `filter({member_id: own})` (H) | Admin: all (H). Staff: only `filter({member_id: X})` for one member at a time (M) | — (H) | — (H) | — (H) | server only, append-only |
| **BalanceRequest** | — (no "my requests" screen) (M) | Admin (H) | — (H). Anon uses `portalAction.request` | — (H). Admin uses `reviewRequest` | — (M) | `portalAction` request / reviewRequest |
| **Institution** | n/a | Admin (H). Anyone else gets an **empty list, not an error** (M) | — (H) | — (H) | — (M) | `institutionAction` create, balance (Admin); deposit, withdraw (User with a card) |
| **InstitutionEntry** | — (M, Q10) | Admin (H) | — (H) | — (H) | — (H) | server only, append-only |
| **Document** | Self: `filter({member_id: own[, status]})` (H) | Admin (aggregate) (H). Staff: **not via entity API**; they use `portalAction.documents` (H) | — (H) | — (H) | — (M) | `portalAction` submit (Self, Staff, Admin, M), review (Staff + Admin per UI, Q2) |
| **TrustedSite** | n/a | Admin (H) | Admin (H) | Admin, `status` only (H) | Admin (H), hard delete | Partner calls update `request_count` / `last_used` server-side |
| **Promotion** | — | Admin (count only) (H) | — (H) | — (H) | — (M, Q11) | `chatAction` promote, boost (User with a card) |
| **ChatArea** | — | Admin (count only) (H) | — (H) | — (H) | — (M, Q14) | `chatAction` create, direct, customize (owner), setStagePass (can_waive), ban/unban/whitelist/unwhitelist (can_moderate), view |
| **ChatMessage** | — | Only `filter({area_id: X})` when the caller can read area X and is not banned there (H for the rule, M for the details). No unfiltered list for anyone except Admin (M, Q6) | — (H) | — (H) | — (M, Q12) | `chatAction.post` (`can_post`) |
| **User** | Self via `auth.me()` / `User/me` (H) | Admin (Base44 built-in) (H) | — (registration endpoints only) (H) | — (no screen edits users; role changes are an admin task outside the UI) (M) | — (M) | auth endpoints |

**Anon** gets nothing from the entity API (H). Anonymous visitors use only `portalAction.request`, `codeLogin.lookup` and (with a key) `siteBalanceApi`.

### 7.3 Per-entity notes, evidence and server rules

**Member**
- Self read: `B@571872` E1. The server forces `user_id = caller.id` for non-admins (any other filter returns an empty list) and returns `404` on `get` of someone else's card. **H**
- Admin read-all: E2-E5 are rendered only for admins. `hE` (stats) sits behind `d&&` (`B@575122` `d&&(0,L.jsxs)(L.Fragment,{children:[(0,L.jsx)(hE,{}),(0,L.jsx)(UT,{onChange:h})]})`), and the rank counts query is `enabled:t` with `admin:d` (`B@575036`). **H**
- Staff see other members only through the directory function: `B@575205` `f&&(0,L.jsx)(lE,{selected:n` → `B@555619` ``action:`roster` `` (`portalAction.roster`). **H**
- UI gates the server must enforce on Member writes. The details are in the portalAction spec; summary:
  - Balance edit: Staff + Admin. `B@575886` `(0,L.jsx)(ly,{member:p,admin:f,onChange:h},p.id)`; text `B@460270` ``` `Managed by a Treasurer or above.` ```. **H**. Self-editing: Q3.
  - Rank change: Admin only. `B@575036` `(0,L.jsx)(HT,{member:p,admin:d,isSelf:m,onChange:h})`; text `B@532701` "Ranks are conferred by an administrator". **H**
  - Photo: Self or Admin. `B@575837` `(0,L.jsx)(sy,{member:p,canEdit:m||d,onChange:h})`. **H**
  - "Run assessments now": Admin. `B@575941` `(0,L.jsx)(by,{member:p,admin:d,onChange:h}`. **H**
  - Renew / order printed card: buttons appear for **whatever card is shown**, including a card a Staff user opened (`B@575941`, `B@576001`). The server limits this to Self + Admin unless the owner says otherwise (Q4). **M**
- Anonymous partial reads through functions (privacy):
  - `codeLogin.lookup` with **only the last 5 digits** returns `member.full_name`, `rank` and `email` (`B@602535` `u(e.member)`, `B@605951` `S?.title||l.rank`, `B@606317` `l.email`).
  - `portalAction.request` returns `full_name` (`B@600322`).
  - See Q5. Until answered, return the name and rank, and a masked email (first letter + domain).

**LedgerEntry**
- Self: `vy` loads the charge history of the member shown (`B@461466`). When the member is your own card it is your own ledger. **H**
- Staff: when a Staff user opens someone's card, `vy` asks for that member's ledger (the same component, `B@575941`), so Staff must be allowed `filter({member_id})` for any single member. Otherwise they would see "No charges recorded yet." **M**
- Admin: Transactions list (E7) and count (E8). **H**
- No writes from the browser; every function that moves money writes one line (PLAN.md). **H**

**BalanceRequest**
- Created anonymously: the `/request` page has no sign-in (`B@656055`), and its subtitle is ``` `No sign-in needed — just your member number` ```. **H**
- Read and decide: Admin only (`UT` is behind `d&&`, `B@575122`). **H**

**Institution / InstitutionEntry**
- The Institutions tab is admin-only (`B@574953` ``e===`institutions`&&d?``; nav `B@422611`). **H**
- Bank tab (every member): it lists institutions through the entity API **and falls back to `institutionAction.list` when the list is empty** (`B@553394`). This strongly suggests Base44 hid Institution records from non-admins. Our entity API returns `{items:[], next_cursor:null, has_more:false}` to non-admins, and the function returns what members may see (name, code, kind, balance). **M**
- Deposit/withdraw: any User with a card (`B@554988` ``` `Open your member card to hold an account.` ```; `B@554453` ``` `Move capital into any charter and withdraw it whenever you like.` ```). **H**

**Document**
- Self: non-staff members read their own documents via the entity API (E14). Staff and Admin use `portalAction.documents` instead (`B@563624`: ``t?(await Z.functions.invoke(`portalAction`,{action:`documents`,…})).data:Z.entities.Document.filter(…)``, where `t` = `admin:f`, `B@576058`). **H**
- Review (approve/reject): the buttons are shown when `admin` is true, and that flag is `f` (Staff or Admin): `B@560182` ``t&&e.status===`pending`&&``. But the upload dialog says ``` `All submissions require administrator approval.` ``` (`B@562058`). Conflict → Q2. **M**
- Submit for another member: the upload dialog targets the card being viewed ("For {full_name}"), so Staff can upload for others in the UI. **M** (Q4)
- **Private files:** `CreateFileSignedUrl({file_uri})` (`B@558783`) is allowed only if the caller may read a Document with that `file_uri` (Self, Staff, Admin), looked up via the `documents(file_uri)` index. Signed URLs expire in 60–3600 s (SDK `integrations.types.d.ts:150-157`; default 300). **H** (rule) / M (staff part)

**TrustedSite**
- The Linked sites tab is admin-only (`B@574992` ``e===`sites`&&d?``; nav `B@422611`). It is the only entity the bundle writes through the generic API (E16-E19). **H**
- Create: Admin only. Validate `name` (1-80), `website_url` (http(s) origin, ≤ 300), `api_key` format (`cap_` + 48 hex) and uniqueness. Force `status='active'`, `request_count=0`, `last_used=NULL`, whatever the browser sends. **H**
- Update: Admin only. Accept only `status` (`active`/`paused`). **Reject** changes to `api_key`, `request_count`, `last_used`, `name` and `website_url`. The bundle only ever sends `status` (`B@542005`). **H**
- Delete: Admin only, **hard delete**, so the key stops working immediately. The UI copy promises this: ``` `pause or revoke it at any time.` ``` (`B@540769` region). **H**
- Partner: `siteBalanceApi` looks up `api_key` (unique index), requires `status='active'`, compares the browser `Origin` with `website_url`, then increments `request_count` and sets `last_used`. **H/M**

**Promotion / ChatArea**
- The entity API is used only for admin counts (E20, E21). Everything members see comes from `chatAction` (`list`, `get`, `promotions`), which works out the per-viewer flags in 3.9. **H**
- Owner-only "Studio" (customize): `B@654761` `c.is_owner&&(0,L.jsx)(hD,…)`. Moderation: `c.can_moderate&&(0,L.jsx)(gD,…)` (same place). "You can only ban someone ranked below you." (`B@637397`). Stage-pass toggle: `can_waive` (`B@654379`), described as a Treasurer power (`B@631318`) → Q12. **H** (gates) / M (who has `can_waive`)

**ChatMessage**
- Reads come from the entity API, polled every 2 s (E22). On Base44 with default rules **anyone signed in could read any area's messages, including private and direct chats**. We must not copy that. Server rule: `filter` **must** include `area_id`; the server loads the area and the caller's member, then applies the same `can_read` check as `chatAction.get` (rank ≥ `rank_min`, or owner, guest or pass holder; not banned; private areas only for owner and guests). If the caller can't read the area, return an empty list. **H** (need) / M (exact rule; see `docs/specs/chatAction.md`)
- Realtime (E23): the socket room `entities:{appId}:ChatMessage` (SDK `entities.js:166`) would send **every** new message to every subscriber, and the client filters them only afterwards (`B@623167`). Our realtime hub must send a `create` event only to sockets whose user passes `can_read` for that message's `area_id`. **H**
- Posting goes only through `chatAction.post` (`can_post`). Stage-pass holders read only (`B@625175`). **H**

**User**
- Built-in rules: a regular user can read only their own record; an admin can list users (SDK `entities.types.d.ts:1145`; CLI `entities-user-router.ts:108-114`). The bundle only calls `auth.me()`. Users cannot change `full_name`, `email` or `role` through the entity API (CLI `entities-user-router.ts:135-136`). **H**

### 7.4 Public files (R2)

| File field | Upload by | Read by | Evidence | Conf. |
|---|---|---|---|---|
| `Member.photo_url` | Self, Admin (after upload, saved by `portalAction.photo`) | anyone with the URL (public) | `B@451947`, `B@452057` | H |
| `ChatArea.logo_url`, `background_url` | area owner (then `customize`) | public | `B@632979` | H |
| `Promotion.image_url` | User with a card (then `promote`) | public | `B@614097` | H |
| `Document.file_uri` | Self, Staff, Admin (then `submit`) | short-lived signed URL only, for Self/Staff/Admin | `B@561080`, `B@558783` | H/M |

Uploads require sign-in: none of these screens can be reached without it.

---

## 8. Open questions for the owner

Plain-language questions. If we get no answer, we build what the "If no answer" column says.

| # | Question | If no answer, we will… |
|---|---|---|
| 1 | Members ranked **Treasurer and above** can open any member's card and **change their balance**. The screen says "Managed by a Treasurer or above". Is that right, or should only administrators change balances? | Keep it: Treasurer and above, plus administrators. |
| 2 | Who may **approve or reject documents**? The screen shows the buttons to Treasurers and above, but the upload box says "All submissions require administrator approval." | Allow Treasurers and above, plus administrators (what the buttons do today). |
| 3 | May a Treasurer (or higher) **change their own balance**? | No. Only another Treasurer-or-above or an administrator can change it. |
| 4 | When a Treasurer is looking at someone else's card they see **"Renew — 50 CAP"**, **"Order card — 80 CAP"** and **"Add document"**. Should they be able to do these for another member (renewing or ordering spends that member's money)? | Renew and order card: only the member themselves or an administrator. Add document: the member, Treasurers and above, and administrators. |
| 5 | On the card sign-in page, typing just the **last five digits** of a card shows that member's **full name, rank and email**. Is it OK for strangers to see that? | Show name and rank, and hide most of the email (for example `j•••@gmail.com`). |
| 6 | Should **administrators be able to read every chat area**, including private areas and one-to-one direct chats? | No. Administrators can enter every public area; private and direct chats only if they are the owner or invited. |
| 7 | Can a member's **balance ever go below zero**, for example through a partner website's "change", a fee, or a Treasurer typing a negative number? | No. Anything that would take a balance below zero is refused. |
| 8 | Should there be **exactly one "Cap Government" treasury**? The charter form currently allows creating more than one. | Yes, exactly one. Creating a second one is refused. |
| 9 | At a bank or other institution, can a member **withdraw more than they deposited**? | No. A member can withdraw at most what they put in and haven't taken out yet. |
| 10 | Should members be able to see a **history of their own deposits and withdrawals** with institutions? (Today only administrators see that history.) | No change: only administrators see it. |
| 11 | Do **promotions** in the Spotlight ever end, and can an administrator remove one? | They never end, and there is no remove button (as today). |
| 12 | Who may switch **stage passes** on or off for an area: the area's owner, members ranked Treasurer and above, or both? And should moderators or authors be able to **delete chat messages**? | Treasurers and above plus administrators switch stage passes. Nobody deletes messages (there is no delete button today). |
| 13 | When someone opens a **new chat area**, should stage passes be **on** or **off** at first? | On. |
| 14 | Should an administrator be able to **delete** a member card, a chat area or an institution? | No. Nothing is deleted (there is no delete button today). |
| 15 | Two cards can end in the **same last five digits**, and then sign-in by five digits cannot tell them apart. What should happen? | New cards get numbers whose last five digits are unused. For existing clashes, sign-in shows an error and we send you the list. |
| 16 | Can one sign-in account hold **more than one member card**? | No. One card per account. |
| 17 | Balances are kept to **whole cents** (two decimals). If the old data has fractions of a cent (for example from the 3% assessment), may we round to the nearest cent? | Yes. We round to the nearest cent and send you a list of every balance that changed. |
| 18 | Linked-website keys can be revealed and copied by administrators at any time. Keep that, or show a key **only once** when it is created (safer)? | Keep it as it is (the screen needs it). Keys are stored encrypted. |
| 19 | A **stage pass** costs 30,000 CAP. Does it last **forever** for that area, or does it expire? | Forever. |

---

## 9. Technical unknowns to settle from the data export (not for the owner)

| # | Unknown | How we resolve it |
|---|---|---|
| T1 | Exact `id` format of records (24-hex like the app id?) | Inspect the export; keep ids verbatim either way. |
| T2 | `created_date` format and time zone (with or without `Z`; microseconds?) | Normalise to `YYYY-MM-DDTHH:MM:SS.sssZ`. Values without a time zone are treated as UTC. |
| T3 | `member_code` / `institution_code` stored as numbers or strings; any lost leading zeros (12-digit values)? | Convert to 13-character strings; report any that aren't 13 digits. |
| T4 | Where bans, guest lists and stage passes are kept (arrays inside ChatArea, or a hidden entity) | Map them into `chat_area_bans/guests/passes`; any extra entity goes to `legacy_records` as well. |
| T5 | Hidden owner/author fields: ChatArea owner, Promotion owner, ChatMessage author, BalanceRequest member, InstitutionEntry institution/member | Map whatever names the export uses (`owner_id`, `member_id`, `created_by_id`, …) to the columns above. |
| T6 | Full list of `LedgerEntry.kind` values and the `period` format | Count distinct values in the export; widen the docs (no CHECK on these columns). |
| T7 | Is `ChatArea.member_count` stored or worked out each time? | If it is in the export, keep the column; `chatAction` may recompute it. |
| T8 | Does Member have an `email` field? | If not, leave `members.email` NULL and join `users.email`. |
| T9 | How "opening grant already paid" is recorded | Look for a Member field or a distinctive ledger `kind`/`note`. |
| T10 | Format of chat area `code` | Copy the format for new codes. |
| T11 | Is `Promotion.code` stored? | If yes, keep a copy in `extra`; the response still joins the live area code. |
| T12 | Any Institution without `institution_code`? | The column allows NULL; backfill new codes if the owner agrees. |
| T13 | Did Base44 hide Institution records from non-admins? (the bundle's fallback suggests yes) | Our design hides them (7.3); nothing to import. |
| T14 | How per-member bank holdings are represented (if at all) | Derive from `institution_entries` grouped by `(member_id, institution_id)`. |
| T15 | Public file URL hosts and private `file_uri` prefixes | Copy the files to R2, then rewrite the fields through a mapping table (PLAN.md). |
| T16 | Is `Promotion.priority` a whole number? | If fractional values appear, switch the column to `REAL`. |
| T17 | Any enumeration values outside the lists above (rank, status, kind, category, visibility) | The importer reports them before inserting. |
