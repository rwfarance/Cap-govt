# `portalAction`: membership, the member card and dues (plus `codeLogin.lookup`)

Reconciled with docs/specs/_coverage-review.md (conflicts I3, I7, I10, I14, I15, I21, I24, gaps M1, M2, M3, M4, M6, M8, M9, fixes W3).

Backend spec for the Cloudflare rewrite of **Citizen Vault (Copy)**. We keep the compiled frontend exactly as it is. The new Worker (D1 + R2) has to answer the same HTTP calls in a way this UI accepts.

This document covers:

- `portalAction` actions **`enroll`, `openingGrant`, `orderCard`, `photo`, `rank`, `renew`, `accrue`, `assess`, `roster`**
- `codeLogin` action **`lookup`**
- the member-card screens: **Sign in with your card / Open a card** (`/signin`), the **CAP member card** with **Download card PDF**, the **Dues & assessments** panel, the **Printed member card** panel, the **Member directory**, and the **Ranks** tab
- the rules behind them: the 13-digit member number (CAP code), the membership term and renewal, the monthly 3% assessment, the opening grant and the card fee

Other `portalAction` actions (`balance`, `request`, `reviewRequest`, `review`, `submit`, `documents`) belong to other specs. They are only mentioned here where they touch the same screens.

Nothing in this document came from the live Base44 app. No network requests were made.

---

## 0. Conventions and sources

| Tag | Meaning |
|---|---|
| `bundle @N` | Character offset N in `public/assets/index-DzLh3DQ7.js` (the file is one line; find it with `s.find()`). Snippets are verbatim. Minified names: `Z` = SDK client, `L.jsx` = React element. |
| `SDK file:line` | `@base44/sdk` 0.8.67, under `…/scratchpad/ref/sdk/package/dist/` |
| `CLI file:line` | Base44 CLI 0.3.13 local backend, under `…/scratchpad/ref/cli/src/cli/dev/dev-server/` |
| **(high)** | The bundle or SDK shows it directly. |
| **(medium)** | Strongly implied by the UI (copy text, which caches it refreshes, field names). |
| **(low)** | A design choice we make because the UI gives no answer. It needs the owner's confirmation (see §16). |

Open questions are numbered **Q1…Q24**. Each one is raised where it comes up and appears again in the list at the end (§16), together with what we will assume if there is no answer. In §16 each one also names the merged owner question it belongs to in `_coverage-review.md` section 4 ("= consolidated Qn"); the numbers here are unchanged.

### 0.1 Correction: `/c` and `/c/:code` are chat pages, not member-card pages

The task brief listed `/c` and `/c/:code` as member-card routes. The bundle shows that they are the **chat area** pages:

~~~js
// bundle @656330 (route table)
(0,L.jsx)(rc,{path:`/c`,element:(0,L.jsx)(iD,{})}),(0,L.jsx)(rc,{path:`/c/:code`,element:(0,L.jsx)(CD,{})})
// bundle @620928 (iD = /c)
queryFn:async()=>(await Z.functions.invoke(`chatAction`,{action:`list`})).data … `Every public chat area.`
// bundle @648340 (CD = /c/:code)
queryFn:async()=>(await Z.functions.invoke(`chatAction`,{action:`get`,code:e})).data … `Chat area not found.`
~~~

`:code` is a chat area's code. The only link to the member card is the "Direct message a member" box on `/c`, which takes a 13-digit member number (§3). Both pages are specified in `docs/specs/chatAction.md`.

The member-card UI actually lives on:

| Route | Component | Sign-in needed? | What is there |
|---|---|---|---|
| `/signin` | `QE` (bundle @601961) | **No** (public route) | Tabs **Sign in** ("Sign in with your card", `codeLogin.lookup`) and **Open a card** ("Issue my CAP code", `portalAction.enroll`) |
| `/` (`?tab=overview`, also `?tab=documents`) | `vE` (bundle @571555) | Yes | Enrol form, **CAP member card** + **Download card PDF** + photo, balance panel, **Dues & assessments**, **Printed member card**, **Member directory** (staff) |
| `/?tab=ranks` | `HT` (bundle @531709) | Yes | Rank ladder; **Assign rank** for administrators |

