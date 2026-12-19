# Spec: balances, balance requests, ledger views and the document vault

Reconciled with docs/specs/_coverage-review.md (conflicts I2, I12, I14, I18, I19, gaps M3c, M6, fixes W: none apply to this file).

Scope: these `portalAction` actions: `balance`, `request`, `reviewRequest`, `documents`, `submit`, `review`. The spec also covers the entity and file endpoints that the same screens call directly: `LedgerEntry`, `BalanceRequest` and `Document` reads, plus `Core.UploadPrivateFile` and `Core.CreateFileSignedUrl`.

Sources (read-only):

- **Bundle:** `public/assets/index-DzLh3DQ7.js`. Every snippet below is copied verbatim from it, and `…` marks a cut.
- **SDK:** `@base44/sdk` 0.8.67, `package/dist/…`, cited by path and line.
- **CLI:** Base44 CLI 0.3.13 dev server, `src/cli/dev/dev-server/…`, cited by path and line.

Confidence labels: **[high]** means the bundle shows it directly. **[medium]** means it is strongly implied by the bundle. **[low]** means it is our assumption or design choice. Questions for the owner are collected in section 9 and referred to as **Q1**, **Q2** and so on.

---

## 0. Conventions every action below relies on

### 0.1 URLs

| What | Path | Evidence |
|---|---|---|
| App id | `6ac421a97b16077abb520671` | bundle: ``{appId:`6ac421a97b16077abb520671`,token:$p(),functionsVersion:`prod`,appBaseUrl:void 0}`` |
| API base | same origin, `/api` | bundle: ```Z=f_({appId:h_,token:g_,functionsVersion:__,serverUrl:``,appBaseUrl:v_})```; SDK `dist/client.js` L117-123 (``baseURL: `${serverUrl}/api` ``) |
| Backend function | `POST /api/apps/{appId}/functions/portalAction`, JSON body `{action, …}` | SDK `dist/modules/functions.js` L36-64 |
| Entity cursor page | `GET /api/apps/{appId}/entities/{Entity}/v2/list?q=<json>&limit=<n>&cursor=<c>&sort=<s>` | SDK `dist/modules/entities.js` L77-94 |
| Entity count | `GET /api/apps/{appId}/entities/{Entity}/count?q=<json>` → `{count}` | SDK `dist/modules/entities.js` L134-141 |
| Entity aggregate | `POST /api/apps/{appId}/entities/{Entity}/aggregate` (JSON spec) → `{rows, truncated}` | SDK `dist/modules/entities.js` L143-145; `entities.types.d.ts` L123-157 |
| Core file integrations | `POST /api/apps/{appId}/integration-endpoints/Core/{UploadPrivateFile,CreateFileSignedUrl}` | SDK `dist/modules/integrations.js` L66-69 |

Headers the browser sends:

- `Authorization: Bearer <token>` when the visitor is signed in.
- `X-Base44-Anonymous-Id` when the visitor is not signed in (SDK `dist/utils/axios-client.js` L182-185).
- `Base44-Functions-Version: prod` on function calls.
- `X-App-Id` on every call.

The backend can ignore all of them except `Authorization`.

### 0.2 Two kinds of error reader. Every error body must carry both `error` and `message`.

- **Function calls** (`Z.functions.invoke`) use an axios client with `interceptResponses: false` (SDK `dist/client.js` L117-123). The UI receives a raw axios error and reads `e.response?.data?.error || e.message`.
- **Entity and Core integration calls** use the main client, which unwraps `response.data` on success (`axios-client.js` L234). On failure it throws a `Base44Error` whose message is `data.error.message || data.message || data.detail || error.message` (`axios-client.js` L238). This error has no `.response`, so the UI ends up showing `e.message`.

**Rule for our Worker [high]:** every non-2xx response carries a JSON body `{"error": "<plain sentence>", "message": "<same sentence>"}`. Both readers then show a human sentence and never fall back to "Request failed with status code 403".

**Errors must use a non-2xx status [high].** The UI treats any 2xx as success. For example, `request` would show "Request received" for a body like `{error:"…"}`, and `balance` would close the edit form. The `enroll` action is the only place that checks `data.error` on a 200 response.

The list queries use `To=new oo({defaultOptions:{queries:{refetchOnWindowFocus:!1,retry:1}}})`, so a failing read is retried once before the error is shown.

### 0.3 Permission levels used on these screens

The dashboard (`vE`) computes:

```js
let d=s.role===`admin`,f=d||(c?iy(c.rank)>=ay:!1),p=d?n:f&&n||c,m=!!c&&p?.id===c.id;
```

with

```js
function iy(e){let t=ny.findIndex(t=>t.key===e);return t<0?0:ny.length-1-t}var ay=iy(`treasurer`)
```

Here `s` is the result of `Z.auth.me()`, `c` is the caller's own Member (``Z.entities.Member.filter({user_id:s.id},{limit:1})).items[0]``), and `n` is the member picked in the directory.

| Name in this spec | UI variable | Definition |
|---|---|---|
| **Anonymous** | – | Not signed in. Can only reach `/request`. |
| **Member** | `c` | Signed-in user with a Member record whose `user_id` is their User id. |
| **Staff** ("Treasurer or above") | `f` | `User.role === "admin"`, **or** own Member rank level ≥ `iy('treasurer')` = 6. |
| **Admin** | `d` | `User.role === "admin"`. |
| **Shown member** | `p` | For an Admin, the selected member (none until one is picked). For other Staff, the selected member, or themselves if none is selected. For a Member, always themselves. |

Rank levels (`iy`). An unknown rank counts as level 0:

| key | tier | level | counts as Staff? |
|---|---|---|---|
| founder | I | 11 | yes |
| governor | II | 10 | yes |
| chancellor | III | 9 | yes |
| magistrate | IV | 8 | yes |
| bureau-director | V | 7 | yes |
| treasurer | VI | 6 | yes |
| registrar | VII | 5 | no |
| archivist | VIII | 4 | no |
| schoolmaster | IX | 3 | no |
| chartered-member | X | 2 | no |
| citizen | XI | 1 | no |
| resident | XII | 0 | no |

The server must recompute these levels from the token and the database on every call and must never trust the client [high]. The UI gates are cosmetic: anyone can POST any action.

### 0.4 Money: 2-decimal amounts, not integers

**Evidence that money is a decimal with exactly two places [high]:**

- Formatter: ``function fy(e){return Number(e||0).toLocaleString(`en-US`,{minimumFractionDigits:2,maximumFractionDigits:2})}``
- Card: ``Number(e.balance).toLocaleString(`en-US`,{minimumFractionDigits:2,maximumFractionDigits:2})``. There is no `||0` here, so a null balance would print "NaN".
- Inputs: ``type:`number`,step:`0.01` `` (Edit balance), and ``type:`number`,step:`0.01`,min:`0`,placeholder:`0.00` `` (request page).
- Rounding to cents in the assessment estimate: ``estimate:Math.round(Math.max(0,Number(e?.balance)||0)*uy*100)/100``
- Numeric comparisons: ``h=Number(e.balance)>=50`` (renew button).

**Backend rules:**

