# Cap Vault backend: HTTP contract

Reconciled with docs/specs/_coverage-review.md (conflicts I1, I2, I3, I11, I12, I13, I14, I15, I16, I17, I18, I22, I24, gaps M5, M6, fixes W2).

This file says what our Cloudflare Worker must answer so that the compiled
Base44 front end works without changes. It covers entities, realtime,
integrations (file uploads), backend functions (at the wire level) and the
app-level endpoints. Auth endpoints (login, register, OTP, `User/me`) and actors
(`CallRoom`) are **out of scope**. Other specs cover them, and this file only
points to them.

## 0. Sources and conventions

| Source | Path | Used for |
|---|---|---|
| Compiled app bundle (one line, about 650 KB) | `public/assets/index-DzLh3DQ7.js` | What the UI sends and reads. Cited as **bundle @offset**, the character offset of the snippet. |
| `@base44/sdk` 0.8.67 (MIT) | `…/ref/sdk/package/dist/…` | The exact HTTP requests the SDK sends. Cited as **SDK file:line**. |
| Base44 CLI 0.3.13 dev server (MIT) | `…/ref/cli/src/cli/dev/dev-server/…` | Reference server-side request and response shapes. Cited as **CLI file:line**. |

- `…/ref` stands for `/tmp/claude-0/s/817804629367/scratchpad/ref`.
- The bundle embeds the same SDK build: its entity handler `Xp`
  (bundle @335646) matches SDK `modules/entities.js:58-199`, and its client
  factory `p_` (bundle @411426) matches SDK `client.js:63-392`.
- The confidence of inferred rules is marked **(high)**, **(medium)** or **(low)**.
- Owner-facing questions are collected in **§9 Open questions** and referred to as **Q1…Q10**.
  Each one also names its number in the review's merged list
  (`docs/specs/_coverage-review.md` §4, "consolidated Q1…Q119"), for example
  "(= consolidated Q98)". The numbers in this file are not changed.
- `APP` below always means the app id `6ac421a97b16077abb520671`.

---

## 1. How the bundle creates the SDK client

The client variable `Z` is built once, when the module loads:

```js
// bundle @414851
var m_={...(!(typeof window>`u`)&&new URLSearchParams(window.location.search).get(`clear_access_token`)===`true`
  &&(window.localStorage.removeItem(`base44_access_token`),window.localStorage.removeItem(`token`)),
  {appId:`6ac421a97b16077abb520671`,token:$p(),functionsVersion:`prod`,appBaseUrl:void 0})},
  {appId:h_,token:g_,functionsVersion:__,appBaseUrl:v_}=m_,
  Z=f_({appId:h_,token:g_,functionsVersion:__,serverUrl:``,appBaseUrl:v_});
```

`f_` is the SDK's `createClient` (`function f_(e){return p_(e,{sendBuildCommit:!0})}`, bundle @411377, which equals SDK `client.js:60-62`).

| Setting | Value in this build | Where it comes from | Confidence |
|---|---|---|---|
| `appId` | `6ac421a97b16077abb520671` | String literal baked in at build time. No URL parameter or `localStorage` lookup. | high |
| `token` | `$p()` | SDK `getAccessToken()` (bundle @338743, SDK `utils/auth-utils.js:37-75`). It reads URL param `?access_token=` first. If that is present, it saves the token to `localStorage.base44_access_token` **and** `localStorage.token`, then strips the param from the URL with `history.replaceState`. Otherwise it reads `localStorage.base44_access_token`. Before that, `?clear_access_token=true` deletes both keys. | high |
| `functionsVersion` | `prod` | Literal. It becomes the header `Base44-Functions-Version: prod` on function calls (SDK `client.js:105-110`). | high |
| `appBaseUrl` | `undefined`, normalised to `""` | Literal `void 0`. SDK `client.js:67`. Only auth redirects use it (auth spec). | high |
| `serverUrl` | `""` (empty) | Literal in the `f_({...serverUrl:``})` call. Every API base URL becomes `${""}/api` = **same-origin `/api`** (SDK `client.js:111-123`). The socket.io client connects to the page origin. The actors host falls back to `window.location.origin` (`l_`, bundle @411037, called as `l_(n, window.location?.origin)`). | high |
| `requiresAuth` | not passed, so `false` | SDK `client.js:65`. No automatic login redirect. | high |
| `analytics` | not passed, so enabled in principle | `public/index.html` contains `<meta name="base44-analytics" content="off">`, and the SDK then turns analytics into a no-op (SDK `modules/analytics.js:157-165`, bundle `bp()` @328648). | high |
| `options.onError`, `headers` | not passed | No global error hook and no extra headers. | high |
| Build commit | `f41c85ae5e47d18181233f3d94b440e51250ddb0` | `` function vm(){try{return`f41c85ae…`}catch{return}} `` (bundle @348752). It is sent as the `X-Base44-Build` header (SDK `utils/build-commit.js`, `client.js:84-98`). | high |

Consequences for the Worker:

- Every SDK call goes to **`https://<our host>/api/...`**. We serve the
  frontend and the API from one origin, so the app never sends a CORS
  preflight. **(high)**
- There are no `import.meta.env` lookups left at runtime (`grep -c VITE_` on
  the bundle gives 0). The usual Base44 template reads `app_id`,
  `server_url`, `functions_version` and `from_url`; this build reads none of
  them. Only `access_token` and `clear_access_token` matter. **(high for this
  build; the remark about the usual template is from general Base44 knowledge,
  not from these files: medium)**
- The SDK also re-applies a stored token right after creation:
  `` if(typeof window<`u`){let e=a||$p();e&&k.setToken(e)} `` (bundle @412667,
  SDK `client.js:173-178`). After a login the auth module calls
  `setToken`, which updates both axios clients (SDK `modules/auth.js:189-213`).

---

## 2. Common request headers, response unwrapping, error shapes

### 2.1 Headers sent on every API call

The SDK has two axios clients. `S` serves entities, integrations and app
calls. `C` serves functions.

| Header | `S` (entities, integrations, app) | `C` (functions) | Value |
|---|---|---|---|
| `Accept` | yes | yes | `application/json` |
| `Content-Type` | `application/json`. Uploads use `multipart/form-data; boundary=…`, set by the browser (axios removes the explicit value for `FormData`). | `application/json` | |
| `X-App-Id` | yes | yes | `6ac421a97b16077abb520671` |
| `X-Base44-Build` | yes | yes | `f41c85ae5e47d18181233f3d94b440e51250ddb0` |
| `Base44-Functions-Version` | no | yes | `prod` |
| `Authorization` | `Bearer <token>` when a token exists | same | |
| `X-Base44-Anonymous-Id` | only when no `Authorization` | same | A random id, kept in memory per tab while analytics is off (SDK `modules/analytics.js:480-498`). |
| `X-Origin-URL` | yes | yes | `window.location.href` |

Evidence:

```js
// bundle @334040 (= SDK utils/axios-client.js:159-186)
function Gp({baseURL:e,headers:t={},token:n,interceptResponses:r=!0,onError:i}){let a=Xf.create({baseURL:e,
 headers:{"Content-Type":`application/json`,Accept:`application/json`,...t}});return n&&(a.defaults.headers.common.Authorization=`Bearer ${n}`),
 a.interceptors.request.use(t=>{typeof window<`u`&&(window.location&&t.headers.set(`X-Origin-URL`,window.location.href),
 t.headers.get(`Authorization`)||t.headers.set(`X-Base44-Anonymous-Id`,Up()));...
// bundle @411426 (= SDK client.js:94-123)
v={...g?{}:_,...d,"X-App-Id":String(r)}, ... x=u?{...v,"Base44-Functions-Version":u}:v,
S=Gp({baseURL:`${n}/api`,headers:v,token:a,...}), C=Gp({baseURL:`${n}/api`,headers:x,token:a,interceptResponses:!1,...})
```

Server rules:
- Only `Authorization` identifies the caller. Do **not** require any other
  header. We may reject a request whose `X-App-Id` is present and differs from
  `APP`. **(high)**
- A missing or invalid token on a signed-in-only route gives **401**. Token
  validation itself is defined in the auth spec.
- Query strings are built by axios's encoder, which keeps `:`, `$` and `,`
  as they are and turns spaces into `+`:
  ``encodeURIComponent(e).replace(/%3A/gi,`:`).replace(/%24/g,`$`).replace(/%2C/gi,`,`).replace(/%20/g,`+`)``
  (bundle, axios `Mu`). Decode with `URLSearchParams`, which handles `+`.
  **(high)**

### 2.2 Response unwrapping

| Client | What the caller gets on 2xx | Evidence |
|---|---|---|
| `S` (entities, integrations, app) | **The response body itself** (`return e.data`). Never wrap entity records in `{data: …}`. | bundle @334040 `r&&a.interceptors.response.use(e=>{…return e.data}`, SDK `utils/axios-client.js:216-234` |
| `C` (functions) | **The full axios response.** The UI reads `.data` (`let{data:t}=await Z.functions.invoke(…)`). The function's JSON body is `response.data`; Base44 adds no wrapper. | `interceptResponses:!1` (SDK `client.js:117-123`) |

### 2.3 Error shapes

**Entities, integrations and app calls throw `Base44Error`:**

```js
// bundle @334040 (= SDK utils/axios-client.js:235-246)
e=>{let n=e.response?.data,r=new Wp(n?.error?.message||n?.message||n?.detail||e.message,e.response?.status,
  n?.error?.code??n?.code??…`x-base44-connector-error`…,n,e);return i?.(r),Promise.reject(r)}
```

- `err.message` is the first non-empty value of `body.error.message`,
  `body.message`, `body.detail`, or axios's own text ("Request failed with status code 403").
- `err.status` is the HTTP status, `err.code` is `body.error.code ?? body.code`,
  and `err.data` is the whole body.
- A `Base44Error` has **no `.response`**. UI handlers written as
  `e.response?.data?.error||e.message` therefore fall through to
  `e.message` for entity and integration failures. Example: the TrustedSite
  create handler `o(e.response?.data?.error||e.message)` (bundle @540065).
  So for these routes the **`message` field is what the person sees**.
  **(high)**

**Functions (`Z.functions.invoke`) throw the raw `AxiosError`.** Almost every
call site reads `e.response?.data?.error` (some fall back to
`e.response.data.message`), and the chat retry helper also reads
`e.response.status`. The exceptions: `accrue` and `openingGrant` swallow
errors (`.catch(()=>{})`), and `setStagePass` has no handler at all (§6.2).

**Recommended error body for every `/api` route (high):**

```json
{ "error": "Readable sentence for the person.", "message": "Readable sentence for the person.", "code": "FORBIDDEN" }
```

The `error` string serves the function screens. The `message` string serves
the entity and integration screens: a string `error` has no `.message`, so the
SDK moves on to `message`.

Status codes the UI reacts to:

