# `chatAction` — backend specification (chat areas, direct messages, stage passes, promotions)

Reconciled with docs/specs/_coverage-review.md (conflicts I4, I5, I6, I11, I12, I14, I15, I22, I23, gaps M1, M2, M5, M6, fixes W1, W5).

Status: reverse-engineered from the compiled bundle `public/assets/index-DzLh3DQ7.js` (no source code available).
Scope: every value of `action` the bundle sends to the `chatAction` backend function, plus the direct entity
calls the chat screens make (`ChatMessage` list + realtime, `ChatArea`/`Promotion` counts, image uploads).

Confidence tags: **[high]** = read directly from the bundle/SDK; **[medium]** = strong inference from UI wording or
wiring; **[low]** = best guess, needs the data export or the owner to confirm. Evidence snippets are verbatim from the
bundle (byte offsets given as `@123456` so they can be found with `python3 -I -c "s=open(F).read();print(s[N-200:N+400])"`).

Owner questions are numbered **Q1…Q25** (section 10). Each one also names its number in the consolidated list of
`docs/specs/_coverage-review.md` section 4, written "(= consolidated Qn)"; elsewhere in this file "Qn" alone means this
file's own number. Technical unknowns that the Base44 data export should answer are numbered **T1…T8** (section 11).

---

## 1. Transport and conventions

| Topic | Rule | Evidence | Conf. |
|---|---|---|---|
| Endpoint | `POST /api/apps/{appId}/functions/chatAction`, JSON body `{ action, ...fields }` | SDK `modules/functions.js:64` — `` axios.post(`/apps/${appId}/functions/${functionName}`, formData \|\| data, …) ``; base URL is `${serverUrl}/api` (`client.js:117-122`) | high |
| Success body | The UI reads the raw HTTP body as `response.data` (functions client has `interceptResponses: false`) | `client.js:117-122`; bundle `` let{data:e}=await Z.functions.invoke(`chatAction`,…) `` | high |
| Error body | Non-2xx status with JSON `{ "error": "<human text>" }`. Every chat screen shows `e.response?.data?.error \|\| e.message` | e.g. `@611667` `a(e.response?.data?.error\|\|e.message)` | high |
| Caller identity | Signed-in Base44 user (bearer token). The member record is found by `Member.user_id == user.id` | `@571974` `Z.entities.Member.filter({user_id:s.id},{limit:1})).items[0]` | high |
| Pages need sign-in | `/c` and `/c/:code` sit inside the auth guard; both queries wait for `auth.me()` (`enabled:!!i`) | route table at end of bundle: `` (0,L.jsx)(rc,{path:`/c`,element:(0,L.jsx)(iD,{})}),(0,L.jsx)(rc,{path:`/c/:code`,element:(0,L.jsx)(CD,{})}) `` inside `D_` | high |
| Busy / retry (moderation + studio only) | Calls made through `fD` are retried up to **3 attempts, 6 s apart** when status is 429/502/503/504 or the error text matches `/rate limit\|too many requests\|service unavailable/i`. After the last failure the UI shows *"The registry is busy right now. Give it a few seconds and save again."* | `@632172` (see §2.4) | high |

**Consequence for our server [high]:** for `ban`, `unban`, `whitelist`, `unwhitelist` and `customize`, never answer an
ordinary refusal with 429/502/503/504 and never put the words "rate limit", "too many requests" or "service
unavailable" in an error message — the UI would silently retry twice (12 s) and then hide the real reason behind the
"busy" text. Use 400/403/404/409 for refusals; use 429 only for genuine throttling. Because these five actions can be
retried automatically, they must be **idempotent** (banning the same member twice must not create two bans).

**Status codes used in this file (shared rule, review I15):** `400` for malformed input (missing or over-long fields,
unknown keys, bad colour, bad URL), `401` no or invalid token, `403` not allowed, `404` not found, **`409` for "not
enough CAP"** and other conflicts with the current state. Every non-2xx shows the same red text in the UI, so this is
for consistency with `portalAction` and `institutionAction`, not for the UI **[high that the UI does not care: every
screen reads only `e.response?.data?.error||e.message`]**.

### 1.1 Rank ladder (shared with all specs)

The bundle's rank table `ny` (index 0 = highest) and helper `iy(key)` (level, higher = more senior):

| index | key | title | tier | level `iy()` |
|---|---|---|---|---|
| 0 | founder | Founder | I | 11 |
| 1 | governor | Governor | II | 10 |
| 2 | chancellor | Chancellor | III | 9 |
| 3 | magistrate | Magistrate | IV | 8 |
| 4 | bureau-director | Bureau Director | V | 7 |
| 5 | treasurer | Treasurer | VI | 6 (`ay`) |
| 6 | registrar | Registrar | VII | 5 |
| 7 | archivist | Archivist | VIII | 4 |
| 8 | schoolmaster | Schoolmaster | IX | 3 |
| 9 | chartered-member | Chartered Member | X | 2 |
| 10 | citizen | Citizen | XI | 1 |
| 11 | resident | Resident | XII | 0 |

```js
// @452739 / @454261
var ny=[{key:`founder`,tier:`I`,title:`Founder`,…},…,{key:`resident`,tier:`XII`,title:`Resident`,…}];
function ry(e){return ny.find(t=>t.key===e)||ny[ny.length-1]}
function iy(e){let t=ny.findIndex(t=>t.key===e);return t<0?0:ny.length-1-t}var ay=iy(`treasurer`)
```

`ry()` falls back to **Resident** for an unknown key, `iy()` falls back to level 0. The server must use the same
fallbacks so the UI label and the server gate agree. Elsewhere in the app, "staff" power is `admin || iy(rank) >= ay`
(Treasurer and above): `@572792` `` let d=s.role===`admin`,f=d||(c?iy(c.rank)>=ay:!1) `` — we reuse this threshold
for chat moderation (see §3).

### 1.2 Price list (fees shown in the chat screens)

The UI price table is the constant `gE`. **The server is the authority** and must charge exactly these amounts.

```js
// @570296
var gE={start:20,join:1,stageView:3e4,promotion:250,boost:300,card:80};
```

| What | Key | Amount (CAP) | Where the UI shows it | Conf. |
|---|---|---|---|---|
| Opening a new chat area | `start` | 20 | "Open area — 20 CAP", "Costs 20 CAP, paid to the Cap Government." | high |
| Stage pass (see one area one stage above your rank) | `stageView` | **30 000** (`3e4`) | "Stage pass — 30000 CAP", "a stage pass is 30000 CAP" | high (value), see Q1 |
| Promoting a chat area or link | `promotion` | 250 | "Promote — 250 CAP" | high |
| Boosting a promotion (each time) | `boost` | 300 | "Boost 300 CAP", "then 300 CAP per boost" | high |
| `join` | `join` | 1 | **never displayed anywhere in the bundle** (no `gE.join` reference) | see Q4 |
| Printed card (not chat) | `card` | 80 | portalAction — out of scope | — |

**What costs nothing [high]:** reading and writing messages once your rank (or a stage pass) opens the area, direct
messages (the "Open direct chat" button shows no price), calls, moderation and studio changes. Evidence:
*"Everyone at or above an area's rank reads and writes there for free."* (`@622389` area), *"Once your rank or a stage
pass opens it, reading and writing cost nothing."* (`@632005`).

All four chat fees "go to the Cap Government", and the chat screens say so in so many words:

```js
// @612094 (create form)
[`Costs `,gE.start,` CAP, paid to the Cap Government. Your balance is `,Number(e||0).toFixed(2),` CAP.`]
// @617554 (Spotlight)
`Promote a chat area or a link: `,gE.promotion,` CAP, then `,gE.boost,` CAP per boost. Fees go to the Cap Government.`
// @622404 (directory)
` CAP opens a new area; a stage pass is `,gE.stageView,` CAP. Those fees go to the Cap Government.`
```

The Cap Government is a real balance that administrators see: the Charters tab picks the `kind:'government'`
Institution and draws it as the **"Government treasury"** card with its balance **[high]**:

```js
// @550183 (Charters tab aE)
let s=r.find(e=>e.kind===`government`),c=r.filter(e=>e.id!==s?.id);
// @543650 / @544910 (institution card)
u=e.kind===`government`; … children:u?`Government treasury`:`Institutional balance`
```

So every chat fee must **move the CAP from the payer to that treasury**, not just remove it from the payer **[medium:
the UI text and the treasury card together; the original server code is not visible]**. This is the same rule
`portalAction.orderCard` follows (`portalAction-membership.md` §12.3 and §13) and `institutions-and-partner-api.md`
§4.1 requires. Owner question: consolidated Q37 (all fees go into the treasury; default yes).

In the admin Transactions list a ledger line is drawn as `member → Cap Government` **only if its `note` contains
"Cap Government"** (case-insensitive) **[high]**:

```js
// @565991
function pE(e,t){let n=Number(e.amount)||0,r=e.note||``;return/cap government/i.test(r)?{from:t,to:`Cap Government`,label:r}:n<0?{from:t,to:``,label:r||`Just a change in balance`}:…}
```

### 1.3 Charging a fee: the shared `chargeFee` helper

All four chat fees (`create`, `view`, `promote`, `boost`) go through **one server helper that is shared with
`portalAction.orderCard`** (membership §12.3), so the fee, the ledger line and the treasury credit are written the same
way everywhere; membership may reuse it for the treasury credits of `renew` / `accrue` / `assess` (§12.6–12.8).
Nothing in `chatAction` touches a balance any other way **[our design, follows review M1]**.

`chargeFee(db, { member, feeCents, ledgerKind, ledgerNote, treasuryNote, extra })` builds **one D1 `batch()`** (D1 runs
a batch as a single transaction):

1. **Ledger line on the payer, which is also the guard.** `INSERT INTO ledger_entries (id, member_id, kind,
   amount_cents, balance_after_cents, note, created_date, …) SELECT :id, id, :kind, -:fee, balance_cents - :fee, :note,
   :now … FROM members WHERE id = :member AND balance_cents >= :fee`. If this statement changed 0 rows, the balance was
   too low (or the member vanished) and nothing else in the batch may take effect.