~~~js
// bundle @656330 region: /signin sits outside the sign-in guard, "/" and "/c" inside it
(0,L.jsx)(rc,{path:`/signin`,element:(0,L.jsx)(QE,{})}),(0,L.jsxs)(rc,{element:(0,L.jsx)(D_,{unauthenticatedElement:(0,L.jsx)(tc,{to:`/signin`,replace:!0})}),children:[(0,L.jsx)(rc,{path:`/`,element:(0,L.jsx)(vE,{})}),…
~~~

A signed-out visitor who opens `/` is sent to `/signin`. **(high)**

---

## 1. Transport rules (apply to every action here)

### 1.1 Path, headers, body

- **Path:** `POST /api/apps/6ac421a97b16077abb520671/functions/portalAction` (and `…/functions/codeLogin`). The client is built with an empty `serverUrl` (same origin), app id `6ac421a97b16077abb520671` and functions version `prod` (bundle @415252: ``{appId:`6ac421a97b16077abb520671`,token:$p(),functionsVersion:`prod`,appBaseUrl:void 0}`` and `Z=f_({appId:h_,token:g_,functionsVersion:__,serverUrl:``,appBaseUrl:v_})`). The path comes from SDK `modules/functions.js:64`: `` axios.post(`/apps/${appId}/functions/${functionName}`, formData || data, …) ``. **(high)**
- **Body:** JSON, always `{ "action": "<name>", …fields }`. None of these actions send files (the photo is uploaded first, separately; §8). **(high)**
- **Headers the Worker receives:** `Content-Type: application/json`, `Authorization: Bearer <token>` when the user is signed in, `X-App-Id` (SDK `client.js:97`), `Base44-Functions-Version: prod` (`client.js:108`), `X-Origin-URL` (`utils/axios-client.js:178`), and `X-Base44-Anonymous-Id` when there is no token (`utils/axios-client.js:184`). **(high)**

### 1.2 Responses and errors

- **The response is NOT unwrapped.** The functions axios client is created with `interceptResponses: false` (SDK `client.js:121`). The UI destructures the HTTP body as `data`: `let{data:t}=await Z.functions.invoke(…)`. Whatever JSON we send is exactly what the UI calls `data`. **(high)**
- **Errors must be non-2xx** with JSON `{ "error": "Human readable text" }`. Every caller in this document shows `e.response?.data?.error||e.message`. If `error` is missing, the user sees axios's generic "Request failed with status code 400". Base44's own local backend uses the same shape (CLI `routes/functions.ts:66`: `res.status(500).json({ error: message })`). The existing helper `src/compat/errors.ts` (`{message, detail, error}`) is fine. **(high)**
- **Never return 200 with an `error` field.** Only one caller (the "Open a card" tab) checks for it (`if(e?.error){m(e.error);return}`). The other enrol form would treat it as a new member card. **(high)**
- The error text is shown to members word for word, so it must be plain English.
- **Status codes (review I15, shared with the other specs):** 400 for malformed input (a missing or wrongly typed field, an unknown rank key, a bad date, digits that are not exactly five); 401 when not signed in; 403 when signed in but not allowed; 404 when the member does not exist; **409 for a conflict with the current state**, which includes **"not enough CAP"** (renewal and card fees), "You already have a member card." and five digits that match more than one card. Every non-2xx shows the same red text, so the choice is cosmetic for the UI, but all specs use the same mapping. **(low, our choice)**

### 1.3 Identity and permissions

Base44 ran backend functions with a service-role token in addition to the user's token (CLI `routes/functions.ts:27-33`: "Base44 always injects a service role token when forwarding to functions"). The function therefore has full data access and **must check the caller itself**. Our Worker resolves the caller from the `Authorization` bearer token and applies the gates below. **(high)**

`User.role` is `"admin"` or `"user"` (CLI `routes/entities/current-user.ts:18`).

How the Worker gets the caller (decided, review I10; details in `auth.md` §8): the bearer token is our own Base44-style HS256 JWT, tied to a session row in D1 that Better Auth manages. The Worker verifies the JWT, checks that the session row still exists (so a token can be revoked), and loads Better Auth's `user` row. `User.role` is that row's `role` column from the Better Auth admin plugin (`"admin"` or `"user"`). Base44 user ids are kept as Better Auth user ids, so `Member.user_id` keeps pointing at the right account after import. **(medium)**

| Gate | UI definition | Evidence |
|---|---|---|
| **admin** | `User.role === 'admin'` | bundle @571555 `` let d=s.role===`admin` `` |
| **staff** | admin, **or** the caller's own Member rank is Treasurer or higher | `f=d\|\|(c?iy(c.rank)>=ay:!1)` with ``ay=iy(`treasurer`)`` |
| **owner** | the Member record whose `user_id` is the caller's `User.id` | `Member.filter({user_id:s.id},{limit:1})` and `m=!!c&&p?.id===c.id` |

The balance panel's own text confirms the staff line: `Managed by a Treasurer or above.` (bundle @458424).

Which member card is on screen (`p`) also depends on the gate:

~~~js
// bundle @571555 (vE)
let d=s.role===`admin`,f=d||(c?iy(c.rank)>=ay:!1),p=d?n:f&&n||c,m=!!c&&p?.id===c.id;
~~~

- an administrator sees the member they picked in the directory (`n`), or nothing until they pick one;
- staff see the member they picked, or their own card;
- everyone else sees only their own card (`c`).

### 1.4 Rank ladder (`ny`, bundle @452726)

| Index | Key | Tier | Title | Level `iy()` | Staff? |
|---|---|---|---|---|---|
| 0 | `founder` | I | Founder | 11 | yes |
| 1 | `governor` | II | Governor | 10 | yes |
| 2 | `chancellor` | III | Chancellor | 9 | yes |
| 3 | `magistrate` | IV | Magistrate | 8 | yes |
| 4 | `bureau-director` | V | Bureau Director | 7 | yes |
| 5 | `treasurer` | VI | Treasurer ("Guards the cash reserve and levies assessments.") | 6 | yes |
| 6 | `registrar` | VII | Registrar ("Keeps the ledger of records and memberships.") | 5 | no |
| 7 | `archivist` | VIII | Archivist | 4 | no |
| 8 | `schoolmaster` | IX | Schoolmaster | 3 | no |
| 9 | `chartered-member` | X | Chartered Member | 2 | no |
| 10 | `citizen` | XI | Citizen | 1 | no |
| 11 | `resident` | XII | Resident ("Newly enrolled; standing pending charter review.") | 0 | no |

~~~js
function ry(e){return ny.find(t=>t.key===e)||ny[ny.length-1]}function iy(e){let t=ny.findIndex(t=>t.key===e);return t<0?0:ny.length-1-t}var ay=iy(`treasurer`)
~~~

An empty or unknown rank is shown as **Resident** and counts as level 0. **(high)**

### 1.5 Fees and rates shown in the bundle

| Item | Value | Evidence |
|---|---|---|
| Opening balance of a new card | 10,000 CAP | `Your card opens with a 10,000 CAP balance; after that it's managed by your administrator.` (bundle @428218) |
| Membership renewal | 50 CAP | `` `Membership renews for `,50,` CAP.` `` and `h=Number(e.balance)>=50` (bundle @463147) |
| Monthly assessment | 3% every 30 days | `var uy=.03,dy=2592e6` (2,592,000,000 ms = 30 days, bundle @460495) |
| Printed card (order or restore) | 80 CAP | `var gE={start:20,join:1,stageView:3e4,promotion:250,boost:300,card:80}` (bundle @570213) |
| Default membership term | 6 months after `created_date` | `W_(i,6)` (card) and `n.setMonth(n.getMonth()+6)` (dues panel) |
| "Renewal due soon" window | 14 days | `` state:n<0?`lapsed`:n<=14?`due`:`active` `` |
| Photo size limit (browser check) | 5 MB | `var ey=5242880` and `Keep the photo under 5 MB.` |
| Full name length (main enrol form) | 120 characters | ``name:`full_name`,required:!0,maxLength:120`` |
| Earliest date of birth | 1900-01-01 | ``min:`1900-01-01`,max:new Date().toISOString().slice(0,10)`` |

These are hard-coded in the frontend, so the Worker must use the same numbers. If the backend charged a different amount, the screen would still say the old one.

### 1.6 Date formats (crash risk)

The UI builds dates from these fields like this: ``new Date(e.renewed_until+`T00:00:00`)``, ``new Date(e.card_ordered_on+`T00:00:00`)``, ``new Date(e.tax_anchor+`T00:00:00`)``, ``new Date(e.dob+`T00:00:00`)``, `new Date(e.created_date)`.

- `dob`, `renewed_until`, `tax_anchor` and `card_ordered_on` **must be date-only strings `YYYY-MM-DD`**. A full timestamp such as `2026-06-01T00:00:00Z` would become `…ZT00:00:00`, an Invalid Date. **(high)**
- `created_date` is a full ISO timestamp (the platform field; CLI `routes/entities/entities-router.ts:127`). **(high)**
- The card formats `dob`, `created_date` and the expiry date with date-fns `format`, which **throws** on an invalid date (bundle @448370 ``if(!av(s))throw RangeError(`Invalid time value`)``). One bad value blanks the whole page. Every Member record we return must have a valid `dob` and `created_date`, and either an empty or a valid `renewed_until`. **(high)**
- The browser reads date-only strings as **local midnight**. Our server works in UTC. Near midnight, the "Next on" and "Renews in N days" figures can differ by one day from what the server thinks. This is harmless but worth knowing when testing. **(medium)**

### 1.7 Concurrency

When the overview page opens, `accrue` and `openingGrant` are sent **at the same time** for the same member (§12.2, §12.7). They are sent again every time the page is opened, and from every open tab. Both change `balance`. All balance changes for one member must be serialized: use one D1 `batch()` (runs as one transaction) with conditional updates (for example `… WHERE id=? AND tax_anchor IS ?`), or send them through a per-member Durable Object. Otherwise two requests can both read the old balance and one change is lost, or an assessment period is charged twice. **(high)**

---

## 2. Member fields

Every Member field that the screens in this document read or send. "Platform" means the standard Base44 record fields (CLI `routes/entities/entities-router.ts:100-128`: `id`, `created_by`, `created_by_id`, `created_date`, `updated_date`).

| Field | Inferred type | Read by (screen) | Written by | Evidence | Conf. |
|---|---|---|---|---|---|
| `id` | string | everywhere; sent as `member_id` | platform | `member_id:e.id` | high |
| `user_id` | string (`User.id`) | overview, to find "my card" | `enroll` | `Member.filter({user_id:s.id},{limit:1})` | high |
| `email` | string | `/signin` after a code lookup; directory search | `enroll` (from the signed-in user) | `` The vault opens with the Cap account on `,l.email,`.` `` and `Search name, email or member number` | medium (the field could also be joined from User) |
| `full_name` | string, 1–120 chars | card, directory, ranks tab ("Rank for …"), code lookup, sidebar alt text, admin transactions list | `enroll` | `children:e.full_name`, `n.full_name.slice(0,2).toUpperCase()` | high |
| `dob` | date `YYYY-MM-DD` | card: "Date of birth", "Age" | `enroll` | ``c=new Date(e.dob+`T00:00:00`)`` | high |
| `member_code` | string of exactly 13 digits | card ("Unique member number", bar pattern, PDF file name, "Use this card"), directory, "Your CAP code" after enrolment | `enroll` | ``"data-testid":`member-code`,children:e.member_code`` | high |
| `rank` | one of the 12 keys in §1.4; empty = resident | card badge, directory badge, ranks tab, rank counts, code lookup | `rank` (default at `enroll`) | `o=ry(e.rank)`, `` e.rank\|\|`resident` `` | high |
| `balance` | number (CAP, 2 decimals) | balance panel, renew button (≥ 50), assessment estimate, bank tab | `enroll`/`openingGrant`, `renew`, `orderCard`, `accrue`, `assess` (and `balance`, other spec) | `Number(e.balance)>=50`, `Number(e.balance).toLocaleString(…)` | high |
| `photo_url` | string or empty: a same-origin URL `https://<our host>/media/public/<key>` (review M6; imported photos are copied to R2 and rewritten to this layout, §15.6) | card portrait, directory, sidebar | `photo` | `` e.photo_url?(0,L.jsx)(`img`,{src:e.photo_url,…crossOrigin:`anonymous` `` | high (field); medium (URL layout) |
| `renewed_until` | date `YYYY-MM-DD` or empty | card "Expires", dues "Membership term" | `renew` | ``e.renewed_until?new Date(e.renewed_until+`T00:00:00`):W_(i,6)`` | high |
| `tax_anchor` | date `YYYY-MM-DD` or empty | dues "Next on", "awaiting collection" | `accrue`, `assess` | ``e?.tax_anchor?new Date(e.tax_anchor+`T00:00:00`):new Date(e?.created_date…)`` | high |
| `card_ordered_on` | date `YYYY-MM-DD` or empty | printed card panel ("Last issued …") | `orderCard` | `o=!!e.card_ordered_on`, ``py(new Date(e.card_ordered_on+`T00:00:00`))`` | high |
| `created_date` | ISO timestamp | card "Issued", default expiry, default assessment anchor | platform | `i=new Date(e.created_date)` | high |
| `updated_date`, `created_by`, `created_by_id` | platform | not read by these screens | platform | CLI `entities-router.ts:101-128` | high |
| *(our own)* `opening_granted_at` | ISO timestamp, or NULL = not yet granted | **not read by the UI** | `enroll` / `openingGrant`; set on every imported member | needed to make the grant one-time (§6). **A real column `members.opening_granted_at TEXT`** in the D1 schema: not a key in `extra` and not derived from the ledger (review I7 and M3 (a); `data-model.md` 3.1 and 6 add it). The guarded update in §12.2 needs a column it can test in `WHERE opening_granted_at IS NULL`. | low (our design); column decided |

**Money (review I14).** D1 stores every balance and amount as integer cents (`balance_cents`, `amount_cents`, …); responses send JSON decimal numbers with at most two decimals, as every other spec does. No action in this document receives a money amount from the client (the fees are server constants: 50, 80, 3%, 10,000), so there is nothing to parse here; any other spec that does parse one uses the strict rule `^-?\d+(\.\d{1,2})?$` and refuses anything else with 400. An `amount`/`fee` field sent to these actions is ignored. Assessment charges are rounded to whole cents the way the panel's estimate is (`Math.round(…*uy*100)/100`, §5.1), see §5.2 step 2. **(high** for the UI's number format; **low** for the storage, our design)

**Every action here that returns a member must return the full record**, never a partial one. The UI swaps the selected member for the returned object (`function h(e){e&&n?.id===e.id&&r(e),…}`, bundle @571555). A record without `dob` or `created_date` then crashes the card (§1.6). **(high)**

Related LedgerEntry fields the member's "Charge history" reads (bundle @461378): `member_id`, `kind`, `amount` (signed number), `balance_after`, `note`, `period`, `created_date`, `id`. Kinds with a label: ``var _y={tax:`Assessment`,renewal:`Renewal`,adjustment:`Adjustment`}``. Any other kind shows as "Charge". **(high)**

---

## 3. Member number (CAP code)

### 3.1 What the bundle shows

| Fact | Evidence | Conf. |
|---|---|---|
| It has 13 digits. | `unique 13-digit number` (bundle @428218); `Enter the last five digits of your 13-digit CAP code.` (@601961); `13 digits from your CAP card` (@599410) | high |
| Other screens strip non-digits and insist on 13. | ```let n=e.replace(/\D/g,``);if(n.length!==13){a(`Enter the 13-digit member number.`);return}``` (chat "Direct message a member", @619724); moderation ```e.target.value.replace(/\D/g,``).slice(0,13)``` | high |
| The **last five digits** are what members type to sign in with their card. | `String(d.member_code).slice(-5)`; `Sign in with the last five digits: `; input ```.replace(/\D/g,``).slice(0,5)```; button `disabled:r.length!==5` | high |
| The card's "Use this card" link carries the last five digits. | `` to:`/signin?digits=${String(e.member_code).slice(-5)}` `` | high |
| It is printed as-is, in monospace, with no spaces or grouping. | ``className:`truncate font-mono …`,"data-testid":`member-code`,children:e.member_code`` | high |
| The partner API example uses a 13-digit string. | `{ "member_code": "1234567890123", "change": -25, "note": "Order #1043" }` (@543009) | high |
| `String(e.member_code)` is used before slicing, so the old app may have stored it as a number. | `String(e.member_code).slice(-5)` | low |
| How the number is generated is **not** in the bundle (it was server code). "Your name is minted onto a 13-digit CAP code" is the only hint, and it reads like marketing copy. | `Your name is minted onto a 13-digit CAP code you sign in with.` | n/a (Q16) |
| Institutions get a separate 13-digit code (`institution_code`). | `A 13-digit code is issued on approval.` | high |

The bar pattern under the number is decoration, worked out from the digits in the browser; the backend does nothing for it (`cy`, bundle @458080: ```String(e||``).split(``).flatMap(e=>{let t=Number(e);return[1+t%3,1+(t+1)%2]})```). **(high)**

### 3.2 Rules for our generator

1. Store `member_code` as a **string of exactly 13 digits**. Make the first digit 1–9 so it survives anyone who treats it as a number. **(medium)**
2. It must be unique across members. **(high)**
3. **Its last five digits must also be unique across members.** `codeLogin.lookup` receives only those five digits (§12.10). If two cards shared them, the lookup could not tell them apart. **(medium-high)** This caps the registry at 100,000 cards. On import, check the existing data for clashes (Q17). Imported clashes are **kept as they are** (no number changes without the owner's OK); for those digits `codeLogin.lookup` answers 409 "matches more than one card" and the person signs in with email or Google instead (§12.10, review M8).
4. Generate random digits (for example with `crypto.getRandomValues`) and retry on any clash. Do not derive digits from the name or date of birth unless the owner asks (Q16). **(low)**
5. Never change a member's number after it is issued. It is printed on cards and used by partner sites and in chats. **(medium)**

---

## 4. Membership term and renewal

### 4.1 What the bundle shows

~~~js
// bundle @460722 (dues panel helpers)
function my(e){if(e?.renewed_until)return new Date(e.renewed_until+`T00:00:00`);let t=new Date(e?.created_date||Date.now()),n=new Date(t);return n.setMonth(n.getMonth()+6),n}
function hy(e){let t=my(e),n=Math.ceil((t.getTime()-Date.now())/864e5);return{due:t,days:n,state:n<0?`lapsed`:n<=14?`due`:`active`}}
var yy={active:{label:`In good standing`,…},due:{label:`Renewal due soon`,…},lapsed:{label:`Lapsed`,…}};
// bundle @454424 (card)
a=e.renewed_until?new Date(e.renewed_until+`T00:00:00`):W_(i,6) … [`Expires`,qv(a,oy)]
~~~

- **End of the term** = `renewed_until` if it is set, otherwise `created_date` + 6 months. **(high)**
- **Status badge**: more than 14 days left → "In good standing"; 0–14 days → "Renewal due soon"; past the end → "Lapsed". **(high)**
- Panel text (plural endings simplified): "Renews in N day(s) · 50 CAP", or "Lapsed N day(s) ago · renew to restore standing". **(high)**
- The **Renew — 50 CAP** button is disabled when the balance is under 50: `disabled:r||!h` with `h=Number(e.balance)>=50`, plus `` `Balance is below the `,50,` CAP renewal fee.` `` **(high)**
- The button is enabled at any time the balance allows, even with months left. Early renewal is allowed by the UI. **(high)**
- After a renewal the UI shows `Renewed through <renewed_until>.` and refreshes the ledger. **(high)**
- Nothing in the bundle changes what a lapsed member can do. "Lapsed" is only a label on this panel. **(medium)** (Q3)

**Two different "+6 months" functions.** The card uses date-fns `addMonths` (`W_`, bundle @430187), which stops at the end of a short month (31 Aug + 6 → 28 Feb). The dues panel uses plain `setMonth`, which rolls over (31 Aug + 6 → 3 Mar). For cards created on the 29th–31st, the two screens can show different end dates while `renewed_until` is empty. We recommend that `enroll` **writes `renewed_until` straight away** (created date + 6 months, end-of-month clamped like `W_`). Then both screens read the same stored date. The UI accepts this either way. **(low, our choice)** (Q23)

### 4.2 Renewal rules we will implement

1. Fee: 50 CAP from the member's own balance. Refuse with **409** if the balance is below 50 (review I15). **(high** that it is refused)
2. New end date: **6 months** added. If the term is still running, add to the current end date; if it has lapsed, start from today. **(low)** (Q1, Q2)
3. Store the new end as `renewed_until` (`YYYY-MM-DD`) and return the full Member. **(high)**
4. Write one LedgerEntry `kind: "renewal"`, `amount: -50`. **(medium)** The 50 CAP goes to the Cap Government treasury (Q5, assumed yes): one InstitutionEntry per renewal, in the same batch (§12.6, review M4).
5. No automatic renewal. The member, or an administrator, presses the button; staff who are not administrators are refused (§12.6, review I3). **(low)** (Q4, Q13)

---

## 5. Monthly assessment (3% every 30 days)

### 5.1 What the bundle shows

~~~js
// bundle @460495 and @461028
var uy=.03,dy=2592e6;
function gy(e){let t=e?.tax_anchor?new Date(e.tax_anchor+`T00:00:00`):new Date(e?.created_date||Date.now()),n=Math.max(0,Math.floor((Date.now()-t.getTime())/dy));return{overdue:n,next:new Date(t.getTime()+(n+1)*dy),estimate:Math.round(Math.max(0,Number(e?.balance)||0)*uy*100)/100}}
// bundle @463147 (panel)
`Membership renews for `,50,` CAP. A `,3,`% assessment is taken from the balance every 30 days.`
`Monthly assessment` … `3%` … [`Next on `,py(p.next),` · about `,fy(p.estimate),` CAP`]
p.overdue>0&&…[p.overdue,` period`,p.overdue===1?``:`s`,` awaiting collection`]
~~~

- The 30-day cycle starts at `tax_anchor` (date only), or at `created_date` when `tax_anchor` is empty. **(high)**
- **Periods due** = whole 30-day blocks since the anchor: `floor((now − anchor) / 30 days)`. **(high)**
- **Next on** = anchor + (periods due + 1) × 30 days. **(high)**
- **Estimate** = 3% of the balance (a negative balance counts as 0), rounded to cents. **(high)**
- When periods are due but not yet collected, the panel shows "N period(s) awaiting collection" in red. **(high)**
- Collection happens in two ways only: `accrue` for the member's own card when they open the overview, and `assess` for everybody when an administrator presses **Run assessments now**. **(high)** There is no timer in the bundle. Whether the old backend also had a schedule is unknown (Q9).

### 5.2 Collection rules we will implement (shared by `accrue` and `assess`)

For one member:

1. `anchor` = `tax_anchor` or the date part of `created_date`. `k` = floor((today − anchor) / 30 days). If `k` = 0, nothing is due. **(high)** Every member is included, whatever their rank or role (Q10). **(low)**
2. For each period i = 1…k: charge = round(max(0, balance) × 0.03, 2 decimals). Each charge is taken from the balance that is left after the previous one. **(low)** (Q7)
3. Write one LedgerEntry per period: `kind: "tax"` (shown as "Assessment"), `amount: −charge`, `balance_after`, `note` = `Monthly assessment (3%) — Cap Government` (so the admin Transactions list shows it as a payment to the Cap Government, §7; Q6 is assumed to be answered that way), and `period` = that period's dates as text (for example `2026-11-19 → 2026-12-18`). The charge history prints `note` first and `period` only when there is no note. **(medium** for `kind`; **low** for the texts.) Skip writing a line when the charge is 0, but still count the period as handled. **(low)**
4. Move `tax_anchor` forward by **k × 30 days**, keeping the original cycle. The UI expects "awaiting collection" to drop to 0 after a collection, and only this keeps "Next on" on the same cycle. **(medium)** (Q24)
5. Do steps 2–4 and step 6 in one transaction, and only if `tax_anchor` still has the value read in step 1. A second request at the same moment then finds nothing to do (§1.7). **(high)**
6. **Treasury line (review M4).** Where the assessed CAP goes (destroyed, or paid into the Cap Government treasury) is Q6. We assume the treasury, as for the other fees (§7). **(low)** In the same batch as steps 2–4: add the member's total for this collection (the sum of the k charges) to the `kind:"government"` Institution's `balance`, and write **one InstitutionEntry for this member for this collection**, never one per period: `{institution_id, institution_name (the treasury's name, copied), member_id, kind:"funding", amount:+total, balance_after, note:"Monthly assessment from <full_name>"}` (add ` — <k> periods` when k > 1). Write no InstitutionEntry when the total is 0. **(low** for the texts; **medium** that it must be one line per member and not per period.)

   Why one line per member: `assess` covers every member and every overdue period, and the Charters "Charter balance history" shows only the 8 newest lines (``InstitutionEntry.list({sort:`-created_date`,limit:8})``, bundle @549992). One line per period could write thousands of rows in one run. One summary line per `assess` run was the other option; we did not pick it, because it would not fit in the per-member batches of §12.8 step 4. A large `assess` run will still fill the Charters history with assessment lines; that is expected.

---

## 6. Opening grant (10,000 CAP)

What the bundle shows:

- `Your card opens with a 10,000 CAP balance; after that it's managed by your administrator.` (enrol form, bundle @428218). **(high)**
- The overview sends `openingGrant` with the member's own id on every load, and refreshes the balance and ledger only if the answer has `granted` set. **(high)**

So each member must get the 10,000 CAP **exactly once**, and `openingGrant` must be safe to call any number of times. **(high)**

Our design: **(low)**

- `enroll` creates the card **and** applies the grant in the same transaction: `balance = 10000`, one LedgerEntry `kind: "adjustment"`, `amount: 10000`, `note: "Opening balance"`, and sets the hidden marker `opening_granted_at`. The enrol response then already shows 10,000. This matters for administrators: their screen keeps the object returned by `enroll` as the selected card and would show 0 until reloaded.
- `openingGrant` is a safety net. If the marker is empty, it applies the same grant and answers `{granted:true}`. Otherwise it answers `{granted:false}` and changes nothing.
- **Import:** every member imported from Base44 must get `opening_granted_at` set during import, so nobody is paid twice (Q19). The marker is the `members.opening_granted_at` column (§2, review I7); the import checklist in `docs/specs/import.md` (review M9) must include this step.
- Whether the 10,000 comes out of the Cap Government treasury or is new money is Q11. We assume new money. In the admin "Transactions" list, a positive line without "Cap Government" in its note appears as "Registry office → Name" (`pE`, bundle @565920). **(high** for that display rule)

---

## 7. Printed card (80 CAP)

~~~js
// bundle @570284 (_E)
o=!!e.card_ordered_on; … Z.functions.invoke(`portalAction`,{action:`orderCard`,member_id:e.id}); … t?.(n)
o?`Card on record`:`Printed member card`
o?`Last issued ${py(new Date(e.card_ordered_on+`T00:00:00`))} · restore for ${gE.card} CAP`:`Order a printed card for ${gE.card} CAP`,` · the fee goes to the Cap Government.`
n?`Charging…`:o?`Restore card — ${gE.card} CAP`:`Order card — ${gE.card} CAP`
~~~

- Ordering and re-ordering ("restore") cost the same: 80 CAP. **(high)**
- "The fee goes to the Cap Government." The Cap Government is the Institution with `kind: "government"`; its balance is shown as "Government treasury" (bundle @543312 ``government:{label:`Cap Government`…}``, and `` u?`Government treasury`:`Institutional balance` ``). So the 80 CAP should be added to that institution's balance. **(medium)**
- The admin "Transactions" list shows a line as "Member → Cap Government" only if its `note` contains "cap government" (``/cap government/i.test(r)?{from:t,to:`Cap Government`,label:r}``, bundle @565920). So the ledger note for this fee must contain the words "Cap Government". **(medium)**
- The button is never disabled for a low balance, so the server must refuse (409, §12.3) when the balance is below 80. **(high)**
- The panel is drawn for whichever card is on screen, with no admin or owner flag passed in (`` p&&(0,L.jsx)(_E,{member:p,onChange:h},`card-`+p.id) ``, bundle @575941). So a Treasurer viewing another member also sees the button; the server refuses them (§12.3, review I3).
- Nothing in the bundle shows that an order is passed to anyone for printing (Q12).

---

## 8. Photo upload

~~~js
// bundle @451634 / @451649 (ty)
var ey=5242880;function ty({member:e,onChange:t}){…!a.type.startsWith(`image/`)){o(`Choose an image file.`);return}if(a.size>ey){o(`Keep the photo under 5 MB.`);return}i(!0);try{let{file_url:n}=await Z.integrations.Core.UploadPublicFile({file:a});await Z.functions.invoke(`portalAction`,{action:`photo`,member_id:e.id,photo_url:n}),t?.()}catch(e){let t=e?.response?.data;o(t?.error||t?.message||e.message||`Could not save that photo.`)}…
r?`Saving photo…`:e.photo_url?`Replace photo`:`Upload your photo`
~~~

Two calls, in this order:

1. **Upload:** `POST /api/apps/6ac421a97b16077abb520671/integration-endpoints/Core/UploadPublicFile`, `multipart/form-data` with one part `file` (SDK `modules/integrations.js:43-68`). The answer goes through the unwrapping client, so the UI reads `file_url` straight from the JSON body: return `{ "file_url": "https://<our host>/media/public/<key>" }` (contract I1 layout, review M6). (The CLI emulator only implements `Core/UploadFile` with the same `{file_url}` answer, CLI `routes/integrations.ts:56-66`.) **(high)**
   - Upload errors become a `Base44Error`, which has no `.response`. The UI then shows `e.message`, which the SDK takes from `data.error.message || data.message || data.detail` (SDK `utils/axios-client.js:238`). So an upload error body **must contain `message`** (the `src/compat/errors.ts` helper does). **(high)**
   - The browser already stops non-images and files over 5 MB. The server should check again: an `image/*` type, at most 5 MB. **(medium)** (Base44's own limit was 50 MB, CLI `routes/integrations.ts:30-32`.)
   - Store the file in R2 under a random key (keep the extension) and serve it from our own origin at **`GET`/`HEAD /media/public/<key>`**, the layout every spec uses (contract §5 file-serving routes, review M6). `/media/*` is in the Worker's `run_worker_first` list (with `/api/*`, `/functions/*`, `/ws-user-apps/*`, `/parties/*`), so the SPA fallback never answers it with `index.html`. **(medium** for the layout, our design)
   - **CORS (corrected, review W3 and I24).** The card draws the photo with `` crossOrigin:`anonymous` `` (`` src:e.photo_url,alt:`${e.full_name} portrait`,crossOrigin:`anonymous` ``, bundle @455966). That makes the browser fetch it in CORS mode, and `Access-Control-Allow-Origin` is needed **only when the image URL is cross-origin**. Our `/media/public/<key>` URL is same-origin, so it loads and is drawn into the PDF without the header. **(high)** We still send `Access-Control-Allow-Origin: *` on `/media/public/*` (keep the header). It covers photo URLs that reach this route from another origin, for example an absolute URL saved under another of our host names (the `workers.dev` address, or an older domain that now points at this Worker). **(low**, a safety choice) Imported photos that still live on the old file host are copied into R2 and rewritten (§15.6), because that host may not send the header. Without the header, a **cross-origin** photo would not load at all and the PDF download could not include it. **(high)**
2. **Save:** `portalAction` `photo` with `member_id` and that `photo_url` (§12.4).

After saving, the UI ignores the answer and only refreshes its caches (`t?.()`). An administrator looking at a member they picked keeps seeing the old photo until they pick the member again. The original app behaves the same way; the backend cannot fix it. **(high)**

---

## 9. Ranks

- `Twelve ranks, from Resident to Founder. Ranks are conferred by an administrator — each carries its own standing in the registry.` (bundle @531709). **(high)**
- The **Assign rank** dropdown appears only for administrators, and only when a member is on screen: ``t&&e&&…(FT,{"aria-label":`Assign rank`…})``, with `HT` called as `{member:p,admin:d,…}` (`d` = role admin). **(high)**
- The options are the 12 keys, shown as `Tier I · Founder` … `Tier XII · Resident`. **(high)**
- Administrators also see how many members hold each rank. This comes from the entity call ``Member.aggregate({groupBy:`rank`})``, which expects `{rows:[{rank, count}]}`. An empty rank counts as resident: `` let n=e.rank||`resident` ``. **(high)**
- New members start as **Resident**, the rank described as "Newly enrolled". **(medium)**

---

## 10. Member directory (roster)

- Shown only to staff: `f&&(0,L.jsx)(lE,{selected:n,onSelect:e=>{r(e),a(!1)}})` (bundle @571555). **(high)**
- Search box `Search name, email or member number`; rank filter `All ranks` plus the 12 ranks; paging with **First page** and **Next members**. **(high)**
- Clicking an entry makes it the member on screen, so the directory entry is shown as the **full** card, balance, dues and printed-card panels. Directory items must therefore be **full Member records** (§2). **(high)**
- It runs again on every keystroke (``queryKey:[`directory`,n,i,o]``, no delay), and is refreshed after nearly every change on the page. It must be fast. **(high)**

---

## 11. Screens and texts (useful for test scripts)

### 11.1 `/signin`: "Sign in" tab

| Element | Text / behaviour | Evidence (bundle @601961) |
|---|---|---|
| Heading | `CAP` + ` / Registry`, `Member sign in`, `Sign in with your card` | verbatim (split across elements) |
| Hint | `Enter the last five digits of your 13-digit CAP code.` | verbatim |
| Input | label `Last five digits`, digits only, max 5, placeholder `•••••`; pre-filled from `?digits=` | ```(new URLSearchParams(window.location.search).get(`digits`)\|\|``).replace(/\D/g,``).slice(0,5)``` |
| Button | `Unlock my vault` (disabled unless exactly 5 digits); while waiting `Checking your card…` | verbatim |
| Success box | `Card verified`, the full name, rank title, `•••••` + the five digits | `l.full_name`, `S?.title\|\|l.rank` |
| …signed in | button `Enter the vault` → goes to `/` | ``onClick:()=>e(`/`)`` |
| …signed out | `This card is yours. The vault opens with the Cap account on <email>.`, `Continue with Google`, `Sign in with email instead` | ``Z.auth.loginWithProvider(`google`,`/`)`` |
| Footer | `Your card code is checked against the registry, never stored in the browser.` | verbatim |

### 11.2 `/signin`: "Open a card" tab

| Element | Text / behaviour |
|---|---|
| Heading | `Open your card`, `Your name is minted onto a 13-digit CAP code you sign in with.` |
| Inputs | `Full name` (placeholder `Wes Farance`), `Date of birth` (date). **Neither is marked required and there is no length limit**, so empty or long values reach the server. |
| Button | `Issue my CAP code`; while waiting `Minting your code…` |
| Signed out | the press shows `Sign in to the Cap first, then open your card.` without calling the server; hint `A card is issued to a Cap account, so sign in first.` and Google / email sign-in |
| Success box | `Your CAP code`, the 13 digits, `Sign in with the last five digits: <last 5>`, button `Sign in with it now` (switches to the Sign in tab with the digits filled in) |
| Error | red box with the server's `error`, or `Could not open a card.` |

### 11.3 Overview (`/`)

| Panel | Who sees it | Texts |
|---|---|---|
| Enrol form `V_` (@428218) | a user without a card who is not an administrator; or an administrator who pressed `Create my member card` | `Your identity starts here.`, `Full legal name`, `Date of birth`, button `Create my member card` / `Issuing your card…`, `This is a registry card, not a government-issued ID.` |
| Staff bar | staff | `Select a member to view their card, rank, and balance.` / `Viewing <name>`; `My member card` (staff with a card) or `Create my member card` / `Cancel` (administrator without a card) |
| **CAP member card** `sy` (@454424) | the member on screen | `CAP member card`, photo or placeholder, full name, rank title and `Tier <roman>`, `Access card · present at any Cap office`, `Date of birth`, `Age`, `Issued`, `Expires` (format `MMM d, yyyy`), `Unique member number`, bar pattern |
| Card buttons | the member on screen | `Download card PDF` (everyone); `Upload your photo` / `Replace photo` (the card's owner and administrators only: `canEdit:m\|\|d`); `Use this card` (link to `/signin?digits=<last 5>`) |
| Balance panel `ly` | the member on screen | `Cap Cash balance`; `Edit balance` for staff (action `balance`, other spec) |
| **Dues & assessments** `by` (@463147) | the member on screen | see §4 and §5; `Run assessments now` for administrators only |
| **Printed member card** `_E` (@570284) | the member on screen | see §7 |
| **Member directory** `lE` (@555378) | staff | see §10 |

### 11.4 Download card PDF (no backend call)

~~~js
// bundle @450709 ($v)
let[{default:n},{jsPDF:r}]=await Promise.all([Qv(()=>import(`./html2canvas-DxPZQtJP.js`)…),Qv(()=>import(`./jspdf.es.min-BdvvnCut.js`),__vite__mapDeps([0,1]))]);await document.fonts.ready;let i=await n(e.current,{scale:2,backgroundColor:null}),a=148*i.height/i.width,o=new r({orientation:148>=a?`landscape`:`portrait`,unit:`mm`,format:[148,a]});o.addImage(i.toDataURL(`image/png`),`PNG`,0,0,148,a),o.save(`CAP-member-card-${t}.pdf`)}catch{a(`Unable to download your card. Please try again.`)}
~~~

The PDF is made entirely in the browser: a picture of the card, 148 mm wide, saved as `CAP-member-card-<member_code>.pdf`. The Worker's only jobs are: **(high)**

- serve the lazily loaded files `assets/html2canvas-DxPZQtJP.js`, `assets/jspdf.es.min-BdvvnCut.js` and `assets/typeof-B5XbjTb1.js` (`__vite__mapDeps` lists `["assets/jspdf.es.min-BdvvnCut.js","assets/typeof-B5XbjTb1.js"]`), plus whatever those import (`purify.es-BlAnjfs_.js`, `index.es-CwEb_SBr.js` are in `public/assets/`), as JavaScript;
- serve member photos same-origin from `/media/public/<key>`, and send `Access-Control-Allow-Origin: *` as well (§8). A same-origin photo needs no header; a cross-origin photo without it is missing from the card and from the PDF.

---

## 12. Action specifications

### 12.1 `portalAction.enroll`

- **Called from:** (a) the overview enrol form `V_` ("Create my member card"), shown to a signed-in user without a card, and to an administrator who pressed "Create my member card"; on submit. (b) `/signin` → "Open a card" tab → "Issue my CAP code"; on submit, only if signed in.
- **Request:**

  | Field | Type | Source |
  |---|---|---|
  | `action` | `"enroll"` | constant |
  | `full_name` | string | form field `full_name` (required, max 120) in `V_`; free text box in `/signin` (not required, no limit) |
  | `dob` | string `YYYY-MM-DD` | `<input type=date>`; `V_` limits it to 1900-01-01 … today; `/signin` does not |

- **Response used by UI:** the new **Member record**, in full. `V_` passes it to `g(e)`: `h(e)` (refresh caches), and for administrators `r(e)`, which puts the new card on screen at once. `/signin` reads `data.member_code` (and `data.error`, see below).
- **UI error handling:** `V_`: red text `e.response?.data?.error||e.message` under the form. `/signin`: red box with `e?.response?.data?.error||e.message||'Could not open a card.'`; it also shows `data.error` if a 200 answer carries one (we never do that, §1.2).
- **Behaviour (inferred):**
  1. Require a signed-in user; otherwise 401 `{"error":"Sign in to the Cap first, then open your card."}` **(high)**: the UI needs a Cap account (`A card is issued to a Cap account, so sign in first.`).
  2. Trim `full_name`; require 1–120 characters, otherwise 400 (malformed input, review I15). **(medium)** (120 is the main form's limit.)
  3. Require `dob` to be a real calendar date `YYYY-MM-DD` between 1900-01-01 and today, otherwise 400. **(medium)** This is also what keeps the card from crashing (§1.6). No minimum age is shown (Q20).
  4. One card per account. If a Member with this `user_id` (the Better Auth `user.id`, §1.3) exists, answer 409 `{"error":"You already have a member card."}` and create nothing. **(medium** that it is one per account: the overview finds "my card" with `Member.filter({user_id:s.id},{limit:1})`; **low** for refusing rather than showing the existing code, Q15).
  5. Generate `member_code` (§3.2), retrying until neither the full number nor its last five digits are already in use (imported clashes included).
  6. Create the Member: `user_id` = caller's id, `email` = caller's email, `full_name`, `dob`, `member_code`, `rank: "resident"`, `photo_url: null`, `card_ordered_on: null`, `tax_anchor: null`, `renewed_until` = created + 6 months (§4.1, low, Q23), plus the opening grant (§6): `balance: 10000`, ledger line, `opening_granted_at`.
  7. Return the full record with `id` and `created_date`.
- **Who may call it:** any signed-in user, administrators included, **for themselves only**. Neither screen can create a card for someone else. **(high)**
- **Side effects:** Member created; LedgerEntry `{member_id, kind:"adjustment", amount:10000, balance_after:10000, note:"Opening balance"}` (low: kind and note are our choice).
- **Evidence:**

  ~~~js
  // bundle @428218 (V_)
  let{data:t}=await Z.functions.invoke(`portalAction`,{action:`enroll`,full_name:r.get(`full_name`),dob:r.get(`dob`)});e(t)}catch(e){i(e.response?.data?.error||e.message)}
  (0,L.jsx)($,{name:`full_name`,required:!0,maxLength:120,className:`mt-2`,placeholder:`Enter your full name`})
  (0,L.jsx)($,{name:`dob`,type:`date`,required:!0,min:`1900-01-01`,max:new Date().toISOString().slice(0,10),className:`mt-2`})
  // bundle @601961 (QE)
  async function x(e){if(e.preventDefault(),m(``),!v){m(`Sign in to the Cap first, then open your card.`);return}g(`create`);try{let{data:e}=await Z.functions.invoke(`portalAction`,{action:`enroll`,full_name:a,dob:s});if(e?.error){m(e.error);return}f(e)}catch(e){m(e?.response?.data?.error||e.message||`Could not open a card.`)}
  // bundle @571555 (vE)
  function g(e){h(e),a(!1),d&&r(e)} … i||!d&&!c?(0,L.jsx)(V_,{onComplete:g})
  ~~~

- **Open questions:** Q15 (second card), Q16 (number meaning), Q20 (minimum age), Q23 (storing the end date).

### 12.2 `portalAction.openingGrant`

- **Called from:** overview `vE`, in an effect that runs whenever the signed-in user's own card id becomes known: each page load, for each tab. Sent at the same time as `accrue`. Never for a member picked in the directory.
- **Request:** `{ action: "openingGrant", member_id: <own Member.id> }`.
- **Response used by UI:** only `data.granted`. If truthy, the UI refreshes `self`, `ledger` and `directory`.
- **UI error handling:** none. Errors are silently ignored (`.catch(()=>{})`).
- **Behaviour (inferred):** see §6. Load the member; if `opening_granted_at` is set, return `{granted:false}`. Otherwise, in one transaction and only if the marker is still empty (`UPDATE members SET … WHERE id = ? AND opening_granted_at IS NULL`, on the `opening_granted_at` column, review I7): `balance += 10000`, write the ledger line, set the marker; return `{granted:true, amount:10000, balance:<new>}` (the extra fields are unused but harmless). **(high** that it must be one-time and repeat-safe; **low** for the mechanism.)
- **Who may call it:** the UI only sends the caller's own card. Server: the card's owner or an administrator; anyone else gets 403. **(medium)**
- **Side effects:** at most once per member: Member `balance`, `opening_granted_at`; LedgerEntry `kind:"adjustment"`, `+10000`, note "Opening balance". **(low)**
- **Evidence:**

  ~~~js
  // bundle @571555 (vE)
  Z.functions.invoke(`portalAction`,{action:`openingGrant`,member_id:c.id}).then(({data:t})=>{e&&t?.granted&&(o.invalidateQueries({queryKey:[`self`]}),o.invalidateQueries({queryKey:[`ledger`]}),o.invalidateQueries({queryKey:[`directory`]}))}).catch(()=>{})
  // bundle @428218
  Your card opens with a 10,000 CAP balance; after that it's managed by your administrator.
  ~~~

- **Open questions:** Q11 (source of the money), Q19 (imported members).

### 12.3 `portalAction.orderCard`

- **Called from:** the **Printed member card** panel (`_E`) under the member on screen; button `Order card — 80 CAP` or `Restore card — 80 CAP`; on click.
- **Request:** `{ action: "orderCard", member_id: <Member.id of the card on screen> }`. This can be another member's card when staff are viewing it; the server then refuses unless the caller is an administrator (step 2).
- **Response used by UI:** the updated **Member record** (full). It goes to `h(n)`, which replaces the selected member when the ids match. The panel then reads `card_ordered_on`.
- **UI error handling:** red text `e.response?.data?.error||e.message` under the button; the button shows `Charging…` while waiting.
- **Behaviour (inferred):**
  1. Load the member; 400 if `member_id` is missing or not a string, 404 if no such member.
  2. The caller must be **the card's owner or an administrator**; otherwise 403 `{"error":"Only the card's owner or an administrator can order a printed card."}` (review I3; the wording is ours). This is checked before the balance.
  3. If `balance < 80`, answer **409** `{"error":"The balance is below the 80 CAP card fee."}` (review I15). **(high** that a check is needed; the wording is ours).
  4. In one transaction: `balance −= 80`; LedgerEntry `{kind:"card", amount:−80, balance_after, note:"Printed member card — paid to the Cap Government"}`; add 80 to the `kind:"government"` Institution's `balance` and write one InstitutionEntry `{institution_id, institution_name, member_id, kind:"funding", amount:+80, balance_after, note:"Card fee from <full_name>"}` (other spec); set `card_ordered_on` = today (`YYYY-MM-DD`). **(medium** for the fee going to the government and the note wording that the Transactions list needs; **low** for kind `card`, which the charge history will show as "Charge".)
  5. If no government institution exists yet, create one named "Cap Government" (`kind:"government"`) in the same transaction, as `institutions-and-partner-api.md` §4.1 specifies. If several exist, use the newest, which is the one the Institutions screen shows as "Government treasury". **(low)**
  6. Return the full Member.
- **Who may call it:** the UI shows the button to whoever is looking at the card: the owner, staff looking at another member, and administrators (`` p&&(0,L.jsx)(_E,{member:p,onChange:h},`card-`+p.id) ``, no gate, bundle @575941). **Server: the card's owner or an administrator only.** A Treasurer or higher who is not an administrator is refused, because the fee is taken from the other member's money; the refusal shows as the red text under the button. **(medium)** (Q13 = consolidated Q46; review I3, which resolves the conflict with `data-model.md` 7.3 and Q4.)
- **Side effects:** Member `balance`, `card_ordered_on`; LedgerEntry (−80); Institution (government) `balance` +80; InstitutionEntry.
- **Evidence:**

  ~~~js
  // bundle @570213 / @570284
  var gE={start:20,join:1,stageView:3e4,promotion:250,boost:300,card:80};function _E({member:e,onChange:t}){let[n,r]=(0,_.useState)(!1),[i,a]=(0,_.useState)(``),o=!!e.card_ordered_on;async function s(){r(!0),a(``);try{let{data:n}=await Z.functions.invoke(`portalAction`,{action:`orderCard`,member_id:e.id});t?.(n)}catch(e){a(e.response?.data?.error||e.message)}
  `Order a printed card for ${gE.card} CAP`,` · the fee goes to the Cap Government.`
  // bundle @565920 (admin Transactions list)
  function pE(e,t){let n=Number(e.amount)||0,r=e.note||``;return/cap government/i.test(r)?{from:t,to:`Cap Government`,label:r}:…
  // bundle @575941 (vE render): dues and printed-card panels for whichever card is on screen, no extra gate
  p&&(0,L.jsx)(by,{member:p,admin:d,onChange:h},`dues-`+p.id),p&&(0,L.jsx)(_E,{member:p,onChange:h},`card-`+p.id)
  ~~~

- **Open questions:** Q12 (who prints the card), Q13 (ordering for others), Q14 (negative balances).

### 12.4 `portalAction.photo`

- **Called from:** the card's `Upload your photo` / `Replace photo` button (`ty`), after `Core.UploadPublicFile` succeeded (§8). Shown only to the card's owner and administrators.
- **Request:** `{ action: "photo", member_id: <Member.id>, photo_url: <file_url from the upload> }`.
- **Response used by UI:** nothing. The UI calls `t?.()` with no argument and refreshes caches. We return the full Member anyway.
- **UI error handling:** red text `t?.error||t?.message||e.message||'Could not save that photo.'` where `t = e.response.data`.
- **Behaviour (inferred):**
  1. Load the member; 404 if missing.
  2. Check the caller is the owner or an administrator; otherwise 403. **(high** for the UI gate, `canEdit:m||d`.)
  3. Accept only a URL that our own upload endpoint issued: `https://<our host>/media/public/<key>` (or the root-relative `/media/public/<key>`), where `<key>` is an object we stored. Refuse other URLs with 400. This stops anyone pointing a card at an arbitrary site. **(low**, a safety choice; the UI only ever sends our own `file_url`.)
  4. Set `photo_url`; optionally delete the previous file from R2. Return the Member.
- **Who may call it:** owner or administrator (same as the UI). Staff who are not administrators may not. **(high)**
- **Side effects:** Member `photo_url`. No ledger line.
- **Evidence:**

  ~~~js
  // bundle @451649 (ty) — see §8 for the full snippet
  let{file_url:n}=await Z.integrations.Core.UploadPublicFile({file:a});await Z.functions.invoke(`portalAction`,{action:`photo`,member_id:e.id,photo_url:n}),t?.()
  // bundle @454424 (sy) and @571555 (vE)
  t&&(0,L.jsx)(ty,{member:e,onChange:n}) … (0,L.jsx)(sy,{member:p,canEdit:m||d,onChange:h})
  ~~~

- **Open questions:** none.

### 12.5 `portalAction.rank`

- **Called from:** Ranks tab (`HT`), the `Assign rank` dropdown ("Rank for <full_name>"), when an administrator picks a new rank.
- **Request:** `{ action: "rank", member_id: <Member.id on screen>, rank: <one of the 12 keys> }`.
- **Response used by UI:** the updated **Member record** (full). Passed to `h(n)`, which replaces the selected member, so the dropdown and the "Assigned" / "Your rank" highlight move to the new rank.
- **UI error handling:** small red text `e.response?.data?.error||e.message` under the dropdown; the dropdown is disabled while saving.
- **Behaviour (inferred):**
  1. Caller must be an administrator (`User.role === 'admin'`); otherwise 403 `{"error":"Ranks are conferred by an administrator."}` **(high)**
  2. `rank` must be one of the 12 keys in §1.4; otherwise 400. **(high)**
  3. Load the member (404 if missing), set `rank`, return the full record. **(high)**
  4. No fee and no ledger line. **(medium)** Other parts of the app read the rank (chat area access, staff gate), so the change takes effect for them at once, **except open call rooms**: a CallRoom Durable Object checked access when the member joined or started listening and keeps that answer until told to check again (step 5).
  5. **Push a CallRoom recheck (review M2).** After the D1 write has committed, call `env.CALL_ROOM.get(env.CALL_ROOM.idFromName(areaId)).recheck({ member_id })` on the CallRoom Durable Object of **every public chat area** (`CallRoom.md` §9.4, row `portalAction` `rank`; rank changes are rare administrator actions). Rank does not open or close private areas or direct chats, so those are skipped. The list may be narrowed to areas whose `rank_min` level lies above the lower of the old and new levels and at most the higher one, the only areas where the rank test changes. A lower rank can put the member below an area's minimum rank (or outside its one-rank stage-pass gap): the DO drops them from the call with a reason (consolidated Q91). A higher rank can grant access: the DO turns that member's silent presence listener on (`CallRoom.md` §9.3, review M7). Run it with `ctx.waitUntil`: a failed or slow notification must not fail or undo the rank change (`CallRoom.md` §9.4 rule 5). **(low**, our design; nothing in the bundle shows it.)
- **Who may call it:** administrators only. Rank alone never lets anyone assign ranks, Founder included. **(high** for the UI; Q21 for the owner's intent.)
- **Side effects:** Member `rank`; `recheck({member_id})` pushed to the CallRoom DO of each public chat area (step 5).
- **Evidence:**

  ~~~js
  // bundle @531709 (HT)
  async function u(t){a(!0),s(``);try{let{data:n}=await Z.functions.invoke(`portalAction`,{action:`rank`,member_id:e.id,rank:t});r(n)}catch(e){s(e.response?.data?.error||e.message)}finally{a(!1)}}
  `Twelve ranks, from Resident to Founder. Ranks are conferred by an administrator — each carries its own standing in the registry.`
  t&&e&&(0,L.jsxs)(`div`,{className:`w-full sm:w-64`,children:[(0,L.jsxs)(`p`,{…children:[`Rank for `,e.full_name]}),(0,L.jsxs)(NT,{value:c.key,onValueChange:u,disabled:i,children:[(0,L.jsx)(FT,{"aria-label":`Assign rank`,…
  // bundle @571555
  e===`ranks`?(0,L.jsx)(HT,{member:p,admin:d,isSelf:m,onChange:h})
  // bundle @612403 (chat "open an area" form): areas carry a minimum rank taken from the same ladder, which is why a rank change can end call access
  (0,L.jsx)(`select`,{"aria-label":`Minimum rank`,name:`rank_min`,defaultValue:`resident`,…children:ny.slice().reverse().map(e=>(0
  ~~~

- **Open questions:** Q21.

### 12.6 `portalAction.renew`

- **Called from:** **Dues & assessments** panel (`by`), button `Renew — 50 CAP` under "Membership term", for the member on screen; on click. Disabled when that member's balance is under 50.
- **Request:** `{ action: "renew", member_id: <Member.id on screen> }`.
- **Response used by UI:** the updated **Member record** (full). The UI reads `data.renewed_until` (`YYYY-MM-DD`) for `Renewed through <MMM d, yyyy>.`, passes the record to `n(t)`, and refreshes `ledger`, `self` and `directory`.
- **UI error handling:** red text (`role="alert"`) `e.response?.data?.error||e.message` under the panel; button shows `Renewing…`.
- **Behaviour (inferred):** see §4.2.
  1. Load the member (400 if `member_id` is missing or not a string, 404 if no such member).
  2. The caller must be **the card's owner or an administrator**; otherwise 403 `{"error":"Only the card's owner or an administrator can renew this membership."}` (review I3; the wording is ours). This is checked before the balance.
  3. `balance < 50` → **409** `{"error":"Balance is below the 50 CAP renewal fee."}` (the same wording as the UI; status per review I15). **(high)**
  4. `base` = current end of term (`renewed_until`, or created + 6 months). If `base` is in the past, `base` = today. New `renewed_until` = `base` + 6 months (end-of-month clamped). **(low)** (Q1, Q2)
  5. In one transaction (one D1 `batch()`): `balance −= 50`; LedgerEntry `{kind:"renewal", amount:−50, balance_after, note:"Membership renewal through <date> — Cap Government"}`; set `renewed_until`; and, since the fee goes to the treasury (Q5, assumed yes), add 50 to the government Institution's `balance` and write **one InstitutionEntry for this renewal** `{institution_id, institution_name, member_id, kind:"funding", amount:+50, balance_after, note:"Renewal fee from <full_name>"}`, creating the government institution first if it is missing, as in §12.3 (review M4). The balance update and the treasury line are never written in separate batches. **(medium** for the treasury line; **low** for the note.)
  6. Return the full Member.
- **Who may call it:** the UI shows the button to whoever is looking at the card (owner, staff, administrator): `by` is drawn for the card on screen and gets only the `admin` flag, which controls `Run assessments now`, not `Renew` (`` p&&(0,L.jsx)(by,{member:p,admin:d,onChange:h},`dues-`+p.id) ``, bundle @575941). **Server: the card's owner or an administrator only**; a Treasurer or higher who is not an administrator is refused, because renewing spends the other member's money. The refusal shows in the panel's red `role="alert"` text. **(medium)** (Q13 = consolidated Q46; review I3.)
- **Side effects:** Member `balance`, `renewed_until`; LedgerEntry `renewal`; government Institution `balance` +50; one InstitutionEntry `funding`.
- **Evidence:**

  ~~~js
  // bundle @463147 (by)
  h=Number(e.balance)>=50; … async function v(){i(!0),c(``),u(``);try{let{data:t}=await Z.functions.invoke(`portalAction`,{action:`renew`,member_id:e.id});n(t),u(`Renewed through `+py(new Date(t.renewed_until+`T00:00:00`))+`.`),g()}catch(e){c(e.response?.data?.error||e.message)}finally{i(!1)}}
  (0,L.jsx)(Q,{size:`sm`,onClick:v,disabled:r||!h,children:r?`Renewing…`:`Renew — 50 CAP`}),!h&&(0,L.jsxs)(`p`,{…children:[`Balance is below the `,50,` CAP renewal fee.`]})
  // bundle @461310
  var _y={tax:`Assessment`,renewal:`Renewal`,adjustment:`Adjustment`}
  ~~~

- **Open questions:** Q1, Q2, Q3, Q4, Q5, Q13.

### 12.7 `portalAction.accrue`

- **Called from:** overview `vE`, the same effect as `openingGrant`, with the signed-in user's **own** card id, on every page load. Never for a member picked in the directory.
- **Request:** `{ action: "accrue", member_id: <own Member.id> }`.
- **Response used by UI:** only `data.charges`. If truthy, the UI refreshes `self`, `ledger` and `directory`. Return `{ charges: <number of periods collected>, total: <CAP collected> }`. `charges` must be the **number 0** when nothing was due; an empty list `[]` would count as true and cause a needless refresh. **(medium** that `charges` is a count, by analogy with `assess`.)
- **UI error handling:** none (`.catch(()=>{})`).
- **Behaviour (inferred):** collect this member's overdue assessment periods by the rules in §5.2, and nothing else. It does not renew memberships or touch other members. **(medium)** It runs very often, so when nothing is due it should do one read and no writes.
- **Who may call it:** the card's owner or an administrator; anyone else 403. **(medium)**
- **Side effects:** for each period due: LedgerEntry `kind:"tax"`; Member `balance` and `tax_anchor`. For the collection as a whole: the government Institution's `balance` + the collected total, and **one InstitutionEntry `funding` for this member** (none when the total is 0), all in the same batch as the member's lines (§5.2 step 6, review M4; Q6 assumed "treasury").
- **Evidence:**

  ~~~js
  // bundle @571555 (vE)
  if(!c?.id)return;let e=!0;return Z.functions.invoke(`portalAction`,{action:`accrue`,member_id:c.id}).then(({data:t})=>{e&&t?.charges&&(o.invalidateQueries({queryKey:[`self`]}),o.invalidateQueries({queryKey:[`ledger`]}),o.invalidateQueries({queryKey:[`directory`]}))}).catch(()=>{}),
  ~~~

- **Note for staff screens:** when staff look at another member, only that member's own visit (or **Run assessments now**) collects their periods. Until then the panel shows "N periods awaiting collection". This is expected. **(high)**
- **Open questions:** Q6, Q7, Q9, Q24.

### 12.8 `portalAction.assess`

- **Called from:** **Dues & assessments** panel, button `Run assessments now` (shown only to administrators, `by` gets `admin:d`); on click. It works on everyone, whichever member is on screen.
- **Request:** `{ action: "assess" }` (no other fields).
- **Response used by UI:** `data.charges` (number of assessment periods collected, across all members), `data.total` (CAP collected), `data.members` (number of members charged). Message (plural endings simplified): "N assessment period(s) collected X CAP from M member(s).", or `No assessments were due.` when `charges` is 0. After that the UI re-reads the member on screen with `Member.get` (see the note below) and refreshes `ledger`, `self` and `directory`.
- **UI error handling:** red text `e.response?.data?.error||e.message`; button shows `Assessing…` with a spinning icon.
- **Behaviour (inferred):**
  1. Caller must be an administrator; otherwise 403. **(high** for the UI gate; Q8 asks whether Treasurers should also be able to.)
  2. For every member whose anchor is 30 days old or more, apply §5.2. **(high** for "every member", since the answer counts members.)
  3. Answer `{charges, total, members}`, with `total` rounded to cents and `members` = members with at least one period handled. **(medium)**
  4. Work through members in chunks (for example a D1 `batch()` per member). Each member's collection is atomic and repeat-safe, so a timeout part-way can simply be re-run. **(high)** Each member's batch includes that member's treasury credit and **one InstitutionEntry for that member** (§5.2 step 6, review M4), so a run over N charged members writes at most N InstitutionEntry lines, however many periods each had overdue. There is no separate summary line for the run.
- **Who may call it:** administrators only. **(high** for the UI.)
- **Side effects:** as `accrue`, for many members: per charged member, k LedgerEntry `tax` lines, one treasury credit and one InstitutionEntry.
- **Evidence:**

  ~~~js
  // bundle @463147 (by)
  async function y(){o(!0),c(``),u(``);try{let{data:t}=await Z.functions.invoke(`portalAction`,{action:`assess`});if(u(t.charges?`${t.charges} assessment period${t.charges===1?``:`s`} collected ${fy(t.total)} CAP from ${t.members} member${t.members===1?``:`s`}.`:`No assessments were due.`),g(),e){let{data:t}=await Z.entities.Member.get(e.id);n(t)}}catch(e){c(e.response?.data?.error||e.message)}finally{o(!1)}}
  t&&(0,L.jsx)(`div`,{className:`mt-auto pt-5`,children:(0,L.jsxs)(Q,{size:`sm`,variant:`outline`,onClick:y,disabled:a,children:[…,a?`Assessing…`:`Run assessments now`]})})
  // bundle @571555
  (0,L.jsx)(by,{member:p,admin:d,onChange:h},`dues-`+p.id)
  ~~~

- **Note on `Member.get`:** entity answers are unwrapped by the SDK (SDK `utils/axios-client.js:234`, `return response.data;`), so `let{data:t}=await Z.entities.Member.get(e.id)` reads a field called `data` from the Member record and gets `undefined`. `n(undefined)` then does nothing except refresh caches. **`GET …/entities/Member/{id}` must return the plain record, as Base44 does** (CLI `entities-router.ts:135-160`); do not wrap it to "fix" this. **(high)**
- **Open questions:** Q6, Q7, Q8, Q9, Q24.

### 12.9 `portalAction.roster`

- **Called from:** **Member directory** (`lE`) on the overview, shown to staff. Runs when the panel appears, on every keystroke in the search box, on every rank filter change, on **Next members** / **First page**, and whenever the `directory` cache is refreshed (after enrol, renew, rank, photo, balance changes, accrue and grant).
- **Request:**

  | Field | Type | Source |
  |---|---|---|
  | `action` | `"roster"` | constant |
  | `search` | string, may be `""` | search box, raw (not trimmed) |
  | `rank` | `"all"` or one of the 12 keys | rank filter |
  | `cursor` | string, `""` for the first page | the previous answer's `next_cursor` |

- **Response used by UI:** `{ items: Member[], has_more: boolean, next_cursor: string|null }`. Each item: `id`, `full_name` (required, the UI does `n.full_name.slice(0,2)` when there is no photo), `member_code`, `rank`, `photo_url`, plus every other field in §2, because the picked item is shown as the full card (`dob`, `created_date`, `balance`, `renewed_until`, `tax_anchor`, `card_ordered_on`). **(high)**
- **UI error handling:** red text `u.response?.data?.error||u.message` in place of the list. Empty results: `No matching members` / `Try another name, member number or rank.` when a search or filter is set, otherwise `Your registry is ready for its first member` / `Members appear here after signing in and creating their card.`
- **Behaviour (inferred):**
  1. Caller must be staff (administrator, or own rank Treasurer or higher); otherwise 403. The list holds dates of birth, emails and balances. **(high)**
  2. `search` (trimmed, case-insensitive): match when `full_name` or `email` contains it, or when `member_code` contains its digits. Empty = no filter. **(medium)** (placeholder `Search name, email or member number`)
  3. `rank = "all"` → no filter; otherwise exact match. Treat an empty rank as `resident`, as the rest of the UI does. **(medium)**
  4. Order and page size are not in the bundle. We will use newest card first, 30 per page (Q18). `next_cursor` is an opaque string (for example base64 of the last `created_date` + `id`); `has_more` is true when another page exists. **(low)**
- **Who may call it:** staff. **(high)**
- **Side effects:** none (read only).
- **Evidence:**

  ~~~js
  // bundle @555378 (lE)
  {data:c,isLoading:l,error:u}=wo({queryKey:[`directory`,n,i,o],queryFn:async()=>(await Z.functions.invoke(`portalAction`,{action:`roster`,search:n,rank:i,cursor:o||``})).data})
  placeholder:`Search name, email or member number`,value:n,onChange:e=>{r(e.target.value),s(null)}
  (0,L.jsx)(BT,{value:`all`,children:`All ranks`}),ny.map(e=>(0,L.jsx)(BT,{value:e.key,children:e.title},e.key))
  u?(0,L.jsx)(`p`,{className:`text-destructive`,children:u.response?.data?.error||u.message}):c?.items?.length?…c.items.map(n=>(0,L.jsxs)(`button`,{onClick:()=>t(n),…
  (o||c?.has_more)&&…o&&(0,L.jsx)(Q,{…onClick:()=>s(null),children:`First page`}),c?.has_more&&(0,L.jsx)(Q,{…onClick:()=>s(c.next_cursor),children:`Next members`})
  // bundle @571555
  f&&(0,L.jsx)(lE,{selected:n,onSelect:e=>{r(e),a(!1)}})
  ~~~

- **Open questions:** Q18.

### 12.10 `codeLogin.lookup`

- **Called from:** `/signin` → **Sign in** tab → `Unlock my vault`, after five digits are typed (or pre-filled from `?digits=`, which the card's `Use this card` link and the `Sign in with it now` button set). It may be called by a signed-out visitor.
- **Path:** `POST /api/apps/6ac421a97b16077abb520671/functions/codeLogin`.
- **Request:** `{ action: "lookup", digits: "<exactly 5 digits>" }`. The UI strips non-digits and allows only 5.
- **Response used by UI:** `{ member: { full_name, rank, email } }`. The UI keeps `data.member` and shows `member.full_name`, the title of `member.rank` (or the raw value if unknown), and `member.email` (signed-out case only). Nothing else is read. **(high)**
- **UI error handling:** red box with `e?.response?.data?.error||e.message||'That code could not be checked.'`
- **Behaviour (inferred):**
  1. Do **not** require sign-in: `/signin` is a public page and the call is made before the page checks whether the visitor is signed in. **(high)**
  2. `digits` must be exactly 5 digits; otherwise 400 `{"error":"Enter the last five digits of your 13-digit CAP code."}` **(high** for the check; the wording is the page's own hint.) Review I21 makes `auth.md` §5.13 use this same text.
  3. Find the Members whose `member_code` ends with those digits (look up the indexed `code_tail`, §15.7). **(medium)**
     - **None** → 404 `{"error":"No card matches those digits."}` (our wording).
     - **Exactly one** → step 4.
     - **More than one** → **409** `{"error":"Those digits match more than one card. Sign in with email or Google instead."}` (review M8; the same answer in `auth.md` §5.13). New cards never share their last five digits (§3.2 rule 3), so this happens only for clashes already present in the imported data, which we keep and report to the owner (Q17 = consolidated Q18). Never pick one of the matching cards: that would show one person's name and email to another. The UI shows the text in its red box (`e?.response?.data?.error||e.message||…`); email and Google sign-in (`/login`) still work for that person. **(medium** that it must be refused; **low** for the wording.)
  4. Return only `{member:{full_name, rank, email}}`, never the full record (no number, date of birth or balance). **(medium)**
  5. **It does not sign anyone in** and issues no token. A signed-in visitor just goes on to `/`; a signed-out visitor is told which account to sign in with. **(high)**
  6. Rate-limit by IP (for example with a Durable Object or the Workers rate-limiting binding). Five digits are only 100,000 combinations, and each hit shows a name and an email. **(medium**, a safety choice; the limits are ours.) Whether to show the full email is Q22.
- **Who may call it:** anyone, signed in or not.
- **Status codes:** 200 one match; 400 malformed digits; 404 no match; 409 several matches; 429 when the rate limit is hit (step 6).
- **Side effects:** none.
- **Evidence:**

  ~~~js
  // bundle @601961 (QE)
  [r,i]=(0,_.useState)(()=>(new URLSearchParams(window.location.search).get(`digits`)||``).replace(/\D/g,``).slice(0,5))
  (0,_.useEffect)(()=>{Z.auth.isAuthenticated().then(y).catch(()=>y(!1))},[]);async function b(e){e.preventDefault(),m(``),u(null),g(`code`);try{let{data:e}=await Z.functions.invoke(`codeLogin`,{action:`lookup`,digits:r});u(e.member)}catch(e){m(e?.response?.data?.error||e.message||`That code could not be checked.`)}finally{g(``)}}
  disabled:r.length!==5||h===`code`
  `Card verified` … l.full_name … S?.title||l.rank … [`•••••`,r]
  `This card is yours. The vault opens with the Cap account on `,l.email,`.`
  `Your card code is checked against the registry, never stored in the browser.`
  ~~~

- **Open questions:** Q17, Q22.

---

## 13. Ledger lines written by these actions

| Action | `kind` | `amount` | `note` (our wording) | Money goes to | Conf. |
|---|---|---|---|---|---|
| `enroll` / `openingGrant` | `adjustment` (shown "Adjustment") | `+10000` | `Opening balance` | — (new money, Q11) | low |
| `renew` | `renewal` (shown "Renewal") | `−50` | `Membership renewal through <date> — Cap Government` | Cap Government treasury (Q5): one InstitutionEntry per renewal | kind medium, rest low |
| `accrue` / `assess` | `tax` (shown "Assessment") | `−3%` of balance, per period | `Monthly assessment (3%) — Cap Government`; `period` = `<start> → <end>` | Cap Government treasury (Q6): **one InstitutionEntry per member per collection** (sum of that member's periods), not per period | kind medium, rest low |
| `orderCard` | `card` (shown "Charge") | `−80` | `Printed member card — paid to the Cap Government` | Cap Government treasury: one InstitutionEntry per order | fee high; destination medium; kind low |
| `photo`, `rank`, `roster`, `codeLogin.lookup` | — | — | — | — | high |

Every line stores `member_id`, `balance_after` (the balance just after the line) and `created_date`. The charge history shows the 8 newest lines for a member (``LedgerEntry.filter({member_id:e},{sort:`-created_date`,limit:8})``). It prints `note`, or `period` if there is no note, or the date. **(high)**

When a fee is credited to the Cap Government, also add to that Institution's `balance` and write an InstitutionEntry (`kind:"funding"`; kinds shown: ``var rE={funding:`Funding`,spending:`Spending`,adjustment:`Adjustment`}``, bundle @548318). Details are in `institutions-and-partner-api.md`. **(medium)**

**Treasury lines, decided (review M4).** The Charters "Charter balance history" shows each line as `institution_name` (or the kind label), `note` (or the date) and the signed amount, and only the 8 newest (`` children:e.institution_name||rE[e.kind]}),(0,L.jsx)(`p`,{…children:e.note||py(new Date(e.created_date))} ``, bundle @548919; `` InstitutionEntry.list({sort:`-created_date`,limit:8}) ``, bundle @549992). So:

| Action | InstitutionEntry lines | `amount` | `note` (our wording) |
|---|---|---|---|
| `orderCard` | 1 per order | `+80` | `Card fee from <full_name>` |
| `renew` | 1 per renewal | `+50` | `Renewal fee from <full_name>` |
| `accrue` | 1 per collection for that member (0 if the total is 0) | `+` sum of the k charges | `Monthly assessment from <full_name>` (+ ` — <k> periods` when k > 1) |
| `assess` | 1 per charged member per run (0 for members whose total is 0) | as `accrue` | as `accrue` |
| `enroll` / `openingGrant` | none (new money, Q11) | — | — |

Every line has `member_id` = the payer, `institution_name` = the treasury's name copied at write time, and `balance_after` = the treasury's balance just after this credit. Each line is written **in the same D1 batch** as the member's balance update and LedgerEntry line(s), never later. Compute `balance_after` inside the batch (for example `INSERT … SELECT balance_cents FROM institutions WHERE id = ?` after the `UPDATE`), not from a value read before it, because another member's fee can land in between. **(medium** for one line per member per collection; **low** for the notes.)

**One shared helper (review M1).** `orderCard` and `renew` use the same server helper as the chat fees: `chargeFee(db, { member, feeCents, ledgerKind, ledgerNote, treasuryNote, extra })` (`chatAction.md` §1.3; `institutions-and-partner-api.md` §4.1). It builds one batch: the guarded LedgerEntry insert (`… WHERE balance_cents >= :fee`), the member debit, "create the government institution if missing", the treasury credit and the InstitutionEntry, then the action's own writes in `extra` (`card_ordered_on`, or `renewed_until`). If the guard matched no row, the action answers its own **409** text (§12.3 step 3, §12.6 step 3). `accrue` and `assess` use a variant of the same helper that writes k LedgerEntry lines (one per period, §5.2 step 3), the `tax_anchor` move guarded by its old value, and **one** treasury credit plus **one** InstitutionEntry for the total. A fee line never changes `institution_holdings`: a fee is not a deposit, so it cannot be withdrawn (`institutions-and-partner-api.md` §4.1).

---

## 14. Entity reads these screens depend on (not `portalAction`, but needed)

| Call (bundle) | HTTP | Must return | Who |
|---|---|---|---|
| `Z.auth.me()` | `GET …/entities/User/me` | the user with `id`, `email`, `role` | signed-in user |
| `Member.filter({user_id:s.id},{limit:1})` → `.items[0]` | `GET …/entities/Member/v2/list?q={"user_id":…}&limit=1` (SDK `modules/entities.js:93`) | `{items:[…], next_cursor, has_more}` (SDK `modules/entities.types.d.ts:97-102`). A plain array would make `.items[0]` throw. | the owner (read rules must let users read their own card) |
| `Member.get(id)` | `GET …/entities/Member/{id}` | the plain record (§12.8 note) | admin |
| `Member.aggregate({groupBy:'rank'})` | `POST …/entities/Member/aggregate` | `{rows:[{rank,count}]}` | admin (ranks tab) |
| `LedgerEntry.filter({member_id},{sort:'-created_date',limit:8})` | `GET …/entities/LedgerEntry/v2/list` | `{items:[…]}` | the owner, staff viewing a member, admin |

Entity error bodies must contain `message`, because entity errors reach the UI as `Base44Error.message` (SDK `utils/axios-client.js:238`).

---

## 15. Implementation notes for the Worker

1. **One code path per balance change.** `enroll` (grant), `openingGrant`, `renew`, `orderCard`, `accrue` and `assess` each read the balance, compute, and write the balance, the ledger line(s), the treasury credit and its InstitutionEntry in **one D1 `batch()`**, guarded by a condition on the value they read (`balance`, `tax_anchor` or `opening_granted_at`). If the guard fails, re-read and retry once. Alternative: one Durable Object per member that owns its balance. Fees go through the shared `chargeFee` helper (§13, review M1); the treasury writes one InstitutionEntry per member per collection (§13, review M4). (§1.7)
2. **Always return full Member records** from `enroll`, `renew`, `orderCard`, `rank` and `photo`, and full records in `roster.items`. (§2)
3. **Validate dates on the way in and on import.** Store `dob`, `renewed_until`, `tax_anchor` and `card_ordered_on` as `YYYY-MM-DD`. (§1.6)
4. **Photos:** served by the Worker from R2 at `GET`/`HEAD /media/public/<key>` (same origin; `/media/*` is in `run_worker_first`), with the right `Content-Type` and, as well, `Access-Control-Allow-Origin: *`; `UploadPublicFile` returns `{file_url: "https://<our host>/media/public/<key>"}`; errors carry `message`. (§8, review M6 and W3)
5. **Assets:** the PDF button loads `html2canvas-DxPZQtJP.js`, `jspdf.es.min-BdvvnCut.js` and `typeof-B5XbjTb1.js` (and their imports) from `/assets/` on demand. Make sure the asset handler serves them and does not fall back to `index.html`. (§11.4)
6. **Import from Base44:** keep `member_code`, `created_date`, `renewed_until`, `tax_anchor`, `card_ordered_on` and `rank` exactly as they are. Keep each `user_id` as it is: Base44 user ids become the Better Auth user ids (review I10). Set the `opening_granted_at` column on every imported member (review I7). Copy photos into R2 and rewrite `photo_url` to `https://<our host>/media/public/<key>`, since the old file host may stop serving them and may not send the CORS header. Check whether two imported codes share their last five digits; keep such numbers unchanged, send the owner the list, and let `codeLogin.lookup` answer 409 for those digits (§12.10). (Q17, Q19) These steps belong in the single import checklist `docs/specs/import.md` (review M9).
7. **`codeLogin.lookup`** is public and needs rate limiting. Index the last five digits (for example a generated column `code_tail`) so the lookup and the uniqueness check are cheap. The index must **not** be unique, because imported clashes are kept (§12.10); enforce uniqueness for new cards in `enroll` instead.
8. **`roster`** is called on every keystroke: index `full_name`, `email`, `member_code`, `rank`, `created_date`; cap `search` length (for example 100 characters).
9. **`rank`** pushes `recheck({member_id})` to the CallRoom DOs of the public chat areas after its write, in `ctx.waitUntil` (§12.5 step 5, review M2).

---

## 16. Open questions for the app owner

Each question says what we will do if we don't hear back.

1. **Q1.** When a member pays 50 CAP to renew, how much longer does their membership last? *We will assume 6 months, the same as the first term.* (= consolidated Q26)
2. **Q2.** If someone renews early, is the extra time added to the current end date, or counted from the day they renew? And if their membership has already lapsed? *We will add it to the current end date; for a lapsed membership we will count from the renewal day.* (= consolidated Q27)
3. **Q3.** Does anything happen to a member whose membership has lapsed (for example losing access to chats, the bank, or their rank), or is "Lapsed" only a label? *We will treat it as a label only.* (= consolidated Q28)
4. **Q4.** Should memberships renew by themselves when the balance allows, or only when someone presses "Renew — 50 CAP"? *Only when the button is pressed.* (= consolidated Q29)
5. **Q5.** Where does the 50 CAP renewal fee go: into the Cap Government treasury, or does it simply disappear? *Into the Cap Government treasury, like the card fee, with one treasury line per renewal.* (= consolidated Q37)
6. **Q6.** Where does the 3% monthly assessment go: into the Cap Government treasury, or does it simply disappear? *Into the Cap Government treasury, with one treasury line per member per collection.* (= consolidated Q37)
7. **Q7.** If several 30-day periods were missed (the member didn't log in), should each period take 3% of what is left after the previous one, or 3% of today's balance for every period? *3% of what is left after the previous period, as if each had been collected on time.* (= consolidated Q30)
8. **Q8.** Should only administrators be able to press "Run assessments now", or also members ranked Treasurer and above (the Treasurer's description says they "levy assessments")? *Administrators only, as the screen shows today.* (= consolidated Q31)
9. **Q9.** Should assessments also be collected automatically (for example once a day) for members who never log in? Today they are only collected when the member opens their page or an administrator presses the button. *We will keep it as it is: no automatic schedule.* (= consolidated Q32)
10. **Q10.** Do the 3% assessment and the 50 CAP renewal apply to every card, including administrators' and high-ranking members' own cards, or are some people exempt? *Everyone pays; nobody is exempt.* (= consolidated Q33)
11. **Q11.** Is the 10,000 CAP opening balance new money, or is it paid out of the Cap Government treasury? *New money; the treasury is not touched.* (= consolidated Q38)
12. **Q12.** When someone orders a printed card (80 CAP), does anyone need to be told so that the card is actually printed and handed over? If so, who, and how (email, a list for administrators)? *Nobody is told; we only record the date and take the fee.* (= consolidated Q22)
13. **Q13.** The screens let Treasurers and higher (and administrators) press "Renew" and "Order card" on **another** member's card, and the fee is then taken from that member's balance. Is that intended? *No: only the card's owner or an administrator may renew or order a card; a Treasurer or higher who is not an administrator sees a refusal (review I3; this spec had first assumed yes, `data-model.md` Q4 assumed no).* (= consolidated Q46)
14. **Q14.** May a member's balance ever go below zero, for example to pay a fee? *No: a fee is refused if the balance is too low.* (= consolidated Q35)
15. **Q15.** If someone who already has a card presses "Issue my CAP code" again, should we refuse, or show them their existing code? *We will refuse with "You already have a member card."* (= consolidated Q16)
16. **Q16.** Does the 13-digit number mean anything (a prefix, a year, a check digit, letters of the name), or is it just random? *Random digits, never starting with 0.* (= consolidated Q17)
17. **Q17.** Members sign in with only the **last five digits** of their number, so no two cards can share them. That allows up to 100,000 cards. Is that enough? And if two existing cards already share their last five digits, may we issue one of them a new number? *Yes, it is enough. New cards get unused last-five digits. For existing clashes the sign-in page says the code matches more than one card and asks the person to use email or Google (§12.10); we send you the list and change no number without your OK.* (= consolidated Q18)
18. **Q18.** How many members should the directory show per page, and in what order (newest first, or by name)? *30 per page, newest first.* (= consolidated Q24)
19. **Q19.** Did every existing member already receive their 10,000 CAP opening balance on the old site? *Yes, so nobody imported from the old site will receive it again.* (= consolidated Q39)
20. **Q20.** Is there a minimum age for opening a card? The form accepts any date of birth from 1900 to today. *No minimum age.* (= consolidated Q19)
21. **Q21.** Should anyone besides administrators (for example a Founder or Governor) be able to change members' ranks? *No, administrators only, as the screen says.* (= consolidated Q23)
22. **Q22.** When someone types the last five digits on the sign-in page, it shows the cardholder's name and email address, even to a visitor who is not signed in. Is it OK to show the full email, or should we hide part of it (like `w•••@gmail.com`)? *We will hide part of it, and limit how many tries one visitor can make.* (= consolidated Q21; the try limit is consolidated Q13)
23. **Q23.** The "Expires" date on the card and the "Membership term" date on the dues panel can differ by a day or two for cards opened on the 29th–31st of a month. May we store each card's end date when it is opened, so both always agree? *Yes.* (= consolidated Q20)
24. **Q24.** If an assessment is collected late (say on day 40), should the next one still fall on the original 30-day schedule (day 60), or 30 days after the late collection (day 70)? *On the original schedule (day 60).* (= consolidated Q34)

---

## 17. What could not be determined from the bundle

- How the old server generated member numbers (§3), and whether it checked the last-five-digit clash.
- Whether the old `enroll` set the opening balance itself or left it to `openingGrant`, and how it remembered that a grant was given. The UI reads no field for it (§6).
- The exact length of a renewal and its starting point (§4.2).
- Where renewal and assessment money went, the exact `kind`, `note` and `period` texts the old server wrote, and whether multiple missed periods were compounded (§5, §13).
- The directory's page size, order and search rules (§12.9).
- The exact error messages of the old server. All error texts in this document are ours, except where marked as the UI's own wording.
- Whether the old backend collected assessments on a schedule in addition to `accrue` and `assess`.
