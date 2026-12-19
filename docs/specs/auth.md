# Login and user identity: what our Worker must reproduce

Reconciled with docs/specs/_coverage-review.md (conflicts I10, I11, I18, I21, gaps M5, M6, M8, fixes W5).

Scope: everything the compiled frontend does to sign people in, keep them signed in, sign them out and work out who they are. It covers the Base44 SDK auth calls, the token, the app's own login pages, the route guard, the `User` object, and how a `User` is linked to a `Member` card. Member, ledger and chat business rules are in the other specs. This file covers only the parts that decide identity.

## How to read the evidence

| Tag | Meaning |
| --- | --- |
| `bundle@N` | Character offset `N` in `public/assets/index-DzLh3DQ7.js` (found with Python `s.find(...)`). Snippets are copied verbatim. `…` marks text I left out. |
| `SDK file:line` | `@base44/sdk` 0.8.67, path under `ref/sdk/package/dist/`. The bundle contains this same SDK. I checked that the bundled auth module (`function sm(` at bundle@340813) matches `modules/auth.js` line for line. |
| `CLI file:line` | Base44 CLI 0.3.13 local backend, path under `ref/cli/src/cli/dev/dev-server/`. It is an emulator, so where it and the SDK docs disagree I say which one I follow. |
| `BA file` | Better Auth 1.7.31 (the npm package `better-auth` and its `@better-auth/core` / `@better-auth/kysely-adapter` dependencies), path under the package's `dist/`. Read from the published package files, not run. Used only in §8. Re-check against the version we pin. |
| Confidence | **high** = read directly from code. **medium** = strong inference from code. **low** = guess or design choice. |

Minified names used below: `Z` = SDK client, `L.jsx` = React element, `rc` = `Route`, `tc` = `Navigate`, `nc` = `Outlet`, `yc` = `Link`, `As()` = `useNavigate`, `Cc()` = `useSearchParams`, `wo` = React Query `useQuery`, `k(...)` = toast. I confirmed these from their definitions, for example `function tc(e){let{to:t,replace:n,state:r,relative:i}=e;…`.

---

## 1. The big picture (plain English)

* You can **sign in** two ways: **Continue with Google**, or **email + password**. Email accounts are created on `/register` and confirmed with a 6-digit code sent by email.
* The **"Cap Sign In" page (`/signin`)**, where you type the last five digits of your CAP code, **does not sign you in**. It only looks up the card and shows whose it is. To get into the vault you still need Google or email + password. (high, see §5.13)
* After sign-in the browser keeps a **token** (a long random-looking string) in its local storage and sends it with every request as `Authorization: Bearer <token>`. The frontend never looks inside the token, so we can choose its format. (high: the bundle never decodes it. There is no `atob(`/JWT parsing in app code.)
* Each signed-in **User** may own one **Member** card. The card is found with `Member.filter({user_id: me.id})`.
* The only "role" on the User is `admin` or anything else (treated as a normal user). Rank-based powers such as treasurer and above come from the **Member** card, not the User.

---

## 2. How the frontend's SDK client is configured

```js
// bundle@414851
var m_={...(!(typeof window>`u`)&&new URLSearchParams(window.location.search).get(`clear_access_token`)===`true`&&(window.localStorage.removeItem(`base44_access_token`),window.localStorage.removeItem(`token`)),{appId:`6ac421a97b16077abb520671`,token:$p(),functionsVersion:`prod`,appBaseUrl:void 0})},{appId:h_,token:g_,functionsVersion:__,appBaseUrl:v_}=m_,Z=f_({appId:h_,token:g_,functionsVersion:__,serverUrl:``,appBaseUrl:v_});
```

| Setting | Value | Consequence for us | Confidence |
| --- | --- | --- | --- |
| `appId` | `6ac421a97b16077abb520671` | Every API path contains `/apps/6ac421a97b16077abb520671/`. Below this is written `{APP_ID}`. | high |
| `serverUrl` | `""` | API base URL is the relative path `/api` (SDK `client.js:112`), so **all API calls go to the same origin as the page**: our Worker. | high |
| `appBaseUrl` | `undefined`, normalised to `""` (SDK `client.js:67`) | `redirectToLogin`, `loginWithProvider` and `logout` build **relative** URLs (`/login…`, `/api/apps/auth/…`), so they also hit our Worker. | high |
| `token` | `$p()` = read from `?access_token=` or localStorage at page load | See §3. | high |
| `functionsVersion` | `prod` | Function calls carry header `Base44-Functions-Version: prod` (SDK `client.js:105-110`). Ignore it. | high |
| `requiresAuth` | not passed, so `false` | The SDK's own automatic redirect-to-login (SDK `client.js:303-317`) is **off**. The app does its own gating (§4). | high |
| `?clear_access_token=true` | handled before the token is read | Opening any page with this parameter wipes the stored token. This is useful as a "reset my login" link. | high |

---

## 3. Token handling

### 3.1 Where the token lives