2. **Every later statement runs only if that line exists:** each one ends in
   `… AND EXISTS (SELECT 1 FROM ledger_entries WHERE id = :id)`. Statements, in order:
   - debit the member: `UPDATE members SET balance_cents = balance_cents - :fee …`;
   - create the treasury if missing: `INSERT INTO institutions (… kind, name …) SELECT …, 'government', 'Cap Government', …
     WHERE NOT EXISTS (SELECT 1 FROM institutions WHERE kind = 'government')` with a fresh 13-digit `institution_code`
     and `chartered_on` = now (institutions §4.1) **[low]**;
   - credit the treasury: `UPDATE institutions SET balance_cents = balance_cents + :fee WHERE id = (the newest
     kind='government' row, ORDER BY created_date DESC, id DESC LIMIT 1)`. The newest is the one the Charters tab shows
     (`r.find` over a `-created_date` list) **[high for which card is shown, low for picking it]**;
   - one `InstitutionEntry {institution_id, institution_name: <treasury name>, member_id, kind:'funding', amount:+fee,
     balance_after: <treasury balance after>, note: treasuryNote}` (kinds shown:
     `` var rE={funding:`Funding`,spending:`Spending`,adjustment:`Adjustment`} `` @548318) **[medium]**;
   - the action's own writes (`extra`: the new ChatArea, the stage-pass row, the new Promotion, or the boost), so a fee
     is never taken without the thing it pays for, and never the other way round.
3. After the batch: if statement 1 changed 0 rows, answer **`409 {"error":"Not enough CAP. This costs <fee> CAP and
   your balance is <balance> CAP."}`** (wording ours; status per review I15). Balances never go below zero (Q19 =
   consolidated Q35) **[medium]**.

**Money format (review I14):** balances and fees are stored as integer cents (`*_cents`). The fees are server
constants (`2000`, `3000000`, `25000`, `30000` cents); **no chat request carries an amount**, so there is no money string
to parse, and any `amount`/`fee` field a client sends is ignored. Responses send decimal CAP numbers (e.g.
`data.balance` in `list`), as every other spec does **[high]**.

**Ledger kinds and notes written by chat fees.** The charge history labels only three kinds and shows everything else
as **"Charge"**, with the note underneath **[high]**:

```js
// @461310 / @462100 (charge history vy)
var _y={tax:`Assessment`,renewal:`Renewal`,adjustment:`Adjustment`};
… children:_y[e.kind]||`Charge`} … children:e.note||e.period||py(new Date(e.created_date))
```

So the chat kinds must be anything **other than** `tax`, `renewal` or `adjustment`. We pick:

| Action | Fee (cents) | `LedgerEntry.kind` | `LedgerEntry.note` (must contain "Cap Government") | `InstitutionEntry.note` |
|---|---|---|---|---|
| `create` | 2000 | `chat_area` | `Opened chat area <code> — paid to the Cap Government` | `Chat area <code> opened by <full_name>` |
| `view` | 3000000 | `stage_pass` | `Stage pass for chat area <code> — paid to the Cap Government` | `Stage pass for <code> bought by <full_name>` |
| `promote` | 25000 | `promotion` | `Spotlight promotion — paid to the Cap Government` | `Spotlight promotion by <full_name>` |
| `boost` | 30000 | `boost` | `Spotlight boost — paid to the Cap Government` | `Spotlight boost by <full_name>` |
| *(membership `orderCard`, for comparison)* | 8000 | `card` | `Printed member card — paid to the Cap Government` | `Card fee from <full_name>` |

Confidence: **[high]** for "Charge" being shown and for the "Cap Government" substring; **[low]** for the kind values and
the rest of the wording (ours). The notes deliberately contain no text the member typed (title, blurb), so a
promotion headline can never change how the line is drawn.

---

## 2. Screens and how they call the backend

| Screen / component (bundle name) | Route | Calls |
|---|---|---|
| Chat directory `iD` | `/c` | `list` on load; contains Spotlight `nD`, Direct-message form `rD`, "Open a chat area" form `eD`, area cards `$E` |
| Spotlight `nD` | `/c` | `promotions` on load; `promote`, `boost` on click; `Core.UploadPublicFile` for the promotion picture |
| Area page `CD` | `/c/:code` | `get` on load; `setStagePass` (settings tab); full-screen view; call bar |
| Message panel `aD` | inside `CD` | `ChatMessage.filter(...)` every 2 s + `ChatMessage.subscribe`; `post` on submit |
| Locked view `lD` | inside `CD` | `view` (buy stage pass) |
| Studio `hD` (owner only) | settings tab | `Core.UploadPublicFile` + `customize` |
| Moderation `gD` | settings tab | `moderation` on load; `ban`, `whitelist`, `unban`, `unwhitelist` |
| Call bar `cD` / hooks `xD`, `SD` | inside `CD` | `Z.actors.CallRoom(area.id)` (separate CallRoom spec; access rule in §8) |
| Admin stats `hE` | `/` (admin) | `ChatArea.count({})`, `Promotion.count({})` |

### 2.1 Directory page texts (for test scripts)

- Loading: *"Opening the chat areas…"*; error: red `s.response?.data?.error||s.message`.
- Breadcrumb *"CAP Registry / Chat areas"*, heading *"Every public chat area."*.
- Empty list: *"No chat areas yet. Open the first one."* (`@611615`).
- Card badges: `<Rank title>+`, member count, *"Private"* (if `visibility==='private'`), *"Locked"* (if `!can_enter`),
  *"Yours"* (if `is_owner`); link *"Enter area"* → `/c/{code}`.

### 2.2 Area page texts

- Loading: *"Opening the area…"* (`@649665`).
- Error or empty body: red `u?.response?.data?.error||u?.message||"Chat area not found."` + button
  *"Back to chat areas"* (`@649849`).
- Header: logo or coloured icon, name, code, `<Rank>+`, member count, *"Private"*, purpose; buttons *"Full screen"*
  (only if `can_read && !is_banned`) and *"Copy link"* (`${origin}/c/${code}`).
- Tabs *Chat* / *Settings* only when `can_moderate || is_owner`.
- Banned: *"You are banned from this area."*, *"Reason: …"*, *"Only the owner or a higher rank can lift this."*
- Locked (no `can_read`): component `lD` (see `view`).
- Settings tab: *"Area settings"* / *"Look, privacy and moderation for this area all live here."*; stage-pass toggle
  (only `can_waive && !private`), Studio (only `is_owner`), Moderation (only `can_moderate`).

### 2.3 Message panel

```js
// @623256 / @623323 / @623407
wo({queryKey:[`chatMessages`,e.id],queryFn:()=>Z.entities.ChatMessage.filter({area_id:e.id},{sort:`-created_date`,limit:60}),refetchInterval:2e3,refetchOnWindowFocus:!1});
(0,_.useEffect)(()=>(u([]),Z.entities.ChatMessage.subscribe(t=>{t.type===`create`&&t.data?.area_id===e.id&&u(e=>e.some(e=>e.id===t.data.id)?e:[...e,t.data])})),[e.id]);
let p=[...(d?.items||[]).slice().reverse(),...l].filter((e,t,n)=>n.findIndex(t=>t.id===e.id)===t).sort((e,t)=>new Date(e.created_date)-new Date(t.created_date));
```

- The newest 60 messages are fetched, reversed, merged with live/posted ones, de-duplicated by `id`, sorted by
  `created_date` ascending **[high]**.
- Each message shows initials `(member_name||"M").slice(0,2).toUpperCase()`, `member_name · <time>` and `body`
  (`whitespace-pre-wrap`) **[high]**.
- Empty: *"No messages yet. Say the first word."*; loading: *"Loading messages…"*.
- Composer only when `canPost` (`get.can_post`); otherwise *"You hold a stage pass for this area — reading only."*
  (`@625410`). Input `maxLength:1e3`.

### 2.4 Retry helper used by Studio and Moderation

```js
// @632172
var uD=6e3,dD=e=>{let t=e?.response?.status,n=String(e?.response?.data?.error||e?.message||``);return t===429||t===502||t===503||t===504||/rate limit|too many requests|service unavailable/i.test(n)};
async function fD(e,t=3){for(let n=1;;n++)try{return await Z.functions.invoke(`chatAction`,e)}catch(e){if(n>=t||!dD(e))throw e;await new Promise(e=>setTimeout(e,uD))}}
function pD(e){return dD(e)?`The registry is busy right now. Give it a few seconds and save again.`:e?.response?.data?.error||e?.message||`Something went wrong.`}
```

---

## 3. Shared access model (computed by the server for each caller)

Notation: `L` = caller's level `iy(member.rank)`, `A` = area level `iy(area.rank_min)`.

| Flag | Rule we will implement | Evidence | Conf. |
|---|---|---|---|
| `stage_gap` | `A − L` (positive = area is above the caller). `1` = "exactly one stage above you", `>1` = "more than one stage above your rank", `≤0` = rank already high enough | `@631230` `` e.stage_gap>1?`It sits more than one stage above your rank…`:e.stage_gap===1?…:`Your rank opens every area at or below it.` `` | high (meaning), medium (formula) |
| `is_owner` | caller is the member who opened (or started, for a DM) the area | badge "Yours"; Studio gated on it | high (meaning) / T4 (field) |
| `is_guest` (internal) | caller is on the area's guest list (`whitelist`) | Moderation "Guest list" | high |
| `is_banned`, `ban_reason` | caller has an active ban in this area | banned card | high |
| `has_pass` (internal) | caller bought a stage pass for this area (`view`) | — | high |
| `can_read` | `!is_banned && (is_owner \|\| is_guest \|\| (visibility==='public' && (is_admin \|\| L ≥ A \|\| has_pass)))`. **Administrators read every public area, but a private area or a direct chat only if they own it or are on its guest list** (review I4) | "Private — guest list only" / "Public — anyone at the rank can enter" (`@636269`) | medium (guest-overrides-rank is Q9); admin rule is the privacy default of Q21 (= consolidated Q71) |
| `can_post` | `can_read && !(read only because of a stage pass)` i.e. false when the only reason the caller can read is `has_pass` | `@625410` "You hold a stage pass for this area — reading only." | medium (Q3) |
| `can_enter` (list) | same as `can_read` | "Locked" badge when `!e.can_enter` | medium |
| `can_moderate` | Public area: `is_owner \|\| is_admin \|\| L ≥ iy('treasurer')`. Private area: `is_owner \|\| (is_guest && (is_admin \|\| L ≥ iy('treasurer')))`. Direct chat: `is_owner` only (Q14). Administrators and Treasurers get no moderation power over private areas or direct chats they are not invited to (review I4) | Owner must have it: Studio says *"Add members by their 13-digit number under Moderation."* (`@636675`) but Moderation renders only `c.can_moderate&&(0,L.jsx)(gD` (`@655059`). Treasurer threshold borrowed from `ay` | high (owner), low (others, Q6) |
| `can_waive` | `is_admin \|\| L ≥ iy('treasurer')` — may toggle stage passes | *"A Treasurer has closed stage passes for this area."* (`@631563`); toggle shown only `c.can_waive&&!C` (`@654632`) | medium (Q7) |
| `can_pass` | `area.visibility !== 'private' && area.allow_stage_pass !== false && !is_banned` | lD shows the buy button only for `stage_gap===1&&e.can_pass`; toggle hidden for private areas | medium |

