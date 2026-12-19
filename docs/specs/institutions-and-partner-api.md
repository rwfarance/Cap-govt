# Institutions, bank accounts and the partner balance API

Backend spec for the Cloudflare rewrite of **Citizen Vault (Copy)**. It covers:

- the `institutionAction` backend function (actions `list`, `create`, `balance`, `deposit`, `withdraw`)
- the **Institutions** (Charters) admin screen, the member **Bank** screen, and the `Institution` / `InstitutionEntry` entities
- the **Linked sites** admin screen (`TrustedSite` entity: list, create, pause/resume, revoke)
- the external partner endpoint **`siteBalanceApi`**, whose server code we do not have

We keep the compiled frontend as it is. The new Worker has to answer the same HTTP paths in a way the UI accepts.

## 0. Conventions and sources

| Tag | Meaning |
|---|---|
| `bundle @N` | Character offset N in `public/assets/index-DzLh3DQ7.js` (the file is one line). Snippets are verbatim. |
| `SDK file:line` | `@base44/sdk` 0.8.67, under `…/scratchpad/ref/sdk/package/dist/` |
| `CLI file:line` | Base44 CLI 0.3.13 local backend, under `…/scratchpad/ref/cli/src/cli/dev/dev-server/` |
| **(high)** | The bundle or SDK shows it directly. |
| **(medium)** | Strongly implied by the UI (copy text, which queries get invalidated, field names). |
| **(low)** | A design choice we make because the UI gives no answer. It needs the owner's confirmation (see Open questions). |

Open questions are numbered **Q1…Q27** across the whole document. Each one appears where it comes up and again in the list at the end (§8), together with what we will assume if there is no answer.

Nothing in this document came from the live Base44 app. No network requests were made.

---

## 1. Transport rules the Worker must follow (applies to every section)

### 1.1 Backend functions (`Z.functions.invoke`)

- **Path:** `POST /api/apps/6ac421a97b16077abb520671/functions/<name>`. The client is built with ``` serverUrl:`` ``` (same origin) and `appId` `6ac421a97b16077abb520671` (bundle @415208). The path itself comes from SDK `modules/functions.js:64`: `` axios.post(`/apps/${appId}/functions/${functionName}`, …) ``.
- **Headers the Worker receives:** `Authorization: Bearer <user token>`, `X-App-Id`, `Base44-Functions-Version: prod`, `Content-Type: application/json`, `X-Origin-URL` (SDK `client.js:94-123`, `utils/axios-client.js:173-178`).
- **The response is NOT unwrapped.** The functions axios client is created with `interceptResponses: false` (SDK `client.js:117-123`). The UI therefore destructures the HTTP body as `data`, for example `let{data:n}=await Z.functions.invoke(...)`. **(high)**
- **Errors:** every institution screen does `e.response?.data?.error||e.message`. So a failure **must use a non-2xx status** with the JSON body `{ "error": "Human readable text" }`. A 200 response that carries an `error` field would be treated as success. **(high)** The existing helper `src/compat/errors.ts` already sends `{message, detail, error}`, which works.

### 1.2 Entity calls (`Z.entities.X.*`)

- `X.list({sort,limit})` sends `GET /api/apps/{appId}/entities/X/v2/list?limit=…&sort=…` and expects `{ items: [...], next_cursor: string|null }`. Evidence: bundle @336089 `` e.get(`${i}/v2/list`,{params:r}) ``, and SDK `modules/entities.types.d.ts:96-100` (`items: T[]`, `next_cursor`). **(high)**
- `X.count(q)` sends `GET …/X/count?q=<json>` and reads `.count` (SDK `modules/entities.js:135-141`). **(high)**
- `X.create(body)` → `POST …/X`. `X.update(id, body)` → `PUT …/X/{id}`. `X.delete(id)` → `DELETE …/X/{id}` (SDK `modules/entities.js:111-121`). For reference, the CLI emulator answers create with `201` + the record (CLI `routes/entities/entities-router.ts:228`) and delete with `{success:true}` (`:382`).
- **Entity responses ARE unwrapped**, and errors become a `Base44Error` that has **no `.response` property**. Its `.message` is taken from `data.error.message || data.message || data.detail` (bundle @335086; SDK `utils/axios-client.js:234-239`). So when the Linked sites screen shows `e.response?.data?.error||e.message`, it is really showing `message`. **Entity error bodies must contain `message`.** If they don't, the user sees axios's generic "Request failed with status code 403". **(high)**
- **Base44 read rules hide records; they do not refuse the request.** When a user may not read some records, the list call still returns 200 with those records left out (CLI `entities-router.ts:179-183`). Create denied → `403 {"error":"Permission denied"}` (`:216-218`). Update/delete denied → `404 {"message":"Entity X with ID … not found"}` (`:311-316`, `:373-378`). This matters for the Bank tab (see §3.1).

### 1.3 Who sees which screen

~~~js
// bundle @422611 (sidebar)
[[`overview`,`Overview`,Mn],[`documents`,`Documents`,En],[`ranks`,`Ranks`,rn],[`bank`,`Bank`,on],...e.role===`admin`?[[`institutions`,`Institutions`,jn],[`sites`,`Linked sites`,Nn]]:[]]
// bundle @572676 (page body)
let d=s.role===`admin`, ...
e===`bank`?(0,L.jsx)(sE,{member:c,onChange:h}):e===`institutions`&&d?(0,L.jsx)(aE,{}):e===`sites`&&d?(0,L.jsx)($T,{})
~~~

| Screen | Visible to | Gate |
|---|---|---|
| **Bank** (`?tab=bank`) | every signed-in user | none. Without a member card it shows "Open your member card to hold an account." |
| **Institutions** (`?tab=institutions`) | administrators only | `User.role === 'admin'`, from `Z.auth.me()`. Member **rank plays no part**. |
| **Linked sites** (`?tab=sites`) | administrators only | `User.role === 'admin'`. Rank plays no part. |

These gates only hide parts of the screen. The server must apply the same rules itself (see each action). **(high)**

---

## 2. Data model

### 2.1 `Institution`

