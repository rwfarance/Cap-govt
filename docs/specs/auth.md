# Login and user identity: what our Worker must reproduce

Scope: everything the compiled frontend does to sign people in, keep them signed in, sign them out and work out who they are. It covers the Base44 SDK auth calls, the token, the app's own login pages, the route guard, the `User` object, and how a `User` is linked to a `Member` card. Member, ledger and chat business rules are in the other specs. This file covers only the parts that decide identity.

## How to read the evidence

| Tag | Meaning |
| --- | --- |
| `bundle@N` | Character offset `N` in `public/assets/index-DzLh3DQ7.js` (found with Python `s.find(...)`). Snippets are copied verbatim. `…` marks text I left out. |
| `SDK file:line` | `@base44/sdk` 0.8.67, path under `ref/sdk/package/dist/`. The bundle contains this same SDK. I checked that the bundled auth module (`function sm(` at bundle@340813) matches `modules/auth.js` line for line. |
| `CLI file:line` | Base44 CLI 0.3.13 local backend, path under `ref/cli/src/cli/dev/dev-server/`. It is an emulator, so where it and the SDK docs disagree I say which one I follow. |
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
* Realtime socket (`/ws-user-apps/socket.io/`): token as query parameter `token=…`, otherwise `anonymous_id=…` (SDK `utils/socket-utils.js:11-20`). The current scaffold declines sockets (`src/index.ts`).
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