Notes:
- The Settings tab only appears for `can_moderate || is_owner` (`@650066` `w=c.can_moderate||c.is_owner`), so a
  Treasurer can only reach the stage-pass toggle if they also get `can_moderate` — another reason `can_moderate`
  includes Treasurer+ **[low]**.
- `is_admin` = Base44 `User.role === 'admin'` (Q21). Being an administrator never opens a private area or a direct chat
  by itself: `get` answers 403 (step 4), `list` does not show it, the message list (§6.1) and the CallRoom (§8) refuse it,
  and `moderation`, `ban`, `unban`, `whitelist`, `unwhitelist`, `customize` refuse it with 403, unless the administrator
  is the owner or on the guest list **[low: owner's privacy default, review I4 / consolidated Q71]**. The UI has no
  admin-only chat control, so nothing in the bundle depends on the old "admins see everything" rule **[high: every
  chat gate in the bundle reads a server flag (`can_read`, `can_moderate`, `can_waive`, `is_owner`); the only `role`
  the chat pages touch is the user handed to the navigation header, `` (0,L.jsx)(O_,{user:i||{role:`user`},tab:`chats`… ``
  (`@621373`, `@649235`)]**.
- The Settings content itself is only drawn inside `c.can_read` (`@653963` `` c.can_read?T?(0,L.jsxs)(`div`,… ``), so a
  caller who cannot read an area never reaches Moderation or Studio from the UI **[high]**.
- UI quirk: a private area the caller is not invited to, with `stage_gap ≤ 0`, would render "This area is reserved for
  … and above / Your rank opens every area at or below it." — misleading. We will answer `get` with an error instead
  (see `get`, Q10).

---

## 4. Action index

| Action | Purpose | Fee | Who | Response the UI reads |
|---|---|---|---|---|
| `list` | directory | — | any member | `data.areas[]`, `data.balance` |
| `get` | open one area by code | — | any member | `data.area`, flags (§3) |
| `create` | open a new area | 20 | any member | nothing (refetches) |
| `post` | send a message | — | `can_post` | `data.id` + the message record |
| `direct` | open/find a 1-to-1 area | — | any member | `data.code` |
| `view` *(passed as a variable)* | buy a stage pass | 30 000 | `stage_gap===1 && can_pass` | nothing (refetches) |
| `setStagePass` | stage passes on/off | — | `can_waive` | nothing (refetches) |
| `customize` | studio: purpose, colour, privacy, logo, background | — | `is_owner` | nothing (refetches) |
| `moderation` | list bans + guests | — | `can_moderate` | `data.bans[]`, `data.guests[]` |
| `ban` / `unban` | ban list | — | `can_moderate` (+ rank rule) | nothing |
| `whitelist` / `unwhitelist` | guest list | — | `can_moderate` | nothing |
| `promotions` | spotlight list | — | any member | `data.promotions[]` |
| `promote` | create a promotion | 250 | any member | nothing (refetches) |
| `boost` | boost a promotion | 300 | any member | nothing (refetches) |

Every fee in this table is taken by `chargeFee` (§1.3) and paid into the Cap Government treasury (review M1, I6).

**Actions passed as a variable [high]:** `lD` calls `Z.functions.invoke("chatAction",{action:e,area_id:o.id,allow:!0})`
and is only ever called as `c("view")` (`@630545`, `@631825`). `nD` forwards whole objects through `v(e)` — only
`{action:"promote",…}` and `{action:"boost",…}` (`@614310`, `@616016`, `@617138`). `fD(e)` receives `customize`, `ban`,
`whitelist`, `unban`, `unwhitelist` (`@633029`, `@633229`, `@638137`, `@638333`, `@639284`, `@640113`). No other action
strings exist for `chatAction` in the bundle (11 `chatAction` occurrences, all accounted for).

Unknown actions return the shared unknown-action answer of `docs/contract.md` §6.3, `400 {"error":"Unknown action"}`,
from the same helper every function uses (review I22; the UI never sends one) **[medium]**.

---

## 5. Per-action specifications

### `chatAction.list`
- **Called from:** Chat directory `/c` (`iD`), on load once `auth.me()` has resolved; re-fetched after create,
  promote, boost (`c()` invalidates `chatAreas`, `promotions`, `self`) and after any change on an area page
  (`m()` invalidates `chatAreas`).
- **Request:** `{ action: "list" }` — no other fields.
- **Response used by UI:**
  - `data.areas[]` — each: `id`, `code`, `name`, `purpose`, `rank_min`, `theme_color`, `visibility`, `logo_url`,
    `background_url`, `member_count`, `can_enter`, `is_owner`.
  - `data.balance` — caller's CAP balance, shown in the create form as `Number(e||0).toFixed(2)`.
  - The same `areas` array feeds the promotion form's *"Choose a chat area…"* select (`e.name · e.code`, value `e.id`).
- **UI error handling:** whole page replaced by red text `error || message`.
- **Behaviour (inferred):**
  1. Resolve caller's Member (`user_id`). If none → `403 {"error": …}` (Q22) **[low]**.
  2. Return all **public** areas (including ones above the caller's rank, with `can_enter:false`) **[high]** — heading
     "Every public chat area." and the "Locked" badge.
  3. Also return **private** areas where the caller is owner or guest (incl. their direct chats) **[medium]** — the card
     can show a "Private" badge, so private areas do appear for someone; but *"Private areas disappear from the
     directory."* (`@636675`) means they must be hidden from everyone else **[high]**. Administrators get no extra
     private areas here: they see a private area or direct chat only if they own it or are a guest (review I4, §3)
     **[low, Q21]**.
  4. Compute `can_enter` / `is_owner` per area (§3).
  5. Order: newest first (Q23) **[low]**.
- **Who may call it:** any signed-in member.
- **Side effects:** none.
- **Evidence:**
  ```js
  // @621151
  {data:a,isLoading:o,error:s}=wo({queryKey:[`chatAreas`],enabled:!!i,queryFn:async()=>(await Z.functions.invoke(`chatAction`,{action:`list`})).data});
  … let u=a?.areas||[]; … (0,L.jsx)(eD,{balance:a?.balance,onCreated:c}),(0,L.jsx)($E,{areas:u})
  // @609584 card
  let t=ry(e.rank_min),n=e.theme_color||`#2F6D5B`,r=(e.visibility||`public`)===`private`; … Number(e.member_count)||0 … !e.can_enter&&…`Locked` … e.is_owner&&…`Yours`
  ```
- **Open questions:** Q22, Q23.

### `chatAction.get`
- **Called from:** Area page `/c/:code` (`CD`), on load (after `auth.me()`); refetched by `m()` after `view`,
  `setStagePass`, `customize`, `ban`/`unban`/`whitelist`/`unwhitelist`.
- **Request:** `{ action: "get", code: <string from the URL /c/:code> }`.
- **Response used by UI:**
  - `data.area`: `id`, `code`, `name`, `purpose`, `rank_min`, `theme_color` (default `#2F6D5B`), `visibility`
    (default `public`), `logo_url`, `background_url`, `member_count`, `allow_stage_pass`.
  - `data.can_read`, `data.can_post`, `data.can_moderate`, `data.can_waive`, `data.is_owner`, `data.is_banned`,
    `data.ban_reason`, `data.stage_gap`, `data.can_pass`.
  - `data.area.id` is also handed to the CallRoom hooks (`xD(c?.area?.id)`, `SD(c?.area?.id)`).
- **UI error handling:** any error (or an empty body) shows red `error || message || "Chat area not found."` and a
  *"Back to chat areas"* button.
- **Behaviour (inferred):**
  1. Find the area by `code` (case as stored; T2). Not found → `404 {"error":"Chat area not found."}` **[high]**
     (matches the UI default text).
  2. Compute all flags (§3) for the caller.
  3. If the caller cannot read, **still return `200` with `area` and the flags** for public areas — the locked view
     needs `area.rank_min`, `stage_gap` and `can_pass` **[high]**.
  4. Private area (direct chats included), caller neither owner nor guest → `403 {"error": "This area is private. Ask its
     owner to add you to the guest list."}` (our wording; Q10) **[low]**. This applies to administrators too (review
     I4, Q21).
  5. If `is_banned`, return `is_banned:true` and `ban_reason` (and `can_read:false`) **[high]**.
  6. Do **not** return message history here — the panel loads messages itself **[high]**.
  7. Optional: record the caller as a visitor for `member_count` (Q18) **[low]**.
- **Who may call it:** any signed-in member; flags decide what they see.
- **Side effects:** none (except optional visitor count, Q18).
- **Evidence:**
  ```js
  // @648617
  {data:c,isLoading:l,error:u,refetch:d}=wo({queryKey:[`chatArea`,e],enabled:!!s,queryFn:async()=>(await Z.functions.invoke(`chatAction`,{action:`get`,code:e})).data})
  // @649849
  if(u||!c)return y(…u?.response?.data?.error||u?.message||`Chat area not found.`…`Back to chat areas`…)
  // @650066
  let b=c.area,x=ry(b.rank_min),S=b.theme_color||`#2F6D5B`,C=(b.visibility||`public`)===`private`,w=c.can_moderate||c.is_owner,T=t===`settings`&&w
  … c.is_banned?…`You are banned from this area.`… c.ban_reason&&…`Reason: `… `Only the owner or a higher rank can lift this.`
  … c.can_read?T?(settings):(chat with background b.background_url):(0,L.jsx)(lD,{access:c,onChange:m})
  ```
- **Open questions:** Q3, Q9, Q10, Q18, Q21.

### `chatAction.create`
- **Called from:** Directory → button *"Open a chat area"* → form `eD` → submit *"Open area — 20 CAP"* (shows
  *"Opening…"* while pending).
- **Request:** `{ action: "create", name: string, purpose: string, rank_min: rankKey }` taken from `FormData`:
  - `name` — required, `maxLength 80`, placeholder "e.g. Capitol Debating Hall".
  - `purpose` — optional (empty string when blank), `maxLength 200`.
  - `rank_min` — `<select>` of all 12 rank keys listed lowest first (`ny.slice().reverse()`), labels
    "<Title> and above", default `resident`.
- **Response used by UI:** passed to `onCreated`, but the handler `c()` ignores it and just refetches `chatAreas`,
  `promotions`, `self` and closes the form. Return `{ area }` (unused) **[high]**.
- **UI error handling:** red text next to the button (`role="alert"`).
- **Behaviour (inferred):**
  1. Validate: `name` trimmed non-empty ≤ 80; `purpose` ≤ 200; `rank_min` one of the 12 keys **[high]** (client
     limits). Anything else → `400` (malformed input, I15).
  2. Optional rule: refuse `rank_min` above the caller's own rank (Q5) **[low]**.
  3. Charge 20 CAP through `chargeFee` (§1.3) with `ledgerKind:"chat_area"` and the ChatArea insert as its `extra`
     write: the debit, the "Cap Government" ledger line, the treasury credit, the `InstitutionEntry {kind:'funding'}`
     and the new area are one D1 batch **[medium]** (review M1). Balance below 20 → `409 {"error": "Not enough CAP. …"}`
     (Q19; status per review I15) **[medium]**.
  4. The ChatArea written in that batch: new unique `code` (format T2), `name`, `purpose`, `rank_min`,
     `visibility:"public"`, `theme_color:"#2F6D5B"` (UI default), `allow_stage_pass:true` (Q8), owner = caller,
     `member_count` start value (Q18) **[medium]**.
- **Who may call it:** any member with enough balance.
- **Side effects:** `Member.balance −20`; `LedgerEntry {kind:"chat_area", amount:−20}`; Cap Government `Institution.balance
  +20` (created if missing); `InstitutionEntry {kind:"funding", amount:+20}`; new `ChatArea`.
- **Evidence:**
  ```js
  // @611667
  let{data:e}=await Z.functions.invoke(`chatAction`,{action:`create`,name:n.get(`name`),purpose:n.get(`purpose`),rank_min:n.get(`rank_min`)});t?.(e)
  … [`Costs `,gE.start,` CAP, paid to the Cap Government. Your balance is `,Number(e||0).toFixed(2),` CAP.`]
  … name:`name`,placeholder:`e.g. Capitol Debating Hall`,maxLength:80,required:!0 … name:`rank_min`,defaultValue:`resident` … ny.slice().reverse().map(e=>…[e.title,` and above`]…)
  … name:`purpose`,placeholder:`What is this area for? (optional)`,maxLength:200
  ```
- **Open questions:** Q5, Q8, Q18, Q19.

### `chatAction.post`
- **Called from:** Message panel `aD` composer (*"Write a message…"*, send icon), on submit. Only rendered when
  `get.can_post` is true.
- **Request:** `{ action: "post", area_id: area.id, body: string }` — `body` is trimmed client-side and empty input
  is not sent; `maxLength 1000`.
- **Response used by UI:** the created **ChatMessage record itself** (not wrapped). The UI checks `data.id` and appends
  `data` to the live list, then renders `data.member_name`, `data.created_date`, `data.body` **[high]**.
- **UI error handling:** red text under the composer; the typed text is kept (input is cleared only on success).
- **Behaviour (inferred):**
  1. Load area; check `can_post` for the caller (not banned, can read, not stage-pass-only) → else `403` **[high]**.
  2. Trim `body`; reject empty; reject/trim > 1000 chars **[high]** (client limit).
  3. Create ChatMessage `{ area_id, body, member_id, member_name: member.full_name, created_date: now ISO }` **[high]**
     (`member_name` is what the UI displays; `member_id` is ours for moderation/audit).
  4. Broadcast a realtime `create` event if realtime is implemented (§6.2).
  5. No charge — "reading and writing cost nothing" **[high]** (Q4 for the unused `join:1`).
- **Who may call it:** `can_post`.
- **Side effects:** new `ChatMessage`.
- **Evidence:**
  ```js
  // @623583
  let n=r.trim();if(n){…let{data:t}=await Z.functions.invoke(`chatAction`,{action:`post`,area_id:e.id,body:n});i(``),t?.id&&u(e=>e.some(e=>e.id===t.id)?e:[...e,t])}catch(e){c(e.response?.data?.error||e.message)}
  … placeholder:`Write a message…`,maxLength:1e3
  ```
- **Open questions:** Q3, Q4, Q25.

### `chatAction.direct`
- **Called from:** Directory → card *"Direct message a member"* (*"Their 13-digit member number opens a private
  one-to-one area with calling built in."*) → *"Open direct chat"*.
- **Request:** `{ action: "direct", member_code: "<13 digits>" }` — the UI strips non-digits and refuses anything but
  exactly 13 digits (*"Enter the 13-digit member number."*) before calling.
- **Response used by UI:** `data.code` → navigates to `/c/{code}` **[high]**.
- **UI error handling:** red text under the form.
- **Behaviour (inferred):**
  1. Validate 13 digits; find Member by `member_code`; not found → `404 {"error":"No member has that number."}` (our
     wording) **[medium]**.
  2. Refuse messaging yourself → `400` **[medium]**.
  3. If a direct area for this pair already exists, return its `code` (idempotent) **[medium]** — otherwise every click
     would create a new area.
  4. Else create a ChatArea marked as direct (T5): `visibility:"private"`, `rank_min:"resident"`, both members on the
     guest list, owner = initiator (Q14), name e.g. "A & B" (ours) **[low]**.
  5. No fee (none shown) **[medium]** (Q13).
- **Who may call it:** any member.
- **Side effects:** possibly a new private `ChatArea` + 2 guest entries.
- **Evidence:**
  ```js
  // @620006
  let n=e.replace(/\D/g,``);if(n.length!==13){a(`Enter the 13-digit member number.`);return}…let{data:e}=await Z.functions.invoke(`chatAction`,{action:`direct`,member_code:n});o(`/c/${e.code}`)
  // @620684
  `Their 13-digit member number opens a private one-to-one area with calling built in.` … maxLength:17 … n?`Opening…`:`Open direct chat`
  ```
- **Open questions:** Q13, Q14.

### `chatAction.view` (stage pass — the action passed as a variable)
- **Called from:** Locked view `lD` on the area page, button *"Stage pass — 30000 CAP"*, shown only when
  `stage_gap === 1 && can_pass`.
- **Request:** `{ action: "view", area_id: area.id, allow: true }` — `allow:true` is sent by the generic helper and
  should be ignored **[high]**.
- **Response used by UI:** none; `onChange` = `m()` refetches `get` (and the lists). After success the UI expects
  `can_read:true` and, for a pass holder, `can_post:false` ("reading only") **[medium]**.
- **UI error handling:** red text under the button.
- **Behaviour (inferred):**
  1. Recompute flags; require `stage_gap === 1`, `can_pass`, not banned, not already able to read **[high]**
     (refusal → `403`; already holding a pass → `409`).
  2. Charge 30 000 CAP through `chargeFee` (§1.3) with `ledgerKind:"stage_pass"` and the pass row `(area, member)`
     (storage T1) as its `extra` write, so the debit, the "Cap Government" ledger line, the treasury credit, the
     `InstitutionEntry {kind:'funding'}` and the pass are one D1 batch **[medium]** (review M1). Balance below 30 000 →
     `409` (Q1, Q19; I15) **[medium]**. The pass row has a unique `(area_id, member_id)`, so a double click cannot buy
     two passes: the second batch fails on the unique key, D1 rolls the whole batch back so nothing is taken, and we answer
     `409` rather than `500` **[medium]**.
  3. Pass duration: permanent (Q2) **[low]**.
- **Who may call it:** members exactly one rank below the area, when stage passes are on and the area is public.
- **Side effects:** `Member.balance −30000`; `LedgerEntry {kind:"stage_pass", amount:−30000}`; Cap Government
  `Institution.balance +30000` (created if missing); `InstitutionEntry {kind:"funding", amount:+30000}`; stage-pass
  record. Gaining access is not pushed to the CallRoom (only losing it is, §8.1).
- **Evidence:**
  ```js
  // @630545
  function lD({access:e,onChange:t}){…o=e.area,s=ry(o.rank_min);async function c(e){…await Z.functions.invoke(`chatAction`,{action:e,area_id:o.id,allow:!0}),t?.()}catch(e){a(e.response?.data?.error||e.message)}…}
  … [`This area is reserved for `,s.title,` and above`]
  … e.stage_gap>1?`It sits more than one stage above your rank, so even a stage pass cannot open it.`:e.stage_gap===1?e.can_pass?`It is exactly one stage above you. A stage pass opens it for ${gE.stageView} CAP.`:`A Treasurer has closed stage passes for this area.`:`Your rank opens every area at or below it.`
  // @631825
  e.stage_gap===1&&e.can_pass&&(0,L.jsxs)(Q,{variant:`outline`,disabled:n,onClick:()=>c(`view`),children:[…,`Stage pass — `,gE.stageView,` CAP`]})
  // @632005
  `Once your rank or a stage pass opens it, reading and writing cost nothing.`
  // @625410 (message panel when can_post is false)
  `You hold a stage pass for this area — reading only.`
  ```
- **Open questions:** Q1, Q2, Q3, Q19, Q24.

### `chatAction.setStagePass`
- **Called from:** Area page → Settings tab → "Area settings" → button *"Stage passes on/off"* (next to *"A stage pass
  lets the rank just below this area step in for a fee."*). Visible only when `can_waive && visibility !== 'private'`.
- **Request:** `{ action: "setStagePass", area_id: area.id, allow: !area.allow_stage_pass }` (boolean).
- **Response used by UI:** none; on success `m()` refetches.
- **UI error handling:** **none** — the call is not wrapped in try/catch, so a failure shows nothing and the button just
  keeps its old state **[high]**. Keep this action simple and reliable.
- **Behaviour (inferred):** check `can_waive`; refuse for private areas; `allow` must be a boolean, else `400`; set
  `area.allow_stage_pass = allow` **[medium]**. Existing passes stay valid when closed (Q2) **[low]**.
- **Who may call it:** `can_waive` (Treasurer+ / admin, Q7).
- **Side effects:** `ChatArea.allow_stage_pass` updated. **When stage passes are switched off, notify the CallRoom for
  this area: `recheck({})` for everyone (§8.1).** With the default answer to Q2 (passes stay valid) nobody loses access
  and the recheck changes nothing; it matters if the owner decides that closing passes revokes them (review M2)
  **[low]**. The recheck runs after the D1 write, and its failure never fails this action (§8.1).
- **Evidence:**
  ```js
  // @648855
  async function h(){c&&(await Z.functions.invoke(`chatAction`,{action:`setStagePass`,area_id:c.area.id,allow:!c.area.allow_stage_pass}),m())}
  // @654632
  c.can_waive&&!C&&(…(Q,{variant:b.allow_stage_pass?`outline`:`default`,size:`sm`,onClick:h,children:[`Stage passes `,b.allow_stage_pass?`on`:`off`]}),…`A stage pass lets the rank just below this area step in for a fee.`)
  ```
- **Open questions:** Q2, Q7, Q8.

### `chatAction.customize` (Studio)
- **Called from:** Settings tab → *"Studio"* (*"Give this area its own logo, backdrop, colour and privacy."*), shown only
  to `is_owner`. Three triggers:
  1. *Logo → Upload*: file picked → `UploadPublicFile` → `customize {logo_url}` immediately.
  2. *Background → Upload*: same with `{background_url}`.
  3. *"Save studio"*: `customize {purpose, theme_color, visibility}`.
- **Request:** `{ action: "customize", area_id, ...one of }`
  - `{ logo_url: <file_url> }` or `{ background_url: <file_url> }`
  - `{ purpose: string ≤200, theme_color: one of "#2F6D5B","#1F3A5F","#7A3E5C","#4B3B76","#8A5A24","#265A63", visibility: "public"|"private" }`
  - The privacy button toggles between *"Private — guest list only"* and *"Public — anyone at the rank can enter"*;
    the change is only sent by *"Save studio"*.
- **Response used by UI:** none; `onSaved` = `m()` refetches.
- **UI error handling:** `pD()` → busy text after retries, else `error || message || "Something went wrong."`, shown
  under the Studio. Sent through `fD` (auto-retry, §2.4).
- **Behaviour (inferred):**
  1. Owner → allowed **[high]** (Studio renders only for `is_owner`). Administrators: allowed on public areas, and on a
     private area only if they are on its guest list (review I4, Q21); never on a direct chat they did not start (Q14).
     No screen offers this to administrators. Anyone else → `403` **[low]**.
  2. Update only the fields present (partial update) **[high]** — the upload calls send a single field.
  3. Validate `theme_color` as `#RRGGBB` (ideally one of the six) **[medium]**, `visibility` ∈ {public, private},
     `purpose` ≤ 200; anything else → `400` (I15).
  4. Accept `logo_url`/`background_url` only if they are one of our own public file URLs, `/media/public/<key>` (§7)
     **[medium, security]**.
  5. Switching to private hides it from the directory for non-guests; stage-pass toggle disappears for private areas.
  6. **If `visibility` changed from public to private, notify the CallRoom for this area: `recheck({})` for everyone
     (§8.1)**, so callers who are neither owner nor guest (administrators included) are dropped (review M2) **[low]**.
     Logo, background, colour and purpose changes, and private → public, take nobody's access away and need no
     recheck.
- **Who may call it:** `is_owner` (and administrators as in step 1).
- **Side effects:** `ChatArea.{purpose, theme_color, visibility, logo_url, background_url}`; CallRoom `recheck({})` when
  the area becomes private.
- **Evidence:**
  ```js
  // @632700
  var mD=[`#2F6D5B`,`#1F3A5F`,`#7A3E5C`,`#4B3B76`,`#8A5A24`,`#265A63`];function hD({area:e,onSaved:t}){…[o,s]=(0,_.useState)(e.purpose||``),[c,l]=(0,_.useState)(e.theme_color||`#2F6D5B`),[u,d]=(0,_.useState)(e.visibility||`public`);
  async function f(n,i){…await fD({action:`customize`,area_id:e.id,...n}),t?.()}catch(e){a(pD(e))}…}
  async function p(n,i){if(i){…let{file_url:r}=await Z.integrations.Core.UploadPublicFile({file:i});await fD({action:`customize`,area_id:e.id,[n]:r}),t?.()}catch(e){a(pD(e))}…}}
  … `Give this area its own logo, backdrop, colour and privacy.` … onChange:e=>p(`logo_url`,e.target.files?.[0]) … onChange:e=>p(`background_url`,e.target.files?.[0])
  … u===`private`?`Private — guest list only`:`Public — anyone at the rank can enter` … onClick:()=>f({purpose:o,theme_color:c,visibility:u},`all`) … `Save studio`
  // @636675
  `Private areas disappear from the directory. Add members by their 13-digit number under Moderation.`
  ```
- **Open questions:** Q20, Q21.

### `chatAction.moderation`
- **Called from:** Settings tab → *"Moderation"* panel (`gD`, only when `can_moderate`), on open; refetched after every
  ban/allow/unban/unallow.
- **Request:** `{ action: "moderation", area_id }`.
- **Response used by UI:**
  - `data.bans[]`: `id` (sent back as `ban_id`), `member_name`, `member_code`, `reason` (optional).
  - `data.guests[]`: `id` (sent back as `guest_id`), `member_name`, `member_code`.
- **UI error handling:** none for the load — on error the lists simply show *"Nobody is banned."* / *"No guests yet."*
  **[high]**.
- **Behaviour (inferred):** check `can_moderate` (for private areas and direct chats this keeps out administrators who
  are not owner or guest, §3, review I4); return the area's active bans and guest list with the members' current names
  and numbers **[high]**.
- **Who may call it:** `can_moderate`.
- **Side effects:** none.
- **Evidence:**
  ```js
  // @636848
  {data:u,refetch:d}=wo({queryKey:[`moderation`,e.id],queryFn:async()=>(await Z.functions.invoke(`chatAction`,{action:`moderation`,area_id:e.id})).data});
  … let p=u?.bans||[],m=u?.guests||[];
  … [t.member_code,t.reason?` · ${t.reason}`:``] … `Nobody is banned.` … `Guest list` … `No guests yet.`
  ```
- **Open questions:** Q6.

### `chatAction.ban`
- **Called from:** Moderation panel → member number field (digits only, max 13) + *"Reason (optional)"* (max 200) →
  *"Ban"* (enabled only with exactly 13 digits). Panel text: *"Act on a member by their 13-digit number. You can only ban
  someone ranked below you."*
- **Request:** `{ action: "ban", area_id, member_code: "<13 digits>", reason: string }` (reason may be `""`).
- **Response used by UI:** none; on success inputs are cleared, `moderation` refetched, `m()` called.
- **UI error handling:** `pD()` text under the inputs (through `fD` retries).
- **Behaviour (inferred):**
  1. `can_moderate` required **[high]**.
  2. Find target Member by `member_code` → else `404` **[high]**.
  3. **Target's level must be strictly lower than the caller's** → else `403 {"error":"You can only ban someone ranked
     below you."}` **[high]** (rule stated in the UI).
  4. Cannot ban the area owner (Q11) or yourself **[low]**.
  5. Idempotent: if already banned, update the reason and return success **[high]** (retries).
  6. Store ban `{ id, area_id, member_id, member_code, member_name, reason, banned_by, created_date }` (T1). A banned
     member loses read/post immediately; remove them from the guest list? — keep both lists independent (ban wins) **[low]**.
  7. **Notify the CallRoom for this area: `recheck({ userId: <banned member's user_id> })` (§8.1)**, so a banned member
     who is on the call or listening for it is dropped at once (review M2; CallRoom §9.3) **[low]**. Send it also when
     the call only updated the reason of an existing ban: it is cheap and keeps retries simple.
- **Who may call it:** `can_moderate` and higher rank than the target.
- **Side effects:** new (or updated) ban record; CallRoom `recheck` for the banned member.
- **Evidence:**
  ```js
  // @637634 / @638137
  `Act on a member by their 13-digit number. You can only ban someone ranked below you.` … onChange:e=>r(e.target.value.replace(/\D/g,``).slice(0,13)) … maxLength:200,placeholder:`Reason (optional)`
  … disabled:o||n.length!==13,onClick:()=>f({action:`ban`,area_id:e.id,member_code:n,reason:i}) … `Ban`
  ```
- **Open questions:** Q6, Q11.

### `chatAction.unban`
- **Called from:** Moderation → "Banned" list → ✕ button on a row.
- **Request:** `{ action: "unban", area_id, ban_id: <bans[].id> }`.
- **Response used by UI:** none (refetch).
- **UI error handling:** `pD()`.
- **Behaviour (inferred):** `can_moderate`; ban must belong to `area_id`; caller must be the owner or ranked above the
  banned member (*"Only the owner or a higher rank can lift this."*) **[medium]**; delete the ban; idempotent (already
  gone → success) **[high]**.
- **Who may call it:** owner, or a moderator ranked above the banned member (Q12).
- **Side effects:** ban removed.
- **Evidence:**
  ```js
  // @639284
  onClick:()=>f({action:`unban`,area_id:e.id,ban_id:t.id})
  // @654163
  `Only the owner or a higher rank can lift this.`
  ```
- **Open questions:** Q12.

### `chatAction.whitelist`
- **Called from:** Moderation → same number field → *"Allow"* (enabled with 13 digits).
- **Request:** `{ action: "whitelist", area_id, member_code: "<13 digits>" }`.
- **Response used by UI:** none (refetch).
- **UI error handling:** `pD()`.
- **Behaviour (inferred):** `can_moderate`; find member → `404` if none; add to guest list (idempotent) **[high]**;
  guests may enter private areas **[high]** and, by our assumption, areas above their rank (Q9) **[low]**.
- **Who may call it:** `can_moderate`.
- **Side effects:** new guest record `{ id, area_id, member_id, member_code, member_name, added_by }` (T1).
- **Evidence:**
  ```js
  // @638333
  onClick:()=>f({action:`whitelist`,area_id:e.id,member_code:n}),children:[…,`Allow`]
  ```
- **Open questions:** Q9.

### `chatAction.unwhitelist`
- **Called from:** Moderation → "Guest list" → ✕ on a row.
- **Request:** `{ action: "unwhitelist", area_id, guest_id: <guests[].id> }`.
- **Response used by UI:** none (refetch).
- **UI error handling:** `pD()`.
- **Behaviour (inferred):** `can_moderate`; guest must belong to the area; delete; idempotent **[high]**. In a direct
  chat, removing one of the two participants should be refused **[low]** (Q14). After the delete, **notify the CallRoom
  for this area: `recheck({ userId: <removed guest's user_id> })` (§8.1)**, so a former guest who can no longer read
  the area (private area, or a public one above their rank) is dropped from the call (review M2) **[low]**. When the
  guest row was already gone (a retry), skip the recheck or send it anyway; both are safe.
- **Who may call it:** `can_moderate`.
- **Side effects:** guest removed; CallRoom `recheck` for that member.
- **Evidence:**
  ```js
  // @640113
  onClick:()=>f({action:`unwhitelist`,area_id:e.id,guest_id:t.id})
  ```
- **Open questions:** Q14.

### `chatAction.promotions`
- **Called from:** Directory → *"Spotlight / Ask them here"* (*"The most boosted members of the registry, front and
  centre."*), on load; refetched after promote/boost/create.
- **Request:** `{ action: "promotions" }`.
- **Response used by UI:** `data.promotions[]`, **already in display order** — the first item is the big
  *"Top of the spotlight · rank #<priority>"* card, the rest are tiles *"Rank #<priority>"*. Each item: `id`, `title`,
  `blurb`, `image_url`, `kind` (`"chat"` → link `/c/{code}` "Open chat {code}", else link to `url` "Open link"),
  `code`, `url`, `owner_name` (fallback "member"), `priority` (number).
- **UI error handling:** none; with no data the empty text *"Nothing promoted yet — put yours at the top of the
  spotlight."* is shown.
- **Behaviour (inferred):** return all promotions sorted most-boosted first **[medium]** (they never end, Q17); for
  `kind:"chat"` include the area's **current** `code`, joined from `chat_areas.code` on `area_id` at read time, not a
  stored copy (review I23, data-model §3.8) **[high that the link needs it; medium for the join]**; `owner_name` =
  promoter's `full_name` **[medium]**. Meaning of
  `priority` (position vs. boost score) is T3 / Q16. Hide chat promotions whose area is private? (our choice: hide)
  **[low]**.
- **Who may call it:** any member.
- **Side effects:** none.
- **Evidence:**
  ```js
  // @613623
  {data:m}=wo({queryKey:[`promotions`],queryFn:async()=>(await Z.functions.invoke(`chatAction`,{action:`promotions`})).data}),[h,...g]=m?.promotions||[];
  // @615495
  [`Top of the spotlight · rank #`,Number(h.priority)||0] … h.title … h.blurb … [`· `,h.owner_name||`member`]
  function tD({promo:e}){return e.kind===`chat`?(…{href:`/c/${e.code}`,…children:[`Open chat `,e.code]}):(…{href:e.url,target:`_blank`,rel:`noreferrer`,…children:`Open link`})}
  ```
- **Open questions:** Q16, Q17, Q23.

### `chatAction.promote`
- **Called from:** Spotlight → *"Promote something"* → form → *"Promote — 250 CAP"* (*"Charging…"* while pending).
  Text: *"Promote a chat area or a link: 250 CAP, then 300 CAP per boost. Fees go to the Cap Government."*
- **Request:** `{ action: "promote", title, blurb, image_url, kind, url, area_id }`
  - `title` — required, max 80 ("Headline").
  - `blurb` — optional, max 240.
  - `image_url` — `file_url` from `UploadPublicFile` (*"Picture"*), or `""` if none.
  - `kind` — `"chat"` (default) or `"link"` (*"Chat area"* / *"Custom link"* toggle).
  - `area_id` — when `kind:"chat"`: required select of the directory's areas; when `kind:"link"` the field is not in the
    form so `FormData.get` returns **`null`**.
  - `url` — when `kind:"link"`: required, placeholder `https://`; otherwise **`null`**.
- **Response used by UI:** none; then the form closes, picture cleared, `c()` refetches `chatAreas`, `promotions`, `self`.
- **UI error handling:** red text under the form. (Upload errors also land here via `e.message`.)
- **Behaviour (inferred):**
  1. Validate title/blurb lengths **[high]**; `kind` ∈ {chat, link} **[high]**. Malformed input → `400` (I15).
  2. `kind:"chat"`: area must exist (and be public or the caller's own; Q15); store `area_id` only. The `code` is not
     stored: `promotions` joins it from `chat_areas` (review I23, data-model §3.8) **[medium]**.
  3. `kind:"link"`: `url` must be `http://` or `https://` — **reject `javascript:`/`data:`** because it is rendered as
     `<a href={url}>` **[high, security]**.
  4. `image_url` must be one of our own public file URLs (`/media/public/<key>`, §7) or empty **[medium]**.
  5. Charge 250 CAP through `chargeFee` (§1.3) with `ledgerKind:"promotion"` and the Promotion insert as its `extra`
     write: the debit, the "Cap Government" ledger line, the treasury credit, the `InstitutionEntry {kind:'funding'}`
     and the new Promotion are one D1 batch (review M1) **[medium]**. Balance below 250 → `409` (Q19; I15).
  6. The Promotion written in that batch: `{ title, blurb, image_url, kind, url, area_id, owner_member_id, owner_name,
     priority: 0 }` (start value of `priority` is T3) **[low]**.
- **Who may call it:** any member with balance.
- **Side effects:** `Member.balance −250`; `LedgerEntry {kind:"promotion", amount:−250}`; Cap Government
  `Institution.balance +250` (created if missing); `InstitutionEntry {kind:"funding", amount:+250}`; new `Promotion`.
- **Evidence:**
  ```js
  // @614310
  function b(e){e.preventDefault();let t=new FormData(e.currentTarget);return v({action:`promote`,title:t.get(`title`),blurb:t.get(`blurb`),image_url:o,kind:i,url:t.get(`url`),area_id:t.get(`area_id`)}).then(()=>{r(!1),s(``)})}
  async function y(e){let t=e.target.files?.[0];if(t){…let{file_url:e}=await Z.integrations.Core.UploadPublicFile({file:t});s(e)}catch(e){p(e.message)}…}}
  // @617686
  [`Promote a chat area or a link: `,gE.promotion,` CAP, then `,gE.boost,` CAP per boost. Fees go to the Cap Government.`]
  … name:`title`,placeholder:`Headline`,maxLength:80,required:!0 … name:`blurb`,placeholder:`One line about it (optional)`,maxLength:240
  … i===`chat`?(select name:`area_id`,required:!0 … `Choose a chat area…` …):($,{"aria-label":`Link`,name:`url`,placeholder:`https://`,required:!0})
  ```
- **Open questions:** Q15, Q16, Q17, Q19, Q20.

### `chatAction.boost`
- **Called from:** Spotlight → *"Boost 300 CAP"* on the top card, and *"300 CAP"* (ghost button) on every other tile. The
  buttons appear on **every** promotion for every member, not just the owner's **[high]**.
- **Request:** `{ action: "boost", promotion_id }`.
- **Response used by UI:** none; `c()` refetches (order may change).
- **UI error handling:** red text under the promote form area (shared `f` state).
- **Behaviour (inferred):** promotion must exist (`404`); charge 300 CAP through `chargeFee` (§1.3) with
  `ledgerKind:"boost"` and the ranking update (`priority = priority + 1`; amount per boost unknown, Q16) as its `extra`
  write, all in one D1 batch (review M1) **[low for +1, medium for the fee handling]**; balance below 300 → `409` (Q19;
  I15); re-sort.
- **Who may call it:** any member with balance (Q16 — can anyone boost anyone's promotion?).
- **Side effects:** `Member.balance −300`; `LedgerEntry {kind:"boost", amount:−300}`; Cap Government
  `Institution.balance +300` (created if missing); `InstitutionEntry {kind:"funding", amount:+300}`;
  `Promotion.priority` (or boost counter) updated.
- **Evidence:**
  ```js
  // @616016 / @617138
  onClick:()=>v({action:`boost`,promotion_id:h.id}),children:[…,`Boost `,gE.boost,` CAP`]
  onClick:()=>v({action:`boost`,promotion_id:e.id}),children:[…,gE.boost,` CAP`]
  ```
- **Open questions:** Q16, Q19.

---

## 6. Direct entity calls made by the chat screens (not `chatAction`)

### 6.1 `ChatMessage` list (every 2 s)
- **Request:** `GET /api/apps/{appId}/entities/ChatMessage/v2/list?q={"area_id":"<id>"}&sort=-created_date&limit=60`
  (SDK `filter(query, options)` with an options object goes to `/v2/list`: `modules/entities.js:77-105`).
- **Response:** an `EntityPage`: `{ "items": [ChatMessage…], "next_cursor": string|null, "has_more": boolean }`
  (`modules/entities.types.d.ts:96-103`). The UI reads only `items` (`d?.items||[]`) **[high]**.
- **Polling:** `refetchInterval: 2000`, `refetchOnWindowFocus: false`. React Query by default pauses interval refetching
  in a hidden tab **[medium]**. Load estimate: ~30 requests/minute per open area page.
- **Must enforce access [high, security]:** return messages only if the caller `can_read` the area (§3); otherwise
  `403` or empty page. The UI never shows messages for locked/banned users, but the endpoint is public API.
- **Reference gap:** Base44 CLI 0.3.13's local server has no `/v2/list` route (only `GET /:entityName` and
  `GET /:entityName/:id`, `routes/entities/entities-router.ts:135-200`), so the shape above comes from the SDK types.
  The current Worker stub returns an empty page (`src/compat/entities.ts:11`).

### 6.2 `ChatMessage.subscribe` (realtime)
- SDK joins socket.io room `entities:{appId}:ChatMessage` and listens for `update_model` whose `data` is a JSON string
  `{type, data, id, timestamp}` (`modules/entities.js:164-197`; CLI `realtime.ts:42-53` emits to every member of the
  room; entity creates are emitted from `entities-router.ts:227`).
- The UI keeps only `type==="create"` events for the open area and de-duplicates by `id` **[high]**.
- **Launch behaviour: decline the socket the way socket.io understands, as `docs/contract.md` §4.3 (a) specifies**
  (review M5, I11, W5). Accept the WebSocket upgrade on `GET /ws-user-apps/socket.io/` in the Worker, send the
  Engine.IO open frame `0{"sid":…,"upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}`, answer
  the client's namespace CONNECT `40` with CONNECT_ERROR `44{"message":"Live updates are off; messages refresh every few
  seconds."}` and close. The client then destroys the socket and never reconnects, and the chat works through the
  2-second poll (≤ 2 s delay, consolidated Q66) **[high]**:

  ```js
  // @385753 (socket.io-client in the bundle): CONNECT_ERROR ends the socket for good
  case X.CONNECT_ERROR:this.destroy();let t=Error(e.data.message);t.data=e.data.data,this.emitReserved(`connect_error`,t)
  // @389136 (manager defaults): any other failure is retried without limit, every 1–5 s
  reconnectionAttempts(t.reconnectionAttempts||1/0),this.reconnectionDelay(t.reconnectionDelay||1e3),this.reconnectionDelayMax(t.reconnectionDelayMax||5e3)
  ```

  **A 404 (or 426, or letting the path fall through to the SPA) is not acceptable**, although the chat would still work:
  the manager would retry forever every 1–5 s with a console error each time, on every open chat page **[high]**. This
  corrects the earlier note here that a 404 was fine (review W5). The scaffold now does the decline in
  `src/compat/realtime.ts` (`declineRealtime`, routed at `src/index.ts:29`); `/ws-user-apps/*` is in the Worker's
  `run_worker_first` list, together with `/api/*`, `/functions/*`, `/media/*` and `/parties/*`.
- If realtime is added later (contract §4.3 (b)), events **must be filtered per subscriber's read access** —
  Base44's room is app-wide, so a naive broadcast would leak private/DM messages to anyone subscribed **[high]**.

### 6.3 Counts on the admin dashboard
- `Z.entities.ChatArea.count({})` → "Chat areas"; `Z.entities.Promotion.count({})` → "Promotions running" (`@568589`).
  SDK: `GET /entities/{Entity}/count?q={}` → `{ "count": n }` (`modules/entities.js:135-141`). Admin only **[medium]**.

### 6.4 No other direct access
The UI never reads `ChatArea`/`Promotion` lists, and never creates/updates/deletes `ChatArea`, `ChatMessage` or
`Promotion` directly — all writes go through `chatAction` **[high]**. Our entity API should therefore **refuse
browser writes to these three entities** so nobody can bypass fees, rank gates or bans.

---

## 7. Image uploads (chat logo, chat background, promotion picture)

| Where | Field filled | Then sent with |
|---|---|---|
| Studio → Logo → Upload | `logo_url` | `customize {logo_url}` (immediately) |
| Studio → Background → Upload | `background_url` | `customize {background_url}` (immediately) |
| Spotlight → Picture | `image_url` | `promote {image_url}` (on submit) |

- **Request:** `POST /api/apps/{appId}/integration-endpoints/Core/UploadPublicFile`, `multipart/form-data` with field
  `file` (SDK `modules/integrations.js:43-68`). `UploadPublicFile` is not named in the SDK or CLI — the SDK builds the
  path from the property name.
- **Response:** `{ "file_url": "<absolute public URL>" }` — same shape as the CLI's `Core/UploadFile`
  (`routes/integrations.ts:56-66`; CLI limit 50 MB, line 31) **[high]**.
- **Client checks:** only `accept="image/*"`; **no size check** for chat images (the profile photo uses
  `ey=5242880` / "Keep the photo under 5 MB." — not applied here) **[high]**. Server must enforce type and size (Q20).
- **Storage and URL layout (one layout for the whole app, `docs/contract.md` §5, review M6 / I12):** the file goes to
  R2 under a random key that keeps the extension (`<uuid>.<ext>`), and the upload answers
  `{ "file_url": "https://<host>/media/public/<key>" }`. The Worker serves it at **`GET /media/public/<key>`** (and
  `HEAD`), public and long-cached, same-origin with the page. The URL is stored as-is in
  `ChatArea.logo_url`/`background_url` or `Promotion.image_url` **[medium: our design, shared with the member photo]**.
  `/media/*` is in the Worker's `run_worker_first` list (with `/api/*`, `/functions/*`, `/ws-user-apps/*`,
  `/parties/*`), so the SPA fallback never answers these paths with `index.html` (contract A6) **[high]**. Chat never
  uses private files; the signed form `/media/private/<key>?exp=<unix>&sig=<hmac>` is only for documents
  (contract I3). Existing images in the Base44 export point at Base44 storage and must be copied to R2 and rewritten
  to `/media/public/<key>` during migration (T8).
- **Rendering risks:** `background_url` is injected into CSS `backgroundImage: url(${b.background_url})`
  (`@654951` `` backgroundImage:b.background_url?`url(${b.background_url})`:`none` ``) and all three are `<img src>`.
  `customize` and `promote` therefore accept only URLs of the form `https://<our host>/media/public/<key>` (or the
  root-relative `/media/public/<key>`) whose object exists in our R2 bucket, plus `""` for "no picture" **[high, security]**.
- **Upload error text:** upload errors are `Base44Error`s whose message is taken from `data.error.message ||
  data.message || data.detail` (`utils/axios-client.js:238`), so the upload endpoint should answer errors as
  `{ "message": "…" }` to get readable text in the UI **[high]**.

---

## 8. CallRoom tie-in (detail in the CallRoom spec)

- `Z.actors.CallRoom(area.id).connect({id})` is opened by the area page for presence (`id: "listen-<uuid>"`) as soon
  as `get` returns an area id, and again when the user starts a call (`@643902`, `@648135`).
- The client sends `{type:"join", area_id}` and expects `{type:"you",seat}`, `{type:"callers",callers:[{seat,name,…}]}`,
  `{type:"signal",from,kind,data}` or `{type:"denied",reason}` (default text *"This call is not open to you."*,
  `@644494`).
- **Access rule [medium]:** the actor must apply the same `can_read && !is_banned` check as `get` (the call bar is only
  shown inside the readable chat view), computed by the **same helper** as §3, so the administrator rule of review I4
  (no private areas or direct chats unless owner or guest) applies to calls without extra code. Whether stage-pass
  (read-only) holders may join calls is Q24.

### 8.1 Access changes pushed to the CallRoom (`recheck`)

The CallRoom Durable Object checks access when a connection is minted and on `join`. When an action takes access
**away**, the Worker must tell the DO for that area, so that people already on the call (or listening for it) are
dropped with a `denied` message (CallRoom §9.3 and §13; review M2) **[low: not visible in the bundle; the default
answer to CallRoom open question 4 = consolidated Q91 is "drop them at once"]**.

| Trigger | When | Call |
|---|---|---|
| `chatAction.ban` | always (new ban or reason update) | `recheck({ userId })` for the banned member's user |
| `chatAction.unwhitelist` | a guest row was removed | `recheck({ userId })` for the removed guest's user |
| `chatAction.customize` | `visibility` changed from public to private | `recheck({})` for everyone in the room |
| `chatAction.setStagePass` | stage passes switched off | `recheck({})`; changes nothing while passes stay valid (Q2), needed if closing them revokes them |
| `portalAction.rank` (membership §12.5) | a member's rank was lowered | `recheck({ userId })` in every room where that user is connected (membership spec) |

Rules for all triggers **[our design]**:
- Call the DO **after** the D1 write has committed: `env.CALL_ROOM.get(env.CALL_ROOM.idFromName(area.id)).recheck(…)`
  (binding and naming as in CallRoom §13). The DO re-evaluates each affected socket with the shared §3 helper and sends
  `denied {reason}` with the matching text of CallRoom §10.1 to those who lost access.
- Run it in `ctx.waitUntil(…)` and **never let it fail the action**: the change is already stored, and `ban`,
  `unwhitelist` and `customize` are retried by `fD` on 429/502/503/504 (§2.4), so a DO error surfacing as a 5xx would
  make the UI repeat the call and finally show "The registry is busy right now." Log the error instead.
- Actions that only **grant** access (`unban`, `whitelist`, `view`, `customize` private → public, `setStagePass` on) send
  nothing. A listener refused earlier does not come back by itself until the page is reloaded (review M7, CallRoom
  spec).

---

## 9. Field tables

### 9.1 `ChatArea`

| Field | Type | Read by UI | Sent by UI | Notes / conf. |
|---|---|---|---|---|
| `id` | string (built-in) | cards key; `area.id` for every area action and CallRoom | as `area_id` | high |
| `code` | string | URL `/c/{code}`, cards, header, promotion links | `get {code}` | format unknown (T2) |
| `name` | string ≤ 80 | cards, header, promote select | `create` | high |
| `purpose` | string ≤ 200, optional | cards (2 lines), header | `create`, `customize` | high |
| `rank_min` | rank key | `ry(rank_min)` title + colour dot; lock text | `create` | high |
| `visibility` | `"public"` \| `"private"` (missing = public) | "Private" badge; studio | `customize` | high |
| `theme_color` | `#RRGGBB` (missing = `#2F6D5B`) | accent colour | `customize` | high |
| `logo_url` | URL | card + header image | `customize` | high |
| `background_url` | URL | card banner, chat backdrop | `customize` | high |
| `allow_stage_pass` | boolean | settings toggle label | `setStagePass {allow}` | default Q8 |
| `member_count` | number | cards + header | — | meaning Q18 |
| `created_date`, `updated_date`, `created_by`, `created_by_id` | built-in | not read by chat UI | — | CLI `entities-router.ts:99-128` |
| owner reference | member/user id | via computed `is_owner` | — | field name T4 |
| direct-chat marker + participants | — | not read | — | T5 |
| bans / guests / stage passes | — | via `moderation` and flags | — | storage T1 |

Computed per caller (not stored): `can_enter`, `is_owner` (in `list`); `can_read`, `can_post`, `can_moderate`,
`can_waive`, `is_owner`, `is_banned`, `ban_reason`, `stage_gap`, `can_pass` (in `get`, top level next to `area`).

### 9.2 `ChatMessage`

| Field | Type | Read by UI | Sent by UI | Notes / conf. |
|---|---|---|---|---|
| `id` | string | de-dup key | — | high |
| `area_id` | string | realtime filter | `post`, list query `q` | high |
| `body` | string ≤ 1000 | message text (pre-wrap) | `post` | high |
| `member_name` | string | name + initials | — | set by server from `Member.full_name` [medium] |
| `created_date` | ISO datetime | sort + time `h:mm AM` | list `sort=-created_date` | high |
| `member_id` | string | — | — | ours, for audit/moderation [low] |

### 9.3 `Promotion`

| Field | Type | Read by UI | Sent by UI | Notes / conf. |
|---|---|---|---|---|
| `id` | string | key; `boost {promotion_id}` | — | high |
| `title` | string ≤ 80 | headline | `promote` | high |
| `blurb` | string ≤ 240, optional | sub-line | `promote` | high |
| `image_url` | URL or `""` | picture | `promote` | high |
| `kind` | `"chat"` \| `"link"` | link type | `promote` | high |
| `area_id` | string \| null | — | `promote` (chat) | high |
| `code` | string | `/c/{code}` link | — | **not stored**: joined from `chat_areas.code` on `area_id` when `promotions` answers (data-model §3.8, review I23) [medium]; an imported stored copy goes to `extra` only (data-model T11) |
| `url` | http(s) URL \| null | external link | `promote` (link) | validate scheme [high] |
| `owner_name` | string | "· name" (fallback "member") | — | server-set [medium] |
| `priority` | number | "rank #N", order | — | meaning T3 |
| owner reference, `created_date` | — | — | — | T4 |

### 9.4 Moderation rows (response of `moderation`)

| List | Fields read | Id sent back as |
|---|---|---|
| `bans[]` | `id`, `member_name`, `member_code`, `reason` | `unban {ban_id}` |
| `guests[]` | `id`, `member_name`, `member_code` | `unwhitelist {guest_id}` |

### 9.5 Other entities touched

- `Member` (read): `id`, `user_id`, `rank`, `balance`, `member_code`, `full_name`; (write) `balance`.
- `LedgerEntry` (write, one per fee): `member_id`, `kind` (`chat_area`, `stage_pass`, `promotion` or `boost`, all shown
  as "Charge"), `amount` (negative), `balance_after`, `note` containing "Cap Government" (`@565991`, `@566158`; §1.3).
- `Institution` (write, one per fee): the `kind:'government'` record's `balance` `+fee`; created as "Cap Government"
  if none exists (§1.3, review M1).
- `InstitutionEntry` (write, one per fee): `institution_id`, `institution_name`, `member_id`, `kind:'funding'`,
  `amount` (positive), `balance_after` (treasury), `note` (§1.3).
- CallRoom Durable Object (internal call, no entity): `recheck` after `ban`, `unwhitelist`, `customize` (to private)
  and `setStagePass` (off) (§8.1).

---

## 10. Open questions for the app owner

Plain-language questions; if there is no answer we go with the stated assumption.

1. **Q1.** The app shows a stage pass as **30,000 CAP** (opening a new area is only 20 CAP). Is 30,000 correct?
   *If no answer:* we charge exactly 30,000 CAP, as the screen says. (= consolidated Q77)
2. **Q2.** Once someone buys a stage pass for an area, how long does it last — forever, or for a period? And does it stay
   valid if a Treasurer later closes stage passes? *If no answer:* it lasts forever and stays valid. (= consolidated Q78)
3. **Q3.** One screen says a stage pass lets you "read and write for free", but the chat box says "You hold a stage pass
   — reading only". Can stage-pass holders write messages? *If no answer:* reading only. (= consolidated Q79)
4. **Q4.** The app's price list contains a "join: 1 CAP" price that no screen ever shows. Was there ever a 1 CAP charge
   (for joining an area, or per message)? *If no answer:* nothing costs 1 CAP; joining and messaging are free. (= consolidated Q76)
5. **Q5.** When opening a new area, may a member pick a minimum rank higher than their own rank? *If no answer:* no —
   they can only choose their own rank or lower. (= consolidated Q67)
6. **Q6.** Besides the area's owner, who can ban and add guests in an area? *If no answer:* Treasurers and every rank
   above, plus registry administrators. (= consolidated Q82)
7. **Q7.** Who can switch stage passes on or off for an area? Can the owner do it if they rank below Treasurer?
   *If no answer:* only Treasurers and above (and administrators). (= consolidated Q80)
8. **Q8.** Are stage passes switched on or off when a new area is opened? *If no answer:* on. (= consolidated Q81)
9. **Q9.** If an owner adds someone to the guest list ("Allow"), can that person enter even when their rank is below the
   area's minimum? *If no answer:* yes, the guest list lets them in; a ban still keeps them out. (= consolidated Q83)
10. **Q10.** What should someone see if they open a link to a private area they were not invited to? *If no answer:* a
    short message: "This area is private. Ask its owner to add you to the guest list." (= consolidated Q72)
11. **Q11.** Can a moderator ban the area's owner (for example a Governor banning a Citizen who owns the area)?
    *If no answer:* no, the owner can never be banned from their own area. (= consolidated Q84)
12. **Q12.** Who can lift a ban? *If no answer:* the area's owner, or a moderator ranked above the banned member. (= consolidated Q85)
13. **Q13.** Do direct (one-to-one) chats cost anything, and can any member message any other member regardless of rank?
    *If no answer:* free, and anyone can message anyone. (= consolidated Q73)
14. **Q14.** In a direct chat, who controls its look and guest list — the person who started it, or both? *If no
    answer:* the person who started it is the owner; neither participant can be removed. (= consolidated Q74)
15. **Q15.** When promoting a chat area, can a member promote any area, or only one they own? *If no answer:* any area
    that is public (or their own private one). (= consolidated Q86)
16. **Q16.** How does boosting work: does each boost move a promotion up by one step, and can anyone boost someone else's
    promotion? *If no answer:* each 300 CAP boost adds one point, the most-boosted promotion is shown first, and anyone
    can boost any promotion. (= consolidated Q87)
17. **Q17.** Do promotions ever end on their own, and can the owner remove one? *If no answer:* they never end and
    there is no remove button; if you ask us, we remove one directly in the database (review I5). (= consolidated Q88)
18. **Q18.** What does the "members" number on an area count? *If no answer:* the number of different members who have
    opened the area at least once (we will keep the numbers from the old app for existing areas). (= consolidated Q69)
19. **Q19.** If a member does not have enough CAP for a fee, should the app refuse, or let the balance go below zero?
    *If no answer:* refuse with a clear message. (= consolidated Q35)
20. **Q20.** Is there a size limit for chat logos, backgrounds and promotion pictures? (Profile photos are limited to
    5 MB.) *If no answer:* images only, up to 5 MB. (= consolidated Q64)
21. **Q21.** Should registry administrators be able to enter, moderate and change every chat area, including private
    areas and one-to-one direct chats? *If no answer:* every public area, yes; private areas and direct chats only if
    they own them or are on the guest list (review I4). (= consolidated Q71)
22. **Q22.** Can someone who is signed in but has not enrolled as a member use the chat areas? *If no answer:* no — they
    see a message asking them to enroll first. (= consolidated Q70)
23. **Q23.** In what order should areas appear in the directory? *If no answer:* newest first. (= consolidated Q68)
24. **Q24.** Can stage-pass holders join voice/video calls in that area? *If no answer:* yes, anyone who can read the
    area can join its calls. (= consolidated Q89)
25. **Q25.** The app has no button to delete or edit a message. Should moderators be able to delete messages?
    *If no answer:* no; we keep the app as it is. (= consolidated Q75)

## 11. Technical unknowns (to resolve from the Base44 data export, not owner questions)

- **T1.** Where bans, guests and stage passes were stored (no separate entity is listed; possibly arrays on
  `ChatArea`). We will use D1 tables `chat_area_bans`, `chat_area_guests`, `chat_area_passes` (data-model 3.9.1) either way and import whatever the export
  contains.
- **T2.** Format/length/case of `ChatArea.code` (only ever displayed and used in URLs). New codes must match the old
  format so links keep working; existing codes are kept unchanged.
- **T3.** Meaning and starting value of `Promotion.priority` (position number vs. boost score) and the sort order.
- **T4.** Which field holds the owner of a `ChatArea`/`Promotion` (`owner_id`, `member_id`, or Base44's
  `created_by_id`). Note: if records were created by the backend function with a service role, `created_by_id` may not
  be the member's user.
- **T5.** How direct chats were marked (e.g. `kind:"direct"`, participant ids) and how they were named.
- **T6.** The exact error texts the original server returned (unknown; we write our own, keeping the two texts the UI
  itself states: "Chat area not found." and "You can only ban someone ranked below you.").
- **T7.** Whether Base44 filtered realtime `ChatMessage` events by read access (the CLI emulator does not).
- **T8.** Image URLs in existing `logo_url`, `background_url`, `image_url` point at Base44 storage — copy to R2 and
  rewrite to `/media/public/<key>` (§7) during migration (without contacting the live app beyond the sanctioned export).