| Field | Type | Who writes it | Evidence / rule |
|---|---|---|---|
| `id` | string | server | `institution_id:e.id` (bundle @543838) |
| `name` | string, required, ≤ 120 chars | `create` | `` name:`name`,placeholder:`e.g. Capitol School of Letters`,maxLength:120,required:!0 `` (bundle @546356+) **(high)** |
| `kind` | enum `government` \| `school` \| `agency` \| `bank` \| `other` | `create` | `<select>` options and `` eE={government:{label:`Cap Government`…},school…,agency…,bank…,other:{label:`Institution`…}} `` (bundle @543312). Default in the form is `school`. **(high)** |
| `note` | string, optional, ≤ 300 chars | `create` | `` placeholder:`Purpose or charter note (optional)`,maxLength:300 ``. Shown under the name. **(high)** |
| `institution_code` | string of 13 digits, unique | server, on create | "A 13-digit code is issued on approval." (bundle @547164); shown in mono font (`e.institution_code`). Store it as a string so leading zeros survive. **(high)** for 13 digits, **(medium)** for unique. |
| `balance` | number, 2 decimals | `balance`, `deposit`, `withdraw`, government fee credits | `fy(e.balance)`; the edit input is `` type:`number`,step:`0.01` ``. **(high)** |
| `chartered_on` | date or ISO date-time | server, on create | `` `Chartered `,e.chartered_on?py(new Date(e.chartered_on)):`—` `` (bundle @546143). **(medium)** |
| `created_date`, `updated_date`, `created_by`, `created_by_id` | built-in | server | sorted by `-created_date`; built-ins per CLI `entities-router.ts:100-129` |

Notes:
- Only the **first** `kind:'government'` record (the newest, because the list is sorted `-created_date`) is drawn as the big "Government treasury" card. Any other government record would appear in the normal grid (`` s=r.find(e=>e.kind===`government`),c=r.filter(e=>e.id!==s?.id) ``, bundle @549712+). This is the reason for Q8.
- `chartered_on`: the UI calls `new Date(value)`. A bare `YYYY-MM-DD` is read as UTC midnight, so users west of UTC would see the previous day. Compare `card_ordered_on`, where the UI adds `` +`T00:00:00` ``. **We will write a full ISO timestamp** (the creation time), and keep imported values unchanged. **(medium)**

### 2.2 `InstitutionEntry` (the institution ledger, query key `institutionLedger`)

| Field | Type | Evidence / rule |
|---|---|---|
| `id` | string | React key `e.id` |
| `institution_id` | string | Not read by the UI. Needed to tie a line to its institution. **(medium)** |
| `institution_name` | string (copy of the name when the line was written) | `e.institution_name||rE[e.kind]` (bundle @548389+) **(high)** |
| `kind` | `funding` \| `spending` \| `adjustment` | `` var rE={funding:`Funding`,spending:`Spending`,adjustment:`Adjustment`} `` (bundle @548318) **(high)**. Shown only when `institution_name` is empty. |
| `amount` | signed number. Positive = money in, negative = money out | `` Number(e.amount)<0?`−`:`+` `` **(high)** |
| `balance_after` | number | `` `bal `,fy(e.balance_after) `` **(high)** |
| `note` | string, optional | `e.note||py(new Date(e.created_date))` (the date is shown when there is no note) **(high)** |
| `member_id` | string, optional | Not read by the UI. We add it for deposit/withdraw lines so holdings can be audited. **(low)** |
| `created_date` + built-ins | | sorted `-created_date`, `limit:8` |

How each kind is used **(medium)**:

| Event | `kind` | `amount` |
|---|---|---|
| Member deposit, government fee received | `funding` | +X |
| Member withdrawal | `spending` | −X |
| Admin "Set balance" | `adjustment` | new − old |

Clients never write `InstitutionEntry` directly. Only the server does.

### 2.3 `TrustedSite` (a linked website)

| Field | Type | Who writes it | Evidence / rule |
|---|---|---|---|
| `id` | string | server | |
| `name` | string, required, ≤ 80 chars | admin (create) | `` id:`site-name`,…maxLength:80,…placeholder:`Partner shop` ``; empty → "Give the website a name you will recognise." (bundle @539996) **(high)** |
| `website_url` | **origin only** (`scheme://host[:port]`, no path, no trailing slash), http or https, ≤ 300 chars | admin (create) | `` let e=new URL(a);if(!/^https?:$/.test(e.protocol))throw Error(`bad protocol`);a=e.origin `` (bundle @539416+); input `maxLength:300` **(high)** |
| `api_key` | `cap_` + 48 lowercase hex characters (24 random bytes, 52 chars in total) | admin browser (create) | ``` function QT(){let e=crypto.getRandomValues(new Uint8Array(24));return`cap_`+Array.from(e,e=>e.toString(16).padStart(2,`0`)).join(``)} ``` (bundle @539283) **(high)** |
| `status` | `active` \| `paused` | admin (create, update) | `` c=e.status===`active` ``; toggle `` {status:e.status===`active`?`paused`:`active`} `` **(high)** |
| `request_count` | integer ≥ 0 | create sends `0`; then **server only** | `` Number(e.request_count)\|\|0,` call`… `` **(high)** |
| `last_used` | ISO date-time or empty | **server only** (siteBalanceApi) | `` e.last_used?`last used `+py(new Date(e.last_used)):`never used` `` **(high)** |
| `created_date` + built-ins | | server | sorted `-created_date`, `limit:100` |

### 2.4 Server-only table (not an entity): member holdings — proposed

`institution_holdings(member_id, institution_id, amount_cents, updated_at)` with primary key `(member_id, institution_id)`. It records how much each member has put into each institution, so withdrawals can be limited to that amount (see Q1–Q3). **(low)**

**Money:** store all amounts as integer cents in D1 and return them as numbers with 2 decimals. The UI always formats with 2 decimals (`fy` = `toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})`, `function fy(` at bundle @460516), and every amount input uses `step:"0.01"`.

---

## 3. Institutions UI walkthrough

### 3.1 Bank tab (all members), component `sE` (bundle @553183)

Header: "Your accounts, in one place." / "Deposit your capital into a chartered institution and withdraw it whenever you like." (bundle @571555+).