| Status / body | Where | UI reaction | Evidence |
|---|---|---|---|
| 401 / 403 on `User/me` | auth provider | "auth required" state (auth spec) | bundle @418049 `` (e.status===401||e.status===403)&&u({type:`auth_required`… `` |
| 403 + `data.extra_data.reason` on public-settings | auth provider | `auth_required` / `user_not_registered` screens | bundle @418049, see §7 |
| 429, 502, 503, 504, or error text matching `/rate limit\|too many requests\|service unavailable/i` | chat Studio and moderation actions only | retried up to 3 tries, waiting 6 s between tries, then "The registry is busy right now…" | ``var uD=6e3,dD=e=>{let t=e?.response?.status…return t===429\|\|t===502\|\|t===503\|\|t===504\|\|/rate limit…/i.test(n)};async function fD(e,t=3)`` (bundle @631926) |
| any query failure | every `useQuery` | retried once (React Query default `retry:1`) | ``var To=new oo({defaultOptions:{queries:{refetchOnWindowFocus:!1,retry:1}}})`` (bundle @246553) |

Use the usual statuses: 400 bad input, 401 not signed in, 403 not allowed,
404 not found, 409 conflict, 413 file too large, 429 rate limited, 500 internal
error. **(medium; only 401/403/429/5xx change UI behaviour)**

Two of these are fixed for every spec (review I15, decided): **409** for
"not enough CAP" (a fee, transfer or partner change the balance cannot
cover), and **400** for malformed input (a missing field, a bad money
string, an unknown enum value). Any non-2xx shows the same red text, so the
choice is cosmetic, but one rule keeps the specs and tests in step.

**Do not return 200 with `{error}` for business failures.** One screen
tolerates it: the `/signin` enroll checks ``if(e?.error){m(e.error);return}``
(bundle @602790). But the main-page enroll passes the body straight to
`onComplete`, which would select a fake member (bundle @428218). **(high)**

### 2.4 Record format (entities)

- Records are **flat JSON objects**. The built-in fields are `id`,
  `created_date`, `updated_date`, `created_by` (email) and `created_by_id`,
  followed by the schema fields (CLI `routes/entities/entities-router.ts:100-129`).
  The CLI's RLS code notes that records "are stored flat"
  (`db/rls.ts:10-14`). **(high)**
- **Keep the ids from the Base44 export unchanged.** Records point at each
  other by id: `member_id`, `area_id`, `user_id`, `institution_id`,
  `request_id`, `document_id`, `promotion_id`. **(high)**
- **Timestamps.** The UI parses every timestamp with `new Date(x)` and sorts
  chat by `new Date(a.created_date)-new Date(b.created_date)` (bundle @623167).
  The CLI stores generic entities in ISO form with `Z`
  (`entities-router.ts:208,324`), but stores `User` timestamps in the
  Base44 "naive" form `new Date().toISOString().replace("Z","000")`, for
  example `2026-12-19T02:19:00.123000` (CLI `utils.ts:17-18`,
  `db/database.ts:49`). A browser reads a naive string as *local* time.
  Emit **ISO-8601 UTC with `Z`** everywhere, and convert imported naive
  timestamps by treating them as UTC, so that formats never mix. **(medium:
  which form the live data uses can only be checked in the export)**
- **Date-only fields** (`renewed_until`, `tax_anchor`) must be `YYYY-MM-DD`.
  The UI appends ``+`T00:00:00` `` (``new Date(e.renewed_until+`T00:00:00`)``,
  bundle @454539; ``e.tax_anchor+`T00:00:00` ``, bundle @461072). **(high)**
- Numbers (`balance`, `amount`, `balance_after`, `requested_balance`…)
  should be JSON numbers. The UI wraps them in `Number(...)` anyway. **(high)**

---

## 3. Entities

### 3.1 Routes the SDK can call, and which ones the bundle uses

All paths are under `/api/apps/APP/entities/<Entity>`. Entity names are
PascalCase and case-sensitive.

| SDK method (0.8.67) | HTTP | Query / body | Response the SDK expects | Used by bundle? |
|---|---|---|---|---|
| `list(options)` / `filter(query, options)` (options **object**) | `GET …/<Entity>/v2/list` | `q`=JSON(query) only when a query is given; `limit` (always, default **100**); `cursor` (if given); `sort` (if given); `fields` (comma-joined, if given); or `distinct` in place of sort/fields | `{ "items": [...], "next_cursor": string\|null, "has_more": bool }` | **yes, all 11 list/filter sites** |
| `list(sort, limit, skip, fields)` / `filter(query, sort, …)` (positional) | `GET …/<Entity>` | `q`, `sort`, `limit`, `skip`, `fields`, each only when truthy. Server default limit **5000**. | JSON **array** of records | **no** |
| `get(id)` | `GET …/<Entity>/<id>` (id not URL-encoded) | none | the record | yes (`Member`) |
| `create(data)` | `POST …/<Entity>` | JSON record | the created record (CLI answers 201) | yes (`TrustedSite`) |
| `update(id, data)` | `PUT …/<Entity>/<id>` | JSON partial record, merged | the updated record | yes (`TrustedSite`) |
| `delete(id)` | `DELETE …/<Entity>/<id>` | none | `{ "success": true }` (CLI) | yes (`TrustedSite`) |
| `count(query)` | `GET …/<Entity>/count` | `q`=JSON(query) when the query is truthy, so `{}` is sent as `q={}` | `{ "count": n }`. The SDK returns `result.count`. | yes (6 entities) |
| `aggregate(spec)` | `POST …/<Entity>/aggregate` | JSON spec, for example `{"groupBy":"rank"}` | `{ "rows": [ {<groupField>: v, "count": n}, … ], "truncated": bool }` | yes (`Member`, `Document`) |
| `deleteMany`, `bulkCreate`, `updateMany`, `upsert`, `bulkUpdate`, `importEntities` | various | | | **no** |
| `subscribe(cb)` | socket.io room, see §4 | | | yes (`ChatMessage`) |

Evidence (bundle @335646, equal to SDK `modules/entities.js:58-163`):

```js
s=(t,n)=>{let r={};return n&&(r.q=JSON.stringify(n)),r.limit=t.limit||Jp,t.cursor&&(r.cursor=t.cursor),
 `distinct`in t?r.distinct=t.distinct:(t.sort&&(r.sort=t.sort),t.fields&&(r.fields=a(t.fields))),e.get(`${i}/v2/list`,{params:r})};
… async filter(e,...t){let[n,r,i,a]=t;return Yp(n)?s(n,e):o(n,r,i,a,e)}  // Yp(x) = typeof x==`object`&&!!x ; Jp=100
… async count(t){let n={};return t&&(n.q=JSON.stringify(t)),(await e.get(`${i}/count`,{params:n})).count},
  async aggregate(t){return e.post(`${i}/aggregate`,t)}
```

The SDK types document the defaults: v2 page `limit` "up to 5,000. Defaults to 100",
`sort` "Defaults to '-created_date'" (`modules/entities.types.d.ts:60-73`);
positional `limit` "Defaults to `5000`" (`:412`, `:532`); `count` "Returns the
number of records the current user can read" (`:873`); `aggregate` "The server
groups the records you can read and returns one row per group, up to 1,000
rows" (`:901-905`, `:146-157`).

**Watch the routing order (high).** Register `/v2/list`, `/count`,
`/aggregate` and `/User/...` *before* the generic `/:entity/:id`. The CLI
reference has none of the first three. Its `GET /:entityName/:id` (CLI
`entities-router.ts:135`) would read `/Member/count` as "record id `count`",
and `v2/list` would fall through to its remote proxy (`main.ts:167-183`). So
the CLI is a reference only for `get`, `create`, `update` and `delete`. For
`v2/list`, `count` and `aggregate`, the SDK typings are the reference.
`/User/me` belongs to the auth spec (CLI mounts `router.use("/User", userRouter)`
first, `entities-router.ts:132-133`).

### 3.2 Server semantics for `v2/list`, `count`, `aggregate`

**`GET …/v2/list`**
- `q` is a JSON object. The bundle only ever sends **equality on top-level
  scalar fields**: `member_id`, `status`, `user_id`, `area_id`.
  Supporting `{field: value}` with AND semantics is enough. Answer 400 with the
  §2.3 body if `q` is not valid JSON, as the CLI does (`entity-queries.ts:51-57`,
  `entities-router.ts:191-193`). **(high)**
- `sort`: the bundle only sends `-created_date`, or nothing (`Member.list({limit:200})`).
  With no sort, use `-created_date` (SDK doc above). Break ties by `id` so
  that pages stay stable. **(high for the default; medium for the tie-break)**
- `limit`: integer from 1 to 5000. Default 100 when it is missing or 0. **(high)**
- `cursor`: an opaque string we choose. The UI echoes `next_cursor` back
  **together with the same `q`, `sort` and `limit`**:
  `` {sort:`-created_date`,limit:20,...o?{cursor:o}:{}} `` (bundle @563302). The
  SDK docs say "Passing different parameters with a cursor is an error"
  (`entities.types.d.ts:66-71`). So accept identical `q`/`sort` next to a
  cursor, and answer 400 only if they differ. Keyset paging on
  `(created_date, id)` encoded in base64url JSON works well. **(medium)**
- Response: `{items, next_cursor, has_more}`. `next_cursor` is `null` and
  `has_more` is `false` on the last page. **(high)**
- **Permission filtering:** rows the caller may not read are *left out*.
  This is not an error: the CLI filters list results through RLS
  (`entities-router.ts:179-183`). It matters for the Bank tab, which falls
  back to a function **only when it gets an empty list** (§3.4, E9). **(high)**

**`GET …/count`** gives `{"count": <number of readable rows matching q>}`. A bare
number would make `result.count` `undefined`, and the dashboard would show "—".
**(high)**

**`POST …/aggregate`**: the bundle only sends `{groupBy:"<field>"}`.
`count` defaults to `true` (`entities.types.d.ts:130-131`), so every row
needs `count`. Rows look like `{"rank":"citizen","count":12}`. A missing or
null group value must come back as its own row with the field set to `null`,
like SQL `GROUP BY`. `truncated` is `true` only when more than `limit`
(default and maximum 1000) groups exist. **(high)**

*How the two `aggregate` call sites read the result:* both read the same
`{rows}` shape.
- `` Member.aggregate({groupBy:`rank`}) `` destructures `{rows:e}` and sums
  `e.count` per `` e.rank||`resident` ``. A null-rank row is merged into
  "resident" (bundle @531911).
- `` Document.aggregate({groupBy:`status`}) `` reads `t.rows.reduce((e,t)=>e+t.count,0)`
  as the total and `` t.rows.find(e=>e.status===`pending`)?.count||0 `` as the
  pending count (bundle @568257).

Neither reads `truncated`. One D1 query covers both:
`SELECT <field> AS <field>, COUNT(*) AS count … GROUP BY <field>`. **(high)**

### 3.3 Every entity call in the bundle (24 call sites)

| # | Screen and trigger | Exact call | HTTP request (path below `/api/apps/APP/entities/`) | UI reads |
|---|---|---|---|---|
| 1 | Main page, on load (signed-in user) | `Member.filter({user_id:s.id},{limit:1})` | `GET Member/v2/list?q={"user_id":"<me>"}&limit=1` | `.items[0]\|\|null` |
| 2 | Admin "Transactions" list (opened) | `Member.list({limit:200})` | `GET Member/v2/list?limit=200` | `t.items.map(e=>[e.id,e.full_name])` |
| 3 | Dues panel after "Run assessments now" (admin) | `Member.get(e.id)` | `GET Member/<id>` | `{data:t}`, see E3 |
| 4 | Admin dashboard counters | `Member.count({})` | `GET Member/count?q={}` | number |
| 5 | Ranks tab, admins only (`enabled:t`) | `` Member.aggregate({groupBy:`rank`}) `` | `POST Member/aggregate` `{"groupBy":"rank"}` | `rows[].rank`, `rows[].count` |
| 6 | Dues panel "Charge history" (any card being viewed) | `` LedgerEntry.filter({member_id:e},{sort:`-created_date`,limit:8}) `` | `GET LedgerEntry/v2/list?q={"member_id":"<id>"}&limit=8&sort=-created_date` | `items[]` |
| 7 | Admin "Transactions" list | `` LedgerEntry.list({sort:`-created_date`,limit:60}) `` | `GET LedgerEntry/v2/list?limit=60&sort=-created_date` | `items\|\|[]` |
| 8 | Admin dashboard | `LedgerEntry.count({})` | `GET LedgerEntry/count?q={}` | number |
| 9 | Admin overview "Balance change requests" | `` BalanceRequest.filter({status:`pending`},{sort:`-created_date`,limit:10}) `` | `GET BalanceRequest/v2/list?q={"status":"pending"}&limit=10&sort=-created_date` | `.items` |
| 10 | Admin dashboard | `` BalanceRequest.count({status:`pending`}) `` | `GET BalanceRequest/count?q={"status":"pending"}` | number |
| 11 | Institutions tab (admin) | `` Institution.list({sort:`-created_date`,limit:100}) `` | `GET Institution/v2/list?limit=100&sort=-created_date` | `.items` |
| 12 | Bank tab (any member) | `` Institution.list({sort:`-created_date`,limit:100}) `` | same as #11 | `{items}`. If empty, calls `institutionAction list`. Always empty for non-admins (§3.4, Q2). |
| 13 | Admin dashboard | `Institution.count({})` | `GET Institution/count?q={}` | number |
| 14 | Institutions tab "Charter balance history" | `` InstitutionEntry.list({sort:`-created_date`,limit:8}) `` | `GET InstitutionEntry/v2/list?limit=8&sort=-created_date` | `.items` |
| 15 | Documents section (member's own view, not staff) | `` Document.filter({member_id:e.id,...i===`all`?{}:{status:i}},{sort:`-created_date`,limit:20,...o?{cursor:o}:{}}) `` | `GET Document/v2/list?q={"member_id":"<id>"[,"status":"pending"]}&limit=20[&cursor=…]&sort=-created_date` | `items`, `has_more`, `next_cursor` |
| 16 | Admin dashboard | `` Document.aggregate({groupBy:`status`}) `` | `POST Document/aggregate` `{"groupBy":"status"}` | `rows[].status`, `rows[].count` |
| 17 | Sites tab (admin) | `` TrustedSite.list({sort:`-created_date`,limit:100}) `` | `GET TrustedSite/v2/list?limit=100&sort=-created_date` | `.items` |
| 18 | Sites tab "add" form submit | `` TrustedSite.create({name:r,website_url:a,api_key:QT(),status:`active`,request_count:0}) `` | `POST TrustedSite` | ignored |
| 19 | Sites tab Pause/Resume | `` TrustedSite.update(e.id,{status:e.status===`active`?`paused`:`active`}) `` | `PUT TrustedSite/<id>` | ignored |
| 20 | Sites tab Revoke | `TrustedSite.delete(e.id)` | `DELETE TrustedSite/<id>` | ignored |
| 21 | Admin dashboard | `ChatArea.count({})` | `GET ChatArea/count?q={}` | number |
| 22 | Admin dashboard | `Promotion.count({})` | `GET Promotion/count?q={}` | number |
| 23 | Chat area panel; on mount and **every 2 s** | `` ChatMessage.filter({area_id:e.id},{sort:`-created_date`,limit:60}) `` with `refetchInterval:2e3` | `GET ChatMessage/v2/list?q={"area_id":"<id>"}&limit=60&sort=-created_date` | `items` |
| 24 | Chat area panel, on mount | `ChatMessage.subscribe(cb)` | socket.io, see §4 | `t.type`, `t.data` |

In the HTTP column, `q` is shown decoded. On the wire it is
percent-encoded by the §2.1 rules, for example `q=%7B%22user_id%22:%22abc%22%7D`.
The positional array form, `skip`, `fields` and `distinct` are never used.
**(high, from the full `grep -oE 'Z\.entities\.[A-Za-z]+\.[A-Za-z]+'` list: 23
distinct calls, `Institution.list` twice)**

### 3.4 Who may read and write what

The UI uses three roles (bundle @572676, main page `vE`):

```js
let d=s.role===`admin`,               // admin = User.role "admin" (from auth.me)
    f=d||(c?iy(c.rank)>=ay:!1),        // staff = admin, or own Member rank at or above "treasurer"
    p=d?n:f&&n||c                      // card on screen: selected member (admin/staff) or own card
```

`iy(key)` gives a level where higher means more senior, and `` ay=iy(`treasurer`) ``
(bundle @454309). The entity API is generic, so **the Worker must enforce the
same gates**. Otherwise any signed-in person could, for example, list every
`TrustedSite.api_key` or read every member's documents. Rules: list,
count and aggregate leave out rows the caller cannot read; `get` of an
unreadable row gives 404 (CLI `entities-router.ts:147-152`); a forbidden write
gives 403.

| Entity | Read through the entity API | Write through the entity API | Basis | Confidence |
|---|---|---|---|---|
| `Member` | Own record (`user_id = me`) for everyone; all records for admins | **none** (writes go through `portalAction`) | #1 runs for everyone; #2–#5 are admin-only screens | high |
| `LedgerEntry` | Entries of your own member; entries of any member for **staff** (the dues panel shows charge history for the selected card); all for admins | none | #6 is rendered for `p` (selected card); #7–#8 admin only | medium (**Q1**) |
| `BalanceRequest` | admins | none (created through `portalAction request`) | #9–#10 admin overview | high |
| `Institution` | admins: all. Others: **always an empty page** (`200`, `items: []`, never an error), so the Bank tab falls back to `institutionAction list`, which returns each institution with the caller's **own holding** as `balance` (§6.2, Q2). Totals stay private to admins. | none | `` return e.length?e:(await Z.functions.invoke(`institutionAction`,{action:`list`})).data.institutions\|\|[] `` (bundle @553183, in `sE`); tab title `` `Your accounts, in one place.` `` (bundle @573196) | high for "never error"; medium for "own holding" (review I1, decided; **Q2**) |
| `InstitutionEntry` | admins | none | #14 | high |
| `Document` | `filter`: own member's documents only, **for every caller, staff and admins included**. `aggregate`: admins. Staff and admins browse other members' documents through `portalAction documents` only. | none (created through `portalAction submit`) | #15 runs only when `admin` prop (= staff) is false; #16 admin | high (review I17, decided) |
| `TrustedSite` | admins | admins: create, update, delete | Sites tab is behind `` e===`sites`&&d `` (bundle @571555) | high |
| `ChatArea` | admins: count | none | #21 | high |
| `Promotion` | admins: count | none | #22 | high |
| `ChatMessage` | Messages of areas the caller may read (same rule as `chatAction get` → `can_read`) | none (created through `chatAction post`) | #23 filters by `area_id` only, so the server must check the area | high |

Every entity call above happens on signed-in screens: `/request` and
`/signin` use functions only. So answer **401** to entity calls without a
valid token: missing, malformed, expired or revoked (the same test as auth
spec R3–R4). **(high)**

The default-deny rules above (unreadable rows left out of `list`, `count`
and `aggregate`; 404 on `get`; 403 on writes) apply to **signed-in callers
only**. An anonymous caller never gets an empty `200` page or a 404 from the
entity API; it gets 401 first (review I18, decided). **(high)**

### 3.5 Per-entity specs

#### E1. `entities.Member.filter`: own member card
- **Called from:** main portal page `vE`, on load, after `auth.me()` returns
  (`enabled:!!s`). Query key `['self', me.id]`. Refreshed after many actions.
- **Request:** `GET /api/apps/APP/entities/Member/v2/list?q={"user_id":"<auth.me().id>"}&limit=1`.
- **Response used by UI:** `{items:[Member]}`, read as `.items[0]||null`. The
  record's fields feed every card component: `id`, `user_id`, `full_name`,
  `dob`, `member_code` (13 digits), `photo_url`, `rank` (a rank key), `balance`,
  `renewed_until` (YYYY-MM-DD), `tax_anchor` (YYYY-MM-DD), `card_ordered_on`,
  `created_date` (field reads in `sy` @454309, `gy` @461378, `_E` @570284).
- **UI error handling:** prints `u.message` in red (`` u?(0,L.jsx)(`p`,{className:`text-destructive`,children:u.message}) ``). That is the Base44Error message, so send `message`.
- **Behaviour (inferred):** equality filter on `user_id`. No match gives
  `items: []`; for non-admins the UI then shows the enrolment form
  (``i||!d&&!c?(0,L.jsx)(V_,…)``). **(high)**
- **Who may call it:** any signed-in user. The server limits non-admins to
  rows with `user_id = caller`. **(high)**
- **Side effects:** none. (The page then calls `portalAction accrue` and
  `openingGrant`, see §6.)
- **Evidence:** ``queryFn:async()=>(await Z.entities.Member.filter({user_id:s.id},{limit:1})).items[0]||null`` (bundle @571872).
- **Open questions:** none.

#### E2. `entities.Member.list`: names for the admin Transactions list
- **Called from:** admin dashboard → "Transactions / Open the list" (`mE`), on open, in parallel with E7.
- **Request:** `GET …/Member/v2/list?limit=200` (no sort, so the server uses `-created_date`).
- **Response used by UI:** `t.items.map(e=>[e.id,e.full_name])`. A missing `items` would **throw**, because there is no `||[]` here. A ledger line whose member is not among these 200 shows "A member".
- **UI error handling:** the query fails and the list stays on its empty or loading state.
- **Behaviour (inferred):** plain page of the 200 newest members. **(high)**
- **Who may call it:** admins (only rendered inside `hE`, which is behind `d&&`). The server allows admins only. **(high)**
- **Side effects:** none.
- **Evidence:** ``Promise.all([Z.entities.LedgerEntry.list({sort:`-created_date`,limit:60}),Z.entities.Member.list({limit:200})]);return{entries:e.items||[],names:Object.fromEntries(t.items.map(e=>[e.id,e.full_name]))}`` (bundle @566158).
- **Open questions:** **Q8** (more than 200 members?).

#### E3. `entities.Member.get`: re-read after assessments
- **Called from:** dues panel `by`, after `portalAction assess` succeeds. The "Run assessments now" button is admin-only (`t&&` with `admin:d`).
- **Request:** `GET …/Member/<id>`.
- **Response used by UI:** the code reads `let{data:t}=await Z.entities.Member.get(e.id);n(t)`. The SDK resolves to the **bare record**, so `t` is `undefined` (unless the record has a field called `data`). `n` is the page's `h()` refresh, which ignores a falsy argument (``function h(e){e&&n?.id===e.id&&r(e),o.invalidateQueries(…)}``), so the call works only as a cache refresh. **Do not wrap the record to "fix" this.** Every other caller relies on bare records. Side effect of the quirk: a member card the admin selected from the directory keeps its old balance until it is selected again. **(high)**
- **UI error handling:** `c(e.response?.data?.error||e.message)`, which shows the Base44Error `message`.
- **Behaviour (inferred):** standard get. 404 when the record is missing or unreadable. **(high)**
- **Who may call it:** admins (and the member themself, which is harmless). **(high)**
- **Side effects:** none.
- **Evidence:** bundle @464076 (snippet above), and `h` in `vE` @571555.
- **Open questions:** none.

#### E4. Admin dashboard counters (`Member.count`, `LedgerEntry.count`, `BalanceRequest.count`, `Institution.count`, `ChatArea.count`, `Promotion.count`, `Document.aggregate`)
- **Called from:** `hE`, rendered only for admins on the Overview tab, on load. All seven run in `Promise.all`.
- **Request:** `GET …/<E>/count?q={}` for each, `GET …/BalanceRequest/count?q={"status":"pending"}`, and `POST …/Document/aggregate {"groupBy":"status"}`.
- **Response used by UI:** numbers from `count`. For documents: `t.rows.reduce((e,t)=>e+t.count,0)` is "Stored documents" and `` t.rows.find(e=>e.status===`pending`)?.count||0 `` is "Awaiting approval". Labels: "Total members", "Chartered institutions", "Chat areas", "Promotions running", "Ledger entries", "Balance requests".
- **UI error handling:** if any call fails, the whole query fails and every tile shows "—" (`` r?`—`:t??`—` ``).
- **Behaviour (inferred):** counts of all rows (admins can read everything). "Promotions running" counts **every** `Promotion` row (`Promotion.count({})`) with no filter. **(high)**
- **Who may call it:** admins. Any other caller gets counts of only the rows they can read (§3.4). **(high)**
- **Side effects:** none.
- **Evidence:** ``let[e,t,n,r,i,a,o]=await Promise.all([Z.entities.Member.count({}),Z.entities.Document.aggregate({groupBy:`status`}),Z.entities.Institution.count({}),Z.entities.ChatArea.count({}),Z.entities.Promotion.count({}),Z.entities.LedgerEntry.count({}),Z.entities.BalanceRequest.count({status:`pending`})])`` (bundle @568257).
- **Open questions:** none.

#### E5. `entities.Member.aggregate`: members per rank
- **Called from:** Ranks tab `HT`, query `rankCounts`, `enabled:t` where `t` = admin.
- **Request:** `POST …/Member/aggregate` with body `{"groupBy":"rank"}`.
- **Response used by UI:** `{rows}`. The UI does ``e.forEach(e=>{let n=e.rank||`resident`;t[n]=(t[n]||0)+e.count})`` and shows "N members" under each rank card.
- **UI error handling:** the counts are simply left out.
- **Behaviour (inferred):** group by `rank`, including a `null` group. Rank keys, highest first: `founder, governor, chancellor, magistrate, bureau-director, treasurer, registrar, archivist, schoolmaster, chartered-member, citizen, resident` (`ny`, bundle @452726). **(high)**
- **Who may call it:** admins. **(high)**
- **Side effects:** none.
- **Evidence:** bundle @531911.
- **Open questions:** none.

#### E6. `entities.LedgerEntry.filter`: charge history of one member
- **Called from:** `vy({memberId})`, inside the dues panel `by`, for the card on screen (`p`: own card, or the card a staff member or admin selected). On render, query key `['ledger', memberId]`.
- **Request:** `GET …/LedgerEntry/v2/list?q={"member_id":"<id>"}&limit=8&sort=-created_date`.
- **Response used by UI:** `t?.items||[]`. Per row it reads `kind` (`tax`→"Assessment", `renewal`→"Renewal", `adjustment`→"Adjustment", anything else→"Charge"), `note`, `period`, `created_date`, `amount` (negative is shown red with "−"), `balance_after` and `id`.
- **UI error handling:** none visible. The list shows "No charges recorded yet."
- **Behaviour (inferred):** equality filter, newest first. **(high)**
- **Who may call it:** the owner of the member card, staff and admins (see §3.4). **(medium, Q1)**
- **Side effects:** none.
- **Evidence:** ``var _y={tax:`Assessment`,renewal:`Renewal`,adjustment:`Adjustment`};function vy({memberId:e}){…Z.entities.LedgerEntry.filter({member_id:e},{sort:`-created_date`,limit:8})`` (bundle @461378); ``(0,L.jsx)(vy,{memberId:e.id})`` at the end of `by`.
- **Open questions:** Q1.

#### E7. `entities.LedgerEntry.list`: admin Transactions list
- **Called from:** `mE` (see E2).
- **Request:** `GET …/LedgerEntry/v2/list?limit=60&sort=-created_date`.
- **Response used by UI:** `items||[]`. Per row: `member_id` (mapped to a name through E2), `amount`, `note` (a note matching `/cap government/i` is shown as "→ Cap Government"), `created_date`, `balance_after` and `id` (`pE`, bundle @565920).
- **UI error handling:** stays on "No transactions recorded yet."
- **Behaviour / gate / side effects:** admin-only read, no side effects. **(high)**
- **Evidence:** bundle @566158.
- **Open questions:** none.

#### E8. `entities.BalanceRequest.filter`: pending requests for review
- **Called from:** `UT` on the admin Overview tab, on load and after each review.
- **Request:** `GET …/BalanceRequest/v2/list?q={"status":"pending"}&limit=10&sort=-created_date`.
- **Response used by UI:** `.items`. Per row: `id`, `full_name` (falls back to "Member"), `member_code`, `current_balance`, `requested_balance`, `created_date`, `note`. The section is hidden when the list is empty (`c.length?…:null`).
- **UI error handling:** none for the list. Review errors (through `portalAction reviewRequest`) show `e.response?.data?.error||e.message`.
- **Behaviour (inferred):** only the 10 newest pending requests are shown. **(high)**
- **Who may call it:** admins. **(high)**
- **Side effects:** none.
- **Evidence:** ``(await Z.entities.BalanceRequest.filter({status:`pending`},{sort:`-created_date`,limit:10})).items`` (bundle @534327).
- **Open questions:** none.

#### E9. `entities.Institution.list` (two places) and `entities.InstitutionEntry.list`
- **Called from:** (a) Institutions tab `aE` (admins only, ``e===`institutions`&&d``); (b) Bank tab `sE` (any signed-in member).
- **Request:** `GET …/Institution/v2/list?limit=100&sort=-created_date`; `GET …/InstitutionEntry/v2/list?limit=8&sort=-created_date` (tab (a) only).
- **Response used by UI:** `.items`. Institution fields: `id`, `name`, `kind` (`government`, `school`, `agency`, `bank`, `other`), `institution_code`, `balance`, `note`, `chartered_on`. Tab (a) treats ``r.find(e=>e.kind===`government`)`` as the treasury card. InstitutionEntry fields: `id`, `institution_name`, `kind`, `note`, `amount`, `balance_after`, `created_date`.
- **UI error handling:** the Bank tab shows `a?.response?.data?.error||a?.response?.data?.message||a.message`.
- **Behaviour (inferred):** the Bank tab calls `institutionAction {action:'list'}` **only when `items` is empty**. So for people who may not read the entity, return `items: []` with status 200. A 403 here would show an error and skip the fallback. **(high)**
- **What "Held" shows (decided, review I1, institutions spec 3.1 Option A):** each Bank tab card (`oE`) prints `e.name`, `e.institution_code` and, under the label "Held", `fy(e.balance)` (bundle @552312 ``children:`Held`}),(0,L.jsx)(`p`,{className:`text-lg font-medium tracking-tight`,children:fy(e.balance)})``). Admins read the entity, so for them `balance` is the institution's **total**. Every other caller gets the empty page above, so the tab always uses `institutionAction list`, whose `balance` is **the caller's own holding** in that institution (0 if none). The tab's own wording points that way: title `` `Your accounts, in one place.` `` (bundle @573196) and `` `Deposit your capital into a chartered institution and withdraw it whenever you like.` `` (bundle @573468). **(medium; Q2)**
- **Who may call it:** admins read all. Everyone else: empty page (§3.4), never totals.
- **Side effects:** none.
- **Evidence:** ``let{items:e}=await Z.entities.Institution.list({sort:`-created_date`,limit:100});return e.length?e:(await Z.functions.invoke(`institutionAction`,{action:`list`})).data.institutions||[]`` (bundle @553183); ``(await Z.entities.InstitutionEntry.list({sort:`-created_date`,limit:8})).items`` (bundle @549712).
- **Open questions:** Q2.

#### E10. `entities.Document.filter`: a member's own documents
- **Called from:** `fE`, the Documents section, when the viewer is **not staff** (`admin:f` false). Staff use `portalAction documents` instead, which returns the same page shape (§6). Runs on load, on status tab change (`all`, `pending`, `approved`, `rejected`), and on "Next documents" or "First page".
- **Request:** `GET …/Document/v2/list?q={"member_id":"<id>"}` (plus `"status":"<tab>"` unless the tab is `all`), `&limit=20&sort=-created_date`, plus `&cursor=<next_cursor>` on later pages.
- **Response used by UI:** `l.items` (rows), `l.has_more` (shows "Next documents"), `l.next_cursor`. Row fields: `id`, `title`, `category`, `created_date`, `status` (`pending` is shown as "Awaiting approval"), `review_note`, `file_uri` (passed to CreateFileSignedUrl).
- **UI error handling:** `d.response?.data?.error||d.message`.
- **Behaviour (inferred):** equality filter, cursor paging, and the same `q`/`sort` sent again with each cursor (see §3.2). **(high)**
- **Who may call it:** the owner of the member. The server restricts `member_id` to the caller's own member **for every caller, staff and admins included** (any other `member_id` gives an empty page, as in §3.2). Staff and admins read other members' documents only through `portalAction documents`: the UI picks that function whenever `t` (= `admin:f`, staff or admin) is true and never sends this entity call for them (`` t?(await Z.functions.invoke(`portalAction`,{action:`documents`,…})).data:Z.entities.Document.filter(…) ``, bundle @563511). Least privilege; review I17, decided (data-model 7.2 agrees). **(high)**
- **Side effects:** none.
- **Evidence:** ``` queryFn:async()=>t?(await Z.functions.invoke(`portalAction`,{action:`documents`,status:i,member_id:e?.id||``,cursor:o||``})).data:Z.entities.Document.filter({member_id:e.id,...i===`all`?{}:{status:i}},{sort:`-created_date`,limit:20,...o?{cursor:o}:{}}) ``` (bundle @563302).
- **Open questions:** Q10.

#### E11. `entities.TrustedSite.list`, `create`, `update`, `delete`: linked websites
- **Called from:** Sites tab `$T` (admins only). List on load. Create on "add website" submit. Update on Pause/Resume. Delete on the Revoke button. After each write the list is refreshed (`invalidateQueries(['sites'])`).
- **Request:**
  - `GET …/TrustedSite/v2/list?limit=100&sort=-created_date`
  - `POST …/TrustedSite` with body `{"name":"<trimmed>","website_url":"<URL origin, http/https only>","api_key":"cap_<48 lowercase hex>","status":"active","request_count":0}`. The browser generates the key: ``` function QT(){let e=crypto.getRandomValues(new Uint8Array(24));return`cap_`+Array.from(e,e=>e.toString(16).padStart(2,`0`)).join(``)} ```.
  - `PUT …/TrustedSite/<id>` with body `{"status":"paused"}` or `{"status":"active"}`
  - `DELETE …/TrustedSite/<id>`
- **Response used by UI:** list `.items`, with `id`, `name`, `website_url`, `api_key` (shown masked, can be revealed and copied), `status` (`active`/`paused`), `request_count`, `last_used`. Write responses are ignored. Return the record (create, update) or `{success:true}` (delete), as the CLI does (`entities-router.ts:228,345,382`).
- **UI error handling:** `o(e.response?.data?.error||e.message)`, which shows the Base44Error `message`. The browser checks the input before sending ("Enter the website address, for example https://example.com", "Give the website a name you will recognise.").
- **Behaviour (inferred):** standard CRUD. Recommended server checks: admin only; `status` must be `active` or `paused` (anything else: 400); `api_key` must match `^cap_[0-9a-f]{48}$` and be unique; `website_url` stored as an origin; on create, `request_count` forced to 0. **(medium; the UI never sends other fields)**
- **Update accepts `status` only (decided, review I16).** A body that tries to change any other field (`name`, `website_url`, `api_key`, `request_count`, `last_used`) is a forbidden write: answer 403 with the §2.3 body and change nothing. The bundle never sends anything else: `` onToggle:()=>d(()=>Z.entities.TrustedSite.update(e.id,{status:e.status===`active`?`paused`:`active`})) `` (bundle @541986). Rotating a key or renaming a site means adding a new site and revoking the old one. Same rule as data-model 7.3 and the institutions spec 5. **(high)**
- **Who may call it:** admins only, for reads too, because `api_key` is a secret. **(high)**
- **Side effects:** these rows are what `siteBalanceApi` checks (§6.4). Deleting a row revokes the key at once.
- **Evidence:** bundle @539416 (`$T`), @540065 (create), @542005 (update), @542108 (delete), @537364 (`XT` row fields).
- **Open questions:** none.

#### E12. `entities.ChatMessage.filter`: messages of an area (polled)
- **Called from:** `aD` (chat area panel) on `/c/:code`, on mount and **every 2 seconds** (`refetchInterval:2e3,refetchOnWindowFocus:!1`). No `refetchIntervalInBackground` is set, so React Query's default should pause polling while the tab is hidden. **(medium: library default, not visible in the bundle)**
- **Request:** `GET …/ChatMessage/v2/list?q={"area_id":"<area id>"}&limit=60&sort=-created_date`.
- **Response used by UI:** `d?.items`, reversed and merged with realtime arrivals, deduplicated by `id`, then sorted by `created_date`. Fields: `id`, `area_id`, `body`, `member_name` (first 2 letters form the avatar), `created_date` (shown as `toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})`).
- **UI error handling:** none. It keeps "Loading messages…" or the last data.
- **Behaviour (inferred):** the 60 newest messages of the area. The server must check that the caller may read the area (the `chatAction get` → `can_read` rule; chat spec). Cost: one D1 query every 2 s per open chat tab. **(high)**
- **Who may call it:** members allowed to read that area. **(high)**
- **Side effects:** none.
- **Evidence:** ``wo({queryKey:[`chatMessages`,e.id],queryFn:()=>Z.entities.ChatMessage.filter({area_id:e.id},{sort:`-created_date`,limit:60}),refetchInterval:2e3,refetchOnWindowFocus:!1})`` (bundle @622803).
- **Open questions:** Q3.

---

## 4. Realtime: `ChatMessage.subscribe`

### 4.1 What the bundle does

```js
// bundle @623167 (chat area panel aD)
(0,_.useEffect)(()=>(u([]),Z.entities.ChatMessage.subscribe(t=>{t.type===`create`&&t.data?.area_id===e.id
  &&u(e=>e.some(e=>e.id===t.data.id)?e:[...e,t.data])})),[e.id]);
```

- Only `type === "create"` events are used, and the UI filters them by `data.area_id` itself.
- The returned unsubscribe function runs when the area changes or the component unmounts.
- The 2-second poll (E12) runs **at the same time**, so realtime only makes new messages appear sooner.

### 4.2 What the SDK sends and expects

| Item | Value | Evidence |
|---|---|---|
| Transport | socket.io-client 4.x, Engine.IO **v4**, `transports:["websocket"]` (no HTTP long-polling) | SDK `client.js:68-74`; bundle `t.EIO=4,t.transport=e` and `Bh.protocol=4` (@373824) |
| URL | `io("", {path:"/ws-user-apps/socket.io/", …})` with an empty `serverUrl`, so it uses the page origin: `wss://<host>/ws-user-apps/socket.io/?app_id=APP&token=<jwt>&EIO=4&transport=websocket`. When there is no token: `&anonymous_id=<random>` in place of `token`. | SDK `utils/socket-utils.js:11-25`; bundle `xg` @393898 ``n=e.token??$p(),r={app_id:e.appId};n?r.token=n:r.anonymous_id=Up()`` |
| When it connects | Lazily, on the first `subscribe()` (one socket per page load) | SDK `client.js:75-83` |
| Room name | `entities:APP:ChatMessage`, i.e. `entities:6ac421a97b16077abb520671:ChatMessage` | ``subscribe(e){let i=`entities:${t}:${n}`…`` (bundle @337020), SDK `modules/entities.js:166` |
| Client → server | `emit("join", room)` on subscribe, **and again** on every `connect`. The first is buffered until connect, so expect two joins and make join idempotent. `emit("leave", room)` 250 ms after the last listener leaves. | SDK `utils/socket-utils.js:51-65,97-102,130-164` |
| Server → client | Event **`update_model`** with payload `{ "room": "<room>", "data": "<JSON string>" }`. The SDK sends `msg.data` through `JSON.parse` and routes by **`msg.room`**. A wrong room string, or `data` sent as an object rather than a string, drops the event quietly. | SDK `utils/socket-utils.js:31-34,66-70`; `modules/entities.js:28-43,170-195`; CLI `realtime.ts:47-53` |
| Event inside `data` | `{ "type": "create"\|"update"\|"delete", "data": <full record>, "id": "<record id>", "timestamp": "<ISO>" }`. The SDK gives the callback `{type, data, id: parsed.id \|\| data.id, timestamp}`. An oversize record may carry `data._oversize: true` (SDK warning only). | SDK `modules/entities.js:28-43,184-188`; CLI `entities-router.ts:72-91` |
| Errors | `connect_error` is logged to the console (`console.error('connect_error', …)`) and forwarded to listeners' `error` handlers. ChatMessage has none. | bundle `xg` @393842 |
| Reconnect | Default socket.io-client back-off: 1 s → 5 s maximum, ±50 % jitter, unlimited attempts, after any transport failure | bundle ``reconnectionAttempts(t.reconnectionAttempts||1/0),this.reconnectionDelay(t.reconnectionDelay||1e3),this.reconnectionDelayMax(t.reconnectionDelayMax||5e3),this.randomizationFactor(t.randomizationFactor??.5)`` |

Wire frames (text WebSocket messages; Engine.IO type digit, then Socket.IO type digit):

| Direction | Frame | Meaning |
|---|---|---|
| S→C, first | `0{"sid":"<eio id>","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}` | Engine.IO open. These values are socket.io's own server defaults, which the CLI's stock `new SocketIOServer(...)` sends because it overrides none of them (CLI `realtime.ts:20-27`). **(medium: the defaults come from socket.io's docs, not from these files)** |
| C→S | `40` | Socket.IO CONNECT to namespace `/` (no auth payload) |
| S→C | `40{"sid":"<socket id>"}` | CONNECT ack. **`sid` is required**: without it the client raises the "v2.x server" error (bundle ``case X.CONNECT:e.data&&e.data.sid?this.onconnect(…):this.emitReserved(`connect_error`…``). |
| C→S | `42["join","entities:6ac421a97b16077abb520671:ChatMessage"]` | join room (sent twice, see above) |
| C→S | `42["leave","entities:…:ChatMessage"]` | leave room |
| S→C | `42["update_model",{"room":"entities:6ac421a97b16077abb520671:ChatMessage","data":"{\"type\":\"create\",\"data\":{…},\"id\":\"…\",\"timestamp\":\"…\"}"}]` | broadcast |
| S→C / C→S | `2` / `3` | ping from the server every `pingInterval`; pong from the client. With no ping within `pingInterval + pingTimeout`, the client drops the connection and reconnects. |
| S→C | `44{"message":"…"}` | CONNECT_ERROR: the client **destroys the socket and does not reconnect** (bundle ``case X.CONNECT_ERROR:this.destroy();let t=Error(e.data.message)…``, `destroy()` → `io._destroy` → `_close()` sets `skipReconnect=!0`) |

### 4.3 Minimum server behaviour

**(a) Decline politely: the decided launch behaviour (review M5 / I11).** Chat
still works through the 2-second poll. Every spec that mentions the socket
(chat 6.2, auth 3.2) points here; none of them may answer it with a 404.
1. Accept the WebSocket upgrade on `GET /ws-user-apps/socket.io/` in the Worker
   itself (`new WebSocketPair()`). No Durable Object is needed. The path is
   reached because `/ws-user-apps/*` is in the Worker's `run_worker_first`
   list (A6).
2. Send the open frame `0{…}` (above).
3. When `40` arrives, reply `44{"message":"Live updates are off; messages refresh every few seconds."}`
   and close the socket.
4. Result: the client logs one `connect_error` (plus the SDK's `error` log) per
   page load, destroys the socket and never retries (§4.2). Later
   `subscribe()` calls only buffer `join` packets locally. **(high)**
5. A plain GET without `Upgrade: websocket` is not sent by this client
   (`transports:["websocket"]`); answer it 400 with Engine.IO's own error
   body `{"code":3,"message":"Bad request"}`. Other paths under
   `/ws-user-apps/` are never requested and may 404. **(medium: the error
   body follows Engine.IO's server, not these files; nothing reads it)**

The scaffold already does this: `declineRealtime` in `src/compat/realtime.ts`,
mounted as `app.get("/ws-user-apps/socket.io/", declineRealtime)` in
`src/index.ts` ahead of the catch-all `/ws-user-apps/*` 404.

**Do not** answer the upgrade with 404 or 426, and do not leave the path
unhandled (the SPA fallback would return HTML). The transport then fails, and
the manager reconnects forever every 1–5 s, logging a console error each time:
`` this.reconnectionAttempts(t.reconnectionAttempts||1/0),this.reconnectionDelay(t.reconnectionDelay||1e3),this.reconnectionDelayMax(t.reconnectionDelayMax||5e3) ``
(bundle @389131). Only a CONNECT_ERROR packet stops it:
`` case X.CONNECT_ERROR:this.destroy();let t=Error(e.data.message) `` (bundle
@385753). **(high)**

**(b) Full parity (later; not needed for launch).** A Durable Object (for example `RealtimeHub`, one instance
per app) holds the sockets:
1. Handshake as in the table. Check the `token` query parameter with the
   auth spec's verifier. Anonymous sockets (`anonymous_id`) may connect but
   receive nothing, or get `44`.
2. Keep a room → sockets map from `join` and `leave`. Ignore unknown rooms.
   Joins must be idempotent.
3. Send ping `2` every `pingInterval`. A hibernating DO needs an alarm to
   send pings, because `setWebSocketAutoResponse` only answers pings that the
   *client* starts.
4. When a `ChatMessage` is created (by `chatAction post`; the UI posts no
   other way), send `update_model` to every socket in
   `entities:APP:ChatMessage` **whose user may read that message's area**.
   The CLI sends to the whole room without checks (`realtime.ts:47-53`), but
   one room carries every area's messages, private and direct ones included.
   We must filter per recipient. **(high)**
5. `update` and `delete` events are optional: the UI ignores them.

---

## 5. Integrations (file uploads)

All three go through `POST /api/apps/APP/integration-endpoints/Core/<Name>`
(SDK `modules/integrations.js:345-348`, bundle `Qp` @337853). A call whose
argument contains a `File` is sent as `multipart/form-data`; every other value
is appended as a string, and objects as JSON. Other calls send a JSON body.
Responses are unwrapped bodies, and errors are `Base44Error` (§2.3), so the UI
shows the body's `message`. The bundle calls no other `Core.*` endpoint
(`grep 'Z.integrations.Core.'`: UploadPublicFile ×3, UploadPrivateFile ×1,
CreateFileSignedUrl ×1).

#### I1. `integrations.Core.UploadPublicFile`
- **Called from:** (a) member card → "Upload your photo" / "Replace photo" (`ty`). (b) Chat area Studio → logo and background pictures (`hD`). (c) Chat "Promote" form → promotion image (`nD`). Each runs when a file is picked.
- **Request:** `POST /api/apps/APP/integration-endpoints/Core/UploadPublicFile`, `multipart/form-data` with one part named **`file`** (filename = original name, content type = file type).
- **Response used by UI:** **`{ "file_url": "<URL>" }`**. The URL is then saved through `portalAction photo` (`photo_url`), `chatAction customize` (`logo_url` / `background_url`) or `chatAction promote` (`image_url`), and later used as `<img src>`. **The member card renders the photo with `crossOrigin="anonymous"`** (`` src:e.photo_url,alt:`${e.full_name} portrait`,crossOrigin:`anonymous` ``, bundle @455920) so that `html2canvas` can turn the card into a PDF. That makes the browser fetch the image in CORS mode, so `Access-Control-Allow-Origin` is needed **only when the URL is cross-origin**; a cross-origin photo without it does not load at all. **(high)**
- **URL layout (decided, review M6 / I12):** every public upload (photo, chat logo, chat background, promotion image) gets `file_url` = **`https://<our host>/media/public/<key>`**, which is same-origin, so it loads without any header. **No spec uses another layout** (no `/files/…`, no bare `public/<uuid>` key). The `/media/public/*` route also sends `Access-Control-Allow-Origin: *` (review I24), so a stored URL still loads when the page is opened from another of our hostnames (for example `*.workers.dev` or staging) or after an import rewrote URLs. **(medium for the layout, our design; high for the CORS reasoning)**
- **UI error handling:** photo: `t?.error||t?.message||e.message||'Could not save that photo.'` with `t=e?.response?.data` (undefined for a Base44Error), so `message` is shown. Chat: `p(e.message)`, or the retry wrapper `pD` (§2.3).
- **Behaviour (inferred):** store the file in R2 under a random key and keep the extension. Return the `/media/public/<key>` URL above, which serves the file publicly with a long cache life. The browser checks **photos only**: it must be `image/*` and no larger than 5 MB (``var ey=5242880 … if(!a.type.startsWith(`image/`)){o(`Choose an image file.`);return}if(a.size>ey){o(`Keep the photo under 5 MB.`);return}``, bundle @451649). Chat and promotion images have no check in the browser. Base44's platform limit is 50 MB (CLI `routes/integrations.ts:30-32`, citing Base44 docs). Answer 413 with the §2.3 body above our limit. **(medium, Q5)**
- **Note:** `UploadPublicFile` is **not** in SDK 0.8.67's typings, which only list `UploadFile` → `{file_url}` (`modules/integrations.types.d.ts:79-88`). The CLI implements only `/Core/UploadFile` (`routes/integrations.ts:56-67`), and other names are proxied to production (`:93-104`). The response shape comes from the bundle's `let{file_url:n}=…` destructuring. **(high for the shape)**
- **Who may call it:** signed-in users. All three screens need sign-in. **(high)**
- **Side effects:** one R2 object.
- **Evidence:** ``let{file_url:n}=await Z.integrations.Core.UploadPublicFile({file:a});await Z.functions.invoke(`portalAction`,{action:`photo`,member_id:e.id,photo_url:n})`` (bundle @452022); bundle @613351 and @632523 for chat.
- **Open questions:** Q5, Q6.

#### I2. `integrations.Core.UploadPrivateFile`
- **Called from:** "Submit document" dialog `dE` → "Submit for approval".
- **Request:** `POST …/Core/UploadPrivateFile`, multipart, part **`file`**.
- **Response used by UI:** **`{ "file_uri": "<opaque key>" }`**, passed straight to `portalAction submit` (`file_uri`, `file_name: a.name`) and stored on `Document.file_uri`.
- **UI error handling:** `o(e.response?.data?.error||e.message)`, which shows `message` for a Base44Error. Before upload the browser checks ``if(!a?.size||a.size>20971520){o(`Choose a file up to 20 MB.`);return}``.
- **Behaviour (inferred):** store in a private R2 prefix. `file_uri` is a key, not a URL (the CLI returns the bare filename, `integrations.ts:69-80`; the SDK example is `"private/user123/document.pdf"`, `integrations.types.d.ts:366`). Enforce 20 MB on the server as well. **(high)**
- **Who may call it:** signed-in users. **(high)**
- **Side effects:** one private R2 object. Recommended: record the uploader with the key, so that I3 can check access before a Document row exists (the upload record `file_uri → uploader` that the review lists as missing from the D1 schema, M3c; data-model owns the table).
- **Evidence:** ``let{file_uri:n}=await Z.integrations.Core.UploadPrivateFile({file:a});await Z.functions.invoke(`portalAction`,{action:`submit`,member_id:e.id,title:r.get(`title`),category:r.get(`category`),file_uri:n,file_name:a.name})`` (bundle @560804).
- **Open questions:** Q6.

#### I3. `integrations.Core.CreateFileSignedUrl`
- **Called from:** the document row's "View" button (`uE`), for the owner and for staff.
- **Request:** `POST …/Core/CreateFileSignedUrl` with JSON `{"file_uri":"<Document.file_uri>"}`. **No `expires_in` is sent.**
- **Response used by UI:** **`{ "signed_url": "<URL>" }`**, opened with `window.open(t,'_blank','noopener,noreferrer')`.
- **UI error handling:** `o(e.message)`, which shows the Base44Error `message`.
- **Behaviour (inferred):** `expires_in` is in seconds, between 60 and 3600, default **300** when missing (SDK typedoc, `integrations.types.d.ts:150-157`). Return a URL on our own host, **`/media/private/<key>?exp=<unix>&sig=<hmac>`** (decided layout, review M6 / I12; the balances spec 3.5 uses the same), served by a GET route that checks the signature and expiry and streams the R2 object. `exp` is the expiry as Unix seconds; `sig` is an HMAC over the key and `exp` with a Worker secret. The CLI's `?token=sha256(file_uri)` without expiry (`main.ts:132-149`, `integrations.ts:82-91`) is **dev only**: never copy it. **(high for shape and default; medium for the URL design)**
- **Who may call it:** the CLI and the SDK do not check who owns the file. We should sign only if the caller may read a `Document` with that `file_uri` (owner, staff, admin) or uploaded it. **(medium, Q10)**
- **Side effects:** none.
- **Evidence:** ``let{signed_url:t}=await Z.integrations.Core.CreateFileSignedUrl({file_uri:e.file_uri});window.open(t,`_blank`,`noopener,noreferrer`)`` (bundle @558606).
- **Open questions:** Q4, Q10.

**File-serving routes (ours, not part of the SDK; decided, review M6 / I12):**
`GET /media/public/<key>` (public, cacheable, `Access-Control-Allow-Origin: *`)
and `GET /media/private/<key>?exp=<unix>&sig=<hmac>` (signed; a bad or expired
signature gives 403, a missing object 404). Also answer `HEAD`. This is the
only file layout: the balances spec (3.5) and the chat spec (7) use it too.
The SPA fallback must not catch these paths: `/media/*` is in the Worker's
`run_worker_first` list (A6).

---

## 6. Functions

### 6.1 Transport

| Item | Value | Evidence |
|---|---|---|
| Path | `POST /api/apps/APP/functions/<name>` | SDK `modules/functions.js:236-265`; bundle `Sm` @348971 ``e.post(`/apps/${t}/functions/${n}`,i||r,{headers:{"Content-Type":a}})`` |
| Headers | everything in §2.1, plus `Base44-Functions-Version: prod` | SDK `client.js:105-110,117-123` |
| Body | `JSON.stringify(payload)`, always an object with an `action` field (no call in the bundle passes a `File`) | SDK `functions.js:238-264` |
| Success | any 2xx with a JSON body. The UI reads `response.data.<field>`. No wrapper. | `interceptResponses:!1` |
| Failure | non-2xx with `{ "error": "<sentence>" }` (§2.3). The UI shows `e.response.data.error`. | every call site with an error handler (§2.3) |
| Anonymous calls | `portalAction request` (`/request` page) and `codeLogin lookup` (`/signin`) come **without** `Authorization` | §6.2 |
| Strings from forms | Values from `FormData.get` or text inputs arrive as **strings**, even numeric ones: `balance`, `requested_balance`, `amount`, `rank_min`. Parse them on the server. **Money** (`balance`, `requested_balance`, `amount`, and the partner API's `balance`/`change`) is parsed strictly by one shared helper: the trimmed string (or a JSON number's decimal text, as partners send `"change": -25`) must match `^-?\d+(\.\d{1,2})?$`, otherwise 400; store it as integer cents. Never round: `1.005` is refused, not turned into `1.01` (review I14, decided). The Bank tab's deposit and withdraw are button clicks, not a form submit, so the input's `step="0.01"` is never enforced by the browser. | for example ``balance:new FormData(t.currentTarget).get(`balance`)`` (bundle @458618); Bank tab ``type:`number`,min:`0`,step:`0.01`,placeholder:`Amount in CAP` `` with `amount:n` sent from `` onClick:()=>c(`deposit`) `` (bundle @552589, @552715) |
| Empty cursor | ``` cursor:o||`` ``` sends `""` for the first page. Treat `""` as "no cursor". | `roster` and `documents` |

The behaviour of each action (balances, fees, ledger lines, rank rules) lies
outside this wire contract. The table below fixes only payloads, response
fields and UI gates.

### 6.2 Every function and action the bundle calls (32 call sites)

Legend for the gate column: **admin** = `User.role==="admin"`; **staff** =
admin or own rank at or above treasurer (§3.4); **any** = any signed-in user;
**anon** = no sign-in needed. The server must enforce the gate itself. Where
a decided rule makes the server stricter than the UI (review I1, I2, I3), the
row shows both, as "UI: … Server: …"; the refusal then appears as the
screen's usual red error text.

| Function · action | Called from (trigger) | Request fields (besides `action`) | Response fields the UI reads | Gate |
|---|---|---|---|---|
| `portalAction` · `enroll` | (a) Main page "Your identity starts here." form `V_` (submit); (b) `/signin` "open a card" step | `full_name`, `dob` (strings from the form) | (a) whole body passed to `onComplete` and treated as the new **Member record** (admins get it selected); (b) `data.error` (also tolerated with status 200), `data.member_code` | any (signed-in; /signin checks `isAuthenticated` first) |
| `portalAction` · `photo` | member card, after UploadPublicFile | `member_id`, `photo_url` | ignored (`t?.()` refresh) | own card or admin (`canEdit:m\|\|d`) |
| `portalAction` · `balance` | balance card "edit" form `ly` | `member_id`, `balance` (string) | body = **Member record** → `onChange` | UI: staff (`ly` gets `admin:f`). Server: staff, but a non-admin may not edit **their own** card; admins may edit any card (review I2, decided) |
| `portalAction` · `renew` | dues panel "Renew — 50 CAP" (disabled when `balance < 50`) | `member_id` | **Member record**; reads `renewed_until` (`YYYY-MM-DD`) for "Renewed through …" | UI: any viewer of the card. Server: **the member themself or an admin** only, because it spends the member's money (review I3, decided) |
| `portalAction` · `assess` | dues panel "Run assessments now" | none | `charges`, `total`, `members` (numbers) | admin |
| `portalAction` · `rank` | Ranks tab selector (`t&&e`) | `member_id`, `rank` (rank key) | **Member record** → `onChange` | admin |
| `portalAction` · `reviewRequest` | admin "Balance change requests" Approve / Reject | `request_id`, `decision` (`approve`\|`reject`), `review_note` (`""` by default) | ignored | admin |
| `portalAction` · `roster` | "Member directory" `lE`; on load, search, rank filter, paging | `search` (string), `rank` (`all` or a rank key), `cursor` (`""` first) | `items` (**full Member records**: clicking one makes it the card on screen; `full_name` is required, `n.full_name.slice(0,2)` would crash on a missing name), `has_more`, `next_cursor` | staff |
| `portalAction` · `review` | document row Approve / Reject (pending documents only) | `document_id`, `status` (`approved`\|`rejected`), `review_note` | ignored | staff (`fE` `admin:f`) |
| `portalAction` · `submit` | "Submit document" dialog | `member_id`, `title`, `category`, `file_uri`, `file_name` | ignored | own card or staff |
| `portalAction` · `documents` | Documents section for staff | `status` (`all`\|`pending`\|`approved`\|`rejected`), `member_id` (`""` = all members), `cursor` | `items` (Document records, as in E10), `has_more`, `next_cursor`, the **same page shape as `v2/list`** | staff |
| `portalAction` · `orderCard` | "Order card — 80 CAP" / "Restore card" `_E` | `member_id` | **Member record** (`card_ordered_on`) → `onChange` | UI: any viewer of the card. Server: **the member themself or an admin** only (review I3, decided) |
| `portalAction` · `accrue` | main page effect, when the own Member id is known | `member_id` | `charges` (truthy → refresh). Errors swallowed (`.catch(()=>{})`). | any (own) |
| `portalAction` · `openingGrant` | same effect | `member_id` | `granted` (truthy → refresh). Errors swallowed. | any (own) |
| `portalAction` · `request` | `/request` page "Request a balance change" | `member_code`, `requested_balance` (string), `note` | any object (shows "Request received"); optional `full_name` | **anon** |
| `institutionAction` · `list` | Bank tab fallback (E9) | none | `institutions` (array of Institution: `id`, `name`, `institution_code`, `balance`). `balance` is **the caller's own holding** in that institution, 0 if none (decided, review I1; E9, Q2) | any |
| `institutionAction` · `create` | Institutions tab "Charter an institution" | `name`, `kind` (`government`\|`school`\|`agency`\|`bank`\|`other`), `note` | ignored (refresh) | admin |
| `institutionAction` · `balance` | institution card "Set balance" | `institution_id`, `balance` (string), `note` | ignored (refresh) | admin |
| `institutionAction` · `deposit` / `withdraw` | Bank tab, per institution | `institution_id`, `amount` (string) | ignored. Error fallback text: "That transfer did not go through." | any member with a card |
| `chatAction` · `list` | `/c` page load | none | `areas` (each: `id`, `name`, `code`, `purpose`, `rank_min`, `theme_color`, `visibility`, `logo_url`, `background_url`, `member_count`, `is_owner`, `can_enter`), `balance` | any |
| `chatAction` · `get` | `/c/:code` page load | `code` | `area` (`id`, `rank_min`, `purpose`, `theme_color`, `visibility`, `allow_stage_pass`, …), `can_read`, `can_post`, `can_moderate`, `can_waive`, `can_pass`, `stage_gap`, `is_owner`, `is_banned`, `ban_reason` | any |
| `chatAction` · `create` | `/c` "Open a chat area" (shows "Costs 20 CAP") | `name`, `purpose`, `rank_min` (string) | ignored (refresh) | any |
| `chatAction` · `promotions` | `/c` spotlight load | none | `promotions` (each: `id`, `title`, `blurb`, `image_url`, `owner_name`, `priority`, `kind`, `code`, `url`) | any |
| `chatAction` · `promote` | promote form ("Promote — 250 CAP") | `title`, `blurb`, `image_url`, `kind` (`chat`\|`link`), `url`, `area_id` | ignored | any |
| `chatAction` · `boost` | promotion card ("300 CAP") | `promotion_id` | ignored | any |
| `chatAction` · `direct` | "Direct message a member" | `member_code` (13 digits) | `code` → navigates to `/c/<code>` | any |
| `chatAction` · `post` | chat composer (maximum 1000 characters) | `area_id`, `body` | **ChatMessage record** (`id`, `area_id`, `body`, `member_name`, `created_date`), appended when `t?.id` | `can_post` |
| `chatAction` · `view` | locked area "Stage pass — 30000 CAP" (when `stage_gap===1&&can_pass`) | `area_id`, `allow: true` | ignored (refresh) | any |
| `chatAction` · `setStagePass` | area header toggle | `area_id`, `allow` (boolean) | ignored. **No try/catch** (`async function h(){c&&(await Z.functions.invoke(…),m())}`), so a failure shows nothing to the person. | `can_waive` |
| `chatAction` · `moderation` | moderation panel `gD` load | `area_id` | `bans` (`id`, `member_name`, `member_code`, `reason`), `guests` (`id`, `member_name`, `member_code`) | `can_moderate` |
| `chatAction` · `ban` / `unban` / `whitelist` / `unwhitelist` | moderation panel (retry wrapper `fD`) | `area_id`, plus `member_code` and `reason` (ban), `ban_id` (unban), `member_code` (whitelist), `guest_id` (unwhitelist) | ignored (panel re-fetches) | `can_moderate` |
| `chatAction` · `customize` | Studio `hD` (retry wrapper `fD`) | `area_id`, plus either `purpose`, `theme_color` and `visibility`, or `logo_url`, or `background_url` | ignored | `is_owner` |
| `codeLogin` · `lookup` | `/signin` "Cap Sign In", last 5 digits of the 13-digit code (also read from `?digits=`) | `digits` (string, up to 5 digits) | `member` (`full_name`, `email`, `rank`) | **anon**; behaviour in the auth spec |

Prices in the labels come from ``var gE={start:20,join:1,stageView:3e4,promotion:250,boost:300,card:80}``
(bundle @570213) and the dues text "Membership renews for 50 CAP. A 3%
assessment is taken from the balance every 30 days" (`by`, bundle @464636).
They are shown here only to identify the buttons; the function specs own
the rules.

Evidence for the table: the 32 `Z.functions.invoke(` sites (bundle @428408 …
@648835) and the field reads quoted above. Representative snippets:

```js
// accrue + openingGrant on load (bundle @572033)
Z.functions.invoke(`portalAction`,{action:`accrue`,member_id:c.id}).then(({data:t})=>{e&&t?.charges&&(…)}).catch(()=>{}),
Z.functions.invoke(`portalAction`,{action:`openingGrant`,member_id:c.id}).then(({data:t})=>{e&&t?.granted&&(…)}).catch(()=>{})
// roster (bundle @555619)
queryFn:async()=>(await Z.functions.invoke(`portalAction`,{action:`roster`,search:n,rank:i,cursor:o||``})).data
// chat get (bundle @648630) and list (bundle @620928)
(await Z.functions.invoke(`chatAction`,{action:`get`,code:e})).data   …   let u=a?.areas||[]
// post (bundle @623596)
let{data:t}=await Z.functions.invoke(`chatAction`,{action:`post`,area_id:e.id,body:n});i(``),t?.id&&u(e=>…[...e,t])
// enroll on /signin (bundle @602790)
let{data:e}=await Z.functions.invoke(`portalAction`,{action:`enroll`,full_name:a,dob:s});if(e?.error){m(e.error);return}f(e)
```

**Confidence:** high for the payload fields and response paths (read
directly). The gates are the UI's gates (high); that the server must repeat
them is a security requirement.

### 6.3 Unknown function names and actions

Answer `404 {"error":"Unknown function."}` for an unknown function and
`400 {"error":"Unknown action."}` for an unknown `action`. Use one shared
helper for every function (`portalAction`, `institutionAction`, `chatAction`,
`codeLogin`), so the text is the same everywhere (review I22). **(medium; the
UI never sends these)**

### 6.4 `siteBalanceApi`: external partner API (not called by the bundle)

### `siteBalanceApi` (POST)
- **Called from:** outside websites, not the bundle. The Sites tab shows the URL as
  ``var ZT=(location.origin+`/functions/siteBalanceApi`)``. That is our
  `scripts/patches.json` rewrite of the original
  `https://cap-vault.base44.app/functions/siteBalanceApi` (bundle @539230).
- **Request:** `POST /functions/siteBalanceApi` with headers `x-api-key: cap_<48 hex>` and
  `Content-Type: application/json`. Body
  `{ "member_code": "1234567890123", "change": -25, "note": "Order #1043" }`.
  Per the on-screen help: "Include `balance` to set it, `change` to add or
  subtract, or neither to just read it."
- **Response used by UI:** none. **The reply format is not visible anywhere in
  the bundle.** (Q7)
- **UI error handling:** none (external caller).
- **Behaviour (inferred):**
  1. Look up the `TrustedSite` by `api_key`. A missing key or `status !== "active"` gets 401/403. **(high: "until you add one, no outside site can touch a balance", Pause/Resume)**
  2. "Calls from a browser are only allowed from the address you linked". When an
     `Origin` header is present, it must equal the site's `website_url` (stored as an
     origin). Answer CORS with `Access-Control-Allow-Origin: <that origin>`, and
     answer the `OPTIONS` preflight, which carries no key, for any origin
     that belongs to an active site, allowing headers `x-api-key, content-type`.
     Server-to-server calls without `Origin` are allowed. **(medium)**
  3. Read, set or change the Member found by `member_code`. **(high from the help text; the details belong to the balance spec)**
  4. Increase `request_count` by one and set `last_used` to now. The Sites tab shows "N calls · last used <date>". **(high)**
- **Who may call it:** holders of an active key. No user token.
- **Side effects:** Member balance updated, `TrustedSite.request_count` and `last_used` updated, most likely a `LedgerEntry` line (balance spec).
- **Evidence:** the help block ``POST ${ZT}\nx-api-key: cap_your_key\nContent-Type: application/json\n\n{ "member_code": "1234567890123", "change": -25, "note": "Order #1043" }`` and ``Number(e.request_count)||0,` call`…e.last_used?`last used `+py(new Date(e.last_used)):`never used` `` (bundle @538808 and @542460).
- **Open questions:** Q7. Also route `POST /api/apps/APP/functions/siteBalanceApi` to the same handler, in case partners copied the SDK-style URL. **(low)**

---

## 7. App-level endpoints (boot and periodic)

Boot order seen in the bundle:
1. `GET /api/apps/public/prod/public-settings/by-id/APP` (auth provider, on mount).
2. If there is a token: `auth.me()` → `GET /api/apps/APP/entities/User/me` (auth spec).
3. On the main page: E1 (`Member/v2/list?q={"user_id":…}&limit=1`).
4. Then `portalAction accrue` and `openingGrant`.

Nothing runs on a timer except the chat poll (E12). Analytics is off.

#### A1. `app.getPublicSettings`
- **Called from:** auth provider `x_`, once on mount, before anything else.
- **Request:** `GET /api/apps/public/prod/public-settings/by-id/6ac421a97b16077abb520671`. It must work with or without `Authorization`: the SDK attaches a stored token if there is one, but the call runs before the provider checks it.
- **Response used by UI:** stored as `appPublicSettings` and **never read** (no consumer in the bundle). After success the provider checks `m_.token`: with a token it calls `auth.me()`, otherwise it marks auth as checked.
- **UI error handling:** `e.status===403&&e.data?.extra_data?.reason` →
  `auth_required` ("Authentication required") or `user_not_registered`
  (the "Access Restricted … not registered" screen). Any other error →
  `{type:'unknown', message}`, which blocks the app.
- **Behaviour:** minimal answer `200 {"id":"6ac421a97b16077abb520671","public_settings":"public_without_login"}`.
  **Never answer 403 here** unless the auth spec deliberately wants those
  screens. **(high)**
- **`public_settings` is a string, not an object (corrected, review W2 / I13).**
  The SDK types it as the app's visibility:
  `export type AppPublicSettings = "private_with_login" | "public_with_login" | "public_without_login" | "workspace_with_login" | string;`
  (SDK `modules/app.types.d.ts:19`) and `public_settings: AppPublicSettings;`
  (`:30`). `public_without_login` ("Public (no login): Anyone", `:13`) matches
  this app: `/request` and `/signin` work without signing in. Nothing in the
  bundle reads the value today, so `{}` was harmless, but a later SDK that
  checks it would misbehave. Same value as auth spec 5.1 and R2; the scaffold
  already sends it (`src/compat/app.ts`). **(high for the type; medium for the
  exact value)**
- **Who may call it:** anyone.
- **Side effects:** none.
- **Evidence:** ``let e=await Z.app.getPublicSettings();m(e),m_.token?await g():(o(!1),i(!1),f(!0)),c(!1)}catch(e){…if(e.status===403&&e.data?.extra_data?.reason){let t=e.data.extra_data.reason;u(t===`auth_required`?…:t===`user_not_registered`?…`` (bundle @418049); SDK `modules/app.js:11-12`.
- **Open questions:** none.

#### A2. Analytics: `POST /api/apps/APP/analytics/track/batch`
- Not sent while `public/index.html` keeps `<meta name="base44-analytics" content="off">`. The SDK then returns no-op `track`/`cleanup` (SDK `modules/analytics.js:157-165`; bundle ``if(Tp(),!i||!Y.config?.enabled||$f||Sp.analyticsMode===`off`)return{track:()=>{},cleanup:()=>{}}``).
- If someone removes the meta tag, the SDK posts `{events:[…]}` batches, including a heartbeat every 60 s (`heartBeatInterval:6e4`), and may use `navigator.sendBeacon`. **Stub:** `200 {}`. **(high)**
- Open question Q9.

#### A3. App logs: `POST /api/app-logs/APP/log-user-in-app/<page>`
- Defined in the SDK (`modules/app-logs.js:14-19`) but **never called** by this bundle (`logUserInApp(` appears only in its definition), and it is gated on analytics consent anyway. **No route needed.** A `200 {}` stub costs nothing. **(high)**

#### A4. Realtime socket: `/ws-user-apps/socket.io/`
- See §4. Opened only when a chat area is shown. Answered with the §4.3 (a)
  decline (decided, review M5), never a 404.

#### A5. Out of scope here (listed so the router reserves them)
- Auth: `/api/apps/APP/entities/User/me` (GET, PUT) and `/api/apps/APP/auth/*` (auth spec).
- Actors: `POST /api/apps/APP/actors/<name>/connection-token`, `…/rooms/<room>/requests`,
  and the WebSocket `wss://<host>/parties/<name>/<room>?_pk=…&app_id=…&handler=…[&token=…][&fv=…]`
  (bundle `c_`, @410557; actors spec). The CLI answers actors with 500
  "Actors are not available in local development" (`main.ts:93-97`).

#### A6. Static files and SPA routes
- Serve `public/` unchanged. Client routes (fall back to `index.html`): `/`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/request`, `/signin`, `/c`, `/c/:code`, and `*` (the 404 page) (``path:`…` `` list in the bundle, ending with `` (0,L.jsx)(rc,{path:`*`,element:(0,L.jsx)(y_,{})}) ``, bundle @656427). Never fall back for `/api/*`, `/functions/*`, `/media/*`, `/ws-user-apps/*` or `/parties/*`.
- **Decided `run_worker_first` list (review M6):** exactly `/api/*`, `/functions/*`, `/media/*`, `/ws-user-apps/*`, `/parties/*`, under `assets` in `wrangler.jsonc`, with `not_found_handling: "single-page-application"`. In SPA mode a browser navigation to a path that is not a file in `public/` gets `index.html` without the Worker running, unless the path is in this list. That matters for files: the document "View" button opens the signed URL as a navigation (`window.open(t,'_blank','noopener,noreferrer')`, I3), so `/media/*` must be listed or the person would see the app instead of their document. There is **no `/files/*` entry**, because no route uses that layout (§5). `wrangler.jsonc` already has this list (in another order, which does not matter). **(high for the mechanism; the list itself is our decision)**
- `index.html` points to `/icons/logo.png`, `/manifest.json` and `/icons/logo-og.png`. **These are not in `public/`**, so they 404 harmlessly unless we add them.

---

## 8. Checklist

| Endpoint | Method | Used by | Must implement |
|---|---|---|---|
| `/api/apps/APP/entities/{Member,LedgerEntry,BalanceRequest,Institution,InstitutionEntry,Document,TrustedSite,ChatMessage}/v2/list` | GET | E1, E2, E6–E12 | **yes** |
| `/api/apps/APP/entities/{Member,LedgerEntry,BalanceRequest,Institution,ChatArea,Promotion}/count` | GET | admin dashboard (E4) | **yes** |
| `/api/apps/APP/entities/{Member,Document}/aggregate` | POST | Ranks tab (E5), dashboard (E4) | **yes** |
| `/api/apps/APP/entities/Member/{id}` | GET | after assessments (E3) | **yes** (generic `get` works for any entity) |
| `/api/apps/APP/entities/TrustedSite` | POST | Sites tab add (E11) | **yes** |
| `/api/apps/APP/entities/TrustedSite/{id}` | PUT | Sites tab Pause/Resume (E11) | **yes** |
| `/api/apps/APP/entities/TrustedSite/{id}` | DELETE | Sites tab Revoke (E11) | **yes** |
| `/api/apps/APP/entities/{Entity}` (positional array list) | GET | nothing | no (optional, cheap) |
| `/api/apps/APP/entities/{Entity}` | DELETE (deleteMany), `/bulk`, `/update-many`, `/upsert`, `/import` | nothing | no |
| `/api/apps/APP/entities/User/me` | GET, PUT | auth provider, pages | see auth spec |
| `/api/apps/APP/auth/*` | various | login, register, OTP, reset | see auth spec |
| `/api/apps/APP/integration-endpoints/Core/UploadPublicFile` | POST (multipart `file`) | photo, chat logo and background, promotion image (I1) | **yes** |
| `/api/apps/APP/integration-endpoints/Core/UploadPrivateFile` | POST (multipart `file`) | document upload (I2) | **yes** |
| `/api/apps/APP/integration-endpoints/Core/CreateFileSignedUrl` | POST (JSON) | document "View" (I3) | **yes** |
| `/api/apps/APP/integration-endpoints/Core/*` (others), `/installable/*`, `/api/apps/APP/integrations/custom/*` | POST | nothing | no |
| `/media/public/{key}` (our design, the only public layout) | GET, HEAD | `<img src>` of `file_url` (photos, chat logos and backgrounds, promotion images) | **yes** |
| `/media/private/{key}?exp=<unix>&sig=<hmac>` (our design, the only private layout) | GET, HEAD | `signed_url` (documents) | **yes** |
| `/api/apps/APP/functions/portalAction` | POST | 15 actions (§6.2) | **yes** |
| `/api/apps/APP/functions/institutionAction` | POST | 5 actions | **yes** |
| `/api/apps/APP/functions/chatAction` | POST | 16 actions | **yes** |
| `/api/apps/APP/functions/codeLogin` | POST | `/signin` lookup | **yes** (behaviour in the auth spec) |
| `/functions/siteBalanceApi` | POST, OPTIONS | partner websites (§6.4) | **yes** |
| `/api/apps/APP/functions/siteBalanceApi` | POST, OPTIONS | possibly partners | stub (alias of the above) |
| `/api/apps/public/prod/public-settings/by-id/APP` | GET | auth provider on boot (A1) | **stub**: `200 {"id":APP,"public_settings":"public_without_login"}` (a string, W2) |
| `/api/apps/APP/analytics/track/batch` | POST | only if the analytics meta tag is removed (A2) | stub `200 {}` |
| `/api/app-logs/APP/log-user-in-app/{page}` | POST | never | no |
| `/ws-user-apps/socket.io/?EIO=4&transport=websocket…` | GET (WebSocket) | ChatMessage.subscribe (§4) | **yes, decided:** the §4.3 (a) decline (open + `44`), never 404; full parity (§4.3 b) later |
| `/api/apps/APP/actors/…`, `wss://…/parties/…` | POST, WebSocket | CallRoom | see actors spec |
| `/assets/*`, `/index.html`, SPA routes | GET | browser | **yes** (static) |
| `/icons/logo.png`, `/icons/logo-og.png`, `/manifest.json` | GET | `index.html` head | optional (missing today) |

---

## 9. Open questions for the owner

Each question has an answer we will assume if we hear nothing.

1. **Charge history for senior ranks.** When a Treasurer, or anyone ranked
   above, who is *not* an administrator opens another member's card, should
   they see that member's charge history?
   *If no answer:* yes. The screen is built to show it for any card a senior
   member opens. (= consolidated Q47)
2. **What "Held" means on the Bank tab.** On the Bank tab each institution
   shows a "Held" amount. Should a member see **their own** money in that
   institution, or the institution's **total**?
   *If no answer:* members see their own money in each institution (0 where
   they have put nothing in); administrators see the totals. Members cannot
   read the institution list directly, so the tab always asks the server for
   "your accounts", and institution totals stay private. The tab is titled
   "Your accounts, in one place." (E9, §6.2; review I1, institutions spec
   3.1 Option A). (= consolidated Q98)
3. **Live chat.** Is it acceptable if new chat messages appear within about 2
   seconds, rather than instantly?
   *If no answer:* yes. We launch with the 2-second refresh the app already
   has, and may add instant delivery later. (= consolidated Q66)
4. **Document "View" links.** How long should the link that opens a private
   document keep working?
   *If no answer:* 5 minutes, which was Base44's default. (= consolidated Q61)
5. **Picture sizes for chat areas and promotions.** The app limits member
   photos to 5 MB and documents to 20 MB, but sets no limit for chat logos,
   chat backgrounds and promotion pictures. What should their limit be?
   *If no answer:* 5 MB, the same as member photos. (= consolidated Q64)
6. **Files already uploaded.** Do you have copies of the photos and documents
   that members uploaded to Base44 (for example in a data export)?
   *If no answer:* we import whatever the export contains. Photos or documents
   we cannot copy will show as missing, and members would need to upload them
   again. (= consolidated Q65)
7. **Outside websites.** Does any outside website already use the balance link
   (`siteBalanceApi`)? If so, can its developer tell us exactly what reply
   their site expects?
   *If no answer:* nobody depends on the exact reply. We will send back a small,
   documented reply with the member number and the balance. (= consolidated Q111)
8. **Number of members.** About how many members does the registry have? The
   admin "Transactions" list can only put names on the 200 newest members.
   Older members show as "A member".
   *If no answer:* fewer than 200 members, so this does not matter yet.
   (= consolidated Q25)
9. **Visitor statistics.** Base44 offered visitor analytics, and this copy has
   them switched off. Do you want any visitor statistics?
   *If no answer:* no. Analytics stay off. (= consolidated Q119)
10. **Who may open private documents.** Who should be able to open a member's
    private documents: only that member and administrators, or also
    Treasurers and above?
    *If no answer:* the member, administrators, and Treasurers and above,
    because the app shows all documents to that group. (= consolidated Q60)

---

## 10. What this file could not settle

- **The reply format of `siteBalanceApi`.** The bundle never reads it (Q7).
- **Base44's own permission rules for these entities.** The schemas are not in
  the bundle. §3.4 follows the UI's gates; whether Base44 enforced the same
  rules is unknown. In particular, whether members could read `Institution`
  (and so saw totals under "Held") is unknown; we decided they cannot (Q2,
  review I1).
- **The live data's timestamp format** (naive versus `Z`, §2.4). Check it in
  the export.
- **`UploadPublicFile`.** It is missing from SDK 0.8.67's typings and from the
  CLI. The `{file_url}` shape comes from the bundle's destructuring only.
- **The exact Base44 `public-settings` value and `v2/list` cursor format.** The
  SDK types `public_settings` as a visibility string, so we send
  `"public_without_login"` (A1); which value Base44 stored for this app is
  unknown. The UI ignores that value and treats the cursor as opaque, so our
  own choices are safe.