The UI treats the token as opaque (high). Recommended design (low, ours):
* A signed JWT (HS256, secret held as a Worker secret) with `sub` = User **id**, `iat`, `exp`, and optionally `sid` (session id, see §5.9).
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
  1. `GET /api/apps/auth/login`: check `app_id === APP_ID`. Resolve `from_url` and **accept it only if it is same-origin** (otherwise use `/`). Create a short-lived signed `state` (holding from_url, a nonce, the PKCE verifier and popup_origin if any) in an HttpOnly cookie or KV. Then 302 to Google's OAuth consent URL (`openid email profile`, `redirect_uri = https://<our-site>/api/apps/auth/google/callback`; the callback path is ours to choose because the bundle never calls it). (medium)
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
  3. **Limitation:** this navigation carries **no `Authorization` header**, so the server cannot tell which token to revoke. The token is already deleted from the browser, but a copied token stays valid until it expires. Optional fix (low, ours): when issuing a token, also set an HttpOnly `SameSite=Lax` cookie with the session id (`sid`). Logout then reads the cookie and marks that session revoked, and `/me` and every other endpoint rejects tokens whose `sid` is revoked.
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
  1. Validate `digits` as exactly 5 digits, else **400** `{error:"Enter the last five digits of your CAP code."}` (low wording).
  2. Find Member(s) whose 13-digit `member_code` **ends with** these 5 digits (medium: the UI says "Enter the last five digits of your 13-digit CAP code", and the card's "Use this card" link passes `String(member_code).slice(-5)`).
  3. None: **404** `{error:"No card matches those digits."}` (low wording). More than one: see Q10.
  4. One: **200** `{ "member": { "full_name", "rank", "email" } }`, **and nothing else**: no id, code, balance, date of birth or token. (high that the UI needs only these three; medium that the rest must be withheld.) Email masking: see Q9.
  5. **Never issue a token.** The page never reads one, and the code is not a password. (high)
- **Who may call it:** anyone, signed in or not. **Must be rate-limited**: five digits is only 100,000 combinations (Q11). (high on the need, no number in bundle)
- **Side effects:** none (optional audit log).
- **Evidence:** bundle@601961 (lookup call, then the result display, then the `?digits=` prefill):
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
1. **Keep the Base44 user ids.** Every existing `Member.user_id` points at a Base44 `User.id`. Our `users` table must reuse those exact ids, or the cards will look orphaned and owners will be asked to enrol again. (high)
2. **Where do the users come from?** Ideally an export of the Base44 Users table (Q5). Failing that, rebuild one User per distinct `Member.user_id`, taking the email from `Member.email` (medium). Admins without a card must be added by hand.
3. **Passwords cannot be migrated**, because Base44 does not hand out password hashes (low: not provable from these files; Q6). Migrated email users get "Forgot password?" (which must work for accounts with no password, §5.7). Google users just click Google, and we match them by email (§5.8).
4. Migrated users: set `is_verified: true`.

---

## 8. Requirements for our implementation

| # | Requirement | Priority | Confidence |
| --- | --- | --- | --- |
| R1 | Serve `index.html` for `/login`, `/register`, `/forgot-password`, `/reset-password`, `/signin`, `/request`, `/`, `/c`, `/c/*` and unknown paths. Keep query strings intact (`?access_token=`, `?token=`, `?digits=`, `?returnTo=`, `?from_url=`). Never redirect these server-side. | must | high |
| R2 | `GET /api/apps/public/prod/public-settings/by-id/{APP_ID}` always returns 200 `{id, public_settings:"public_without_login"}`. Never 403 (redirect loop or lock-out, §4.3). | must | high |
| R3 | Accept `Authorization: Bearer <token>` on every `/api/*` route. Resolve it to a User (id, email, role) for entities and functions. Missing token means anonymous. Ignore the other SDK headers (§3.2). | must | high |
| R4 | `GET /api/apps/{APP_ID}/entities/User/me`: 200 with `id, email, full_name, role` (+ compat fields, §6.1). **401** for any missing, invalid, expired or revoked token, unknown user or disabled user. **Never 403 or 404.** | must | high |
| R5 | Error bodies: `/auth/*` and entities use `{message, detail}`. Functions use `{error}`. Sending all three keys (as `apiError()` does) is fine. | must | high |
| R6 | `POST …/auth/login` per §5.3: 200 `{access_token, user, success}`, 400 `{message:"Invalid email or password"}` for an unknown email or a wrong password alike. No admin bypass. | must | medium |
| R7 | `POST …/auth/register` per §5.4: password ≥ 8 (Q12), same response for existing accounts, 6-digit code emailed. | must | medium |
| R8 | `POST …/auth/verify-otp` per §5.5: **must return `access_token`**. Five tries, 10-minute expiry, a single "Invalid or expired verification code" error. | must | high (token) / medium (rest) |
| R9 | `POST …/auth/resend-otp` per §5.6: same 200 whether or not a code was sent; resets tries. | must | medium |
| R10 | `POST …/auth/reset-password-request` per §5.7: always 200; emails `https://<site>/reset-password?token=…`; works for password-less accounts. | must | high (link) |
| R11 | `POST …/auth/reset-password` per §5.7b: body `{reset_token, new_password}`; single-use, expiring token. | must | high (shape) |
| R12 | Google: `GET /api/apps/auth/login?app_id&from_url[&popup_origin]` → Google → our callback → 302 to same-origin `from_url` with `access_token` added. Match users by verified email; create new users as `role:"user"`. Popup `postMessage` variant for iframes. | must (if Q1 = yes) | high (contract) / medium (design) |
| R13 | `GET /api/apps/auth/logout?from_url=…`: clear our cookies, revoke the cookie session if implemented, 302 to same-origin `from_url` (relative accepted), else `/login`. | must | high |
| R14 | `codeLogin.lookup` per §5.13: anonymous allowed; returns only `{member:{full_name, rank, email}}`; 404 `{error}` when not found; **no token**; rate-limited. | must | high |
| R15 | `portalAction.enroll` identity rules per §5.14: auth required, `user_id` from the token, one card per user, errors as non-2xx `{error}`. | must | high/medium |
| R16 | Store users with original Base44 ids; `role` in `{admin, user}`; role and email changes only by an operator. | must | high |
| R17 | Passwords: never store plain text (the CLI emulator does, `auth-router.ts:107-113`; do not copy it). Use a slow salted hash available in Workers (for example PBKDF2-SHA-256 via WebCrypto with a strong iteration count). Keep credentials in a separate table from `users`. | must | high |
| R18 | Store OTP codes and reset tokens only as hashes, with expiry and a tries counter. | must | medium |
| R19 | Rate-limit login, register, resend-otp, reset-password-request and codeLogin.lookup (by IP and by email/digits). Limits to be agreed (Q11). | must | high (need) |
| R20 | Normalise emails (trim + lowercase) for lookups and uniqueness. | should | low (ours) |
| R21 | Token: signed JWT (Worker secret) with `sub` = user id, `exp`, optional `sid`. Lifetime per Q8. | must | low (ours) |
| R22 | Transactional email for OTP and reset (sender and service per Q7). | must | high (need) |
| R23 | Unused SDK auth endpoints (§5.12) return 404/501 with `message`. | should | high |
| R24 | When realtime and actors are built: accept the token from the `token` query parameter there too (§3.2). | later | high |
| R25 | Google OAuth secrets (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) and the token-signing secret stored as Worker secrets, never in the repo. | must | high |

Suggested D1 tables (low, ours): `users(id PK, email UNIQUE, full_name, role, is_verified, disabled, google_sub, created_date, updated_date)`, `user_credentials(user_id PK, password_hash, salt, algo, updated_at)`, `pending_registrations(email PK, id, password_hash, code_hash, expires_at, tries_left)`, `password_resets(token_hash PK, user_id, expires_at, used_at)`, `sessions(id PK, user_id, created_at, expires_at, revoked_at)` (optional, for R13 revocation).

---

## 9. Open questions for the app owner

Each question says what we will assume if there is no answer.

1. **Google sign-in:** should people still be able to sign in with "Continue with Google"? We will need to register the new website address with Google, and Google's consent screen will show the new name. *If no answer: yes, we keep Google sign-in.*
2. **Email + password sign-in:** should signing in with an email and password keep working? On the Log in page, the line between the Google button and the email form reads **"This is fake"** (on the Create account page it reads "or"). Was that intentional? We will not change the page text either way. *If no answer: email + password keeps working and the text stays as it is.*
3. **Who can join:** can anyone create an account (by email or Google), or should only people you invite get in? *If no answer: anyone can create an account, as on Base44 today (the app has a public Create account page and a "no sign-in needed" balance request page).*
4. **Administrators:** which email address(es) should be administrators? Administrators see the Institutions and Linked sites tabs and can manage every member. *If no answer: only your own email address, which you will tell us.*
5. **Existing accounts:** can you download a list of existing user accounts (email, name, admin or not) from the Base44 dashboard? *If no answer: we rebuild the accounts from the member cards, which store each owner's account id and email. Anyone without a card, such as an administrator, has to be added by hand.*
6. **Passwords can't be moved:** Base44 does not let us copy passwords. Is it OK that people who used email + password must click "Forgot password?" once to set a new one? (Google users are not affected.) *If no answer: yes. We will not send anyone an announcement email unless you ask us to.*
7. **Emails we send:** sign-up codes and password-reset links must come from an email address. Which sender name and address should we use, and do you already have an email service? *If no answer: a "no-reply" address on the new website's domain, through an email service we set up.*
8. **How long people stay signed in:** how long should someone stay signed in before being asked to sign in again? Note that "Sign out" removes the login from that browser only. *If no answer: 360 days, the same as Base44's own local test server.*
   8b. How long should a password-reset link and a sign-up code stay valid? *If no answer: the sign-up code lasts 10 minutes (as on Base44's test server). For the reset link we pick a short time, and you can change it.*
9. **Card page privacy:** on the "Cap Sign In" page, anyone who types the last five digits of a card sees the card owner's name, rank and **email address**. Should we hide part of the email (for example `w•••@gmail.com`)? *If no answer: we show the email partly hidden. The page looks the same.*
10. **Same five digits:** what should happen if two cards end in the same five digits? *If no answer: the page says the code matches more than one card and asks the person to sign in with email or Google instead. New cards will be given codes whose last five digits are not already taken.*
11. **Guessing limits:** how many wrong tries (card digits, passwords, sign-up codes) should we allow before making someone wait a little? *If no answer: we choose a small limit per minute and adjust it if real users run into it.*
12. **Password rules:** should a password need at least 8 characters (Base44's own test server rule)? *If no answer: yes, 8 characters minimum, no other rules.*
13. **Same person, two sign-in methods:** if someone made an account with email + password and later clicks "Continue with Google" with the same email, should that open the same account? *If no answer: yes, same account. We only do this when Google confirms the email address is verified.*
14. **Blocking people:** do you need to block a specific person from signing in? The app has no screen for it. *If no answer: no screen; on request we can block someone directly in the database.*

---

## 10. What I could not determine from the files

* **Base44's real server responses** for `/auth/login`, `/auth/register`, `/auth/resend-otp`, `/auth/reset-password-request`, `/auth/reset-password`, Google login and logout. Only the CLI emulator (login, register, verify-otp) and SDK doc comments are available, so their wording and status codes are approximations. The UI only needs `message` and `access_token`.
* **Real token lifetime, reset-link lifetime, and lockout rules** on Base44.
* **Whether the Base44 app was set to "Public"** in its dashboard. It must have been, or `/login` would have looped (§4.3), but I could not confirm it from settings.
* **The format of existing user ids**, and whether every member card has `user_id` and `email` filled in. That needs a data export.
* **How the 13-digit CAP code is generated**, and whether last-five-digit collisions already exist (portal spec / data).
* **How the deployed `codeLogin` function matched digits** (suffix match is inferred from the UI text), and **what else its response contained**. The UI uses only `member.full_name`, `member.rank` and `member.email`.