1. **On load** it runs `Z.entities.Institution.list({sort:'-created_date',limit:100})`. **If that comes back empty**, it falls back to `institutionAction {action:'list'}`:
   ~~~js
   // bundle @553183+
   queryKey:[`bankInstitutions`],queryFn:async()=>{let{items:e}=await Z.entities.Institution.list({sort:`-created_date`,limit:100});return e.length?e:(await Z.functions.invoke(`institutionAction`,{action:`list`})).data.institutions||[]}
   ~~~
   **Consequence (high):** if a non-admin may not read `Institution`, the entity list must still answer **200 `{items:[],next_cursor:null}`** (Base44's filtering behaviour). An error status would stop the fallback from running, and the user would see the error text: `a?.response?.data?.error||a?.response?.data?.message||a.message`.
2. A top card shows "Your Cap balance" `fy(e?.balance||0)`, the caller's own `Member.balance`, and the line "Move capital into any charter and withdraw it whenever you like."
3. Each institution is drawn as a card (`oE`) with `name`, `institution_code`, **"Held"** `fy(e.balance)`, an amount input ("Amount in CAP", `type=number min=0 step=0.01`), and **Deposit** / **Withdraw** buttons. Both buttons are disabled while the amount is empty or a request is running (`disabled:!!i||!n`).
4. Empty states: "No institutions are chartered yet." and, when the user has no Member record, "Open your member card to hold an account." Loading text: "Opening your accounts…".
5. **"Held" is ambiguous (Q1).** The number is whatever `balance` the list returns. Admins can read the entity directly, so for them it is the institution's total. For members it depends on whether the `Institution` entity is readable to them:
   - **Option A (our default, low):** `Institution` is admin-only to read. Members therefore always get the `list` action, which returns **the member's own holding** in `balance`. That makes "Held" mean "your money in this account", and institution totals stay private.
   - **Option B:** everyone can read `Institution`, so "Held" shows the institution's total. The UI then never calls the `list` action.

### 3.2 Institutions (Charters) tab (admins only), component `aE` (bundle @549712)

Header: "Charters of the Cap." / "Schools, agencies, banks, and the Cap Government — each with its own code and balance." Breadcrumb "CAP Registry / Charters".

- **On load:** `Institution.list({sort:'-created_date',limit:100})` (query key `institutions`) and `InstitutionEntry.list({sort:'-created_date',limit:8})` (query key `institutionLedger`).
- **Government card:** if an institution with `kind==='government'` exists, it is drawn first in the primary colour, labelled "Government treasury" (bundle @544910). Other institutions are labelled "Institutional balance".
- **Count:** "N chartered institution(s)". The government record is not counted.
- **"Charter institution"** opens the create form (`nE`): "Charter an institution" / "A 13-digit code is issued on approval." / name, type, note / button "Issue charter" (shows "Issuing charter…" while busy).
- **"Set balance"** on each card opens an inline form with "New balance" (required number, step 0.01, prefilled with the current balance), "Reason (optional)" (≤ 300 chars) and **Save balance** / **Cancel**.
- **"Charter balance history"** (`iE`) lists the last 8 `InstitutionEntry` lines. Empty state: "No institutional movements recorded yet."
- After any save, the UI invalidates `institutions` and `institutionLedger` and closes the form. **It never reads the function's response.**

### 3.3 Admin overview tile

`Z.entities.Institution.count({})` feeds "Chartered institutions" (bundle @568488). This count includes the government record. The Worker must answer `GET …/entities/Institution/count?q={}` with `{ "count": N }`. **(high)**

### 3.4 Entity access rules the Worker must apply

| Entity | Read | Create / Update / Delete from the client |
|---|---|---|
| `Institution` | admins: all records. Other signed-in users: Option A → empty page (200); Option B → all records | **refused for everyone**. All changes go through `institutionAction`, so a ledger line is always written. `403 {message}` |
| `InstitutionEntry` | admins only; others get an empty page (200) | refused for everyone (server-only) |
| `TrustedSite` | admins only; others get an empty page (200). **The key is readable**, see §6 | admins only. Field rules in §5 |

---

## 4. `institutionAction` actions

There are exactly four call sites (bundle @543801, @546565, @551399, @553439). The action passed as a variable (`action:i`) can only be `deposit` or `withdraw`. These are the only two calls to `c(...)` in `oE`:

~~~js
// bundle @551222+ / @552560+
async function c(i){a(i),s(``);try{await Z.functions.invoke(`institutionAction`,{action:i,institution_id:e.id,amount:n}),r(``),t?.()}catch(e){s(e?.response?.data?.error||e.message||`That transfer did not go through.`)}finally{a(``)}}
… onClick:()=>c(`deposit`) … onClick:()=>c(`withdraw`)
~~~

An unknown `action` → `400 {"error":"Unknown action."}`. **(low; our wording)**

### `institutionAction.list`

- **Called from:** Bank tab, on load, **only when** `Institution.list` came back with no items (§3.1). It is refetched after every deposit or withdrawal (`bankInstitutions` is invalidated).
- **Request:** `{ "action": "list" }`. Nothing else.
- **Response used by UI:** `data.institutions`, an array. For each element: `id` (React key and `institution_id` of the next call), `name`, `institution_code`, `balance` ("Held"). A missing array is treated as `[]`.
- **UI error handling:** red text `a?.response?.data?.error || a?.response?.data?.message || a.message`.
- **Behaviour (inferred):**
  1. Require a signed-in user, else `401`. **(medium)**
  2. Load every institution, newest first, matching the entity call's `sort:'-created_date'`. **(medium)**
  3. Return `{ institutions: [{ id, name, kind, institution_code, note, chartered_on, created_date, balance }] }`. Under Option A, `balance` is **the caller's holding** in that institution (0 if none; 0 for every row if the caller has no member card). Under Option B it is the institution's total. **(low, Q1)**
- **Who may call it:** any signed-in user. The member card is not needed: the screen fetches the list before checking for a card.
- **Side effects:** none.
- **Evidence:** bundle @553439 `` (await Z.functions.invoke(`institutionAction`,{action:`list`})).data.institutions||[] ``.
- **Open questions:** Q1.

### `institutionAction.create`

- **Called from:** Institutions tab → "Charter institution" → **Issue charter** (form submit, `nE`, bundle @546356).
- **Request:**

  | Field | Type | Source |
  |---|---|---|
  | `action` | `"create"` | constant |
  | `name` | string | `FormData.get('name')`: required, ≤ 120 (browser-checked) |
  | `kind` | string | `FormData.get('kind')`: `school` (default), `agency`, `bank`, `government`, `other` |
  | `note` | string, may be `""` | `FormData.get('note')`: ≤ 300 |
- **Response used by UI:** none. `e?.(t)` calls `onCreated`, which ignores its argument and just refetches `institutions` and `institutionLedger`, then closes the form. **(high)** We will return `{ institution: {...} }`.
- **UI error handling:** `e.response?.data?.error||e.message`, shown next to the button.
- **Behaviour (inferred):**
  1. Require `User.role === 'admin'`, else `403 {"error":"Only administrators can charter institutions."}`. **(high for the gate; wording is ours)**
  2. Trim `name`; reject empty or > 120 characters. **(high)**
  3. `kind` must be one of the five values, else `400`. **(medium)** If `kind==='government'` and a government institution already exists, refuse with `409`. **(low, Q8)**
  4. Trim `note`; reject > 300 characters; store `""` as empty. **(high)**
  5. Generate a random **13-digit** `institution_code` that is unique among institutions **and** member numbers. Retry on collision. **(high for 13 digits; low for "not equal to any member number", Q11)**
  6. Set `balance = 0` **(low, Q6)** and `chartered_on = now` (ISO). **(medium)** The code is issued straight away: there is no approval screen anywhere in the bundle. **(medium, Q10)**
  7. Insert the record. No ledger line, since the balance is 0.
- **Who may call it:** admins only (server-enforced). Q9 asks whether Treasurer rank or above should also be allowed.
- **Side effects:** a new `Institution` (`name, kind, note, institution_code, balance:0, chartered_on`).
- **Evidence:**
  ~~~js
  // bundle @546565
  Z.functions.invoke(`institutionAction`,{action:`create`,name:r.get(`name`),kind:r.get(`kind`),note:r.get(`note`)});e?.(t)
  // bundle @547164
  `Charter an institution` … `A 13-digit code is issued on approval.`
  ~~~
- **Open questions:** Q6, Q8, Q9, Q10, Q11, Q14.

### `institutionAction.balance`

- **Called from:** Institutions tab → a card's **Set balance** → **Save balance** (form submit, `tE`, bundle @543493). This includes the Government treasury card.
- **Request:**

  | Field | Type | Source |
  |---|---|---|
  | `action` | `"balance"` | constant |
  | `institution_id` | string | `e.id` of the card |
  | `balance` | **string** (e.g. `"1250.5"`) | `FormData.get('balance')`: required, `type=number step=0.01`, **no minimum** |
  | `note` | string, may be `""` | `FormData.get('note')`: "Reason (optional)", ≤ 300 |
- **Response used by UI:** none. `t?.(n)` calls `onSaved`, which ignores the argument, refetches `institutions` and `institutionLedger`, and closes the form. We will return `{ institution: {...} }`.
- **UI error handling:** `e.response?.data?.error||e.message`, shown under the form.
- **Behaviour (inferred):**
  1. Admin only, else `403`. **(high for the gate)**
  2. Find the institution, else `404 {"error":"Institution not found."}`.
  3. Turn `balance` into a number. Reject if empty, not a number or not finite (`400`), and round to cents. Negative values are refused (`400`). **(low, Q7)**
  4. `delta = new − old`. In **one D1 transaction (batch)**: update `Institution.balance`, then, if `delta ≠ 0`, insert an `InstitutionEntry {institution_id, institution_name, kind:'adjustment', amount:delta, balance_after:new, note}`. **(medium)**
  5. Members' holdings are not touched (see Q3).
- **Who may call it:** admins only.
- **Side effects:** `Institution.balance` changes; one `InstitutionEntry` line of kind `adjustment`.
- **Evidence:**
  ~~~js
  // bundle @543801
  Z.functions.invoke(`institutionAction`,{action:`balance`,institution_id:e.id,balance:i.get(`balance`),note:i.get(`note`)});t?.(n),r(!1)
  // form: "aria-label":`New balance`,name:`balance`,type:`number`,step:`0.01`,defaultValue:e.balance,required:!0 … "aria-label":`Reason`,name:`note`,placeholder:`Reason (optional)`,maxLength:300
  ~~~
- **Open questions:** Q3, Q7, Q9.

### `institutionAction.deposit`

- **Called from:** Bank tab → institution card → **Deposit** (button click, `oE`). The button is enabled only when the amount box is not empty.
- **Request:**

  | Field | Type | Source |
  |---|---|---|
  | `action` | `"deposit"` | button |
  | `institution_id` | string | the card's `e.id` |
  | `amount` | **string** (raw input value, e.g. `"25"`) | "Amount in CAP" input, `min=0 step=0.01`. The browser does not enforce these, because this is not a form submit. |

  **No `member_id` is sent.** The server must work out the member from the signed-in user: `Member` where `user_id = me.id`. This is the same lookup the page uses: `Z.entities.Member.filter({user_id:s.id},{limit:1})` (bundle @571555+). **(high)**
- **Response used by UI:** none. On success the UI clears the amount box and refetches `bankInstitutions`, `institutions`, `institutionLedger`, `self`, `directory`, `stats`, `ledger`, `rankCounts` and `requests`. We will return `{ member_balance, institution_balance, holding }`.
- **UI error handling:** `e?.response?.data?.error || e.message || "That transfer did not go through."`, shown in red under the card.
- **Behaviour (inferred):**
  1. Signed in (`401`). Has a Member record, else `400 {"error":"Open your member card to hold an account."}` (reusing the UI's own wording). **(high for the requirement)**
  2. The institution exists (`404`).
  3. `amount` is a number, finite, **> 0**, rounded to cents (`400`). **(high that it must be positive; the input has min 0 and the copy says "Move capital into")**
  4. `Member.balance ≥ amount`, else `409 {"error":"You do not have enough CAP for that deposit."}`. **(medium; wording ours)**
  5. In **one D1 batch** using guarded updates (`… SET balance = balance - ? WHERE id = ? AND balance >= ?`, and stop if 0 rows changed), so two clicks at once cannot overdraw:
     - `Member.balance −= amount`
     - `Institution.balance += amount`
     - `institution_holdings(member, institution) += amount` **(low, Q1/Q2)**
     - `LedgerEntry {member_id, kind:'adjustment', amount:−amount, balance_after, note:"Deposit to <institution name> (<code>)"}`. The member's "Charge history" labels only `tax`/`renewal`/`adjustment` (`` var _y={tax:`Assessment`,renewal:`Renewal`,adjustment:`Adjustment`} ``, bundle @461310) and shows the note underneath. **(low)**
     - `InstitutionEntry {institution_id, institution_name, member_id, kind:'funding', amount:+amount, balance_after, note:"Deposit by <member full_name> (<member_code>)"}` **(medium)**
- **Who may call it:** any signed-in user who has a member card. Rank does not matter. Depositing into the **Cap Government** card is possible today, because the Bank tab lists every institution (Q4).
- **Side effects:** as in step 5.
- **Evidence:** bundle @551399 `{action:i,institution_id:e.id,amount:n}`. Bank copy: "Move capital into any charter and withdraw it whenever you like." (bundle @554454).
- **Open questions:** Q1, Q2, Q4, Q5.

### `institutionAction.withdraw`

- **Called from:** Bank tab → institution card → **Withdraw**.
- **Request:** `{ action:"withdraw", institution_id, amount }`, the same as deposit.
- **Response used by UI:** none, exactly as for deposit.
- **UI error handling:** the same as deposit.
- **Behaviour (inferred):**
  1–3. The same checks as deposit.
  4. **Holding check:** the member's holding in this institution must be ≥ `amount`, else `409 {"error":"You only have <holding> CAP in <institution name>."}`. **(low, Q2)** Without this check, any member could empty any institution, including the government treasury, because the UI does not track who owns what.
  5. **Institution check:** `Institution.balance ≥ amount`, else `409 {"error":"<institution name> cannot pay that out right now."}`. **(low, Q3)**
  6. One D1 batch: `Institution.balance −= amount`, holding `−= amount`, `Member.balance += amount`, `LedgerEntry {amount:+amount, kind:'adjustment', note:"Withdrawal from <institution name> (<code>)"}`, `InstitutionEntry {kind:'spending', amount:−amount, member_id, note:"Withdrawal by <member> (<code>)"}`.
- **Who may call it:** any signed-in user with a member card, and only against their own holding.
- **Side effects:** as above.
- **Evidence:** bundle @552946 `` onClick:()=>c(`withdraw`) ``; page copy "…and withdraw it whenever you like." (bundle @573469).
- **Open questions:** Q2, Q3, Q5.

### 4.1 Related requirement: fees go into the Cap Government treasury

Several screens tell members that fees are paid **to the Cap Government**:

| UI text (verbatim) | Bundle | Fee constant (`var gE={start:20,join:1,stageView:3e4,promotion:250,boost:300,card:80}`, @570213) |
|---|---|---|
| "…the fee goes to the Cap Government." (printed card) | @571244 | `card` 80 |
| "Costs ${gE.start} CAP, paid to the Cap Government." (open a chat area) | @612106 | `start` 20 |
| "…${gE.promotion} CAP, then ${gE.boost} CAP per boost. Fees go to the Cap Government." | @617569 | `promotion` 250, `boost` 300 |
| "…a stage pass is ${gE.stageView} CAP. Those fees go to the Cap Government." | @622425 | `stageView` 30000 |

The UI shows the government record as "Government treasury", and the admin "Transactions" list treats any ledger note containing "cap government" as a payment to the government: `` /cap government/i.test(r)?{from:t,to:`Cap Government`,label:r} `` (bundle @565920). So the server-side `portalAction`/`chatAction` code for those fees should (medium):

- credit the `kind:'government'` institution
- write `InstitutionEntry {kind:'funding', amount:+fee, note:"<what> — <member name>"}`
- give the member's `LedgerEntry` a note that contains "Cap Government" (e.g. "Card fee to Cap Government")

If no government institution exists yet, create one named "Cap Government" the first time a fee is paid. **(low)** The fee actions themselves are covered in the portalAction and chat specs. Q12 and Q13 cover the assessment and the welcome grant.

---

## 5. Linked websites screen (`TrustedSite` entity operations)

Header: "Only the sites you trust." / "Link a website, issue it a key, and revoke it the moment you change your mind." Breadcrumb "CAP Registry / Linked sites". Admins only (§1.3). Component `$T` (bundle @539416), row component `XT` (bundle @537364).

Copy on the page (verbatim): "Link a website" · "Only the websites you add here can read or change a member's balance. Each one gets its own key — pause or revoke it at any time." · "Linked websites" · "No websites linked yet — until you add one, no outside site can touch a balance." · "For your site's developer" (the instructions in §6).

These operations are plain entity calls, not a backend function, so the entity error rules from §1.2 apply (`message` in the body).

### `TrustedSite.list`

- **Called from:** Linked sites tab, on load and after every add, pause/resume or revoke (query key `sites`).
- **Request:** `GET /api/apps/{appId}/entities/TrustedSite/v2/list?limit=100&sort=-created_date`
- **Response used by UI:** `.items[]`. For each item: `id`, `name`, `status` ("Active"/"Paused" badge), `website_url`, `api_key` (shown on "Show key" and copied by "Copy key"), `request_count`, `last_used`.
- **UI error handling:** none. A failed load shows an empty list ("No websites linked yet…").
- **Behaviour:** admins get all records with **the full `api_key`**. The UI needs the plaintext key: `` i?e.api_key:`cap_`+`•`.repeat(18) `` and `navigator.clipboard.writeText(e.api_key)`. **(high)** Non-admins get `{items:[],next_cursor:null}`. The key must never be shown to a non-admin.
- **Who may call it:** admins only.
- **Evidence:** bundle @539620 `` (await Z.entities.TrustedSite.list({sort:`-created_date`,limit:100})).items ``.

### `TrustedSite.create` ("Add website")

- **Called from:** the "Link a website" form → **Add website** (submit).
- **Client-side checks before sending (high):**
  - The address must parse as a URL with `http:` or `https:`, else "Enter the website address, for example https://example.com". It is then cut down to its **origin**, so `https://shop.example.com/cart` becomes `https://shop.example.com`.
  - The name must not be blank, else "Give the website a name you will recognise."
- **Request:** `POST /api/apps/{appId}/entities/TrustedSite` with body

  | Field | Value |
  |---|---|
  | `name` | trimmed, ≤ 80 |
  | `website_url` | origin string |
  | `api_key` | `cap_` + 48 hex, made in the browser by `QT()` |
  | `status` | `"active"` |
  | `request_count` | `0` |
- **Response used by UI:** none. The UI clears the form and refetches the list. **(high)** This means the server could replace the key with one it generates itself without breaking anything.
- **UI error handling:** `e.response?.data?.error||e.message`, which in practice means the `message` field.
- **Behaviour (inferred):**
  1. Admin only, else `403 {message:"Only administrators can link websites."}`. **(high for the gate)**
  2. Check again on the server: `name` trimmed, 1–80 characters. `website_url` parses, uses http/https, and is stored as `new URL(x).origin` (≤ 300). `api_key` matches `^cap_[0-9a-f]{48}$` and is unique, else `422 {message}`. **(medium)**
  3. Force `status:'active'`, `request_count:0`, `last_used:null`, whatever the client sent. **(medium)**
  4. Store the key as described in §7.1 (a hash for lookup, plus the plaintext encrypted so the Show/Copy key buttons keep working).
  5. The same origin may be linked more than once, which makes swapping keys easy: add a new one, then revoke the old one. **(low)**
- **Side effects:** a new `TrustedSite` record. From then on the partner API accepts that key from that origin.
- **Evidence:**
  ~~~js
  // bundle @540076
  await Z.entities.TrustedSite.create({name:r,website_url:a,api_key:QT(),status:`active`,request_count:0}),n({name:``,website_url:``}),l()
  ~~~

### `TrustedSite.update` ("Pause" / "Resume")

- **Called from:** the **Pause** button on an active row, or **Resume** on a paused row.
- **Request:** `PUT …/entities/TrustedSite/{id}` with body `{ "status": "paused" }` or `{ "status": "active" }`. Nothing else is sent.
- **Response used by UI:** none. The list is refetched.
- **UI error handling:** `e.response?.data?.error||e.message`, shown under the form at the top.
- **Behaviour:** admin only. Accept `status` ∈ {`active`,`paused`}. **Refuse changes to `api_key`, `request_count` and `last_used`** (`403 {message}`); only the server sets these. **(medium)** The change takes effect on the next partner call. Do not cache key look-ups, or clear the cache on every change.
- **Evidence:** bundle @542016 `` Z.entities.TrustedSite.update(e.id,{status:e.status===`active`?`paused`:`active`}) ``.

### `TrustedSite.delete` ("Revoke")

- **Called from:** the trash-can button with `aria-label` "Revoke <name>". **There is no "are you sure?" step in the UI.**
- **Request:** `DELETE …/entities/TrustedSite/{id}`
- **Response used by UI:** none (we will return `{success:true}`, like the CLI).
- **Behaviour:** admin only. Delete the record for good, and the key stops working straight away. **(high)** Keep the ledger lines written through that key, together with the site's name (see §6, side effects).
- **Evidence:** bundle @542119 `onDelete:()=>d(()=>Z.entities.TrustedSite.delete(e.id))`, and bundle @537364+ `` "aria-label":`Revoke `+e.name,onClick:r ``.

---

## 6. External partner API

### `siteBalanceApi` (POST `/functions/siteBalanceApi`)

- **Called from:** **outside websites**, not from this app. The only trace in the bundle is the developer instructions on the Linked sites page. The server code is not in the bundle, so everything below is inferred from those instructions and from the UI fields above.
- **Endpoint:** `POST <app origin>/functions/siteBalanceApi`. The page shows `` var ZT=(location.origin+`/functions/siteBalanceApi`) `` (bundle @539230). The original bundle pointed at the old Base44 host, and `scripts/patches.json` ("partner-api-url") rewrites it to the current origin. The Worker already has a placeholder route `app.all("/functions/siteBalanceApi", …)` in `src/index.ts`. This path is **not** under `/api/apps/...` and does not use the user's sign-in token. **(high)**
- **Request (as documented to developers):**
  ~~~text
  POST ${ZT}
  x-api-key: cap_your_key
  Content-Type: application/json

  { "member_code": "1234567890123", "change": -25, "note": "Order #1043" }
  ~~~
  "Include `balance` to set it, `change` to add or subtract, or neither to just read it." (bundle @542460+)

  | Field | Type | Rule |
  |---|---|---|
  | header `x-api-key` | `cap_` + 48 hex | Required. Header names are case-insensitive. **(high)** |
  | `member_code` | string (a JSON number is also accepted) | Strip non-digits; must then be exactly 13 digits. Other screens clean member numbers the same way: ``` .replace(/\D/g,``).slice(0,13) ``` and "Enter the 13-digit member number." (bundle @619870, @637569). **(medium)** |
  | `change` | number (a numeric string is also accepted) | Optional. Signed amount to add; rounded to cents. **(high for meaning)** |
  | `balance` | number (a numeric string is also accepted) | Optional. New absolute balance; rounded to cents. **(high for meaning)** |
  | `note` | string | Optional. Trimmed and capped at 300 characters, the same limit as the other "reason" boxes in the app. **(low)** |

- **Behaviour (inferred, in order):**
  1. **CORS preflight** (`OPTIONS`). Browsers always send one, because `x-api-key` is a custom header. A preflight carries no key, so the server can only check whether the `Origin` equals the `website_url` of **some active** TrustedSite. If it does: `204` with `Access-Control-Allow-Origin: <that origin>`, `Access-Control-Allow-Methods: POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, x-api-key`, `Access-Control-Max-Age`, `Vary: Origin`. If not: `403` with no CORS headers, and the browser blocks the call. Never send `*` and never send `Allow-Credentials`. **(medium)**
  2. Only `POST` is allowed. Any other method → `405` with `Allow: POST, OPTIONS`. **(medium)**
  3. **Find the key.** Missing → `401`. Not found (never existed, or revoked) → `401`. Found but `status:'paused'` → `403 "This key is paused."` **(high that paused or revoked keys must fail: "pause or revoke it at any time")**
  4. **Origin rule.** "Calls from a browser are only allowed from the address you linked." (bundle @543161). If the request has an `Origin` header and it is not exactly the key's `website_url`, refuse with `403` and no CORS headers. If there is **no** `Origin` header, it is a server-to-server call and is allowed. "For anything sensitive, call it from your server so the key stays private." When the origin matches, every response, errors included, carries `Access-Control-Allow-Origin: <origin>` and `Vary: Origin`. **(high for the rule; medium for the mechanics)** CORS only protects keys from use by *other websites in a browser*. The key itself is what authenticates the caller.
  5. **Count the call.** `request_count += 1`, `last_used = now` on the site (`UPDATE … SET request_count = request_count + 1` via `ctx.waitUntil`). This happens for every call that passes steps 3–4, reads included, so the "N calls · last used <date>" line on the Linked sites page stays true. **(medium, Q25)**
  6. **Rate limit** per key, plus a per-IP limit on failed key attempts → `429` with `Retry-After`. **(low, Q24)**
  7. Parse the JSON body (bad JSON → `400`). Check `member_code` (`400`) and find the `Member` by `member_code` (`404 "No member with that number."`).
  8. Work out what to do:
     - neither `balance` nor `change` (or `change: 0`) → **read only**: no change, no ledger line **(high)**
     - both given → `400` **(low, Q20)**
     - `change` → `new = old + change` **(high)**
     - `balance` → `new = balance` **(high)**
     - a value that is not a finite number → `400`
     - `new < 0` → `409 "Not enough balance."`, nothing changed **(low, Q18/Q19)**
     - no maximum on the size of a change **(low, Q23)**
  9. **Write it atomically** (one D1 batch, guarded update so two simultaneous orders cannot both spend the same money): `Member.balance = new`, then insert `LedgerEntry {member_id, kind:'adjustment', amount:new−old, balance_after:new, note:"<site name>: <note>"}` (or just `"<site name>"` if there is no note). Also store `site_id` (a server-only column) for audit. **(medium for writing a ledger line, because every other balance change writes one; low for the note format, Q21)**
  10. **Respond** (format is our proposal, Q17):
      ~~~json
      200 { "ok": true, "member_code": "1234567890123", "balance": 975.00, "previous_balance": 1000.00, "change": -25.00 }
      200 { "ok": true, "member_code": "1234567890123", "balance": 1000.00 }        // read only
      4xx { "ok": false, "error": "No member with that number." }
      ~~~
      Headers: `Content-Type: application/json`, `Cache-Control: no-store`. Do not return the member's name or any other personal detail. **(low, Q22)**
  11. Optional duplicate protection: if the caller sends an `Idempotency-Key` header (e.g. the order number), a repeat within a window returns the first answer and is not applied again. **(low, Q26)**

- **Proposed status codes (low, our design):**

  | Status | When |
  |---|---|
  | 200 | success, read or change |
  | 204 | preflight allowed |
  | 400 | bad JSON, bad `member_code`, non-numeric amount, both `balance` and `change` |
  | 401 | missing or unknown key |
  | 403 | key paused; browser origin not the linked address; preflight from an unknown origin |
  | 404 | no member with that number |
  | 405 | method other than POST/OPTIONS |
  | 409 | the result would be below zero |
  | 429 | rate limit |
  | 500 | unexpected |

- **Who may call it:** anyone holding an **active** key, either from the linked origin (browser) or from a server (no Origin header). There is no user login. A key can read or change **any** member's balance if the caller knows the 13-digit number. That is the feature as described ("Only the websites you add here can read or change a member's balance").
- **Side effects:** on change, `Member.balance` and one `LedgerEntry`. On every authorised call, `TrustedSite.request_count` and `last_used`.
- **Evidence:**
  ~~~js
  // bundle @542460+
  `Send a POST with the website's key. Include `,(0,L.jsx)(`code`,{…children:`balance`}),` to set it, `,(0,L.jsx)(`code`,{…children:`change`}),` to add or subtract, or neither to just read it.`
  `POST ${ZT}\nx-api-key: cap_your_key\nContent-Type: application/json\n\n{ "member_code": "1234567890123", "change": -25, "note": "Order #1043" }`
  `Calls from a browser are only allowed from the address you linked. For anything sensitive, call it from your server so the key stays private.`
  // bundle @540770
  `Only the websites you add here can read or change a member's balance. Each one gets its own key — pause or revoke it at any time.`
  // bundle @537364+ (row)
  [Number(e.request_count)||0,` call`,Number(e.request_count)===1?``:`s`,` · `,e.last_used?`last used `+py(new Date(e.last_used)):`never used`]
  ~~~
- **Open questions:** Q16–Q27.

---

## 7. Security notes

### 7.1 Key storage

- The admin screen **must be able to show and copy the full key at any time** ("Show key" / "Copy key", which read `e.api_key`). Storing only a one-way hash would break that.
- Proposal **(low)**:
  - Store `api_key_sha256` (hex, unique index) and look keys up by it. The keys carry 192 random bits, so a plain SHA-256 is enough; no slow hash is needed.
  - Also store the key **encrypted** (AES-GCM, using a Worker secret through WebCrypto), and decrypt it only when answering an admin's `TrustedSite` read.
- Never write keys to logs, error messages or analytics. Redact the `x-api-key` header in any request logging.
- Check the key format on create (`^cap_[0-9a-f]{48}$`). Never let the client change `api_key` on update. Rotating a key means adding a new site and revoking the old one.
- Revoking is a hard delete, and pausing is checked on every call. If look-ups are ever cached, the cache must be cleared on update or delete.

### 7.2 Rate limiting

- The bundle gives no limit at all. Use the Cloudflare Workers Rate Limiting binding or a small Durable Object counter, keyed by key hash. Add a second limit per client IP on **failed** key look-ups to slow down key guessing. Return `429` + `Retry-After`. The actual numbers are for the owner to set (Q24) and should live in a setting.

### 7.3 Who may manage what

| Thing | UI gate (evidence) | Server must enforce |
|---|---|---|
| Linked sites (list, add, pause, resume, revoke) | `User.role==='admin'` (§1.3) | admin only on **every** `TrustedSite` operation, reads included, because reads expose keys. Member rank, even Founder, gives no access (Q15). |
| Charter an institution, set an institution balance | `User.role==='admin'` | admin only (Q9) |
| Read the institution ledger | admin screen only | admin only |
| Deposit, withdraw, list on the Bank tab | any signed-in user | signed in, and own Member record only. Never trust a `member_id` from the client (none is sent anyway). |

### 7.4 Other

- Do **not** add permissive CORS to `/api/*`. Only `/functions/siteBalanceApi` gets the per-origin CORS of §6.
- Every money change (deposit, withdraw, set balance, partner change, fees) is one D1 batch with guarded `UPDATE … WHERE balance >= ?` statements, so two requests at once cannot overdraw.
- Since the linked-sites page shows every key in plain text, any script injected into the admin pages could steal all keys. Serve the app with a strict Content-Security-Policy where the bundle allows it.
- Anyone who has a key can read any member's balance from their 13-digit number. Admins should link only sites they really trust. That is the existing design, not something new.

---

## 8. Open questions for the owner

Each question says what we will do if we don't hear back.

| # | Question | If you don't answer, we will… |
|---|---|---|
| Q1 | On the **Bank** page, each institution card shows a "Held" amount. Should a member see **their own** money in that institution, or the institution's **total**? | Show members their own money in it. Admins will still see totals. |
| Q2 | Can a member withdraw **more than they put in** to an institution? | No. A member can only take out what they put in (minus what they already took out). |
| Q3 | If an admin lowers an institution's balance below what members have put in, can members still withdraw? | No. A withdrawal also needs the institution to have enough money; otherwise it is refused with a clear message. |
| Q4 | The Bank page lists the **Cap Government treasury** too. Should members be able to deposit into it and withdraw from it? | Yes, because the page allows it today. Withdrawals are limited to their own deposits. |
| Q5 | Is there a **fee, a minimum or a maximum** for deposits or withdrawals? | No fee and no limits, except that the amount must be more than 0 and the member must have the money. |
| Q6 | Does a newly chartered institution start with **0 CAP**? | Yes, 0. The admin can then use "Set balance". |
| Q7 | May an admin set an institution's balance **below zero**? | No, it is refused. |
| Q8 | Should there be only **one** "Cap Government" institution? | Yes. A second one is refused. |
| Q9 | Besides administrators, may anyone else (for example members ranked **Treasurer or higher**) charter institutions or set their balances? | No, administrators only, as the screens do today. |
| Q10 | The form says "A 13-digit code is issued **on approval**". Is there an approval step, or is the code given immediately? | The code is given immediately. There is no approval screen. |
| Q11 | May an institution's 13-digit code ever be the **same as a member's number**? | Never. Codes are unique across members and institutions. |
| Q12 | Do the **monthly assessments** that members pay go into the Cap Government treasury? (The screens say this for card, chat-area, promotion, boost and stage-pass fees, but not for assessments.) | Yes, they go into the treasury as well. |
| Q13 | Is the **10,000 CAP welcome balance** of a new member paid out of the Cap Government treasury? | No. It is new money and the treasury is not touched. |
| Q14 | Should admins be able to **rename, close or delete** an institution? (There is no button for this today.) | No. We keep institutions as they are; changes would need a new screen. |
| Q15 | Besides administrators, should anyone else (for example the Founder rank) be able to **link websites**? | No, administrators only. |
| Q16 | Is any outside website **already using** the balance API with the old Base44 address? | We assume none. Any linked websites and keys we import keep working once their developer switches to the new address shown on the Linked sites page. |
| Q17 | What should a website **get back** after a call? Do you have an example the original sent? | Send `ok`, the member number, the new balance and (for changes) the old balance and the change. |
| Q18 | Can a website's **change** push a member **below zero**? | No. The call is refused and nothing changes. |
| Q19 | Can a website **set** a balance below zero? | No, it is refused. |
| Q20 | What if a website sends **both** "balance" and "change"? | Refuse the call as unclear. |
| Q21 | How should a website's change appear in the member's **history**? | As "<website name>: <their note>", or just the website name if there is no note. |
| Q22 | Should the API tell the website the member's **name**? | No. Only the member number and the balance. |
| Q23 | Is there a **largest single change** a website may make? | No limit. |
| Q24 | How many calls per minute should one website be allowed? | Start with a cautious limit that we tell you before launch and can change later without a redeploy. |
| Q25 | Should **just reading** a balance count towards the "N calls" counter on the Linked sites page? | Yes. Every accepted call counts. Calls with a paused or wrong key don't. |
| Q26 | If a shop accidentally sends the **same order twice**, should the member be charged twice? | No, if the shop sends an order reference with the call (the second one is ignored). Without a reference, each call counts. |
| Q27 | Should the API work for members whose membership has **lapsed**? | Yes. Lapsed status does not block it. |

---

## 9. What could not be determined from the evidence

- **The `siteBalanceApi` and `institutionAction` server code.** Neither is in the bundle. The response bodies, error texts and status codes above are our own proposals.
- **How the original app stored Institution read permissions.** This decides whether members saw institution totals or their own amounts under "Held" (Q1).
- **Whether the original tracked each member's deposits per institution.** Nothing in the UI shows it. We add it so withdrawals are safe.
- **Which `LedgerEntry.kind` the original used for deposits, withdrawals and partner changes.** The member history labels only `tax`, `renewal` and `adjustment` (anything else shows as "Charge"). We use `adjustment` with a descriptive note.
- **How the original formatted `chartered_on`** (date or timestamp), and how it generated `institution_code` (random or sequential).
- **The rate limits and any amount limits** of the original partner API.