1. Store every money column as an **integer number of cents** in D1 (`INTEGER`) and convert at the API boundary. This is our design choice [low], made to avoid floating-point drift.
2. Return money to the UI as a **JSON number** in CAP with at most two decimals, for example `125.5` or `-12.34`. Never return a string, a value with thousands separators, or `null` [high]. `Member.balance` defaults to `0`.
3. Never return float noise such as `0.30000000000000004` [high]. The edit box is prefilled with the raw value (``defaultValue:e.balance``), and the browser's `step=0.01` check would then block "Save balance".
4. Money inputs arrive as **strings** from `FormData` or controlled inputs. Parse them with a strict decimal rule: trim, then match `^-?\d+(\.\d{1,2})?$`, then convert to cents. Reject anything else with 400 [medium]. **Never round an input** to make it fit: `"1.005"` is refused, not stored as 1.00 or 1.01. This is the single parsing rule for every money input in every spec (review I14; settled for all specs): `balance` and `requested_balance` here, and `institutionAction` `balance`, `deposit`, `withdraw` and the partner API in the institutions spec. Status codes follow the shared rule: 400 for malformed input, 409 only for "not enough CAP" (review I15), which no action in this file can hit.
   - Both forms in this file are real form submits (``(0,L.jsxs)(`form`,{onSubmit:l,className:`flex flex-wrap gap-2`,…`` for Edit balance, @459672; ``(0,L.jsxs)(`form`,{onSubmit:f,className:`space-y-4`,…`` for the request page, @600646; no form in the bundle sets `noValidate`), so the browser's `step=0.01` check runs first and blocks more than two decimals; rejecting them costs real users nothing here [high]. That is not true everywhere: the Bank tab's deposit and withdraw are button clicks (``disabled:!!i||!n,onClick:()=>c(`deposit`)``, @552698), so `step` is never enforced there and `1.005` can arrive. That is why the rule refuses rather than rounds.
   - Side effect of the strict rule [medium, from the HTML "valid floating-point number" grammar, not the bundle]: a `type=number` box also accepts `.5` and exponent forms such as `1e2`, and passes them on as typed. The rule refuses these with 400. The message must show the expected format, for example "Enter an amount like 125.50.", so the person can retype it.
5. Ledger `amount` is **signed**. A negative amount is money taken from the balance and is shown red with "−". A positive amount is money added and is shown with "+". Evidence: ``Number(e.amount)<0?`−`:`+`,fy(Math.abs(Number(e.amount)))``. `balance_after` is the balance after the line was applied [high].

---

## 1. Screen map

| UI element (visible text) | Component | Visible to | Backend calls |
|---|---|---|---|
| "Cap Cash balance", "Recorded balance", "Managed by a Treasurer or above. No deposits or transfers." | `ly` | anyone viewing a shown member | none (reads `Member.balance`) |
| "Edit balance" → "New balance" box → "Save balance" / "Cancel" | `ly` | Staff (also on their own card; the server refuses that for non-admins, Q1) | `portalAction.balance` |
| "Dues & assessments" → "Charge history" ("Loading ledger…", "No charges recorded yet.") | `by` → `vy` | anyone viewing a shown member | `LedgerEntry` v2/list `{member_id}`, limit 8 |
| Stat tiles "Ledger entries", "Balance requests", "Stored documents", "Awaiting approval" | `hE` | Admin | `LedgerEntry/count`, `BalanceRequest/count`, `Document/aggregate` |
| "Transactions" → "Open the list" | `mE` | Admin | `LedgerEntry` v2/list, limit 60; `Member` v2/list, limit 200 |
| "Balance change requests · N awaiting review" | `UT` | Admin, only while at least one request is pending | `BalanceRequest` v2/list `{status:'pending'}`, limit 10; `portalAction.reviewRequest` |
| Public page `/request` (tab title "Balance Request"; heading "Request a balance change") | `ZE` | anyone, no sign-in | `portalAction.request` |
| "Documents & paperwork" (one member) | `fE` | Member (own records); Staff (shown member) | Member: `Document` v2/list. Staff: `portalAction.documents` |
| "All documents & approvals" | `fE` with `member:null` | Staff on the Documents tab; Admin with nobody selected | `portalAction.documents` with `member_id:''` |
| "Add document" → "Add a document" dialog → "Submit for approval" | `dE` | whoever sees a single-member document list | `Core.UploadPrivateFile`, then `portalAction.submit` |
| "View" on a document | `uE` | anyone who sees the row | `Core.CreateFileSignedUrl` |
| "Approve" / "Reject" plus "Optional review note" on pending documents | `uE` | Staff | `portalAction.review` |
| "Set balance" on a charter (institution) | `tE` | Admin (Charters tab) | `institutionAction.balance`, **out of scope** (section 8) |

Evidence for the placement:

```js
d&&(0,L.jsxs)(L.Fragment,{children:[(0,L.jsx)(hE,{}),(0,L.jsx)(UT,{onChange:h})]}) … p&&(0,L.jsxs)(`div`,{className:`grid xl:grid-cols-2 gap-5 mb-5`,children:[(0,L.jsx)(sy,{member:p,canEdit:m||d,onChange:h}),(0,L.jsx)(ly,{member:p,admin:f,onChange:h},p.id)]}),p&&(0,L.jsx)(by,{member:p,admin:d,onChange:h},`dues-`+p.id),p&&(0,L.jsx)(_E,{member:p,onChange:h},`card-`+p.id),(p||f)&&(0,L.jsx)(fE,{member:e===`documents`&&f?null:p,admin:f},e===`documents`&&f?`all`:p?.id||`all`)
```

The refresh helper `h` runs after most writes:

```js
function h(e){e&&n?.id===e.id&&r(e),o.invalidateQueries({queryKey:[`self`]}),o.invalidateQueries({queryKey:[`directory`]}),o.invalidateQueries({queryKey:[`stats`]}),o.invalidateQueries({queryKey:[`ledger`]}),o.invalidateQueries({queryKey:[`rankCounts`]}),o.invalidateQueries({queryKey:[`requests`]})}
```

The selected member `n` is local React state, not a query. The only way the card of a selected member refreshes is `r(e)`, which runs when the response object's `id` matches.

---

## 2. Action specs

### `portalAction.balance`

- **Called from:** the Overview or Documents tab, on the "Cap Cash balance" card of the shown member (`ly`). Staff click "Edit balance". An inline form opens with one number box, "New balance", prefilled with the current balance. The request is sent when the form is submitted with "Save balance". The button reads "Saving…" while the call is pending.
- **Request:**

  | field | type | value / origin |
  |---|---|---|
  | `action` | string | `"balance"` |
  | `member_id` | string | `id` of the shown member (`e.id`) |
  | `balance` | **string** | text of the `balance` box via `new FormData(form).get('balance')`, for example `"125.50"`. It can be negative, because the box has no `min`. |

- **Response used by UI:** the whole `data` object goes to `onChange` (`h`). If `data.id` equals the selected member's id, `data` replaces the card's member object, and the card then re-renders `full_name`, `member_code`, `rank`, `balance`, `photo_url`, `created_date`, `renewed_until`, `tax_anchor`, `dob` and so on. Then `self`, `directory`, `stats`, `ledger`, `rankCounts` and `requests` are refetched. **Return the full updated Member record** [high].
- **UI error handling:** `e.response?.data?.error||e.message` appears in red under the form (`role="alert"`). The form stays open.
- **Behaviour (inferred):**
  1. Require a valid sign-in, else 401 [high].
  2. Allow only Staff: role admin, or the caller's own Member rank level ≥ 6. Otherwise return 403, for example "Only a Treasurer or above can change balances." [high for the UI gate; the server must repeat it].
  3. Load the Member with id `member_id`. Return 404 if it is missing [high].
  4. **No self-edit for non-admin Staff.** If the caller is not an Admin and `member_id` is the caller's own Member (the Member whose `user_id` is the caller's user id), return 403 "You cannot change your own balance. Ask another Treasurer or an administrator." Administrators may change any balance, their own included [low: our rule, decided in review I2 / consolidated Q42; **Q1**]. The UI does not hide the button in this case, so the refusal shows as the red error under the form: `ly` gets `admin:f` and no "own card" flag (``(0,L.jsx)(ly,{member:p,admin:f,onChange:h},p.id)``, bundle @575886), the button is gated on that flag alone (``t&&(0,L.jsxs)(Q,{variant:`outline`,size:`sm`,onClick:()=>i(!0),children:[…,`Edit balance`]})``, @460355), and a non-admin Treasurer with nobody selected is shown their own card (`p=d?n:f&&n||c`, @572726). So this is the case such a Treasurer meets first, not an edge case [high for the UI facts].
  5. Parse `balance` with the money rule in 0.4. Return 400 if it is empty, not a number, or has more than two decimals [high]. For negative values see **Q3**; we assume they are refused with 400, for example "A balance cannot be below zero." [low]. There is no upper limit (**Q4**).
  6. Compute `delta = new − old` in cents. If `delta = 0`, return the Member unchanged and write no ledger line [low].
  7. In a single D1 batch: update `Member.balance` (guarded with `WHERE balance_cents = old` so that a concurrent assessment is not overwritten; see section 6 for the retry and the 409), and insert a `LedgerEntry` `{member_id, kind:'adjustment', amount: delta, balance_after: new, note: '', period: null}` [medium]. `adjustment` is a ledger kind the UI labels "Adjustment", this is the only screen that sets an arbitrary balance, and `h` refetches `ledger` afterwards. For the note text see **Q5** and **Q6**. The note must not contain the words "Cap Government", or the Transactions list would show the adjustment as a payment to the government (section 3.2).
  8. Return the updated Member [high].
- **Who may call it:** the UI shows "Edit balance" only to Staff (`ly` receives `admin:f`). The server must enforce Staff as well. Staff may edit any member, including higher ranks, as the UI allows (**Q2**). The one gate the UI does not show: a non-admin Staff member may **not** edit their own balance (step 4, **Q1**); another Treasurer-or-above or an administrator must do it. Administrators may edit any card, their own included.
- **Side effects:** `Member.balance` and one `LedgerEntry` (kind `adjustment`).
- **Evidence:**

  ```js
  async function l(t){t.preventDefault(),o(!0),c(``);try{let{data:r}=await Z.functions.invoke(`portalAction`,{action:`balance`,member_id:e.id,balance:new FormData(t.currentTarget).get(`balance`)});n(r),i(!1)}catch(e){c(e.response?.data?.error||e.message)}finally{o(!1)}}
  ```
  ```js
  (0,L.jsx)($,{"aria-label":`New balance`,name:`balance`,defaultValue:e.balance,type:`number`,step:`0.01`,required:!0,className:`w-36`}),(0,L.jsx)(Q,{type:`submit`,disabled:a,children:a?`Saving…`:`Save balance`})
  ```
  ```js
  children:[`Managed by a Treasurer or above.`,(0,L.jsx)(`br`,{}),`No deposits or transfers.`]}),t&&(0,L.jsxs)(Q,{variant:`outline`,size:`sm`,onClick:()=>i(!0),children:[(0,L.jsx)(Yn,{size:13,className:`mr-2`}),`Edit balance`]})
  ```
- **Open questions:** Q1, Q2, Q3, Q4, Q5, Q6.

### `portalAction.request`

- **Called from:** the public page `/request`. Its browser-tab title is "Balance Request" (`public/index.html`: `"/request": "Balance Request"`), its heading is "Request a balance change", and its subtitle is "No sign-in needed — just your member number". The page is linked from `/login` as "Request a balance change without signing in". The request is sent on submit with "Send request" (shown as "Sending…" while pending).
- **Request:**

  | field | type | value / origin |
  |---|---|---|
  | `action` | string | `"request"` |
  | `member_code` | string | as typed into "Member number". `maxLength` 20, numeric keyboard, placeholder "13 digits from your CAP card", required. It is not trimmed or filtered client-side. |
  | `requested_balance` | **string** | "Requested balance (CAP)" box: `type=number`, `min=0`, `step=0.01`, required. The browser blocks negatives and more than two decimals. |
  | `note` | string | "Reason (optional)", `maxLength` 500. May be `""`. |

- **Response used by UI:** any truthy object switches to the success panel. `data.full_name` is optional and is shown as "Request received for {full_name}" [high]. Nothing else is read. **Return only `{id, status:'pending', full_name}`.** Do not return the member's balance or the whole request, because this endpoint is anonymous [medium, security].
- **UI error handling:** `e.response?.data?.error||e.message` appears in a red box above the form, and the typed values are kept.
- **Behaviour (inferred):**
  1. Do not require sign-in. Ignore `Authorization` if present, though it may be recorded [high].
  2. Normalise `member_code` by trimming it. We assume spaces and dashes are also removed (**Q23**) [low]. Then look up the Member by exact `member_code`. If none matches, return 404, for example "No member has that number." (wording is ours) [high that the lookup is by code].
  3. Parse `requested_balance` with the money rule. It must be ≥ 0 [high, from `min:0`]. Otherwise return 400.
  4. Trim `note` and cap it at 500 characters [high, from `maxLength:500`].
  5. Insert a `BalanceRequest` `{member_id, member_code, full_name, current_balance, requested_balance, note, status:'pending'}`. `full_name`, `member_code` and `current_balance` are **snapshots** of the Member at this moment, because the review list reads them straight off the request record [high for those fields; medium for `member_id`].
  6. Do **not** touch the balance or the ledger [high: "No balance moves until it is approved."].
  7. Rate-limit by IP and by member code (**Q9**) [low, our safeguard]. Do not block duplicate pending requests (**Q8**) [low].
- **Who may call it:** anyone. The route sits outside the sign-in guard: ``(0,L.jsx)(rc,{path:`/request`,element:(0,L.jsx)(ZE,{})}),(0,L.jsx)(rc,{path:`/signin`,element:(0,L.jsx)(QE,{})}),(0,L.jsxs)(rc,{element:(0,L.jsx)(D_,{unauthenticatedElement:…``. Two cross-spec prerequisites must hold for the page to work for a stranger. First, the app boot calls `Z.app.getPublicSettings()` before routing, and a 403 with `extra_data.reason:'auth_required'` would bounce the visitor to login. Second, `portalAction` must accept calls that carry no token. The real platform injects a service token into functions even for anonymous callers (CLI `routes/functions.ts` L27-33).
- **Side effects:** one `BalanceRequest` row and nothing else.
- **Evidence:**

  ```js
  async function f(t){t.preventDefault(),s(!0),l(``);try{let{data:t}=await Z.functions.invoke(`portalAction`,{action:`request`,member_code:e,requested_balance:n,note:i});d(t)}catch(e){l(e.response?.data?.error||e.message)}finally{s(!1)}}
  ```
  ```js
  (0,L.jsxs)(`p`,{className:`mt-4 font-medium`,children:[`Request received`,u.full_name?` for ${u.full_name}`:``]}),(0,L.jsx)(`p`,{className:`mt-2 text-sm text-muted-foreground`,children:`An administrator will review this change. No balance moves until it is approved.`})
  ```
  ```js
  placeholder:`13 digits from your CAP card`,value:e,onChange:e=>t(e.target.value),className:`h-12 font-mono tracking-widest`,maxLength:20,required:!0 … type:`number`,step:`0.01`,min:`0`,placeholder:`0.00` … placeholder:`Why should this balance change?`,value:i,onChange:e=>a(e.target.value),maxLength:500
  ```
- **Open questions:** Q7, Q8, Q9, Q23.

### `portalAction.reviewRequest`

- **Called from:** the Overview or Documents tab, for Admins only. The panel "Balance change requests · N awaiting review" (`UT`) lists the 10 newest pending requests. Each row shows "{full_name or 'Member'} {member_code}", then "{current} → {requested} CAP · {date}", then the reason in quotes. Each row also has a "Note (optional)" box and "Approve" / "Reject" buttons. The request is sent on button click. The panel is hidden entirely when nothing is pending. N counts at most 10, while the stat tile shows the true total.
- **Request:**

  | field | type | value / origin |
  |---|---|---|
  | `action` | string | `"reviewRequest"` |
  | `request_id` | string | `BalanceRequest.id` |
  | `decision` | string | `"approve"` or `"reject"`. These are verbs, unlike the document `review` action, which sends `approved`/`rejected`. |
  | `review_note` | string | the row's note box, or `""`. There is no length limit in the UI. |

- **Response used by UI:** none. On success, `requests` is refetched and `h()` runs without arguments, which refetches `self`, `directory`, `stats`, `ledger`, `rankCounts` and `requests`.
- **UI error handling:** a single red line under the list: `e.response?.data?.error||e.message`. While a row is busy, its buttons are disabled.
- **Behaviour (inferred):**
  1. Require sign-in and **Admin** (`User.role === 'admin'`). Otherwise return 403 [high for the UI gate; we assume the server matches, see **Q10**].
  2. Load the request. Return 404 if it is missing, and 409 "This request was already reviewed." if `status !== 'pending'` [medium].
  3. `decision` must be `approve` or `reject`, else 400 [high].
  4. Cap `review_note` at 1000 characters, our own limit chosen to match the document review box [low].
  5. **approve:**
     - Load the Member by `member_id` (fall back to `member_code`). Return 404 if it is gone.
     - Set `Member.balance = requested_balance` as an absolute figure, not as a delta (**Q11**) [medium].
     - Insert `LedgerEntry {kind:'adjustment', amount: requested − balance_now, balance_after: requested, note: <request note or ''>}` (**Q12**) [medium].
     - Set the request to `{status:'approved', review_note, reviewed_by_id, reviewed_date}`, where `reviewed_by_id` is the caller's user id (same naming as `created_by_id`, review I19) and `reviewed_date` is now, ISO 8601 UTC [low for the stored status names].
     - Do all of this in one D1 batch.
  6. **reject:** set the request to `{status:'rejected', review_note, reviewed_by_id, reviewed_date}`. The balance does not change [medium].
  7. Return `{request, member}`. The UI ignores it [low].
- **Who may call it:** the UI shows the panel only to Admins (`d&&…(UT,…)`). The server must enforce Admin.
- **Side effects:** `BalanceRequest` status and review fields. On approve, also `Member.balance` and one `LedgerEntry` (`adjustment`).
- **Evidence:**

  ```js
  function UT({onChange:e}){let t=co(),[n,r]=(0,_.useState)(null),[i,a]=(0,_.useState)({}),[o,s]=(0,_.useState)(``),{data:c=[]}=wo({queryKey:[`requests`],queryFn:async()=>(await Z.entities.BalanceRequest.filter({status:`pending`},{sort:`-created_date`,limit:10})).items});async function l(n,a){r(n.id),s(``);try{await Z.functions.invoke(`portalAction`,{action:`reviewRequest`,request_id:n.id,decision:a,review_note:i[n.id]||``}),t.invalidateQueries({queryKey:[`requests`]}),e?.()}catch(e){s(e.response?.data?.error||e.message)}finally{r(null)}}
  ```
  ```js
  [e.full_name||`Member`,` `,(0,L.jsx)(`span`,{className:`font-mono text-xs text-muted-foreground`,children:e.member_code})]}),(0,L.jsxs)(`p`,{className:`text-xs text-muted-foreground mt-1`,children:[fy(e.current_balance),` → `,fy(e.requested_balance),` CAP · `,py(new Date(e.created_date))]}),e.note&&(0,L.jsxs)(`p`,{className:`text-xs mt-1 break-words`,children:[`“`,e.note,`”`]})
  ```
  ```js
  onClick:()=>l(e,`approve`),children:[…,`Approve`]}),(0,L.jsxs)(Q,{size:`sm`,variant:`outline`,disabled:n===e.id,onClick:()=>l(e,`reject`),children:[…,`Reject`]})
  ```
- **Open questions:** Q10, Q11, Q12, Q21.

### `portalAction.documents`

- **Called from:** the document section (`fE`) whenever the viewer is Staff. The call is made on load and again whenever the status tab ("All documents" / "Pending review" / "approved" / "rejected"), the shown member or the page cursor changes. It has two modes:
  - **"All documents & approvals"** has `member_id: ''`. It applies to Staff on the Documents tab, and to an Admin who has nobody selected.
  - **"Documents & paperwork"** for one shown member.

  Ordinary Members never call this action: they read `Document` directly (section 3.3).
- **Request:**

  | field | type | value / origin |
  |---|---|---|
  | `action` | string | `"documents"` |
  | `status` | string | `"all"` \| `"pending"` \| `"approved"` \| `"rejected"` (current tab) |
  | `member_id` | string | shown member id, or `""` for all members |
  | `cursor` | string | `""` for the first page, otherwise the previous `next_cursor` |

- **Response used by UI:** `data` is used exactly like an SDK cursor page [high]:
  - `data.items[]`: Document records. The UI reads `id`, `title`, `category`, `created_date`, `status`, `review_note` and `file_uri`.
  - `data.has_more`: boolean. It shows "Next documents".
  - `data.next_cursor`: string or null.

  "First page" resets the cursor. The rows show no member name, so the "All documents" view does not tell staff whose document a row is (see section 10).
- **UI error handling:** `d.response?.data?.error||d.message` appears in place of the list, after one automatic retry. The empty state reads "No documents yet" or "No {status} documents".
- **Behaviour (inferred):**
  1. Require sign-in and Staff, else 403 [high for the UI gate].
  2. Filter by `member_id` if it is non-empty, and by `status` unless it is `all`. Return 400 for any other status value [high].
  3. Sort newest first by `created_date`, with `id` as tie-break [medium: the Member path uses `sort:'-created_date'`].
  4. Use a page size of 20 [medium: the Member path uses `limit:20`, while this path does not show a number, see **Q22**].
  5. The cursor is opaque, for example base64 of the last `(created_date, id)`. `next_cursor` is `null` on the last page, and `has_more` must agree with it [high for the shape].
- **Who may call it:** Staff (`fE` receives `admin:f`). The server must enforce this. Staff probably go through a function because direct `Document` reads are limited to the owner (section 7) [medium].
- **Side effects:** none.
- **Evidence:**

  ```js
  function fE({member:e,admin:t}){let[n,r]=(0,_.useState)(!1),[i,a]=(0,_.useState)(`all`),[o,s]=(0,_.useState)(null),c=co(),{data:l,isLoading:u,error:d}=wo({queryKey:[`documents`,e?.id,i,o,!!t],queryFn:async()=>t?(await Z.functions.invoke(`portalAction`,{action:`documents`,status:i,member_id:e?.id||``,cursor:o||``})).data:Z.entities.Document.filter({member_id:e.id,...i===`all`?{}:{status:i}},{sort:`-created_date`,limit:20,...o?{cursor:o}:{}})});
  ```
  ```js
  [`all`,`pending`,`approved`,`rejected`].map(e=>…children:e===`all`?`All documents`:e===`pending`?`Pending review`:e},e)) … l?.items?.length?l.items.map(e=>(0,L.jsx)(uE,{doc:e,admin:t,onChange:f},e.id)) … l?.has_more&&(0,L.jsx)(Q,{variant:`outline`,size:`sm`,onClick:()=>s(l.next_cursor),children:`Next documents`})
  ```
- **Open questions:** Q22.

### `portalAction.submit`

- **Called from:** the "Add a document" dialog (`dE`). It opens from "Add document", which is shown only when the section displays one member. A Member sees it on their own vault. Staff see it for the shown member, so staff can file documents for someone else. The dialog text reads "For {full_name}. All submissions require administrator approval." On "Submit for approval" (shown as "Uploading privately…" while pending), the UI:
  1. Checks the file size client-side.
  2. Calls `Core.UploadPrivateFile` (section 3.4).
  3. Calls this action.
- **Request:**

  | field | type | value / origin |
  |---|---|---|
  | `action` | string | `"submit"` |
  | `member_id` | string | id of the member whose vault is shown |
  | `title` | string | "Document title", required, `maxLength` 160 |
  | `category` | string | `<select name=category>` with option texts `Government ID`, `Paperwork`, `Capital record`, `Other`. The options have no `value` attribute, so the text is what gets sent, and `Government ID` is the default. |
  | `file_uri` | string | `file_uri` returned by `UploadPrivateFile` |
  | `file_name` | string | the browser `File.name`, the original file name |

- **Response used by UI:** none. On success, the dialog closes and `documents` and `stats` are refetched.
- **UI error handling:** the message appears inside the dialog as `e.response?.data?.error||e.message`. If the upload step fails, the error is a `Base44Error`, so the upload endpoint must put its text in `message` (0.2). The client-side check shows "Choose a file up to 20 MB." when the file is empty or larger than 20,971,520 bytes. The file picker accepts `.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.txt`.
- **Behaviour (inferred):**
  1. Require sign-in, else 401 [high].
  2. Load the Member `member_id`. Return 404 if it is missing.
  3. The caller must **own** that Member (`Member.user_id === user.id`) **or** be Staff, else 403 [high for what the UI allows].
  4. Validation:
     - `title` is trimmed and must be 1 to 160 characters.
     - `category` must be one of the four values [medium].
     - `file_uri` must have a row in the `uploads` table (section 3.4) with `visibility = 'private'` and `uploader_user_id` = the caller, and must not already be attached to another Document (check the `documents(file_uri)` index). Otherwise return 400 "Upload the file again." [low, our safeguard].
     - `file_name` is stored as given, capped at 255 characters [low].
  5. Insert a `Document` `{member_id, title, category, file_uri, file_name, status:'pending', review_note:''}` with `created_by` / `created_by_id` set to the caller (CLI `routes/entities/entities-router.ts` L123-129 shows these platform fields) [high for `status:'pending'`: "Awaiting approval" and "All submissions require administrator approval"].
  6. Return the Document [low; the UI ignores it].
  7. No fee and no ledger line [high: the dialog mentions no cost, unlike the card and chat fees elsewhere].
- **Who may call it:** a Member for their own Member record, or Staff for any member.
- **Side effects:** one `Document` row. The file itself was already stored by `UploadPrivateFile`. If `submit` fails, the file is orphaned, so a periodic cleanup should remove private `uploads` rows older than a day that no Document references, together with their R2 objects [low].
- **Evidence:**

  ```js
  let r=new FormData(n.currentTarget),a=r.get(`file`);if(o(``),!a?.size||a.size>20971520){o(`Choose a file up to 20 MB.`);return}i(!0);try{let{file_uri:n}=await Z.integrations.Core.UploadPrivateFile({file:a});await Z.functions.invoke(`portalAction`,{action:`submit`,member_id:e.id,title:r.get(`title`),category:r.get(`category`),file_uri:n,file_name:a.name}),t()}catch(e){o(e.response?.data?.error||e.message)}
  ```
  ```js
  (0,L.jsx)($,{name:`title`,required:!0,maxLength:160,placeholder:`e.g. Identification paperwork`,className:`mt-2`}) … (0,L.jsx)(`option`,{children:`Government ID`}),(0,L.jsx)(`option`,{children:`Paperwork`}),(0,L.jsx)(`option`,{children:`Capital record`}),(0,L.jsx)(`option`,{children:`Other`}) … accept:`.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.txt` … `Private storage · Maximum 20 MB`
  ```
  ```js
  e&&(0,L.jsxs)(Q,{size:`sm`,onClick:()=>r(!0),children:[(0,L.jsx)($n,{size:16,className:`mr-2`}),`Add document`]})
  ```
- **Open questions:** Q16, Q17, Q20.

### `portalAction.review`

- **Called from:** each document row (`uE`) whose `status` is `pending`, when the viewer is Staff. The row has an "Optional review note" box (`maxLength` 1000) and two buttons: "Approve" sends `approved` and "Reject" sends `rejected`. The request is sent on click, and the buttons are disabled while it is pending.
- **Request:**

  | field | type | value / origin |
  |---|---|---|
  | `action` | string | `"review"` |
  | `document_id` | string | `Document.id` |
  | `status` | string | `"approved"` or `"rejected"` |
  | `review_note` | string | the note box, or `""` |

- **Response used by UI:** none. On success the upload dialog flag is reset and `documents` and `stats` are refetched. The row then shows the new status chip, plus "Review note: …" if a note was given.
- **UI error handling:** a red line under the row: `e.response?.data?.error||e.message`.
- **Behaviour (inferred):**
  1. Require sign-in and Staff, else 403 [high for the UI gate].
  2. Load the Document. Return 404 if it is missing, and 409 if it is not `pending` (**Q15**) [medium: the buttons exist only on pending rows].
  3. `status` must be `approved` or `rejected`, else 400 [high].
  4. Trim `review_note` and cap it at 1000 characters [high, from `maxLength:1e3`].
  5. Update `{status, review_note, reviewed_by_id, reviewed_date}`, with `reviewed_by_id` = the caller's user id and `reviewed_date` = now (review I19) [high for `status` and `review_note`; low for the reviewer fields].
  6. No balance, rank or ledger effect (**Q20**) [medium].
  7. Return the Document [low; the UI ignores it].
- **Who may call it:** Staff, including on documents they submitted themselves (**Q13**, **Q14**).
- **Side effects:** the `Document` status and review fields.
- **Evidence:**

  ```js
  async function u(t){i(!0),o(``);try{await Z.functions.invoke(`portalAction`,{action:`review`,document_id:e.id,status:t,review_note:s}),n()}catch(e){o(e.response?.data?.error||e.message)}finally{i(!1)}}
  ```
  ```js
  t&&e.status===`pending`&&(0,L.jsxs)(`div`,{className:`mt-4 flex flex-wrap gap-2`,children:[(0,L.jsx)($,{"aria-label":`Review note for ${e.title}`,placeholder:`Optional review note`,maxLength:1e3,…}),(0,L.jsxs)(Q,{size:`sm`,disabled:r,onClick:()=>u(`approved`),children:[…,`Approve`]}),(0,L.jsxs)(Q,{size:`sm`,variant:`outline`,disabled:r,onClick:()=>u(`rejected`),children:[…,`Reject`]})]})
  ```
  ```js
  {pending:`bg-accent text-accent-foreground`,approved:`bg-secondary text-primary`,rejected:`bg-destructive/10 text-destructive`}[e.status]}`,children:e.status===`pending`?`Awaiting approval`:e.status}) … e.review_note&&(0,L.jsxs)(`p`,{className:`text-xs text-muted-foreground mt-3`,children:[`Review note: `,e.review_note]})
  ```
- **Open questions:** Q13, Q14, Q15, Q20, Q21.

---

## 3. Entity and file endpoints these screens call directly

The Worker must implement the generic entity routes for these three entities, with the access rules in section 7.

### 3.1 Generic cursor page: `GET …/entities/{Entity}/v2/list`

- **Query parameters:**
  - `q`: a JSON string, optional.
  - `limit`: the SDK default is 100 and the SDK maximum is 5,000 (`entities.types.d.ts` L60-73).
  - `cursor`: optional.
  - `sort`: for example `-created_date`, where `-` means descending. The default is `-created_date`.
  - `fields`: optional.
- **Response:** `{ "items": [...], "next_cursor": "<opaque>" | null, "has_more": bool }` (`entities.types.d.ts` L96-103).
- The SDK sends `q` and `sort` **again together with** `cursor` (`entities.js` L77-94), and so does the UI. The Worker must accept the repeated parameters and must not raise an error for them [high].
- Every record carries `id`, `created_date`, `updated_date`, `created_by` and `created_by_id` (CLI `entities-router.ts` L123-129). Dates are ISO strings, which the UI parses with `new Date(...)`.

### 3.2 LedgerEntry reads

| Call (bundle) | HTTP | Who | UI use |
|---|---|---|---|
| ``Z.entities.LedgerEntry.filter({member_id:e},{sort:`-created_date`,limit:8})`` (Charge history) | `GET …/LedgerEntry/v2/list?q={"member_id":"…"}&limit=8&sort=-created_date` | anyone viewing a shown member: a Member for themselves, Staff for anyone | `t?.items`. There is no paging, and only the newest 8 lines show. |
| ``Z.entities.LedgerEntry.list({sort:`-created_date`,limit:60})`` (Transactions) | `GET …/LedgerEntry/v2/list?limit=60&sort=-created_date` | Admin | `e.items` |
| ``Z.entities.Member.list({limit:200})`` (names for Transactions) | `GET …/Member/v2/list?limit=200` | Admin | `t.items[].{id,full_name}`. A member who is not among the 200 shows as "A member". |
| `Z.entities.LedgerEntry.count({})` ("Ledger entries" tile) | `GET …/LedgerEntry/count?q={}` → `{"count": n}` | Admin | number |

**Charge history rendering [high]:**

- The title is `_y[e.kind]||'Charge'`, with ``_y={tax:`Assessment`,renewal:`Renewal`,adjustment:`Adjustment`}``.
- The subtitle is `e.note||e.period||date`.
- The amount shows with its sign, followed by "bal {balance_after}".
- The loading text is "Loading ledger…", and the empty state is "No charges recorded yet."

**Transactions rendering [high]:**

```js
function pE(e,t){let n=Number(e.amount)||0,r=e.note||``;return/cap government/i.test(r)?{from:t,to:`Cap Government`,label:r}:n<0?{from:t,to:``,label:r||`Just a change in balance`}:{from:`Registry office`,to:t,label:r||`Balance increase`}}
```

The wording of the note therefore decides how a line is labelled:

- Notes containing "Cap Government" show as "member → Cap Government".
- Other negative lines show as "member · just a change".
- Positive lines show as "Registry office → member".

### 3.3 BalanceRequest and Document reads

| Call (bundle) | HTTP | Who | UI use |
|---|---|---|---|
| ``Z.entities.BalanceRequest.filter({status:`pending`},{sort:`-created_date`,limit:10})`` | `GET …/BalanceRequest/v2/list?q={"status":"pending"}&limit=10&sort=-created_date` | Admin | `.items`, as in section 2 |
| ``Z.entities.BalanceRequest.count({status:`pending`})`` | `GET …/BalanceRequest/count?q={"status":"pending"}` → `{count}` | Admin | "Balance requests" tile |
| ``Z.entities.Document.filter({member_id:e.id,…status},{sort:`-created_date`,limit:20,…cursor})`` | `GET …/Document/v2/list?q={"member_id":"…"[,"status":"…"]}&limit=20[&cursor=…]&sort=-created_date` | Member (own vault) | same rendering as `documents` |
| ``Z.entities.Document.aggregate({groupBy:`status`})`` | `POST …/Document/aggregate` body `{"groupBy":"status"}` → `{"rows":[{"status":"pending","count":3},…],"truncated":false}` | Admin | "Stored documents" = sum of `count`; "Awaiting approval" = `count` of the `pending` row, or 0 |

Evidence:

```js
let[e,t,n,r,i,a,o]=await Promise.all([Z.entities.Member.count({}),Z.entities.Document.aggregate({groupBy:`status`}),…,Z.entities.LedgerEntry.count({}),Z.entities.BalanceRequest.count({status:`pending`})]);return{members:e,documents:t.rows.reduce((e,t)=>e+t.count,0),pending:t.rows.find(e=>e.status===`pending`)?.count||0,…,entries:a,requests:o}
```

`count` is included in each aggregate row by default (`entities.types.d.ts` L130-131). It must be a number, not a string.

### 3.4 `Core.UploadPrivateFile` (spec)

- **Called from:** the "Add a document" dialog, before `submit`.
- **Request:** `POST …/integration-endpoints/Core/UploadPrivateFile`, `multipart/form-data` with one part, `file`. The part carries the original file name. The SDK builds the form data itself (`integrations.js` L44-61).
- **Response used by UI:** `file_uri`, a string. The UI treats it as opaque and only passes it back to `submit` [high] (SDK `integrations.types.d.ts` L139-146; CLI `routes/integrations.ts` L69-80 returns `{file_uri}`).
- **UI error handling:** `e.message`, so the body must include `message`.
- **Behaviour:**
  1. Require sign-in [medium].
  2. Reject files larger than 20 MB with 413 [medium: the UI says "Maximum 20 MB", while the platform's own cap is 50 MB per CLI `integrations.ts` L30-32].
  3. Store the file in the R2 bucket (binding `FILES`) under the **private** prefix with a random key: `private/<uuid><ext>`, where `<ext>` is the lower-cased extension of the original name if it is one of the accepted types (`.pdf .png .jpg .jpeg .webp .doc .docx .txt`), else empty. Return that key as `file_uri`, for example `{"file_uri":"private/3f2a…c9.pdf"}`. The CLI uses `${randomUUID()}${ext}`, and the SDK's own example is `"private/user123/document.pdf"` (contract I2). Keys under `private/` are never served by the public `/media/public/…` route [low, our design].
  4. In the same request, after the R2 write succeeds, insert one row into the **`uploads`** table (review M3c). It records who uploaded which file, so that `submit` and `CreateFileSignedUrl` can check ownership before any Document exists [low, our design]:

     ```sql
     -- ---------- uploads (no Base44 entity; our record of every stored file) ----------
     CREATE TABLE uploads (
       file_uri           TEXT PRIMARY KEY,   -- the R2 key, e.g. 'private/<uuid>.pdf' (also 'public/…' if public uploads are recorded too)
       visibility         TEXT NOT NULL CHECK (visibility IN ('public','private')),
       uploader_user_id   TEXT NOT NULL,      -- users.id of the caller (= Better Auth user.id, which keeps the Base44 user id); no FK, like created_by_id
       uploader_member_id TEXT,               -- the caller's own members.id at upload time; NULL for an account without a card (e.g. an admin)
       size_bytes         INTEGER NOT NULL CHECK (size_bytes > 0),
       content_type       TEXT NOT NULL,      -- the multipart part's type as sent; see 3.5 for what we serve
       original_name      TEXT,               -- File.name from the multipart part, capped at 255 characters
       created_date       TEXT NOT NULL       -- ISO 8601 UTC
     );
     CREATE INDEX uploads_uploader_created ON uploads(uploader_user_id, created_date DESC);
     CREATE INDEX uploads_created          ON uploads(created_date);   -- orphan clean-up (submit, side effects)
     ```

     The table belongs in migration `0001_init.sql` (data-model 6). Whether `UploadPublicFile` (photos, chat pictures) also writes `visibility='public'` rows is for contract I1 and the data-model to decide; this spec needs only the private rows. Imported documents work only once their files are copied to R2 under `private/` and `Document.file_uri` is rewritten to the new key (data-model T15), because the serving route reads nothing else. They have no `uploads` row; the importer may back-fill one from the Document (`created_by_id`, size from R2), but signing does not need it because the Document itself grants access (3.5) [low].
- **Side effects:** an R2 object under `private/` and one `uploads` row.

### 3.5 `Core.CreateFileSignedUrl` (spec)

- **Called from:** "View" on any document row, on click.
- **Request:** `POST …/integration-endpoints/Core/CreateFileSignedUrl` with JSON `{"file_uri":"…"}`. No `expires_in` is sent, so the SDK default of 300 s applies, and the allowed range is 60 to 3600 s (`integrations.types.d.ts` L150-161).
- **Response used by UI:** `signed_url`, opened with ``window.open(t,`_blank`,`noopener,noreferrer`)`` [high].
- **UI error handling:** `e.message`, shown under the row.
- **Behaviour:**
  1. Require sign-in.
  2. Find the Document with this `file_uri` (`documents(file_uri)` index). Allow the call only if the caller owns that Document's Member, or is Staff (**Q18**). If no Document has it, look in `uploads` (3.4): a file that has just been uploaded but not yet submitted may be signed only by its uploader (`uploader_user_id` = caller). Answer 403 when a Document or `uploads` row has the `file_uri` but the caller may not read it, and 404 when neither has it [medium].
  3. Return an absolute URL on the request's own origin in the contract's layout (review M6 / I12, contract I3 and 5): **`/media/<file_uri>?exp=<unix>&sig=<hmac>`**, which for a private key reads `/media/private/<uuid><ext>?exp=<unix>&sig=<hmac>`. `exp` = now + `expires_in` (default 300 s, **Q19**); `sig` = base64url HMAC-SHA256 over `<file_uri>` + `"\n"` + `<exp>` with a Worker secret [medium for the layout, which all specs now share; low for the signing details]. The earlier draft's `/files/<key>` path is dropped: `/files/*` is not in the Worker's `run_worker_first` list (`/api/*`, `/functions/*`, `/media/*`, `/ws-user-apps/*`, `/parties/*`), so the asset layer's SPA fallback (`wrangler.jsonc`: `"not_found_handling": "single-page-application"`) would have answered a click on "View" with `index.html`.
- **Serving route** (ours, not part of the SDK; contract 5 "File-serving routes"): `GET` and `HEAD /media/private/<rest>` [low for the details]:
  1. Check that `exp` is in the future and that `sig` matches (constant-time compare). Otherwise 403 "This link has expired. Go back and click View again." No sign-in is needed: the signature is the permission, because `window.open` sends no `Authorization` header.
  2. Stream the R2 object `private/<rest>`, or 404 if it is missing.
  3. Headers: `Content-Type` from the `uploads` row (or the R2 object metadata) only if it is one of the accepted types (`application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `text/plain; charset=utf-8`, `application/msword`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`), otherwise `application/octet-stream` with `attachment`; `Content-Disposition: inline; filename="<file_name>"` plus an RFC 5987 `filename*=` for non-ASCII names, taking `file_name` from the Document (or `uploads.original_name`); `Cache-Control: private, no-store`; `X-Content-Type-Options: nosniff`. The type allowlist and `nosniff` matter because private files are now served from the app's own origin: an uploaded HTML or SVG file (the server cannot trust the file picker's `accept` list) must be downloaded, never rendered there [low, our safeguard].
- **Side effects:** none.
- **Evidence:** ``let{signed_url:t}=await Z.integrations.Core.CreateFileSignedUrl({file_uri:e.file_uri});window.open(t,`_blank`,`noopener,noreferrer`)}catch(e){o(e.message)}``. Also CLI `routes/integrations.ts` L82-91.

---

## 4. Field tables

### 4.1 LedgerEntry

| field | type | allowed values / meaning | read by UI | sent by UI | written by | conf. |
|---|---|---|---|---|---|---|
| `id` | string | record id | list key | – | server | high |
| `member_id` | string (Member.id) | owner of the line | filter, name lookup | as a filter only | server | high |
| `kind` | string | `tax` → "Assessment", `renewal` → "Renewal", `adjustment` → "Adjustment". Any other value shows as "Charge". | `_y[e.kind]` | – | server: `adjustment` from `balance`/`reviewRequest`; `tax` and `renewal` from the assessment and renewal actions (other spec) | high (labels) |
| `amount` | number, 2 dp, signed | < 0 = money taken, > 0 = money added | yes | – | server | high |
| `balance_after` | number, 2 dp | member balance after this line | "bal …" / "balance …" | – | server | high |
| `note` | string, may be `""` | free text. Contains "Cap Government" for fees paid to the government. | yes | – | server | high |
| `period` | string or null | shown only when `note` is empty. Format unknown; it probably labels an assessment period. | yes | – | server (assessments) | medium / low (format) |
| `created_date` | ISO datetime | sort key and shown date | yes | – | server | high |

The UI never creates, updates or deletes `LedgerEntry` rows directly. The bundle contains only `.filter`, `.list` and `.count` on it [high].

### 4.2 BalanceRequest

| field | type | allowed values / meaning | read by UI | sent by UI | conf. |
|---|---|---|---|---|---|
| `id` | string | | yes | as `request_id` | high |
| `member_id` | string | member the request is for | – | – | medium |
| `member_code` | string (13 digits) | snapshot | yes | `request.member_code` | high |
| `full_name` | string | snapshot; the UI falls back to "Member" | yes | – | high |
| `current_balance` | number, 2 dp | balance when the request was made | yes | – | high |
| `requested_balance` | number, 2 dp, ≥ 0 | target balance (absolute) | yes | `request.requested_balance` | high |
| `note` | string, ≤ 500, may be `""` | member's reason | yes (in quotes) | `request.note` | high |
| `status` | string | `pending` (only value the UI uses); `approved` / `rejected` after review | filter | – | high (`pending`) / low (others) |
| `review_note` | string | reviewer's note; never displayed | – | `reviewRequest.review_note` | medium |
| `reviewed_by_id`, `reviewed_date` | string (`users.id`), ISO datetime | our audit fields: who decided and when. Named like `created_by_id` (review I19; data-model column `reviewed_by_id`). Server-side only: leave them out of browser responses. | – | – | low |
| `created_date` | ISO datetime | sort key and shown date | yes | – | high |

The UI never writes `BalanceRequest` directly [high].

### 4.3 Document

| field | type | allowed values / meaning | read by UI | sent by UI | conf. |
|---|---|---|---|---|---|
| `id` | string | | yes | as `document_id` | high |
| `member_id` | string | owner member | filter | `submit.member_id` | high |
| `title` | string, 1-160 | | yes | `submit.title` | high |
| `category` | string | `Government ID` \| `Paperwork` \| `Capital record` \| `Other` | yes | `submit.category` | high |
| `file_uri` | string (opaque to the UI) | R2 key of the private file, `private/<uuid><ext>` (3.4) | passed to CreateFileSignedUrl | `submit.file_uri` | high (opaque) / low (our key layout) |
| `file_name` | string | original file name | – | `submit.file_name` | high |
| `status` | string | `pending` ("Awaiting approval") \| `approved` \| `rejected` | yes | `review.status`; list filter | high |
| `review_note` | string, ≤ 1000, may be empty | shown as "Review note: …" | yes | `review.review_note` | high |
| `reviewed_by_id`, `reviewed_date` | string (`users.id`), ISO datetime | our audit fields: who decided and when. Named like `created_by_id` (review I19; data-model column `reviewed_by_id`). Server-side only: leave them out of browser responses. | – | – | low |
| `created_date` | ISO datetime | sort key and shown date | yes | – | high |
| `created_by`, `created_by_id` | string | uploader (platform fields) | – | – | high (platform) |

The UI never writes `Document` directly. The bundle contains only `.filter` and `.aggregate` on it [high].

### 4.4 Member fields touched here

| field | type | note |
|---|---|---|
| `balance` | number, 2 dp, never null (default 0) | the "Cap Cash balance" |
| `id`, `user_id`, `member_code`, `full_name`, `rank` | string | used for lookups, permissions and snapshots |

---

## 5. Request and response quick reference

| Call | Request body / params | Success response | Main errors |
|---|---|---|---|
| `portalAction` `balance` | `{action, member_id, balance:"<str>"}` | updated **Member** | 401, 403 (not Staff, or own balance for non-admin Staff), 404 (member), 400 (bad or negative amount), 409 (balance changed while saving, section 6) |
| `portalAction` `request` | `{action, member_code, requested_balance:"<str>", note}` | `{id, status:"pending", full_name}` | 404 (code), 400 (amount), 429 (rate limit) |
| `portalAction` `reviewRequest` | `{action, request_id, decision:"approve"\|"reject", review_note}` | `{request, member}` (ignored) | 401, 403 (not Admin), 404, 409 (not pending), 400 |
| `portalAction` `documents` | `{action, status, member_id, cursor}` | `{items, has_more, next_cursor}` | 401, 403 (not Staff), 400 (status) |
| `portalAction` `submit` | `{action, member_id, title, category, file_uri, file_name}` | **Document** (ignored) | 401, 403, 404, 400 |
| `portalAction` `review` | `{action, document_id, status:"approved"\|"rejected", review_note}` | **Document** (ignored) | 401, 403, 404, 409, 400 |
| `Core/UploadPrivateFile` | multipart `file` | `{file_uri}` (`private/<uuid><ext>`), plus one `uploads` row | 401, 413 (> 20 MB), 400 (no file) |
| `Core/CreateFileSignedUrl` | `{file_uri, expires_in?}` | `{signed_url}` (`https://<host>/media/private/<uuid><ext>?exp=<unix>&sig=<hmac>`) | 401, 403, 404 |
| `GET`/`HEAD /media/private/<rest>?exp&sig` (ours) | signed query only, no token | the file bytes | 403 (bad or expired signature), 404 (no object) |

All error bodies are `{error, message}` (0.2).

---

## 6. Processing rules shared by the money actions

- `balance` and `reviewRequest` (approve) both change `Member.balance`. Each change is one D1 `batch()`: a conditional `UPDATE members SET balance_cents=? WHERE id=? AND balance_cents=?` plus the `INSERT` into `ledger_entries` (table names as in data-model 6). If the update touches 0 rows, reload and retry once, then return 409 "The balance changed while saving; please try again." [low, our design].
- `balance_after` must equal the stored balance after the change.
- Use `updated_date = now` on every update.

---

## 7. Access rules the server must enforce

| Data / operation | Anonymous | Member | Staff (not Admin) | Admin |
|---|---|---|---|---|
| `LedgerEntry` read (v2/list) | no | only lines whose `member_id` is their own Member | any member [medium: the UI shows a selected member's Charge history to Staff] | all |
| `LedgerEntry` count | no | no | no | yes |
| `LedgerEntry` create / update / delete through entity routes | no | no | no | no (server-side only) |
| `BalanceRequest` read and count | no | no | no | yes |
| `BalanceRequest` create | via `request` only | via `request` only | via `request` only | via `request` only |
| `BalanceRequest` decide | no | no | no (**Q10**) | via `reviewRequest` |
| `Document` read (v2/list) | no | own `member_id` only. Match by Member ownership, **not** `created_by`, because Staff may upload for a member. | via `documents` action | via `documents` action; direct reads also allowed |
| `Document` aggregate | no | no | no | yes |
| `Document` create / update through entity routes | no | no | no | no (server-side only) |
| `Document` submit | no | own Member | any member | any member |
| `Document` review | no | no | yes | yes |
| `Member.balance` set | no | no | any member **except their own** (**Q1**), higher ranks included (**Q2**) | any member, own included |
| `UploadPrivateFile` | no | yes | yes | yes |
| `CreateFileSignedUrl` | no | files of own documents, or own fresh uploads (`uploads.uploader_user_id`) | any document file, or own fresh uploads | any document file, or own fresh uploads |
| `GET /media/private/…` | with a valid, unexpired signature only | same | same | same |

"no" for Anonymous means **401** on every entity and integration route (missing or invalid token; review I18, contract 3). The default-deny answers of data-model 7.1 (empty list, 404, 403) apply only to signed-in callers. The two exceptions reachable without a token are `portalAction.request` and the signed `/media/private/…` link.

The Member, Staff and Admin columns follow the UI gates described above [high for what the UI shows]. Treating them as server rules is inference [medium]. The original backend's rules are not visible from the bundle. The one rule that goes beyond the UI is the self-edit refusal for non-admin Staff (review I2, **Q1**).

---

## 8. Related items that are out of scope here

- **"Set balance" belongs to institutionAction.balance, not portalAction.** On the Charters tab (Admin only), each institution card has "Set balance" → "New balance" + "Reason (optional)" (`maxLength` 300) → "Save balance". It sends ``Z.functions.invoke(`institutionAction`,{action:`balance`,institution_id:e.id,balance:i.get(`balance`),note:i.get(`note`)})``. Its history is `InstitutionEntry` (kinds ``{funding:`Funding`,spending:`Spending`,adjustment:`Adjustment`}``), shown as "Charter balance history". It belongs in the institutionAction spec. The same money rules (0.4) apply, including the strict parsing rule with no rounding of inputs (review I14).
- **Other actions also write `LedgerEntry` lines that appear in "Charge history" and "Transactions".** These are presumably `accrue`/`assess` (kind `tax`, labelled "Assessment") and `renew` (kind `renewal`) [medium], plus `openingGrant` and the fees for cards, chat areas and promotions ("the fee goes to the Cap Government"). The fee notes should mention "Cap Government" so that the Transactions list labels them correctly (3.2). They are covered in the specs for those actions.

---

## 9. Open questions for the owner

Each question includes what we will do if there is no answer.

1. **Q1.** Can a Treasurer (or anyone ranked higher) change **their own** Cap Cash balance? The screen currently lets them. *If no answer: no. Another Treasurer-or-above or an administrator must do it; administrators may change any balance, their own included. A Treasurer who tries sees "You cannot change your own balance. Ask another Treasurer or an administrator."* (This file first assumed "yes"; changed to match the data-model spec, review I2.) (= consolidated Q42)
2. **Q2.** Can a Treasurer change the balance of someone ranked **above** them, such as a Governor or the Founder? *If no answer: yes, as the screen allows today.* (= consolidated Q43)
3. **Q3.** Can a balance be set **below zero**? The "Edit balance" box accepts a minus sign; the public request form does not. *If no answer: no. We will refuse negative balances with a clear message.* (= consolidated Q35)
4. **Q4.** Is there a **highest** balance anyone may have? *If no answer: no limit.* (= consolidated Q36)
5. **Q5.** When a balance is changed by hand, should a line appear in the member's "Charge history"? *If no answer: yes, an "Adjustment" line showing the difference and the new balance.* (= consolidated Q44)
6. **Q6.** What should that line say? The member's balance form has no "reason" box. *If no answer: we leave the text blank, so the app shows the date in Charge history and its built-in wording ("Balance increase" or "Just a change in balance") in Transactions.* (= consolidated Q45)
7. **Q7.** On the public "Balance Request" page, anyone who types a member number is told that member's full name ("Request received for …"). Is that acceptable? *If no answer: keep it as it is today, but never reveal the balance there.* (= consolidated Q48)
8. **Q8.** May one member have **several** balance requests waiting at the same time? *If no answer: yes.* (= consolidated Q49)
9. **Q9.** To stop strangers flooding the public request page, may we limit how many requests one device can send in a short time? *If no answer: yes. We will choose a modest limit and tell you the exact number before launch.* (= consolidated Q14)
10. **Q10.** Who may approve balance requests: only administrators (as the screen shows today), or Treasurers and above as well? *If no answer: administrators only.* (= consolidated Q50)
11. **Q11.** If a member's balance changed between asking and approval (for example, the monthly assessment ran), should approving set the balance to **exactly** the requested figure? *If no answer: yes, exactly the requested figure.* (= consolidated Q51)
12. **Q12.** When a request is approved, what should the member's charge-history line say? *If no answer: the reason the member typed, or blank if they gave none.* (= consolidated Q52)
13. **Q13.** Who may approve or reject documents? Today it is administrators plus anyone ranked Treasurer or above. Archivists, whose rank description mentions curating documents, cannot. *If no answer: keep it as today.* (= consolidated Q55)
14. **Q14.** May someone approve a document they uploaded themselves? *If no answer: yes, as the screen allows.* (= consolidated Q56)
15. **Q15.** Once a document is approved or rejected, can that decision be changed later? The screen offers no way to do so. *If no answer: no, decisions are final.* (= consolidated Q57)
16. **Q16.** Can members delete or replace their documents? There is no delete button today. *If no answer: no.* (= consolidated Q58)
17. **Q17.** Is **20 MB** the right maximum size for an uploaded document? *If no answer: yes, 20 MB.* (= consolidated Q59)
18. **Q18.** Who may open a stored document file? *If no answer: the member it belongs to, anyone ranked Treasurer or above, and administrators.* (= consolidated Q60)
19. **Q19.** How long should a document's "View" link keep working after it is clicked? *If no answer: 5 minutes, the platform's standard.* (= consolidated Q61)
20. **Q20.** Does approving a document (for example a "Capital record") change anything else, such as a balance or a rank? *If no answer: no, approval only changes the document's status.* (= consolidated Q62)
21. **Q21.** Should members be told (for example by email) when a document or a balance request has been decided? *If no answer: no notifications. They see the result in the app.* (= consolidated Q54)
22. **Q22.** When staff look at "All documents", how many should show per page? *If no answer: 20, the same as a member's own list.* (= consolidated Q63)
23. **Q23.** If someone types their member number with spaces or dashes on the request page, should it still be accepted? *If no answer: yes. We ignore spaces and dashes.* (= consolidated Q53)

---

## 10. What the bundle cannot tell us

- **Exact error wording** of the original server for every failure. We write our own sentences.
- **The stored status names** of a balance request after review. The UI only ever asks for `pending`, so `approved` / `rejected` is our choice, made for consistency with documents.
- **The format of `LedgerEntry.period`** and the original wording of server-written ledger notes.
- **Whether the original backend wrote a ledger line** for manual balance edits and request approvals. This is inferred from the "Adjustment" label and the ledger refresh after saving.
- **Whether the original backend enforced the gates** the UI shows (Staff for balance, documents and review; Admin for reviewRequest). We enforce them regardless.
- **The page size and sort order** of the `documents` action. We match the member view: 20 per page, newest first.
- **What else the original `request` response contained** besides `full_name`.
- **Document owner names in staff lists.** The "All documents & approvals" list shows no member name for each document, so staff cannot see whose document a row is unless the title says so. Fixing that would require a frontend change, which is out of scope.