| Item | Detail | Evidence | Confidence |
| --- | --- | --- | --- |
| Storage | `window.localStorage`, keys **`base44_access_token`** and **`token`** (both written, both removed) | SDK `modules/auth.js:205-207` (setToken), `utils/auth-utils.js:106-115` (saveAccessToken), `modules/auth.js:57-61` (removeStoredAccessTokens) | high |
| Cookies | None are used by the frontend for auth | No auth cookie code in app. The only `document.cookie` code in the bundle is axios's generic cookie helper. | high |
| Read at boot | 1) URL query `?access_token=…`: if present it is saved to localStorage and **removed from the address bar** with `history.replaceState`. 2) Otherwise localStorage `base44_access_token`. | bundle@338743 `` function $p(e={}){let{storageKey:t=`base44_access_token`,paramName:n=`access_token`,saveToStorage:r=!0,removeFromUrl:i=!0}=e… `` = SDK `utils/auth-utils.js:37-75` | high |
| Applied | At client construction `setToken(token)` sets `Authorization` on both the main and the functions HTTP client | SDK `client.js:173-178`, `modules/auth.js:189-211` | high |

The `?access_token=` URL flow is how Google sign-in hands the token back: the server redirects to `https://<our-site>/<from_url>?access_token=<token>`, and the SDK picks it up on load (§5.8). (high)

### 3.2 What every API request carries

| Header | When | Our Worker | Evidence |
| --- | --- | --- | --- |
| `Authorization: Bearer <token>` | Whenever a token is stored | **Use it to identify the caller.** | SDK `utils/axios-client.js:169-171`, `modules/auth.js:197-198` |
| `X-App-Id: 6ac421a97b16077abb520671` | Always | May check; otherwise ignore | SDK `client.js:97` |
| `X-Origin-URL: <page href>` | Always (browser) | Ignore (could log) | SDK `utils/axios-client.js:178` |
| `X-Base44-Anonymous-Id: <uuid>` | **Only when there is no Authorization** | Ignore, or use as a rate-limit key for anonymous calls | SDK `utils/axios-client.js:183-185` |
| `Base44-Functions-Version: prod` | Function calls | Ignore | SDK `client.js:105-110` |
| `X-Base44-Build: <40-hex>` | Only if a build commit is embedded | Ignore | SDK `utils/build-commit.js` |

Other channels that carry the token (relevant once realtime and call rooms exist):
* Realtime socket (`/ws-user-apps/socket.io/`): token as query parameter `token=…`, otherwise `anonymous_id=…` (SDK `utils/socket-utils.js:11-20`). Until live updates exist, the Worker **declines the socket the way socket.io understands, as contract 4.3 (a) specifies, and never answers it with 404**: accept the WebSocket upgrade, send the Engine.IO open frame `0{…}`, answer the namespace CONNECT `40` with CONNECT_ERROR `44{"message":"Live updates are off; messages refresh every few seconds."}`, then close. The client then destroys the socket and does not retry; the chat keeps working through its 2-second poll. (high) A 404 (or 426, or no route) is not harmless: the socket.io manager then reconnects forever every 1–5 s with a console error each time, on every open chat page (review W5, M5, I11). `declineRealtime` in `src/compat/realtime.ts` does this for `GET /ws-user-apps/socket.io/`. No token check is needed for the decline. When full live delivery (contract 4.3 (b)) is built, the socket's `token` must be checked with the same verifier as `Authorization` (§8.3, R24).
  ```js
  // bundle@389136 (socket.io Manager): unlimited reconnects after a transport failure
  this.reconnectionAttempts(t.reconnectionAttempts||1/0)
  // bundle@385753 (socket.io Socket): only a CONNECT_ERROR packet stops it for good
  case X.CONNECT_ERROR:this.destroy();let t=Error(e.data.message);
  ```
* Actors / CallRoom: `POST /api/apps/{APP_ID}/actors/CallRoom/connection-token` with `Authorization: Bearer`, or the proxy URL `/parties/CallRoom/<room>?…&token=…` (SDK `client.js:186-197`, `modules/actors.js:197-216`). See the actor spec.

### 3.3 How errors reach the screen (important for every auth endpoint)

The two HTTP clients unwrap errors differently. Our responses must suit both:

| Client | Used by | On success the UI gets | On error the UI reads | Evidence |
| --- | --- | --- | --- | --- |
| main (`interceptResponses: true`) | `Z.auth.*`, `Z.entities.*`, `Z.app.*` | the JSON body itself | `e.message`, built as `data.error.message \|\| data.message \|\| data.detail \|\| "Request failed with status code N"`, plus `e.status` and `e.data` | SDK `utils/axios-client.js:216-246`, line 238 |
| functions (`interceptResponses: false`) | `Z.functions.invoke` | the raw axios response, so the UI reads **`res.data`** | raw axios error: UI reads **`e.response.data.error`** | SDK `client.js:117-123`, `modules/functions.js:64` |

**Requirement:** auth endpoints must put the human-readable text in **`message`** (and `detail`). A body like `{"error":"Unauthorized"}` alone makes the login form show "Request failed with status code 401" (high). The scaffold's `apiError()` already sends `message`, `detail` and `error` (`src/compat/errors.ts`), which suits both clients.

### 3.4 What a 401 or 403 does

| Situation | What happens in the browser | Evidence | Confidence |
| --- | --- | --- | --- |
| `GET …/entities/User/me` returns **401** and the token sent is still the stored one | SDK **deletes both localStorage keys** | bundle@340813 `function om(e,t){e.status===401&&am(t)&&im()}`, `` function im(){tm({}),tm({storageKey:`token`})} ``; SDK `modules/auth.js:62-71` | high |
| Same call returns **401 or 403** during app boot | AuthContext sets `authError = {type:"auth_required"}`, and the app shell then calls `redirectToLogin(window.location.href)`: a full page load of **`/login?from_url=<current URL>`** | bundle@417736 `` (e.status===401\|\|e.status===403)&&u({type:`auth_required`…}) ``; bundle@655356 `` if(n.type===`auth_required`)return r(),null `` | high |
| Same call returns **403** | Token is **not** deleted (only 401 deletes it). After the redirect, the `/login` page boots with the same token, gets 403 again and redirects again: **an endless redirect loop.** | Combination of the two rows above | high |
| Same call returns 404 / 500 / network error | No redirect. The user counts as signed out, so protected pages redirect to `/signin`. **The stale token stays in storage** and is retried on every load. | bundle@417736 catch branch only checks 401/403 | high |
| Any other endpoint returns 401 | No global handling (the client was created without `options.onError`). Each screen shows its own inline error. | bundle@414851 (no `options` passed to `f_`) | high |
| `loginViaEmailPassword` gets 401 | The SDK's `e.response?.status===401 && logout()` branch **never fires**, because the error is a `Base44Error` with `.status` and no `.response`. The form only shows the message. | bundle@340813 `catch(e){throw e.response?.status===401&&await this.logout(),e}`; SDK `utils/axios-client.js:239` | medium-high |

**Rule for our Worker:** `GET /entities/User/me` must answer **401** (never 403, never 404) for a missing, malformed, expired or revoked token, an unknown user, or a disabled user. (high)

### 3.5 Token format (our choice)

The UI treats the token as opaque (high). Chosen design (low, ours; review I10, details in §8.3):
* A signed JWT (HS256, made and checked with `jose`, secret held as a Worker secret) with `sub` = User **id**, `iat`, `exp`, and **`sid`** = the id of a Better Auth `session` row in D1. Every request checks that the row still exists, so deleting the row revokes the token (§5.9).
* The Base44 CLI emulator signs `{ sub: email }` with a 360-day lifetime (CLI `auth/tokens.ts:12-16`). We key on user id instead, because emails can change and ids are what Member records store.
* Lifetime: see Open question 8.

---

## 4. The app's auth gate and pages

### 4.1 Route table

```js
// bundle@655356 (inside wD)
(0,L.jsx)(rc,{path:`/login`,element:(0,L.jsx)(SE,{})}),(0,L.jsx)(rc,{path:`/register`,element:(0,L.jsx)(JE,{})}),(0,L.jsx)(rc,{path:`/forgot-password`,element:(0,L.jsx)(YE,{})}),(0,L.jsx)(rc,{path:`/reset-password`,element:(0,L.jsx)(XE,{})}),(0,L.jsx)(rc,{path:`/request`,element:(0,L.jsx)(ZE,{})}),(0,L.jsx)(rc,{path:`/signin`,element:(0,L.jsx)(QE,{})}),(0,L.jsxs)(rc,{element:(0,L.jsx)(D_,{unauthenticatedElement:(0,L.jsx)(tc,{to:`/signin`,replace:!0})}),children:[(0,L.jsx)(rc,{path:`/`,element:(0,L.jsx)(vE,{})}),(0,L.jsx)(rc,{path:`/c`,element:(0,L.jsx)(iD,{})}),(0,L.jsx)(rc,{path:`/c/:code`,element:(0,L.jsx)(CD,{})})]}),(0,L.jsx)(rc,{path:`*`,element:(0,L.jsx)(y_,{})})
```

| Path | Component | Browser title (index.html) | Needs sign-in? | What it is |
| --- | --- | --- | --- | --- |
| `/login` | `SE` | Login | no | Email/password + Google |
| `/register` | `JE` | Register | no | Create account + 6-digit email code |
| `/forgot-password` | `YE` | Forgot Password | no | Ask for reset link |
| `/reset-password?token=…` | `XE` | Reset Password | no | Set new password |
| `/request` | `ZE` | Balance Request | no | Anonymous balance-change request (portal spec) |
| `/signin` | `QE` | Cap Sign In | no | CAP-code card lookup + "Open a card" |
| `/` | `vE` | (site name) | **yes** | Member workspace |
| `/c`, `/c/:code` | `iD`, `CD` | (site name) | **yes** | Chat areas |
| anything else | `y_` | (site name) | no | 404 page |

Not signed in on a protected path: `<Navigate to="/signin" replace>`. So **`/signin` is the default landing page for signed-out visitors**, not `/login`. (high)

**Worker requirement:** all of these paths, and unknown paths, must serve `index.html` (SPA fallback). The Worker must never redirect `/login` itself (the CLI does that only because Base44 hosts the login, CLI `main.ts:166-174`). (high)

### 4.2 AuthProvider boot sequence (`x_`, bundle@417736)

```js
let e=await Z.app.getPublicSettings();m(e),m_.token?await g():(o(!1),i(!1),f(!0)),c(!1)}catch(e){if(console.error(`App state check failed:`,e),e.status===403&&e.data?.extra_data?.reason){let t=e.data.extra_data.reason;u(t===`auth_required`?{type:`auth_required`,message:`Authentication required`}:t===`user_not_registered`?{type:`user_not_registered`,message:`User not registered for this app`}:{type:t,message:e.message})}else u({type:`unknown`,message:e.message||`Failed to load app`});
…
g=async()=>{try{o(!0);let e=await Z.auth.me();n(e),i(!0),o(!1),f(!0)}catch(e){console.error(`User auth check failed:`,e),o(!1),i(!1),f(!0),(e.status===401||e.status===403)&&u({type:`auth_required`,message:`Authentication required`})}}
```

Step by step (all high):
1. On every full page load: `GET /api/apps/public/prod/public-settings/by-id/{APP_ID}`.
2. If that fails with 403 and `extra_data.reason`, then `authError` is set to that reason. Any other failure gives `authError = {type:"unknown"}`. Nothing else happens.
3. If it succeeds and **a token was found at page load** (`m_.token`), it calls `GET …/entities/User/me`. Success stores `user` and sets `isAuthenticated = true`. 401/403 sets `authError = auth_required`.
4. If no token was found: signed out, `authChecked = true`, and **no `/me` call is made**.
5. The context exposes `user, isAuthenticated, isLoadingAuth, isLoadingPublicSettings, authError, appPublicSettings, authChecked, logout, navigateToLogin, checkUserAuth, checkAppState`. Only `wD` and `D_` use it. The context's `logout` is **never used** (the sign-out button calls the SDK directly). (grep: only two `=S_()` call sites)

Because the token is read once at load, every successful login in this app is followed by a **full page navigation** (`window.location.href = …`) so the new token is picked up. (high)

### 4.3 App shell gate (`wD`, bundle@655356)

```js
var wD=()=>{let{isLoadingAuth:e,isLoadingPublicSettings:t,authError:n,navigateToLogin:r}=S_();if(t||e)return(0,L.jsx)(`div`,…);if(n){if(n.type===`user_not_registered`)return(0,L.jsx)(C_,{});if(n.type===`auth_required`)return r(),null}return(0,L.jsxs)(ac,{children:[…routes…]})}
```

* A spinner is shown on **every** route, the login pages included, until public settings and `/me` have settled. (high)
* `auth_required` sends the browser to **`/login?from_url=<encoded current URL>`**, whatever page you are on. (high)
* `user_not_registered` shows the full-screen **"Access Restricted"** page (`C_`, bundle@419361) on **every** route, `/login` included: "You are not registered to use this application. Please contact the app administrator to request access." There is no sign-out button on that page. (high)
* **Consequence:** if public settings ever answered `403 auth_required`, `/login` itself would redirect to `/login` forever. So the app must have been "public" on Base44, and our endpoint must always answer 200 (§5.1). (high)

### 4.4 Protected-route guard (`D_`, bundle@421430)

```js
function D_({fallback:e=(0,L.jsx)(E_,{}),unauthenticatedElement:t}){let{isAuthenticated:n,isLoadingAuth:r,authChecked:i,authError:a,checkUserAuth:o}=S_();return(0,_.useEffect)(()=>{!i&&!r&&o()},[i,r,o]),r||!i?e:a?a.type===`user_not_registered`?(0,L.jsx)(C_,{}):t:n?(0,L.jsx)(nc,{}):t}
```

* Still checking: spinner. Any `authError` other than `user_not_registered`: go to `/signin`. Signed in: render the page. Otherwise: `/signin`. (high)
* If public settings failed with any error, `authChecked` stays false (the catch branch never sets it), so the guard calls `checkUserAuth()` (`/me`) itself. Any `authError` that is not `user_not_registered` still sends the visitor to `/signin`. (high)

### 4.5 `returnTo` versus `from_url` (a quirk to keep in mind)

The app's own login pages read **`?returnTo=`**. The SDK's `redirectToLogin` sends **`?from_url=`**. The login page ignores `from_url`, so after a forced re-login the user lands on **`/`**, not where they were. (high) We cannot fix this without changing the bundle. It is harmless.

```js
// bundle@577790
function xE(){let e=new URLSearchParams(window.location.search).get(`returnTo`);if(!e)return`/`;try{let t=new URL(e,window.location.origin);if(t.origin!==window.location.origin)return`/`;for(let e of[`access_token`,`clear_access_token`,`app_id`,`app_base_url`,`functions_version`,`from_url`])t.searchParams.delete(e);let n=t.pathname+t.search;return!n.startsWith(`/`)||n.startsWith(`//`)||n.includes(`\\`)?`/`:n}catch{return`/`}}
```

`xE()` returns a same-origin path only, with auth parameters stripped, and defaults to `/`. (high)

### 4.6 Page-by-page flows

#### `/login`: "Welcome back / Log in to your account" (`SE`, bundle@578219)
1. **Continue with Google** button: `Z.auth.loginWithProvider('google', xE())`. Full-page redirect (§5.8).
2. A divider. On this page its text is **"This is fake"** (on `/register` the same divider says "or"). See Open question 2.
3. Form: **Email** (`type=email`, required) and **Password** (required), plus a "Forgot password?" link to `/forgot-password`.
4. Submit ("Log in", then "Logging in..."): `Z.auth.loginViaEmailPassword(email, password)`. On success: **full navigation to `xE()`** (default `/`). On failure: a red box with `e.message`, or "Invalid email or password" if there is none.
5. Footer links: "Create one" (`/register`, keeping `returnTo`), "Sign in with your CAP code" (`/signin`), "Request a balance change without signing in" (`/request`).
6. No "already signed in" check. A signed-in user who opens `/login` still sees the form. (high)

```js
onSubmit:async t=>{t.preventDefault(),a(``),s(!0);try{await Z.auth.loginViaEmailPassword(e,n),window.location.href=c}catch(e){a(e.message||`Invalid email or password`)}finally{s(!1)}}
```

#### `/register`: "Create your account / Sign up to get started" (`JE`, bundle@591455)
1. **Continue with Google**: `loginWithProvider('google', xE())`.
2. Form: Email, Password, Confirm Password (all required, no length rule in the UI).
3. Submit ("Create account", then "Creating account..."): if the passwords differ, shows **"Passwords do not match"** (client-side). Otherwise `Z.auth.register({email, password})`. Success switches to the code screen. Failure shows `e.message` or "Registration failed".
4. Code screen: "Verify your email / We sent a code to {email}". **6-slot code input** (`maxLength:6`, `autoComplete: one-time-code`). **Verify** is disabled until 6 characters are entered.
5. Verify ("Verifying..."): `Z.auth.verifyOtp({email, otpCode})`. **If the response has `access_token`**, it calls `Z.auth.setToken(access_token)` and then does a full navigation to `xE()`. Failure shows `e.message` or "Invalid verification code".
6. "Didn't receive the code? **Resend**": `Z.auth.resendOtp(email)`. Success shows the toast "Code sent / Check your email for the new code.". Failure shows `e.message` or "Failed to resend code".
7. Footer: "Already have an account? Log in" (`/login`, keeping `returnTo`).

```js
onClick:async()=>{s(``),l(!0);try{let t=await Z.auth.verifyOtp({email:e,otpCode:f});t?.access_token&&Z.auth.setToken(t.access_token),window.location.href=xE()}catch(e){s(e.message||`Invalid verification code`)}finally{l(!1)}},disabled:c||f.length<6
```

If verify succeeds **without** `access_token`, the user is sent to `/` while still signed out and is bounced to `/signin`. **So verify-otp must return `access_token`.** (high)

#### `/forgot-password`: "Reset password / We'll send you a link to reset it" (`YE`, bundle@595847)
1. Field "Email address" (required). Button "Send reset link" (then "Sending...").
2. Calls `Z.auth.resetPasswordRequest(email)`. **Errors are swallowed.** The page always shows: "If an account exists with that email, you'll receive a password reset link shortly."
3. Footer: "Back to log in" (`/login`).

```js
onSubmit:async t=>{t.preventDefault(),r(!0);try{await Z.auth.resetPasswordRequest(e)}catch{}finally{r(!1),a(!0)}}
```

#### `/reset-password?token=…`: "New password" (`XE`, bundle@597207)
1. Reads the **`token`** query parameter (`` let[e]=Cc(),t=e.get(`token`) ``).
2. No token: "Invalid reset link / This password reset link is missing or invalid", with the link "Request a new link" (`/forgot-password`).
3. With a token: New Password + Confirm Password (required). If they differ: "Passwords do not match".
4. Submit ("Reset password", then "Resetting..."): `Z.auth.resetPassword({resetToken: token, newPassword})`. Success does a **full navigation to `/login`**, and the user must log in (no token is expected). Failure shows `e.message` or "Failed to reset password".

**So our reset email must link to `https://<our-site>/reset-password?token=<reset_token>`.** (high)

#### `/signin`: "CAP / Registry: Member sign in" (`QE`, bundle@601961)
The page has two tabs, **Sign in** and **Open a card**.
* On load: `Z.auth.isAuthenticated()` (a `/me` call) gives `v` (signed in yes/no).
* **Sign in tab**: "Sign in with your card. Enter the last five digits of your 13-digit CAP code." The digits field accepts numbers only, up to 5, prefilled from `?digits=` in the URL. The member card's **"Use this card"** link points to `/signin?digits=<last 5>` (bundle@457836). "Unlock my vault" (disabled unless exactly 5 digits; shows "Checking your card…" while running) calls `codeLogin.lookup` (§5.13).
  * Result card: "Card verified", `member.full_name`, rank title, `•••••12345`.
  * If signed in (`v`): **"Enter the vault"** does a client-side navigation to `/`.
  * If not signed in: "This card is yours. The vault opens with the Cap account on **{member.email}**.", then **Continue with Google** (`loginWithProvider('google', '/')`) and "Sign in with email instead" (`/login`).
* **Open a card tab**: "Your name is minted onto a 13-digit CAP code you sign in with." Fields: Full name, Date of birth (neither is `required` here). Button "Issue my CAP code" (then "Minting your code…").
  * Not signed in: shows "Sign in to the Cap first, then open your card." and makes no call. Also shows "A card is issued to a Cap account, so sign in first." with **Continue with Google** (`loginWithProvider('google', '/signin')`) and "Sign in with email instead".
  * Signed in: calls `portalAction.enroll` (§5.14) and shows "Your CAP code: {member_code}" and "Sign in with the last five digits: {last 5}", with a button "Sign in with it now" that switches to the Sign in tab with the digits prefilled.
* Footer: "Your card code is checked against the registry, never stored in the browser."

#### Workspace header (`O_`, bundle@421714): sign out
* Shows "Administrator workspace" or "Member workspace", an avatar (member photo, or the first two letters of `full_name || email || "M"`), and `full_name || "My account"`.
* **Sign out** icon button: `Z.auth.logout('/login')` (§5.9).

#### 404 page (`y_`, bundle@415281)
Calls `Z.auth.me()`. If the user is signed in and `role === 'admin'`, it adds an "Admin Note" ("This could mean that the AI hasn't implemented this page yet…"). A "Go Home" button goes to `/`. (high)

---

## 5. Per-action specs

The requests, responses, status codes and messages in this section are the wire behaviour we must keep. Where a step names storage (a pending registration, a credentials table, a code hash, a session row), it describes what must be remembered, not the table layout: §8 maps those steps onto Better Auth's `user`, `account`, `session` and `verification` tables (review I10). One visible consequence: with Better Auth the User row already exists, unverified, between register and verify-otp. It cannot sign in or reach `/me` until the code is verified, so nothing on the wire changes.

### Endpoint summary

| # | SDK call (used by app?) | Method and path (relative to our origin) | Auth needed | Spec |
| --- | --- | --- | --- | --- |
| 1 | `app.getPublicSettings` (yes) | `GET /api/apps/public/prod/public-settings/by-id/{APP_ID}` | no | §5.1 |
| 2 | `auth.me` / `isAuthenticated` (yes) | `GET /api/apps/{APP_ID}/entities/User/me` | yes | §5.2 |
| 3 | `auth.loginViaEmailPassword` (yes) | `POST /api/apps/{APP_ID}/auth/login` | no | §5.3 |
| 4 | `auth.register` (yes) | `POST /api/apps/{APP_ID}/auth/register` | no | §5.4 |
| 5 | `auth.verifyOtp` (yes) | `POST /api/apps/{APP_ID}/auth/verify-otp` | no | §5.5 |
| 6 | `auth.resendOtp` (yes) | `POST /api/apps/{APP_ID}/auth/resend-otp` | no | §5.6 |
| 7 | `auth.resetPasswordRequest` (yes) | `POST /api/apps/{APP_ID}/auth/reset-password-request` | no | §5.7 |
| 8 | `auth.resetPassword` (yes) | `POST /api/apps/{APP_ID}/auth/reset-password` | no | §5.7b |
| 9 | `auth.loginWithProvider('google')` (yes) | browser navigates to `GET /api/apps/auth/login?app_id={APP_ID}&from_url=…`, then our own callback | no | §5.8 |
| 10 | `auth.logout` (yes) | browser navigates to `GET /api/apps/auth/logout?from_url=…` | no | §5.9 |
| 11 | `auth.redirectToLogin` (yes) | browser navigates to `/login?from_url=…` (SPA page, not an API) | n/a | §5.10 |
| 12 | `auth.setToken`, `auth.isAuthenticated` (yes) | client-only | n/a | §5.11 |
| 13 | `functions.invoke('codeLogin',{action:'lookup'})` (yes) | `POST /api/apps/{APP_ID}/functions/codeLogin` | **no** (anonymous allowed) | §5.13 |
| 14 | `functions.invoke('portalAction',{action:'enroll'})` (yes) | `POST /api/apps/{APP_ID}/functions/portalAction` | yes | §5.14 |
| 15 | `auth.updateMe`, `auth.changePassword`, `auth.inviteUser`, `users.inviteUser`, SSO, Microsoft/Apple/Facebook | `PUT …/entities/User/me`, `POST …/auth/change-password`, `POST …/users/invite-user`, `POST …/runtime/users/invite-user`, `…/auth/sso/*` | n/a | §5.12: **not called by the bundle** |

The counts of `Z.auth.*` uses in the bundle are: `me` ×5, `logout` ×3, `loginWithProvider` ×4, `isAuthenticated`, `loginViaEmailPassword`, `redirectToLogin`, `register`, `resendOtp`, `resetPassword`, `resetPasswordRequest`, `setToken`, `verifyOtp` ×1 each. There is no `updateMe`, `changePassword` or `inviteUser`, and no `Z.users` or `Z.setToken`. (high, `grep -oE 'Z\.auth\.[a-zA-Z]+'`)

---

### 5.1 `app.getPublicSettings`
- **Called from:** AuthProvider on every full page load, before anything else (§4.2).
- **Request:** `GET /api/apps/public/prod/public-settings/by-id/6ac421a97b16077abb520671`, no body. Sends `Authorization` if a token is stored. (SDK `modules/app.js:11-13`)
- **Response used by UI:** stored as `appPublicSettings`. **Nothing reads its fields.** Only success versus failure matters, plus `e.status` and `e.data.extra_data.reason` on failure.
- **UI error handling:** 403 with `extra_data.reason` of `auth_required` redirects to `/login` (loop risk, §4.3). `user_not_registered` shows the "Access Restricted" screen everywhere. Anything else sets `authError` "unknown" and protected pages go to `/signin`.
- **Behaviour (inferred):** always `200 {"id":"6ac421a97b16077abb520671","public_settings":"public_without_login"}` (high that it must be 200; medium on the exact value, which no code reads). The response type is `{id, public_settings}` (SDK `modules/app.types.d.ts:23-31`). The scaffold already does this (`src/compat/app.ts`).
- **Who may call it:** anyone.
- **Side effects:** none.
- **Evidence:** bundle@417736 snippet in §4.2. SDK `modules/app.types.d.ts:50-51` ("`auth_required`: The visitor must sign in. `user_not_registered`: The visitor is signed in but doesn't have access.").
- **Open questions:** Q3 (invite-only?).

### 5.2 `auth.me` (also behind `auth.isAuthenticated`)
- **Called from:** AuthProvider boot when a token exists (§4.2); the workspace `/` (`queryKey ['me']`, bundle@571555); chat list `/c` (bundle@620928) and chat room `/c/:code` (bundle@648340); 404 page (`['user']`); `/signin` via `isAuthenticated()` on load. React Query retries once (`var To=new oo({defaultOptions:{queries:{refetchOnWindowFocus:!1,retry:1}}})`, bundle@246553).
- **Request:** `GET /api/apps/{APP_ID}/entities/User/me` with `Authorization: Bearer <token>`. (SDK `modules/auth.js:106-123`; concurrent calls share one request.)
- **Response used by UI:** the User JSON. Fields read: **`id`** (for `Member.filter({user_id})`), **`role`** (`=== 'admin'`), **`full_name`**, **`email`** (header). No custom fields are read. (high: scanned every consumer; see §6)
- **UI error handling:** 401 at boot: token cleared and redirect to `/login?from_url=…`. 403 at boot: redirect loop (§3.4). Later failures: the workspace shows "Loading your secure workspace…" indefinitely (it waits for `s`). For `isAuthenticated()`, any error means "not signed in".
- **Behaviour (inferred):**
  1. Missing header, or not `Bearer <x>`: **401** `{message:"You must be logged in", detail:…}` (high on status, low on wording).
  2. Bad signature, malformed or expired token, or revoked session: **401**. (high)
  3. Token valid but the user does not exist or is disabled: **401**. The CLI answers 404 here (CLI `routes/entities/entities-user-router.ts:48-53`), but 404 leaves the dead token in storage forever (§3.4), so we deviate on purpose. (medium-high)
  4. Otherwise **200** with the user object (§6.1). Never return password hashes or other internal columns (CLI strips internal fields, `entities-user-router.ts:73`).
- **Who may call it:** any holder of a valid token, for themselves only.
- **Side effects:** none (optionally update a `last_seen` column; low).
- **Evidence:** bundle@340813:
  ```js
  async me(){let t=e.defaults.headers.common.Authorization,r=i??e.get(`/apps/${n}/entities/User/me`).catch(e=>{throw om(e,t),e})…
  ```
  CLI `routes/entities/current-user.ts:41-76`, `routes/entities/entities-user-router.ts:29-75`.
- **Open questions:** Q8 (login lifetime), Q14 (blocking users).

### 5.3 `auth.loginViaEmailPassword`
- **Called from:** `/login` form submit (§4.6).
- **Request:** `POST /api/apps/{APP_ID}/auth/login`, JSON `{ "email": <string, from the Email field>, "password": <string> }`. `turnstile_token` is never sent (the app passes two arguments; SDK docs say it "Has no effect", `modules/auth.types.d.ts:53`).
- **Response used by UI:** the SDK reads **`access_token`** (and stores it) and `user`. The page then **ignores the result** and does a full navigation to `xE()`. (high)
- **UI error handling:** shows `e.message`, or "Invalid email or password" if empty. The SDK's 401 to `logout()` branch does not fire (§3.4).
- **Behaviour (inferred):**
  1. Normalise the email (trim, lowercase) (low, ours).
  2. Look up the user and password credential. If either is missing or the password is wrong: **400** `{message:"Invalid email or password", detail:"Invalid email or password"}`. This is the same response for an unknown email, so it does not reveal who has an account. The CLI sends 400 with exactly this text for a wrong password (CLI `routes/auth-router.ts:54-62`) but a bare 401 `{error:"Unauthorized"}` for an unknown email (line 67), which would show "Request failed with status code 401". We use the 400 form for both. (medium)
  3. Account exists but its email is not yet verified: refuse with **400** and a clear `message`, for example "Please verify your email first. Go to Create account with the same email to get a new code." (low: Base44's exact behaviour is unknown. The SDK only says "verifyOtp() to complete verification, then log the user in", `modules/auth.types.d.ts:370-371`.)
  4. Account disabled: 400 with a neutral message (low).
  5. Success: **200** `{ "access_token": "<token>", "user": <User>, "success": true }`. Shape per SDK `LoginResponse` (`modules/auth.types.d.ts:39-44`) and CLI `auth-router.ts:49-53` (the CLI returns `user: {}`).
- **Who may call it:** anyone. Rate-limit per IP and per email (Q11).
- **Side effects:** optionally create a session row (§5.9). Note the CLI's dev-only shortcut that lets any `admin` log in with any password (`auth-router.ts:48`). **Do not copy it.**
- **Evidence:** §4.6 snippet, and bundle@340813:
  ```js
  async loginViaEmailPassword(t,r,i){try{let{access_token:a,user:o}=await e.post(`/apps/${n}/auth/login`,{email:t,password:r,...i&&{turnstile_token:i}});return a&&this.setToken(a),{access_token:a,user:o}}…
  ```
- **Open questions:** Q2, Q6, Q11.

### 5.4 `auth.register`
- **Called from:** `/register` form submit, after the client-side "Passwords do not match" check.
- **Request:** `POST /api/apps/{APP_ID}/auth/register`, JSON `{ "email": <string>, "password": <string> }`. No `referral_code` or `turnstile_token`.
- **Response used by UI:** nothing. Any 2xx switches to the code screen. (high)
- **UI error handling:** shows `e.message`, or "Registration failed".
- **Behaviour (inferred):**
  1. Validate the email format. Password policy: minimum 8 characters, with the message "Password must be at least 8 characters long" (CLI `auth-router.ts:73-82`) (medium; see Q12).
  2. **Email already belongs to a verified account:** answer exactly as for a new email (200, same body) and send no code. SDK 0.8.67 docs: "The response is the same whether or not the email already has an account … If the account is already verified, no code is sent." (`modules/auth.types.d.ts:373-381`). The CLI instead returns 400 "A user with this email already exists" (`auth-router.ts:89-97`). We follow the SDK docs because they describe production and avoid revealing accounts. (medium)
  3. Email has a pending (unverified) registration: replace the stored password, issue a **fresh 6-digit code**, reset the tries, and email it (SDK docs line 376; CLI `auth-router.ts:114-128`). (medium-high)
  4. New email: store a pending registration (email, password hash, code hash, expiry, tries) and email the code.
  5. Reply **200** `{ "id": "<new user id>", "message": "Registration successful. Please check your email for the verification code.", "otp_expires_in_minutes": 10 }` (CLI `auth-router.ts:136-141`; the UI reads none of it).
- **Who may call it:** anyone (Q3). Rate-limit (Q11).
- **Side effects:** a pending registration row and an outgoing email. The **User row is created only on successful verify** (CLI `auth-router.ts:185-200`) (medium).
- **Evidence:** bundle@591455:
  ```js
  try{await Z.auth.register({email:e,password:n}),d(!0)}catch(e){s(e.message||`Registration failed`)}
  ```
- **Open questions:** Q3, Q7, Q12.

### 5.5 `auth.verifyOtp`
- **Called from:** `/register` code screen, **Verify** button (enabled when 6 characters have been typed).
- **Request:** `POST /api/apps/{APP_ID}/auth/verify-otp`, JSON `{ "email": <the email typed on the register form>, "otp_code": <6-character string> }` (SDK maps `otpCode` to `otp_code`, `modules/auth.js:262-267`).
- **Response used by UI:** **`access_token`**. If present: `setToken`, then full navigation to `xE()`. (high)
- **UI error handling:** shows `e.message`, or "Invalid verification code".
- **Behaviour (inferred):**
  1. Find the pending registration for the email. Any failure (no pending registration, wrong code, expired code, tries used up) gives **400** `{message:"Invalid or expired verification code"}`. That is the single message the SDK documents for all four cases (`modules/auth.types.d.ts:417-427`). (medium-high)
  2. Each code allows **five** tries (SDK docs line 417). Expiry is **10 minutes** (CLI `auth-router.ts:16,167`; `otp_expires_in_minutes: 10`). (medium)
  3. On success: create the User `{id, email, full_name: <part of the email before the @>, role: "user", is_verified: true, disabled: null, is_service: false, created_date, updated_date}` (CLI `auth-router.ts:185-200`), move the password hash into the credentials table, and delete the code.
  4. Reply **200** `{ "id": "<user id>", "access_token": "<token>", "message": "Email verified successfully. You are now logged in.", "success": true }` (CLI `auth-router.ts:201-206`).
- **Who may call it:** anyone. Tries are limited per code.
- **Side effects:** User created; credential stored; optional session row.
- **Evidence:** §4.6 snippet (bundle@591455).
- **Open questions:** Q7.

### 5.6 `auth.resendOtp`
- **Called from:** `/register` code screen, **Resend** link.
- **Request:** `POST /api/apps/{APP_ID}/auth/resend-otp`, JSON `{ "email": <string> }`.
- **Response used by UI:** nothing. Success shows the toast "Code sent / Check your email for the new code."
- **UI error handling:** shows `e.message`, or "Failed to resend code".
- **Behaviour (inferred):** if a pending registration exists, issue a new code, **reset the five tries**, and email it. Otherwise send nothing. **Same 200 response either way** (SDK `modules/auth.types.d.ts:474-487`). Body: `{ "message": "…", "otp_expires_in_minutes": 10 }` (medium: the SDK says "a confirmation message and the code's expiration window"; the field name is borrowed from the register response).
- **Who may call it:** anyone. Rate-limit (Q11).
- **Side effects:** new code, outgoing email.
- **Evidence:** bundle@591455:
  ```js
  try{await Z.auth.resendOtp(e),k({title:`Code sent`,description:`Check your email for the new code.`})}catch(e){s(e.message||`Failed to resend code`)}
  ```
- **Open questions:** Q7, Q11.

### 5.7 `auth.resetPasswordRequest`
- **Called from:** `/forgot-password` submit.
- **Request:** `POST /api/apps/{APP_ID}/auth/reset-password-request`, JSON `{ "email": <string> }`.
- **Response used by UI:** nothing. **Errors are swallowed** and the same confirmation is always shown. (high)
- **UI error handling:** none (by design).
- **Behaviour (inferred):** if a User with that email exists (including **migrated users who have no password yet, and Google-only users**), create a single-use reset token (store only its hash, with an expiry), and email the link **`https://<our-site>/reset-password?token=<token>`**. Always reply **200** `{message:"If an account exists with that email, you'll receive a password reset link shortly."}`. (high on link format; medium on the rest. Base44's token lifetime is unknown: Q8b in the list.)
- **Who may call it:** anyone. Rate-limit (Q11).
- **Side effects:** reset-token row, outgoing email.
- **Evidence:** bundle@595847 snippet in §4.6. SDK `modules/auth.types.d.ts:505` ("Sends a password reset email to the specified email address."). The CLI has no emulation (its auth router only has `/login`, `/register`, `/verify-otp`).
- **Open questions:** Q6, Q7.

### 5.7b `auth.resetPassword`
- **Called from:** `/reset-password?token=…` submit (after the client-side "Passwords do not match" check).
- **Request:** `POST /api/apps/{APP_ID}/auth/reset-password`, JSON `{ "reset_token": <the ?token= value>, "new_password": <string> }` (SDK `modules/auth.js:278-284`).
- **Response used by UI:** nothing. Success does a full navigation to `/login`.
- **UI error handling:** shows `e.message`, or "Failed to reset password".
- **Behaviour (inferred):** look up the token hash. Unknown, used or expired gives **400** `{message:"This reset link is invalid or has expired."}` (low, our wording). Apply the same password policy as register (Q12). On success, set or replace the password hash, mark the token used, mark the account `is_verified: true` (the user just proved they own the inbox; low), optionally revoke the user's other sessions, and reply 200 `{message:"Password updated"}`.
- **Who may call it:** holder of a valid reset token.
- **Side effects:** credential updated; token consumed.
- **Evidence:** bundle@597207:
  ```js
  try{await Z.auth.resetPassword({resetToken:t,newPassword:n}),window.location.href=`/login`}catch(e){s(e.message||`Failed to reset password`)}
  ```
- **Open questions:** Q6, Q12.

### 5.8 `auth.loginWithProvider('google', fromUrl)`
- **Called from:** "Continue with Google" on `/login` (`fromUrl = xE()`), `/register` (`xE()`), `/signin` card result (`'/'`), and `/signin` Open-a-card tab (`'/signin'`). Four call sites. (high)
- **Request:** the browser **navigates** (no XHR) to
  `GET /api/apps/auth/login?app_id=6ac421a97b16077abb520671&from_url=<encodeURIComponent(absolute URL)>`.
  `from_url` is `new URL(fromUrl, window.location.origin)`, for example `https://<our-site>/signin`. For `google` there is no provider segment in the path. Other providers would use `/api/apps/auth/<provider>/login`, and SSO `/api/apps/{APP_ID}/auth/sso/login`. Neither is used. (SDK `modules/auth.js:145-169`)
  * **Inside an iframe only:** the same URL plus `&popup_origin=<origin>`, opened in a 500×600 popup. The SDK then waits for `postMessage({access_token, is_new_user})` from the popup, **from the same origin**, and redirects itself to `from_url?access_token=…&is_new_user=…` (SDK `modules/auth.js:18-56`). (high)
- **Response used by UI:** after the Google round trip, our server must 302 the browser to **`<from_url>` with `access_token=<token>` added to its query string** (appended correctly if `from_url` already has a query). Optionally add `is_new_user=true|false`, which the app never reads. On load, the SDK saves the token and strips it from the address bar (§3.1). (high)
- **UI error handling:** none. If our flow fails, the user is stuck on whatever page our server shows. **We must show a friendly error page with a link back to `/login`.** (high that the UI has nothing; low on design)
- **Behaviour (our design; Base44's hosted flow is not emulated by the CLI, which just forwards `/api/apps/auth/*` to base44.app, CLI `main.ts:80-89`):**
  1. `GET /api/apps/auth/login`: check `app_id === APP_ID`. Resolve `from_url` and **accept it only if it is same-origin** (otherwise use `/`). Create a short-lived signed `state` (holding from_url, a nonce, the PKCE verifier and popup_origin if any) in an HttpOnly cookie or KV. Then 302 to Google's OAuth consent URL (`openid email profile`, `redirect_uri = https://<our-site>/api/apps/auth/google/callback`; the callback path is ours to choose because the bundle never calls it). (medium) With Better Auth the state, PKCE and callback are its own: the callback is `https://<our-site>/api/auth/callback/google`, see §8.7.
  2. Callback: check `state`, exchange the code at Google, verify the ID token (audience = our client id; `email_verified` must be true).
  3. Find the User **by email** (case-insensitive). If found, sign in to that account; this merges with an existing email/password or migrated account (Q13). If not found, create `{role:"user", is_verified:true, full_name: <Google name>, email}` (Q3). Store the Google `sub` on the user.
  4. Disabled user: error page.
  5. Mint the token. If popup mode, reply with a tiny HTML page that runs `window.opener.postMessage({access_token, is_new_user}, popup_origin)` and closes. Otherwise 302 to `from_url?access_token=…`.
- **Who may call it:** anyone with a Google account (Q1, Q3).
- **Side effects:** User may be created; optional session row.
- **Evidence:** bundle@340813:
  ```js
  loginWithProvider(e,t=`/`){let i=new URL(t,window.location.origin).toString(),a=`app_id=${n}&from_url=${encodeURIComponent(i)}`,o;o=e===`sso`?`/apps/${n}/auth/sso/login`:`/apps/auth${e===`google`?``:`/${e}`}/login`;let s=`${r.appBaseUrl}/api${o}?${a}`;if(nm())return rm(`${s}&popup_origin=${encodeURIComponent(window.location.origin)}`,i,window.location.origin);window.location.href=s}
  ```
  Call sites: bundle@578219 (`/login`), bundle@591455 (`/register`), bundle@601961 (`/signin`, twice).
- **Open questions:** Q1, Q3, Q13.

### 5.9 `auth.logout(redirectUrl)`
- **Called from:** the **Sign out** button in the workspace header: `Z.auth.logout('/login')` (bundle@421714). The AuthContext `logout` wrapper exists but is unused.
- **Request:** the SDK first, in the browser, deletes the Authorization header, deletes **both** localStorage keys and resets analytics. It then **navigates** to `GET /api/apps/auth/logout?from_url=%2Flogin`. Note that `from_url` here is the raw argument (`/login`, relative). It is **not** made absolute (SDK `modules/auth.js:170-187`). In other contexts it could be an absolute URL (`window.location.href`). (high)
- **Response used by UI:** the browser follows our redirect.
- **UI error handling:** none.
- **Behaviour (inferred):**
  1. Resolve `from_url` against our origin. If it is same-origin, 302 there; otherwise 302 to `/login`. Never redirect off-site (open-redirect protection). (high on redirect; medium on fallback)
  2. Clear any auth cookies we set (state cookie, optional session cookie). (medium)
  3. **Limitation:** this navigation carries **no `Authorization` header**, so the server cannot tell which token to revoke. The token is already deleted from the browser, but a copied token stays valid until it expires. Optional fix (low, ours): when issuing a token, also set an HttpOnly `SameSite=Lax` cookie with the session id (`sid`). Logout then reads the cookie and marks that session revoked, and `/me` and every other endpoint rejects tokens whose `sid` is revoked. (With Better Auth the cookie is `cap_sid` and revoking deletes the `session` row, §8.3.)
- **Who may call it:** anyone.
- **Side effects:** optional session revocation.
- **Evidence:** bundle@340813 and bundle@421714:
  ```js
  logout(t){if(delete e.defaults.headers.common.Authorization,a(),zp(),o=!1,typeof window<`u`){im();let e=t||window.location.href,n=`${r.appBaseUrl}/api/apps/auth/logout?from_url=${encodeURIComponent(e)}`;window.location.href=n}}
  ```
  ```js
  onClick:()=>Z.auth.logout(`/login`)
  ```
  SDK comment: "Redirect to server-side logout endpoint to clear HTTP-only cookies" (`modules/auth.js:182`).
- **Open questions:** Q8.

### 5.10 `auth.redirectToLogin(nextUrl)` (client-only, no API)
- **Called from:** AuthContext `navigateToLogin()`, run by the app shell when `authError.type === 'auth_required'` (§4.3).
- **Request:** full navigation to `/login?from_url=<encodeURIComponent(window.location.href)>` (SDK `modules/auth.js:130-142`; `appBaseUrl` is empty, so the URL is relative). This is an SPA page: the Worker must serve `index.html`. `from_url` is ignored by the page (§4.5). (high)

### 5.11 `auth.setToken` / `auth.isAuthenticated` (client-only)
- `setToken(t)` is used once, after verify-otp. It stores the token in both localStorage keys and sets the header on both HTTP clients (SDK `modules/auth.js:189-211`). (high)
- `isAuthenticated()` means "`me()` succeeded", used on `/signin` (SDK `modules/auth.js:241-249`). (high)

### 5.12 SDK auth features the bundle never uses
`updateMe` (`PUT …/entities/User/me`), `changePassword` (`POST …/auth/change-password`), `inviteUser` (`POST …/users/invite-user` and `…/runtime/users/invite-user`), SSO, Microsoft, Apple and Facebook. **Do not implement them now.** Answer them with a clear 404/501 `{message}` (the scaffold's catch-alls already do). If `updateMe` is ever added, it must refuse to change `role`, `email` and `full_name`, as the CLI does (`entities-user-router.ts:136`). (high that they are unused)

### 5.13 `codeLogin.lookup`
- **Called from:** `/signin` → Sign in tab → "Unlock my vault" (submit). Disabled unless exactly 5 digits. Runs whether or not the visitor is signed in.
- **Request:** `POST /api/apps/{APP_ID}/functions/codeLogin`, JSON `{ "action": "lookup", "digits": "<5 digits from the field, non-digits stripped>" }`. Sends `Authorization` only if the visitor happens to be signed in. **Anonymous calls must work.** (high)
- **Response used by UI:** `res.data.member`, with **`member.full_name`**, **`member.rank`** (rank key, turned into a title and colour dot by `ry()`), and **`member.email`** ("The vault opens with the Cap account on {email}"). If `data.member` is missing, **nothing is shown and no error appears**, so not-found must be an HTTP error. (high)
- **UI error handling:** red box with `e.response.data.error`, else `e.message`, else "That code could not be checked." (high)
- **Behaviour (inferred):**
  1. Validate `digits` as exactly 5 digits, else **400** `{error:"Enter the last five digits of your 13-digit CAP code."}`. (high for the check; the wording is the page's own hint, bundle@604539 `` children:`Enter the last five digits of your 13-digit CAP code.` ``, and `portalAction-membership.md` §12.10 uses the same text; review I21)
  2. Find Member(s) whose 13-digit `member_code` **ends with** these 5 digits (medium: the UI says "Enter the last five digits of your 13-digit CAP code", and the card's "Use this card" link passes `String(member_code).slice(-5)`).
  3. None: **404** `{error:"No card matches those digits."}` (low wording). **More than one: 409** `{error:"Those digits match more than one card. Sign in with email or Google instead."}`, the same answer as `portalAction-membership.md` §12.10 (review M8). Never pick one of the matching cards, because that would show one person's name and email to another. New cards never share their last five digits, so this happens only for clashes already in the imported data, which we keep and report to the owner (Q10 = consolidated Q18). The page shows the text in its red box (`e?.response?.data?.error`, bundle@602508 below), and the Google and email buttons stay on the page. (medium that it must be refused; low on wording)
  4. One: **200** `{ "member": { "full_name", "rank", "email" } }`, **and nothing else**: no id, code, balance, date of birth or token. (high that the UI needs only these three; medium that the rest must be withheld.) Email masking: see Q9.
  5. **Never issue a token.** The page never reads one, and the code is not a password. (high)
- **Who may call it:** anyone, signed in or not. **Must be rate-limited**: five digits is only 100,000 combinations (Q11). (high on the need, no number in bundle)
- **Side effects:** none (optional audit log).
- **Evidence:** bundle@601961 (page `QE`; the lookup call itself is at bundle@602508), then the result display, then the `?digits=` prefill:
  ```js
  async function b(e){e.preventDefault(),m(``),u(null),g(`code`);try{let{data:e}=await Z.functions.invoke(`codeLogin`,{action:`lookup`,digits:r});u(e.member)}catch(e){m(e?.response?.data?.error||e.message||`That code could not be checked.`)}finally{g(``)}}
  ```
  ```js
  children:l.full_name … S?.title||l.rank … `This card is yours. The vault opens with the Cap account on `,l.email,`.`
  ```
  ```js
  (new URLSearchParams(window.location.search).get(`digits`)||``).replace(/\D/g,``).slice(0,5)
  ```
  `lookup` is the **only** `codeLogin` action in the bundle.
- **Open questions:** Q9, Q10, Q11.

### 5.14 `portalAction.enroll` (the identity part only; card rules are in the portal spec)
- **Called from:** (a) `/signin` → Open a card → "Issue my CAP code" (only when signed in); (b) the workspace `/` → "Your identity starts here." form (`V_`, bundle@428218). That form is shown to a non-admin with no Member, or to an admin who clicked "Create my member card".
- **Request:** `POST /api/apps/{APP_ID}/functions/portalAction`, JSON `{ "action":"enroll", "full_name": <string>, "dob": <"YYYY-MM-DD" from a date input> }`. In `V_` both fields are `required`, the name has `maxLength 120`, and the date has `min 1900-01-01` and `max` today. On `/signin` **neither field is required**, so the server must validate. (high)
- **Response used by UI:** the new **Member** record. `/signin` reads `data.member_code` (shows it and its last five digits) and `data.error`. The workspace passes it to `onComplete`, which compares `data.id` with the selected member and, for admins, selects the new card. (high)
- **UI error handling:** `/signin`: `data.error` on a 200, or `e.response.data.error`, else `e.message`, else "Could not open a card.". Workspace: `e.response.data.error || e.message` only. **A 200 carrying `{error}` would be taken as success there**, so return errors as non-2xx `{error}`. (high)
- **Behaviour (identity rules):**
  1. **Require a valid token** (401 `{error:"Sign in to the Cap first, then open your card."}` otherwise). (high: the UI blocks signed-out users with exactly that text)
  2. `Member.user_id` = caller's `User.id` **from the token, never from the body**. (high)
  3. `Member.email` = caller's `User.email` (medium: lookup later shows `member.email` as "the Cap account" the card belongs to).
  4. **At most one Member per user.** If one exists, return 409 `{error:"You already have a member card."}` (medium: the UI only offers creation when `Member.filter({user_id})` is empty; wording low).
  5. The code itself is 13 digits ("unique 13-digit number", `V_`). How it is generated, and the opening "10,000 CAP balance" ("Your card opens with a 10,000 CAP balance; after that it's managed by your administrator.", `V_`), are specified in the portal spec.
- **Who may call it:** any signed-in user (admins included).
- **Side effects:** a Member row (plus whatever the portal spec defines).
- **Evidence:** bundle@601961 (`/signin`), then bundle@428218 (workspace form):
  ```js
  if(e.preventDefault(),m(``),!v){m(`Sign in to the Cap first, then open your card.`);return}g(`create`);try{let{data:e}=await Z.functions.invoke(`portalAction`,{action:`enroll`,full_name:a,dob:s});if(e?.error){m(e.error);return}f(e)}
  ```
  ```js
  let{data:t}=await Z.functions.invoke(`portalAction`,{action:`enroll`,full_name:r.get(`full_name`),dob:r.get(`dob`)});e(t)}catch(e){i(e.response?.data?.error||e.message)}
  ```
- **Open questions:** Q10.

---

## 6. The User object and roles

### 6.1 Fields

| Field | Read by the bundle? | Where / how | What our `/me` returns |
| --- | --- | --- | --- |
| `id` | **yes** | `Member.filter({user_id:s.id},{limit:1})` (bundle@571555); query key `['self', s?.id]` | Stable id. **For migrated users it must be the original Base44 id** (§7). |
| `role` | **yes** | `'admin'` checks in 4 places (§6.2) | `"admin"` or `"user"` |
| `full_name` | **yes** | Header name and initials (bundle@421714) | string or null |
| `email` | **yes** | Initials fallback | string |
| `created_date`, `updated_date`, `disabled`, `is_verified`, `app_id`, `is_service`, `_app_role` | no | In the SDK `User` type (`modules/auth.types.d.ts:4-35`) | Include for compatibility (`disabled:null`, `is_verified:true`, `is_service:false`, `app_id:APP_ID`). `_app_role` may be omitted or equal `role` (low). |
| custom user fields | no | none found | none |

Fields read on the User per consumer (regex scan of each component): workspace `vE` → `id`, `role`; header `O_` → `email`, `full_name`, `role`; chat pages pass the user to `O_` with fallback `` user:i||{role:`user`} ``; 404 page → `user.role`. (high)

### 6.2 How `admin` changes the UI

| Place | Effect of `role === 'admin'` | Evidence |
| --- | --- | --- |
| Sidebar | Adds tabs **Institutions** and **Linked sites** | bundle@421714 ``...e.role===`admin`?[[`institutions`,`Institutions`,jn],[`sites`,`Linked sites`,Nn]]:[]`` |
| Header | "Administrator workspace" instead of "Member workspace" | bundle@421714 |
| Workspace `/` | `d=s.role==='admin'`: admin stats panel and "Balance change requests" panel, member directory, can view and edit any selected member, "Create my member card" toggle, Institutions and Linked-sites tabs render only for admin | bundle@571555 ``let d=s.role===`admin`,f=d||(c?iy(c.rank)>=ay:!1),p=d?n:f&&n||c,m=!!c&&p?.id===c.id;`` |
| 404 page | Shows "Admin Note" | bundle@415281 ``n&&t.isAuthenticated&&t.user?.role===`admin`&&`` |

**Staff by rank (not by User role):** `f = admin || iy(member.rank) >= iy('treasurer')`. `iy` gives higher numbers to more senior ranks (``function iy(e){let t=ny.findIndex(t=>t.key===e);return t<0?0:ny.length-1-t}var ay=iy(`treasurer`)``, bundle@454309). So members ranked **founder, governor, chancellor, magistrate, bureau-director or treasurer** also see the member directory and can select other members. The server-side checks for that belong to the portal spec. (high)

**No-card users:** a non-admin with no Member sees only the enrolment form (`i||!d&&!c?(0,L.jsx)(V_,{onComplete:g})`). An admin with no Member sees the full admin workspace. (high)

The UI offers **no way to change a role.** Roles are set by us, directly in the database or with an operator script. The server must **never** accept a role from a client request. (high)

---

## 7. How a Member is tied to a User

* Lookup: `GET /api/apps/{APP_ID}/entities/Member/v2/list?q={"user_id":"<me.id>"}&limit=1`, because `filter(query, {limit:1})` uses the cursor-page form (SDK `modules/entities.js:76-104`). The response is `{items:[…], next_cursor, has_more}` and the UI takes `items[0] || null`. (high)
* So `Member.user_id` is the **foreign key to `User.id`**, one card per user (§5.14). (high)
* `Member.email` exists and is meant to be the owner's account email (medium, §5.13). `Member.full_name` is the legal name typed at enrolment, which may differ from `User.full_name`. (medium)
* The entities layer must at least let a signed-in user read **their own** Member through this filter. Wider rules are in the entities spec.

### 7.1 Migration consequences (identity)
1. **Keep the Base44 user ids.** Every existing `Member.user_id` points at a Base44 `User.id`. Better Auth's `user` table must reuse those exact ids as `user.id`, or the cards will look orphaned and owners will be asked to enrol again (§8.5). (high)
2. **Where do the users come from?** Ideally an export of the Base44 Users table (Q5). Failing that, rebuild one User per distinct `Member.user_id`, taking the email from `Member.email` (medium). Admins without a card must be added by hand.
3. **Passwords cannot be copied**, because Base44 does not hand out password hashes (low: not provable from these files; Q6). Two ways in for migrated email users: while the Base44 app stays published, their first email + password sign-in is checked once against Base44 and the password is then kept locally (lazy migration, §8.6, PLAN.md Phase 4); otherwise "Forgot password?" (which must work for accounts with no password, §5.7). Google users just click Google, and we match them by email (§5.8, §8.7).
4. Migrated users: set `is_verified: true`.

---

## 8. Requirements for our implementation

**Decision (review I10; PLAN.md:62 and Phase 4):** sign-in is built on **Better Auth on D1**, with its `emailAndPassword` options, the `emailOTP` plugin, the Google social provider and the `admin` plugin. Better Auth sits **behind** the Base44-shaped endpoints of §5. Our handlers call it on the server (`auth.api.*`), turn its answers into the §5 responses, and mint our own Base44-style Bearer JWT tied to a D1 `session` row (§8.3). **Better Auth's own HTTP API is not exposed:** the only request handed to `auth.handler` is Google's OAuth callback (§8.7). The wire behaviour in §5 is unchanged. Base44 user ids stay as Better Auth user ids (§8.5). The library facts below are tagged `BA file` (see "How to read the evidence") and were read from better-auth 1.7.31.

### 8.1 Requirements

| # | Requirement | Priority | Confidence |
| --- | --- | --- | --- |
| R1 | Serve `index.html` for `/login`, `/register`, `/forgot-password`, `/reset-password`, `/signin`, `/request`, `/`, `/c`, `/c/*` and unknown paths. Keep query strings intact (`?access_token=`, `?token=`, `?digits=`, `?returnTo=`, `?from_url=`). Never redirect these server-side. **Exception:** the Worker-first prefixes `/api/*`, `/functions/*`, `/media/*`, `/ws-user-apps/*` and `/parties/*` (`assets.run_worker_first` in `wrangler.jsonc`; contract A6) never fall back to `index.html`. The Better Auth callback (`/api/auth/callback/google`) is under `/api/*`, so it reaches the Worker. | must | high |
| R2 | `GET /api/apps/public/prod/public-settings/by-id/{APP_ID}` always returns 200 `{id, public_settings:"public_without_login"}`. Never 403 (redirect loop or lock-out, §4.3). | must | high |
| R3 | Accept `Authorization: Bearer <token>` on every `/api/*` route. Resolve it to a User (id, email, role) for entities and functions (checks in §8.3). Missing token means anonymous. What an anonymous caller may do is decided per route: entity routes answer a missing or invalid token with **401** (contract 3, review I18); `codeLogin.lookup` and `portalAction.request` accept anonymous calls. Ignore the other SDK headers (§3.2). | must | high |
| R4 | `GET /api/apps/{APP_ID}/entities/User/me`: 200 with `id, email, full_name, role` (+ compat fields, §6.1; built from `user` as in §8.5). **401** for any missing, invalid, expired or revoked token, unknown user or disabled (banned) user. **Never 403 or 404.** | must | high |
| R5 | Error bodies: `/auth/*` and entities use `{message, detail}`. Functions use `{error}`. Sending all three keys (as `apiError()` does) is fine. Better Auth's own error codes never reach the browser: §8.2 maps them. | must | high |
| R6 | `POST …/auth/login` per §5.3: 200 `{access_token, user, success}`, 400 `{message:"Invalid email or password"}` for an unknown email or a wrong password alike. No admin bypass. Better Auth mapping: §8.2. | must | medium |
| R7 | `POST …/auth/register` per §5.4: password ≥ 8 (Q12), same response for existing accounts, 6-digit code emailed. Mapping: §8.2. | must | medium |
| R8 | `POST …/auth/verify-otp` per §5.5: **must return `access_token`**. Five tries, 10-minute expiry, a single "Invalid or expired verification code" error. Mapping: §8.2. | must | high (token) / medium (rest) |
| R9 | `POST …/auth/resend-otp` per §5.6: same 200 whether or not a code was sent; resets tries. Mapping: §8.2. | must | medium |
| R10 | `POST …/auth/reset-password-request` per §5.7: always 200; emails `https://<site>/reset-password?token=…`; works for password-less accounts. Mapping: §8.2. | must | high (link) |
| R11 | `POST …/auth/reset-password` per §5.7b: body `{reset_token, new_password}`; single-use, expiring token. Mapping: §8.2. | must | high (shape) |
| R12 | Google: `GET /api/apps/auth/login?app_id&from_url[&popup_origin]` → Google → callback → 302 to same-origin `from_url` with `access_token` added. Match users by verified email; create new users as `role:"user"`. Popup `postMessage` variant for iframes. Flow with Better Auth: §8.7. | must (if Q1 = yes) | high (contract) / medium (design) |
| R13 | `GET /api/apps/auth/logout?from_url=…`: clear our cookies, delete the session row named by the optional `cap_sid` cookie (§8.3), 302 to same-origin `from_url` (relative accepted), else `/login`. | must | high |
| R14 | `codeLogin.lookup` per §5.13: anonymous allowed; returns only `{member:{full_name, rank, email}}`; 400 `{error}` for bad digits; 404 `{error}` when not found; **409 `{error}` when more than one card matches** (review M8); **no token**; rate-limited. | must | high |
| R15 | `portalAction.enroll` identity rules per §5.14: auth required, `user_id` from the token, one card per user, errors as non-2xx `{error}`. | must | high/medium |
| R16 | Store users in Better Auth's `user` table with the original Base44 ids as `user.id`; `role` (admin-plugin column) in `{admin, user}`; role and email changes only by an operator. No admin-plugin endpoint is reachable over HTTP. | must | high |
| R17 | Passwords: never store plain text (the CLI emulator does, `auth-router.ts:107-113`; do not copy it). Better Auth keeps a salted hash in `account.password` on the `providerId = 'credential'` row, apart from `user`. Its default hash is scrypt; measure it in Workers and, if it is too slow, plug PBKDF2-SHA-256 via WebCrypto (strong iteration count) into `emailAndPassword.password.hash/verify` (§8.2) before the first real account exists. | must | high |
| R18 | Store OTP codes and reset tokens only as hashes, with expiry and a tries counter: `emailOTP({storeOTP:"hashed"})` and `verification.storeIdentifier:"hashed"` (§8.2). | must | high |
| R19 | Rate-limit login, register, resend-otp, reset-password-request and codeLogin.lookup (by IP and by email/digits). Limits to be agreed (Q11). Better Auth's built-in limiter does not run for server-side `auth.api` calls, so this limiter is ours (§8.2). | must | high (need) |
| R20 | Normalise emails (trim + lowercase) for lookups and uniqueness. Better Auth lowercases but does not trim. | should | low (ours) |
| R21 | Token: JWT signed with `jose` (HS256, secret `JWT_SECRET`) with `sub` = user id, `sid` = Better Auth `session.id`, `iat`, `exp` = that session's `expiresAt`. Lifetime per Q8 (`session.expiresIn`). Every request checks the session row, so tokens can be revoked (§8.3). | must | low (ours) |
| R22 | Transactional email for OTP and reset (sender and service per Q7). Better Auth only calls our `sendVerificationOTP` and `sendResetPassword` callbacks. | must | high (need) |
| R23 | Unused SDK auth endpoints (§5.12) return 404/501 with `message`. | should | high |
| R24 | When realtime and actors are built: accept the token from the `token` query parameter there too, checked as in §8.3 (§3.2). The realtime decline of contract 4.3 (a) needs no token. | later | high |
| R25 | Worker secrets, never in the repo: `BETTER_AUTH_SECRET` (Better Auth's cookie signing and encryption), `JWT_SECRET` (our Bearer tokens), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (PLAN.md Phase 2). | must | high |
| R26 | Lazy password migration for imported email users while the Base44 app stays published (§8.6). Switch it off when Base44 is unpublished. | should | low (ours; PLAN.md Phase 4) |

### 8.2 How Better Auth covers R6–R21

Every row is a server-side call from our Base44-shaped handler. "Adds" is what our handler must do around the call.

| # | Better Auth call and settings | Tables | Our handler adds | Confidence |
| --- | --- | --- | --- | --- |
| R6 login | `auth.api.signInEmail({ body:{email, password}, headers })` with `emailAndPassword.requireEmailVerification: true`. Returns `{token, user}`; `token` belongs to the new `session` row. The password is checked **before** the verified flag, so an unverified account is not revealed to someone without its password. | reads `user`, `account`; writes `session` | Trim and lowercase the email. Map errors: `INVALID_EMAIL_OR_PASSWORD` (401) and `INVALID_EMAIL` → 400 "Invalid email or password"; `EMAIL_NOT_VERIFIED` (403) → 400 "Please verify your email first…" (§5.3 step 3); `BANNED_USER` (403, admin plugin) → 400 neutral text. On success read the row with `internalAdapter.findSession(token)`, mint the JWT (§8.3), reply `{access_token, user, success:true}` with the §8.5 User. Before answering 400 for an imported user without a local password, try §8.6. | high (BA `api/routes/sign-in.mjs` `signInEmail`; `plugins/admin/admin.mjs`) |
| R7 register | New email: `auth.api.signUpEmail({ body:{email, password, name:<part before the @>} })`. With `requireEmailVerification: true` it creates `user` (`emailVerified:false`) and the `credential` `account` row, makes no session, and sends the 6-digit code, because `emailOTP({overrideDefaultEmailVerification:true})` replaces the verification-link email with a code. For an email that already has an account it returns a look-alike answer with a made-up user id and sends nothing. `minPasswordLength: 8`. | `user`, `account`, `verification` | First look the email up. **Unverified user** (a "pending registration" in §5.4's terms): replace its password (create or update the `credential` row, as in §8.6 step 3) and send a fresh code with `auth.api.sendVerificationOTP({ body:{email, type:"email-verification"} })`, then answer 200. Otherwise call `signUpEmail`; a **verified** account (including imported and Google-only ones) then gets the same 200 and no mail. Map `PASSWORD_TOO_SHORT` → 400 "Password must be at least 8 characters long". The body is §5.4's; `id` is the id Better Auth returned (made-up for an existing account). | high on library behaviour (BA `api/routes/sign-up.mjs` `buildGenericDuplicateResponse`; `plugins/email-otp/index.mjs` `init`); medium on the pre-check |
| R8 verify-otp | `auth.api.verifyEmailOTP({ body:{email, otp: otp_code} })` with `emailOTP({otpLength:6, expiresIn:600, allowedAttempts:5})` (library defaults: 6 digits, **300 s, 3 tries**) and `emailVerification.autoSignInAfterVerification: true`. A correct code sets `emailVerified` and creates a `session` row whose token comes back as `token`. A wrong code adds one try; once the tries are used up the code is gone until a resend. | `verification`, `user`, `session` | Map `INVALID_OTP`, `OTP_EXPIRED` (400), `TOO_MANY_ATTEMPTS` (403) and `USER_NOT_FOUND` → 400 "Invalid or expired verification code". Mint the JWT from that session; reply §5.5's body with `access_token`. | high (BA `plugins/email-otp/routes.mjs` `verifyEmailOTP`, `atomicVerifyOTP`; `index.mjs` and `otp-token.mjs` for the defaults) |
| R9 resend-otp | `auth.api.sendVerificationOTP({ body:{email, type:"email-verification"} })`: a new code, stored as `<code hash>:0`, so the tries start again. | `verification` | Call it **only** for an unverified user: Better Auth would also mail a code to a verified account. Always the same 200 (§5.6). | high (BA `plugins/email-otp/routes.mjs` `sendVerificationOTP`; `otp-token.mjs`) |
| R10 reset request | `auth.api.requestPasswordReset({ body:{email} })`. It finds the user whether or not they have a password, stores `reset-password:<token>` in `verification` for `resetPasswordTokenExpiresIn` seconds (default 3600), and calls our `sendResetPassword({user, url, token})`. Unknown emails get the same answer. | `verification` | Ignore Better Auth's `url` (it points to its own `/reset-password/<token>` route) and mail **`https://<site>/reset-password?token=<token>`**. Swallow errors; always the §5.7 200. | high (BA `api/routes/password.mjs` `requestPasswordReset`) |
| R11 reset | `auth.api.resetPassword({ body:{token: reset_token, newPassword: new_password} })`. It consumes the token (single use), **creates the `credential` row if the user has none** (imported and Google-only users), and with `revokeSessionsOnPasswordReset: true` deletes all the user's sessions, which ends all their Bearer tokens (§8.3). | `verification`, `account`, `session` | Map `INVALID_TOKEN` and `USER_NOT_FOUND` → 400 "This reset link is invalid or has expired."; `PASSWORD_TOO_SHORT` → 400 policy text. In `onPasswordReset` set `emailVerified: true` (§5.7b). | high (BA `api/routes/password.mjs` `resetPassword`; `utils/password.mjs` `resetCredentialPassword`) |
| R12 Google | `socialProviders.google` plus `auth.handler` for the callback only; see §8.7. | `user`, `account` (`providerId:"google"`, `accountId` = Google `sub`), `session`, `verification` (OAuth state) | §8.7 | high (library) / low (our paths) |
| R13 logout | None: Better Auth's `signOut` needs its own cookie. | `session` | Delete the row named by `cap_sid` (§8.3). | low (ours) |
| R14, R15 | None: `codeLogin.lookup` and `enroll` are plain D1 queries on the member tables; `enroll` takes `user.id` from the checked token. | — | — | — |
| R16 users, roles | `user` table. The admin plugin adds `role` (default `user` on create), `banned`, `banReason`, `banExpires`, and blocks new sessions for banned users. Its endpoints (`setRole`, `banUser`, …) are not routed, so roles and bans change only by operator script or SQL. | `user` | `/me` maps `role` to `"admin"` or `"user"` (§8.5); the token check reads `banned` (§8.3). | high (BA `plugins/admin/schema.mjs`, `admin.mjs`) |
| R17 hashing | Hash in `account.password`. Default scrypt; BA `crypto/password.mjs` says Node-like runtimes use `node:crypto` scrypt and other runtimes the pure-JS `@noble/hashes` scrypt. | `account` | Measure CPU per login in Workers; if needed set `emailAndPassword.password.{hash, verify}` to PBKDF2-SHA-256 via WebCrypto. Choose before the first real account: switching later needs a verifier that understands both formats. | high (default) / medium (CPU concern) |
| R18 hashed secrets | `emailOTP({storeOTP:"hashed"})` (SHA-256 of the code); `verification.storeIdentifier:"hashed"` (a reset token is the row's `identifier`, so this hashes it); expiry in `verification.expiresAt`; the tries counter is the `:<n>` at the end of `verification.value`. | `verification` | — | high (BA `plugins/email-otp/otp-token.mjs`, `utils.mjs`; `@better-auth/core` `types/init-options.d.mts` `storeIdentifier`) |
| R19 rate limits | Better Auth's limiter (its `rateLimit` option and the emailOTP plugin's 3-per-minute rules) runs inside `auth.handler` only (`onRequestRateLimit` in BA `api/index.mjs`), never for `auth.api.*` calls. | — | Our own limiter in front of the auth wrappers and `codeLogin` (a Workers rate-limiting binding, or a D1 or Durable Object counter), keyed by IP and by email or digits (Q11). The per-code tries of R8 still apply. | high (library) / low (our limiter) |
| R20 emails | `signInEmail`, `signUpEmail` and the emailOTP routes lowercase the email; none trims. | — | Trim, then lowercase, before every call. The import stores lowercase emails. | high |
| R21 token | Better Auth's session token is never given to the SDK. | `session` | Our JWT (§8.3). | low (ours) |

### 8.3 Bearer token and session rows (R4, R13, R21)

1. **Mint** after login, verify-otp and Google, from the `session` row Better Auth has just created (`id`, `userId`, `expiresAt`):
   ```ts
   import { SignJWT, jwtVerify } from "jose";
   const key = new TextEncoder().encode(env.JWT_SECRET);
   const access_token = await new SignJWT({ sid: session.id })
     .setProtectedHeader({ alg: "HS256", typ: "JWT" })
     .setSubject(user.id)
     .setIssuedAt()
     .setExpirationTime(session.expiresAt)
     .sign(key);
   ```
   `jose` is already a dependency of better-auth 1.7.31 (its `package.json`). (low: the design is ours)
2. **Check** every `Authorization: Bearer` (and later the realtime and actor `token` parameter, R24): `jwtVerify(token, key, { algorithms: ["HS256"] })`, then read the `session` row with `id = sid` and its `user`. Accept only if `session.userId === sub`, `session.expiresAt` is in the future and `user.banned` is not set (or `banExpires` has passed). Otherwise the caller is not signed in, and `/me` answers 401 (R4). That is one indexed D1 read per request. The `banned` check matters because the admin plugin's ban hook only stops **new** sessions (BA `plugins/admin/admin.mjs`, `session.create.before`), and a ban set in SQL leaves existing rows in place. (high on the hook; low on the design)
3. **Lifetime:** `session.expiresIn` (Better Auth's default is 7 days; we set 360 days per Q8). The JWT's `exp` is the row's `expiresAt`. Sliding renewal would not help, because the SDK never receives a new token after sign-in.
4. **Revoke** = delete the `session` row: at logout (below), on password reset (`revokeSessionsOnPasswordReset`), or by an operator (`DELETE FROM session WHERE userId = ?`). Rotating `JWT_SECRET` signs everyone out.
5. **Logout (R13, §5.9):** the logout navigation carries no `Authorization`. So when minting, also set an HttpOnly, Secure, `SameSite=Lax` cookie `cap_sid` with the signed session id and `Path=/api/apps/auth`, so it is sent only to the auth routes. `GET /api/apps/auth/logout` checks it, deletes that `session` row, clears the cookie and redirects as in §5.9. Without the cookie, logout still works in the browser (the SDK has already deleted the token), and the row just expires. (low, ours)

### 8.4 Better Auth configuration (sketch)

```ts
// One instance per request: the D1 binding and the secrets come from env.
import { betterAuth } from "better-auth";
import { admin, emailOTP } from "better-auth/plugins";

export const createAuth = (env: Env) => betterAuth({
  database: env.DB,                     // the D1 binding itself; see note 1
  baseURL: env.SITE_URL,                // https://<our-site>
  basePath: "/api/auth",                // only /api/auth/callback/google is handed to auth.handler
  secret: env.BETTER_AUTH_SECRET,
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,     // no session before the 6-digit code (§5.3 step 3)
    minPasswordLength: 8,               // Q12
    resetPasswordTokenExpiresIn: 3600,  // Q8b: one hour until the owner says otherwise
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, token }) =>
      sendResetMail(env, user.email, `${env.SITE_URL}/reset-password?token=${encodeURIComponent(token)}`),
    onPasswordReset: async ({ user }) => markEmailVerified(env, user.id),
    // password: { hash: pbkdf2Hash, verify: pbkdf2Verify },   // R17, only if scrypt is too slow
  },
  emailVerification: { autoSignInAfterVerification: true },    // verify-otp creates the session (R8)
  socialProviders: {
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
  },
  session: { expiresIn: 360 * 24 * 60 * 60 },                  // Q8
  verification: { storeIdentifier: "hashed" },                 // R18
  plugins: [
    emailOTP({
      otpLength: 6, expiresIn: 600, allowedAttempts: 5,        // library defaults: 6, 300, 3
      storeOTP: "hashed",
      overrideDefaultEmailVerification: true,                  // sign-up mails a code, not a link
      sendVerificationOTP: async ({ email, otp }) => sendCodeMail(env, email, otp),
    }),
    admin(),                                                   // role, banned, setUserPassword
  ],
});
```

Notes:
1. Better Auth's Kysely adapter recognises a D1 binding (an object with `batch`, `exec` and `prepare`) and runs it **without interactive transactions** (BA `@better-auth/kysely-adapter` `index.mjs`, `transaction = false`). So its multi-step writes, such as `user` then `account` in `signUpEmail`, are not atomic. Our handlers must cope with a `user` row that has no `credential` row; the register pre-check (R7) creates or updates it. (high on the library; low on the consequence)
2. Option names and defaults were read from better-auth 1.7.31. Pin that version, or re-check them, before building. (high for 1.7.31)

### 8.5 Tables and the User object

Better Auth's tables replace the ones this file proposed before (`users`, `user_credentials`, `pending_registrations`, `password_resets`, `sessions`; review I10 and M3 (f)). Generate the exact SQL with Better Auth's schema generator for the pinned version and keep it in the D1 migrations next to `0001_init.sql`.

| Table | Columns (Better Auth names; admin-plugin columns in *italics*) | Replaces |
| --- | --- | --- |
| `user` | `id` (PK; **the Base44 id for imported users**), `name`, `email` (unique), `emailVerified`, `image`, `createdAt`, `updatedAt`, *`role`*, *`banned`*, *`banReason`*, *`banExpires`* | `users` |
| `account` | `id`, `userId` → `user.id`, `providerId` (`credential` or `google`), `accountId` (the user id for `credential`, the Google `sub` for `google`), `password` (hash, `credential` rows only), `accessToken`, `refreshToken`, `idToken`, `accessTokenExpiresAt`, `refreshTokenExpiresAt`, `scope`, `createdAt`, `updatedAt` | `user_credentials`, `users.google_sub` |
| `session` | `id`, `userId` → `user.id`, `token` (unique; never given to the SDK), `expiresAt`, `ipAddress`, `userAgent`, `createdAt`, `updatedAt`, *`impersonatedBy`* | `sessions` |
| `verification` | `id`, `identifier`, `value`, `expiresAt`, `createdAt`, `updatedAt`. Sign-up codes: `identifier` = `email-verification-otp-<email>`, `value` = `<code hash>:<tries>`. Reset links: `identifier` = `reset-password:<token>`, `value` = user id. With `storeIdentifier: "hashed"` every `identifier` is stored as its SHA-256 (BA `db/verification-token-storage.mjs`). Also the Google OAuth state. | `pending_registrations` (together with the unverified `user` row), `password_resets` |

Evidence: `@better-auth/core` `db/get-tables.mjs`; BA `plugins/admin/schema.mjs`, `plugins/email-otp/utils.mjs` (`toOTPIdentifier`), `api/routes/password.mjs`. (high)

`GET …/entities/User/me` builds the §6.1 object from the `user` row:

| `/me` field | From |
| --- | --- |
| `id` | `user.id` |
| `email` | `user.email` |
| `full_name` | `user.name`, or `null` when it is empty (Better Auth requires a string) |
| `role` | `"admin"` when `user.role` is `admin`, otherwise `"user"` |
| `is_verified` | `user.emailVerified` |
| `disabled` | `true` when `user.banned`, otherwise `null` |
| `created_date`, `updated_date` | `user.createdAt`, `user.updatedAt`, ISO 8601 UTC |
| `app_id`, `is_service` | the constants `APP_ID` and `false` |

**Import** (§7.1; one checklist per review M9): insert `user` rows directly with `id` = the Base44 user id, `email` trimmed and lowercased, `name` = `full_name` (or `""`), `emailVerified` = true, `role`, `banned` = Base44 `disabled`, and the original dates. Mark them as imported (for example an `importedAt` column added through `user.additionalFields`), so §8.6 knows whom to try. Insert **no** `account` rows. Google users are linked on their first Google sign-in, because their local email is verified (§8.7). Email users get a `credential` row from lazy migration (§8.6) or from "Forgot password?" (R11). New users get Better Auth's random ids; the UI treats ids as opaque, so mixed formats are fine. (high that ids must be kept; low on the column name)

### 8.6 Lazy password migration (PLAN.md Phase 4)

While the Base44 app stays published, an imported email user can keep their password:
1. `POST …/auth/login` runs `signInEmail` first. Continue only if it fails with `INVALID_EMAIL_OR_PASSWORD`, **and** the email belongs to an imported user with no `credential` row (or one with an empty `password`), **and** the `LAZY_MIGRATION` switch is on. The rate limits (R19) apply before this step.
2. The Worker sends the typed `{email, password}` once, server to server, to Base44's login for this app (`POST /api/apps/{APP_ID}/auth/login` on the Base44 API host, kept in a Worker variable). Only a 2xx answer that carries an `access_token` counts. That token is thrown away: never stored, logged or returned. Any other answer, or a timeout, gives the normal 400 "Invalid email or password".
3. On success, store the password with the admin plugin's **`setUserPassword`**: `auth.api.setUserPassword({ body:{ userId, newPassword }, headers })`. In 1.7.31 it hashes the password and **creates the `credential` row when the user has none**, otherwise updates it. It sits behind `adminMiddleware`, so the call must carry an admin session in `headers`. If we do not want to keep a service-admin session for that, the endpoint's own two steps can run through `(await auth.$context)`: `password.hash(newPassword)`, then `internalAdapter.createAccount({ userId, providerId:"credential", accountId:userId, password })` or `internalAdapter.updatePassword(userId, hash)`. The stored row is the same either way. (high on what the endpoint does, BA `plugins/admin/routes.mjs` `setUserPassword`; low on which way we call it)
4. Run `signInEmail` again and answer as in R6.
5. Turn `LAZY_MIGRATION` off when the Base44 app is unpublished; "Forgot password?" stays the way in for everyone left. Mention the one-time check in the privacy notice (PLAN.md Phase 4).

Base44's production login answer is not in our files (§10). We rely only on "2xx with `access_token`", which is what the SDK reads (bundle@340813 `` let{access_token:a,user:o}=await e.post(`/apps/${n}/auth/login`,… ``; CLI `auth-router.ts:49-53`). (medium) This is the only place where our Worker talks to Base44.

### 8.7 Google sign-in through Better Auth (R12)

1. `GET /api/apps/auth/login?app_id&from_url[&popup_origin]` (our route): check `app_id`; keep `from_url` only if it is same-origin, else `/`; accept `popup_origin` only if it equals our origin. Call `auth.api.signInSocial({ body:{ provider:"google", callbackURL:"/api/apps/auth/google/done?from_url=…[&popup_origin=…]", errorCallbackURL:"/api/apps/auth/google/failed", disableRedirect:true }, returnHeaders:true })`. Then 302 to the returned `url`, copying Better Auth's `Set-Cookie` (its signed `state` cookie) onto our 302. Better Auth keeps the state and the PKCE verifier itself. (high on the API, BA `api/routes/sign-in.mjs` `signInSocial`, `state.mjs`; low on our paths)
2. Google redirects to **`https://<our-site>/api/auth/callback/google`** (register it as the redirect URI with Google). This is the only path handed to `auth.handler(request)`. Better Auth checks the state, exchanges the code, reads `email_verified` (`@better-auth/core` `social-providers/google.mjs`), finds the user by email or creates one (`emailVerified` from Google, `role:"user"` from the admin plugin), stores the Google `sub` as `account.accountId`, refuses banned users, creates a `session` row and its cookie, and redirects to `callbackURL`.
3. **Linking to an existing account (Q13):** Better Auth links on its own only when Google says the email is verified **and** the local user is already verified (`account.accountLinking.requireLocalEmailVerified`, default `true` and marked to become fixed; BA `oauth2/link-account.mjs`). Imported users are verified (§8.5), so they link. An email sign-up that was never confirmed is **not** linked; Better Auth redirects to `errorCallbackURL` with `error=account_not_linked`. That guard stops someone who pre-registered a victim's email from capturing the victim's Google sign-in. Do not add Google to `trustedProviders`.
4. `GET /api/apps/auth/google/done`: `auth.api.getSession({ headers })` gives `{session, user}`. If `user.emailVerified` is false, show the error page (§5.8 step 2). Otherwise mint the JWT for that session (§8.3), expire Better Auth's session cookie (the browser keeps only the Bearer token), and finish as in §5.8 step 5: 302 to `from_url?access_token=…`, or the popup `postMessage` page.
5. `GET /api/apps/auth/google/failed?error=…`: the friendly page of §5.8, with a link back to `/login`. For `account_not_linked` it says: "This email has a sign-up that was never confirmed. Finish it with the code we emailed you, or use Forgot password?, then try Google again." A password reset marks the account verified (R11), after which Google links. This differs slightly from Base44, where an unconfirmed sign-up was not yet an account (§5.4). (medium on the library behaviour; low on the wording)

---

## 9. Open questions for the app owner

Each question says what we will assume if there is no answer.

1. **Google sign-in:** should people still be able to sign in with "Continue with Google"? We will need to register the new website address with Google, and Google's consent screen will show the new name. *If no answer: yes, we keep Google sign-in.* (= consolidated Q1)
2. **Email + password sign-in:** should signing in with an email and password keep working? On the Log in page, the line between the Google button and the email form reads **"This is fake"** (on the Create account page it reads "or"). Was that intentional? We will not change the page text either way. *If no answer: email + password keeps working and the text stays as it is.* (= consolidated Q2)
3. **Who can join:** can anyone create an account (by email or Google), or should only people you invite get in? *If no answer: anyone can create an account, as on Base44 today (the app has a public Create account page and a "no sign-in needed" balance request page).* (= consolidated Q3)
4. **Administrators:** which email address(es) should be administrators? Administrators see the Institutions and Linked sites tabs and can manage every member. *If no answer: only your own email address, which you will tell us.* (= consolidated Q4)
5. **Existing accounts:** can you download a list of existing user accounts (email, name, admin or not) from the Base44 dashboard? *If no answer: we rebuild the accounts from the member cards, which store each owner's account id and email. Anyone without a card, such as an administrator, has to be added by hand.* (= consolidated Q5)
6. **Passwords can't be moved:** Base44 does not let us copy passwords. Is it OK that people who used email + password must click "Forgot password?" once to set a new one? (Google users are not affected. While the old Base44 site stays online, someone who signs in on the new site with their usual email and password has it checked once against the old site and kept, so they need no reset; §8.6.) *If no answer: yes. We will not send anyone an announcement email unless you ask us to.* (= consolidated Q6)
7. **Emails we send:** sign-up codes and password-reset links must come from an email address. Which sender name and address should we use, and do you already have an email service? *If no answer: a "no-reply" address on the new website's domain, through an email service we set up.* (= consolidated Q7)
8. **How long people stay signed in:** how long should someone stay signed in before being asked to sign in again? Note that "Sign out" removes the login from that browser only. *If no answer: 360 days, the same as Base44's own local test server.* (= consolidated Q8)
   8b. How long should a password-reset link and a sign-up code stay valid? *If no answer: the sign-up code lasts 10 minutes (as on Base44's test server). For the reset link we pick a short time, and you can change it.* (= consolidated Q9)
9. **Card page privacy:** on the "Cap Sign In" page, anyone who types the last five digits of a card sees the card owner's name, rank and **email address**. Should we hide part of the email (for example `w•••@gmail.com`)? *If no answer: we show the email partly hidden. The page looks the same.* (= consolidated Q21)
10. **Same five digits:** what should happen if two cards end in the same five digits? *If no answer: the page says the code matches more than one card and asks the person to sign in with email or Google instead (the server answers 409, §5.13). New cards will be given codes whose last five digits are not already taken.* (= consolidated Q18)
11. **Guessing limits:** how many wrong tries (card digits, passwords, sign-up codes) should we allow before making someone wait a little? *If no answer: we choose a small limit per minute and adjust it if real users run into it.* (= consolidated Q13)
12. **Password rules:** should a password need at least 8 characters (Base44's own test server rule)? *If no answer: yes, 8 characters minimum, no other rules.* (= consolidated Q10)
13. **Same person, two sign-in methods:** if someone made an account with email + password and later clicks "Continue with Google" with the same email, should that open the same account? *If no answer: yes, same account. We only do this when Google confirms the email address is verified.* (= consolidated Q11)
14. **Blocking people:** do you need to block a specific person from signing in? The app has no screen for it. *If no answer: no screen; on request we can block someone directly in the database.* (= consolidated Q12)

---

## 10. What I could not determine from the files

* **Base44's real server responses** for `/auth/login`, `/auth/register`, `/auth/resend-otp`, `/auth/reset-password-request`, `/auth/reset-password`, Google login and logout. Only the CLI emulator (login, register, verify-otp) and SDK doc comments are available, so their wording and status codes are approximations. The UI only needs `message` and `access_token`.
* **Real token lifetime, reset-link lifetime, and lockout rules** on Base44.
* **Whether the Base44 app was set to "Public"** in its dashboard. It must have been, or `/login` would have looped (§4.3), but I could not confirm it from settings.
* **The format of existing user ids**, and whether every member card has `user_id` and `email` filled in. That needs a data export.
* **How the 13-digit CAP code is generated**, and whether last-five-digit collisions already exist (portal spec / data).
* **How the deployed `codeLogin` function matched digits** (suffix match is inferred from the UI text), and **what else its response contained**. The UI uses only `member.full_name`, `member.rank` and `member.email`.
