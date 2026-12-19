# CallRoom: call signalling actor (to rebuild as a Durable Object)

**Scope.** The `CallRoom` actor carries the voice, video and screen-share calls inside a chat area (page `/c/:code`). Media flows browser to browser over WebRTC. The actor only does three things:
1. It tells everyone who is on the call (the "callers" list).
2. It gives each caller a seat number.
3. It relays WebRTC offers, answers and ICE candidates between seats.

We rebuild it as **one Cloudflare Durable Object per chat area**. The Worker serves the HTTP side: the connection-token mint and the WebSocket upgrade.

**Sources and how they are cited**

| Tag | Source |
|---|---|
| **B@n** | `public/assets/index-DzLh3DQ7.js`, the snippet at character offset *n* (the file is one line) |
| **SDK path:line** | `@base44/sdk` 0.8.67, `ref/sdk/package/dist/…` |
| **CLI path:line** | Base44 CLI 0.3.13, `ref/cli/src/…` |
| **SHIM:line** | The Base44 platform actor runtime `actor.mjs` (generated from `src/shim/actor.ts`). It ships JSON-encoded as the `"actor.mjs"` entry of `ref/cli/src/generated/assets.ts`. Line numbers are those of the decoded file. |

**Confidence.** **high** means read directly from code. **medium** means a strong inference from how the UI uses the data. **low** means our own design choice, made because the original server behaviour is not visible.

> **Important.** The original CallRoom *server* code is in none of the sources. Everything about the server is inferred from what the bundled client sends and expects, plus the generic Base44 actor runtime (SHIM) that the original ran on. The CLI's local dev server does not emulate actors at all. It answers `500 {"error":"Actors are not available in local development"}` (CLI `cli/dev/dev-server/main.ts:93-97`).

---

## 1. At a glance

| Item | Value | Confidence |
|---|---|---|
| Actor name | `CallRoom` | high |
| Room id (instance id) | The **ChatArea record id**: `area.id` from `chatAction.get` | high |
| Sockets per open area page | One **presence listener**, id `listen-<uuid>`, always open while the page is open. One **call connection**, id `<uuid>`, only while the user is in a call. | high |
| Client → server messages | `join`, `state`, `signal`, `leave`, plus the SDK's `__ping` | high |
| Server → client messages | `you`, `callers`, `signal`, `denied`, plus `__pong` | high |
| Topology | Full mesh. The newcomer sends offers to everyone already seated. The server relays signalling only. | high |
| ICE servers | STUN only: `stun:stun.l.google.com:19302`, hard-coded in the bundle. No TURN. | high |
| Seat numbers | Must be JSON **numbers**, unique in the room | high |
| Max participants | Not set anywhere in the bundle | Open question 2 |
| Entity writes / ledger lines | None visible | medium |
| Browser → actor method calls (`…/requests`) | Never used by this bundle | high |

---

## 2. Where calls appear in the UI

| Piece (minified name) | What it is | Evidence |
|---|---|---|
| `CD` | The chat-area page `/c/:code`. It loads `chatAction.get`, then starts both hooks with the area id. | `f=xD(c?.area?.id),p=SD(c?.area?.id)` B@648660 |
| `xD(areaId)` | The **call hook** (participant connection, WebRTC). It returns `{status, error, callers, remote, self, localStream, start, leave, toggleMute, toggleVideo, flipCamera, startShare, stopSharing}`. `status` is `idle`, `connecting` or `live`. | B@641290–648000 |
| `SD(areaId)` | The **presence listener hook**. It only listens for `callers`. | B@648000–648330 |
| `cD` | The call panel. When idle it is a card with **Voice call** and **Video call** buttons. While connecting or live it is a full-screen overlay with mute, camera, flip, share and leave controls. | `Talk with everyone in this area — voice, video, or screen share.` B@629882 |
| `_D` | The incoming-call pop-up: "*Name* is calling · N on the call in this area. [Accept] [Reject]" | B@640149–640900 |

**When the call panel is shown:** only if the member can read the area, is not banned, and is not on the Settings tab:
```js
c.is_banned?(0,L.jsxs)( …banned card… ):c.can_read?T?( …settings… ):( …(0,L.jsx)(cD,{call:f,area:b})… ):(0,L.jsx)(lD,{access:c,onChange:m})
```
(B@653452, B@655251; full-screen variant `r&&c.can_read&&!c.is_banned&&!T` B@649889)

**The incoming-call pop-up is rendered on every branch of the page**, including the banned and locked views. It shows whenever the listener's list is non-empty, the user is not in the call, and they have not pressed Reject:
```js
(0,L.jsx)(_D,{callers:p,joined:E,onAccept:()=>f.start(`audio`)})      // B@651196 (twice)
E=f.status!==`idle`                                                     // B@649862
t||r||!e.length)return null;let a=e[0]?.name||`A member`               // B@640178
```
Reject hides the pop-up until the list becomes empty again (`e.length||i(!1)` B@640149). **Accept always starts an audio-only call.**

**Only on this page.** The listener is opened by the area page and closed when the user leaves it. There is no app-wide "incoming call" listener (high: `SD` is only used in `CD`).

---

## 3. Room naming and the two connection kinds

### 3.1 Room id
```js
Z.actors.CallRoom(e).connect({id:s})                 // call connection, e = area id   B@643651
Z.actors.CallRoom(e).connect({id:`listen-${t}`})     // presence listener              B@648114
```
Both hooks get `c?.area?.id`, the `id` of the ChatArea record returned by `chatAction` `{action:"get", code}` (B@648573). The `join` message carries the same id again as `area_id`.

* There is one room per chat area, so at most one call per area at a time (high).
* Direct (1:1) areas made by `chatAction` `{action:"direct", member_code}` (B@620019) are ordinary chat areas, so their call is a two-person call of the same kind (medium).
* The room id goes **unencoded** into the proxy-fallback path (`/parties/${t}/${n}` B@410989), so area ids must stay URL-safe. Base44 ids are hex strings (medium).
* Anyone who can open `/c/:code` gets the area id, even people the area is locked for, because the locked and banned views still receive `area`. **The server must therefore never trust that knowing the room id means access** (high). The SDK says so too: *"a client can call a method on any session it can name"* (SDK `actor.d.ts:98-99`).

### 3.2 Connection ids

| Kind | `connect({id})` value | Where the uuid lives | Lifetime |
|---|---|---|---|
| **Presence listener** | `listen-<uuid>` | `sessionStorage.callPresenceId` (one per browser tab) | From area-page load until the page unmounts or the area id changes (`SD` effect deps `[e]`) |
| **Call participant** | `<uuid>` (no prefix) | `sessionStorage.callConnId` (one per browser tab, **reused for every call in that tab**) | From pressing Voice/Video/Accept until Leave, denial, timeout or unmount |

```js
let t=sessionStorage.getItem(`callPresenceId`);t||(t=crypto.randomUUID(),sessionStorage.setItem(`callPresenceId`,t))   // B@648021
let s=sessionStorage.getItem(`callConnId`);s||(s=crypto.randomUUID(),sessionStorage.setItem(`callConnId`,s))           // B@643542
```

What this means for the server:
* **The `listen-` prefix is how the server tells the two kinds apart** (medium). A listener never sends `join`, `state`, `signal` or `leave`. It only receives `callers`.
* The same connection id comes back on every reconnect, because the SDK keeps `this.id` (SDK `modules/actors.js:61`). It also comes back on a page reload, and in a duplicated tab (sessionStorage is copied). See §11.
* One user can have several listeners and several call connections: several tabs, several devices.

---

## 4. Transport (SDK behaviour the server must satisfy)

The bundled SDK actor code matches 0.8.67 (same constants, same logic, minified) at B@408807–413300.

The client is built with **`serverUrl: ""`**, app id `6ac421a97b16077abb520671`, `functionsVersion: "prod"`, and no `options`. So the transport is "auto" (direct first, proxy fallback) and there is no `onError` hook:
```js
appId:`6ac421a97b16077abb520671`,token:$p(),functionsVersion:`prod`        // B@415062
Z=f_({appId:h_,token:g_,functionsVersion:__,serverUrl:``,appBaseUrl:v_})    // B@415208
```

### 4.1 Connection flow per attempt (high)

The SDK runs this for *every* attempt (first connect and every reconnect; SDK `modules/actors.js:69-106`):
1. **Mint.** `POST /api/apps/{appId}/actors/CallRoom/connection-token` (§5.1).
2. On 200, dial `websocket_url + ("?" or "&") + "token=" + encodeURIComponent(token)` (SDK `modules/actors.js:75-77`).
3. If the mint answers **405, 409, 422 or 503**, switch to the **proxy URL** for the rest of this connection's life (sticky). Proxy URL: `wss://<page origin>/parties/CallRoom/<room>?_pk=<connId>&app_id=<appId>&handler=CallRoom&token=<user access token>&fv=prod`. It uses `ws://` for `localhost:`, `127.0.0.1:` and private IPs (SDK `modules/actors.js:197-219`; B@410989; the host is `window.location.origin` because `serverUrl` is empty, SDK `modules/actors.js:225-227`).
4. If the mint answers **400, 403 or 404**, the connection is **closed for good**: listeners are cleared and nothing is retried (SDK `modules/actors.js:37,85-90`).
5. Any other failure (401, 5xx other than 503, network) is retried by partysocket with backoff, with a fresh mint each time. "401 is deliberately absent — the auth token is re-read on every attempt" (SDK `modules/actors.js:33-37`).

### 4.2 partysocket settings in the bundle (high)
```js
Jg={maxReconnectionDelay:1e4,minReconnectionDelay:1e3+Math.random()*4e3,minUptime:5e3,reconnectionDelayGrowFactor:1.3,connectionTimeout:4e3,maxRetries:1/0,maxEnqueuedMessages:1/0, …}   // B@402263
```
* It retries forever. The first retry after a close waits 1–5 s at random, then the delay grows ×1.3 up to 10 s. A socket that has not opened within 4 s counts as failed.
* **Messages sent while the socket is not open are queued without limit and flushed in order on open.** This includes the SDK's 1-second `__ping`s and the call hook's repeated `join`s. The server must handle bursts and duplicates (§6.2).

### 4.3 Heartbeat (high)
```js
var e_=1e3,t_=3e3   // PING_MS, DEAD_MS                               B@408807
o.send(JSON.stringify({type:`__ping`}))                                 B@410038
if((t&&typeof t==`object`?t.type:void 0)!==`__pong`)for(let e of this.listeners)e(t)   B@409890
```
* The client sends the exact text `{"type":"__ping"}` every 1 s.
* If **no message at all** arrives for 3 s on an OPEN socket, the client force-reconnects (SDK `modules/actors.js:127-145`).
* **The server MUST answer each ping with `{"type":"__pong"}`** (or send other traffic at least every 3 s). Otherwise every idle room reconnects every 3 s.
* `__pong` is swallowed by the SDK and never reaches app code.
* The Base44 runtime does this with the DO auto-response pair `{"type":"__ping"}` → `{"type":"__pong"}`, so pings never wake a hibernated DO (SHIM:840-852).

### 4.4 Duplicate connection ids (high; Base44 runtime behaviour to copy)

The Base44 runtime refuses a new socket whose `_pk` matches a socket in the room that was alive in the last 3 s. Otherwise it *supersedes* the old one (SHIM:680-685, 889-912):
```js
if (existing !== void 0 && Date.now() - this.livenessMs(existing) < _Actor.LIVE_MS) {
  return new Response("Connection id already in use", { status: 409 });
}
… existing.close(4408, "Superseded by reconnect");   // and its close is NOT treated as a leave (SHIM:955-963)
```
This matters because the connection ids are reused (§3.2). We copy this rule, and also require the **same user** before superseding.

### 4.5 What the actor receives (high)

The Base44 runtime hands the actor `conn.id` (the client-chosen id) and `conn.identity` = `{type:"authenticated", userId}` or `{type:"anonymous", anonymousId}`, already verified (SDK `actor.d.ts:15-21,43-52`; SHIM:923-936). Our DO must derive the same facts from the token it verifies itself.

---

## 5. HTTP endpoints

### 5.1 `POST /api/apps/{appId}/actors/CallRoom/connection-token` (the mint)

- **Called from:** the SDK, automatically, before every WebSocket attempt of either kind:
  * Listener: when the area page has loaded the area id.
  * Participant: after Voice call, Video call or Accept, once the microphone is granted.
  * Both: again on every reconnect.
- **Request (exact):**
  ```http
  POST /api/apps/6ac421a97b16077abb520671/actors/CallRoom/connection-token
  Content-Type: application/json
  Accept: application/json
  X-App-Id: 6ac421a97b16077abb520671
  X-Base44-Build: f41c85ae5e47d18181233f3d94b440e51250ddb0
  X-Origin-URL: <window.location.href>
  Authorization: Bearer <access token from localStorage base44_access_token>   ← only if signed in
  X-Base44-Anonymous-Id: <analytics session id>                               ← only if NOT signed in
  Base44-Functions-Version: prod

  {"room":"<ChatArea id>","connection_id":"<uuid>" | "listen-<uuid>"}
  ```
  Evidence: `` O.post(`/apps/${r}/actors/${encodeURIComponent(e)}/connection-token`,{room:t,connection_id:n},{headers:{...i?{Authorization:`Bearer ${i}`}:{},...u?{"Base44-Functions-Version":u}:{}}}) `` (B@412842). The default headers come from `v={…,"X-App-Id":String(r)}` and the build header `X-Base44-Build` (B@348840). The request interceptor adds `X-Origin-URL` and, when there is no Authorization, `X-Base44-Anonymous-Id` (B@334409; SDK `utils/axios-client.js:173-185`). The mint uses its own axios client with no `onError` and no constructor token (SDK `client.js:155-163,186-198`).
- **Response used by the client:** `200` with JSON `{"websocket_url": string, "token": string}`. The axios interceptor unwraps the body, and only those two fields are read (SDK `modules/actors.js:75`).
  * `websocket_url` must already carry `?_pk=<connection_id>` ("Direct actor endpoint, already carrying `?_pk=<connectionId>`", SDK `modules/actors.d.ts:4-11`). It must not already contain `token`.
  * `token` is a short-lived credential bound to (app, actor, room, connection id). Browsers cannot set WebSocket headers, so it rides in the URL.
- **UI error handling:** none directly. The app has no `onError`. The status code only changes what the SDK does:

| Mint answer | SDK reaction | What the user sees (participant) | Listener |
|---|---|---|---|
| 200 | Dials `websocket_url&token=…` | Normal | Normal |
| 405 / 409 / 422 / 503 | Switches to `/parties/CallRoom/<room>?…` for this connection | Depends on `/parties` | Same |
| 400 / 403 / 404 | Closes the connection for good | After ~16 s: "The call room is not answering yet. Try again in a few seconds." (§10) | No pop-up ever (no retries) |
| 401, other 5xx, network | Retries with backoff and a new mint | After ~16 s the same "not answering" text, then the app closes the connection | Retries forever |

- **Behaviour (proposed, low, because the Base44 mint is closed source):**
  1. Authenticate the bearer token exactly like every other `/api` call. Missing or invalid → **401** `{"message":"…"}`.
  2. Path actor name ≠ `CallRoom` → **404**.
  3. `room` and `connection_id` must be non-empty strings of sane length; Base44 limits principal ids to 128 chars (CLI `actor-compat.ts:151-160`). Otherwise → **400**.
  4. `kind = connection_id.startsWith("listen-") ? "listener" : "participant"`.
  5. Look up the ChatArea by id, the caller's Member (`Member.user_id = user.id`, as the UI does at `Member.filter({user_id:s.id},{limit:1})`), and the access verdict. Use **the same helper as `chatAction.get`**: `can_read`, `is_banned`, and so on (§9).
  6. **Listener without access** (area missing, cannot read, banned) → **403**, so the connection closes for good with no retry storm and no pop-up. **Participant without access** → still **200**: the token carries the refusal, and the DO answers the `join` with a `denied` message that has a readable reason. A 403 here would only produce the misleading "not answering" text after 16 s.
  7. Sign a token valid for a few minutes. Base44 uses a TTL ≤ 300 s and ±30 s clock skew (CLI `actor-compat.ts:100-101,144-149`). Proposed claims, modelled on Base44's (CLI `actor-compat.ts:176-190`):
     `{iss, aud:"callroom-connect", v:1, jti, iat, nbf, exp, app_id, room, connection_id, kind, user_id, member_id, name, access:{ok:true}|{ok:false, reason}}`.
     Signing method is free: HMAC-SHA256 with a Worker secret is enough, because the same Worker verifies it.
  8. Return `{"websocket_url":"wss://<origin>/api/apps/<appId>/actors/CallRoom/rooms/<encoded room>/socket?_pk=<encoded connection_id>","token":"…"}`. The path is our free choice. It sits under `/api/*` so `wrangler.jsonc` `run_worker_first` already routes it to the Worker.
- **Who may call it:** any signed-in user. The access verdict is computed here, and the room page itself requires sign-in (route wrapped by the auth guard, B@421471).
- **Side effects:** none.
- **Evidence:** above, plus SDK `client.js:179-202`.
- **Open questions:** none for the owner. Engineering choices are in §13.

### 5.2 WebSocket upgrade: `GET <websocket_url>&token=…` (direct) and `GET /parties/CallRoom/<room>?…` (fallback)

- **Called from:** the SDK, right after a successful mint (direct), or after a fallback-status mint (proxy).
- **Request:** `Upgrade: websocket`. Query: `_pk=<connection id>`, `token=<minted token>`. On the proxy path there is also `app_id`, `handler=CallRoom`, `fv=prod`, and `token=` the **user's normal access token** (SDK `modules/actors.js:209-218`).
- **Response used:** `101 Switching Protocols`. Any other status is a failed attempt: partysocket backs off, re-mints and retries forever.
- **Behaviour (low for exact codes; Base44 equivalents cited):**
  1. Verify the token: signature, expiry, `room` == path room, `connection_id` == `_pk`. Failure → **401** `Unauthorized` (Base44: CLI `actor-compat.ts:162-200`). The client re-mints on its next try, so an expired token heals itself.
  2. Duplicate live `_pk` in the room → **409** `Connection id already in use`. A non-live duplicate with the same user is superseded (close code **4408** `Superseded by reconnect`; its close is not a leave) (§4.4).
  3. Forward to the DO from `idFromName(room)` with the verified claims (Base44 passes identity as header `X-Base44-Actor-Identity`, CLI `actor-compat.ts:202-211`).
  4. **Do not refuse an upgrade for business reasons** (rank, ban, …). Accept it and send `denied` instead (§6.2, §10).
  5. The proxy path `/parties/*` is only dialed if our mint returns 405/409/422/503. **If our mint never returns those, `/parties/*` can keep answering 404** (high, from the SDK rule). Implementing it as well is optional: authenticate `token` as a normal access token, then the same steps 2–3.
- **Who may call it:** holders of a valid token.
- **Side effects:** none until the DO acts.

### 5.3 `POST /api/apps/{appId}/actors/CallRoom/rooms/{room}/requests` (method calls), not used

- **Called from:** nowhere in this bundle. `CallRoom` appears only twice, both `.connect(…)` (B@643651, B@648114).
- **Request/response shape (for completeness):** body `{"method": string, "args": any}`; reply `{"reply": any}`. The SDK returns `response.reply` (SDK `client.js:142-154`). Base44's runtime answers unknown methods `404 {"message":"No callable method \"<name>\""}` (SHIM:1024-1028).
- **Behaviour:** answer every call with that 404. Our own server code (for example `chatAction` ban) talks to the DO through a Durable Object stub or RPC, not this public path (§9.3).

---

## 6. Message catalogue

All frames are JSON text. Each has a `type`. Unknown types are ignored on both sides: the client's handlers check `type`, and the server should drop anything else.

### 6.1 Summary

| Dir | `type` | Fields | Sent by / to | Confidence |
|---|---|---|---|---|
| C→S | `__ping` | — | Every socket, every 1 s | high |
| S→C | `__pong` | — | Reply to each ping | high |
| C→S | `join` | `area_id: string` (= room id) | Call connection, at start, then again every 4 s (up to 3 more times) until `you` arrives | high |
| C→S | `state` | `muted: bool`, `video: bool`, `sharing: bool` | Call connection, right after `join` and on every toggle | high |
| C→S | `signal` | `to: number` (seat), `kind: "offer"\|"answer"\|"candidate"`, `data: object` | Call connection | high |
| C→S | `leave` | — | Call connection, on Leave or browser back | high |
| S→C | `you` | `seat: number` | To the joiner | high (shape), medium (timing) |
| S→C | `callers` | `callers: Array<{seat:number, name:string, …}>` | To listeners and seated callers | high (shape) |
| S→C | `signal` | `from: number` (seat), `kind`, `data` | To the target seat only | high |
| S→C | `denied` | `reason: string` (optional) | To a call connection that may not join, or is removed | high (shape) |

### 6.2 Exact client code per message
```js
d({type:`join`,area_id:e}),d({type:`state`,...v.current})                            // B@645338 (right after connect, before the socket is open → queued)
…setInterval(()=>{if(h.current){clearInterval(w.current),w.current=null;return}if(E>=3){ …`The call room is not answering yet. Try again in a few seconds.` … }E+=1,d({type:`join`,area_id:e})},4e3)   // B@645456–645687
p.current?.send({type:`state`,...t})                                                  // B@645873 (mute; same for camera and share)
t.candidate&&p.current?.send({type:`signal`,to:e,kind:`candidate`,data:t.candidate.toJSON()})      // B@642788
d({type:`signal`,to:e,kind:`offer`,data:{sdp:t.localDescription.sdp,type:t.localDescription.type}}) // B@643962
d({type:`signal`,to:t,kind:`answer`,data:{sdp:n.localDescription.sdp,type:n.localDescription.type}})// B@644882
try{p.current?.send({type:`leave`})}catch{}try{O()}catch{}n(`idle`),i(``)              // B@642480
yD={muted:!1,video:!1,sharing:!1}                                                       // B@641092 (initial state)
```
Server-message handling (one subscriber, B@644125–645300):
```js
if(e.type===`you`){h.current=e.seat,clearInterval(w.current),w.current=null;return}
if(e.type===`denied`){i(e.reason||`This call is not open to you.`),O(),n(`idle`);return}
if(e.type===`callers`){let t=Array.isArray(e.callers)?e.callers:[];o(t);let r=t.map(e=>e.seat);if([...y.current.keys()].forEach(e=>{r.includes(e)||_(e)}),!g.current){g.current=!0,n(`live`);for(let e of r)e!==h.current&&!y.current.has(e)&&await C(e)}return}
if(e.type===`signal`){let t=e.from;if(typeof t!=`number`||t===h.current)return; …offer / answer / candidate… }
```
Listener handling: `` e?.type===`callers`&&n(Array.isArray(e.callers)?e.callers:[]) `` (B@648197).

---

## 7. Per-message specs

### `CallRoom` listener connect (`listen-…`)
- **Called from:** the chat-area page, on load, once the area id is known (`SD`). It closes when the user leaves the page.
- **Request:** a WebSocket with `conn.id = "listen-<callPresenceId>"`. After that it only sends `__ping`.
- **Response used by UI:** `callers` → `callers[0].name` (pop-up title, fallback "A member") and `callers.length` ("N on the call in this area.").
- **UI error handling:** none. If the listener fails, the pop-up simply never shows.
- **Behaviour (inferred):**
  1. On connect, **send a snapshot `{type:"callers", callers:[…]}` at once** (medium: otherwise someone opening the page during a call would not see the pop-up until someone joins or leaves).
  2. Send every later `callers` broadcast too (high: the pop-up depends on it).
  3. Ignore any `join`, `state`, `signal` or `leave` from a listener (low: the bundle never sends them).
  4. Never close a listener for business reasons: partysocket would redial it forever.
- **Who may call it:** the UI connects for **everyone** who opens the area page, including banned and locked viewers. The server must decide access itself. Proposed (low): refuse at the mint with 403 when the user cannot read the area or is banned, so the call list is not shown to them and the pop-up never offers a call they would be refused (Open question 6).
- **Side effects:** none.
- **Evidence:** B@648021–648330, B@651196, B@640149–640700.
- **Open questions:** 6.

### `CallRoom.join`
- **Called from:** call hook `start(kind)`. It runs on **Voice call** (`audio`), **Video call** (`video`) or pop-up **Accept** (`audio`), after `getUserMedia` succeeds. It is re-sent every 4 s, up to 3 more times, while no `you` has arrived.
- **Request:** `{type:"join", area_id:<ChatArea id>}`. `area_id` is the same value as the room id.
- **Response used by UI:**
  * `you.seat` → stored as own seat. It stops the join retries and is used to ignore own signals and skip offering to self.
  * Then the first `callers` → status becomes `live` and the client sends an **offer to every other seat** in the list. Later `callers` → close peers whose seats disappeared.
  * `callers[i].seat` and `callers[i].name` → tile labels (`` e.callers.find(e=>e.seat===t)?.name||`Member` `` B@626291) and the header "N on the call" (B@627127).
- **UI error handling:**
  * `denied` → shows `reason`, or "This call is not open to you." if empty. It tears everything down (closes the socket and the peers, stops the tracks) and returns to idle. The text shows in red under the Voice/Video buttons.
  * No `you` within ~16 s → "The call room is not answering yet. Try again in a few seconds." and the same teardown.
- **Behaviour (inferred):**
  1. Connection is a listener → ignore (low).
  2. Connection is already seated → **idempotent**: re-send `you` with the same seat, then `callers` to this connection only. Do not allocate a new seat (high: retries and queued duplicates are normal, §4.2).
  3. `area_id` ≠ room → `denied` (low).
  4. The token's access verdict is not ok → `{type:"denied", reason:<text from §10>}`. Do not seat, and ignore everything else from this socket except pings. The client closes the socket itself (high).
  5. A seat is *held* for this connection id from an earlier socket (§11): release that seat first and broadcast, then continue as a fresh join with a **new** seat number (low; avoids reusing a peer that the other browsers still keep for the old seat).
  6. Allocate `seat = ++counter`. The counter is kept in DO storage: start at 1, never reuse a number while the room exists (high on "never reuse", see §8).
  7. Record `{seat, connId, userId, memberId, name, muted:false, video:false, sharing:false, joinedAt}`.
  8. Send `{type:"you", seat}` to the joiner **first**.
  9. Then broadcast `callers` to every listener and every seated socket, the joiner included (§8).
  10. (Open question 2) If a participant limit is ever set, a full room answers `denied` "This call is full."
- **Who may call it:** the UI offers the call buttons only when `can_read && !is_banned` (B@653452, B@649889). **The server must enforce at least:** signed in, has a Member record, area exists, the same access as `chatAction.get` reports (`can_read` true, `is_banned` false). Whether stage-pass holders may join is Open question 1.
- **Side effects:** none on entities (medium). Optionally a DO-storage log (Open question 8).
- **Evidence:** B@645338, B@645456–645687, B@644125–644550.
- **Open questions:** 1, 2, 3, 5.

### `CallRoom.state`
- **Called from:** the call hook, once right after `join`, then on Mute/Unmute, Turn camera on/off, Share screen and stop sharing (including when the browser's own "Stop sharing" button ends the share: `t.onended=()=>{F()}` B@647371).
- **Request:** `{type:"state", muted:boolean, video:boolean, sharing:boolean}`. These are always the complete current state.
- **Response used by UI:** none. The UI never reads anyone else's mute, camera or share state (high: `.muted` and `.sharing` are only read from local `self`, B@628620, B@627424).
- **UI error handling:** none.
- **Behaviour (inferred, low):** if the socket is seated, store the three booleans, keeping only those keys (coerce to boolean). Optionally re-broadcast `callers` with them. That is harmless, because the client's `callers` handler only removes peers for seats that vanished. If the socket is not seated (the first `state` can arrive right after a denied `join`), ignore it.
- **Who may call it:** seated connections only.
- **Side effects:** none.
- **Evidence:** B@645338, B@645873, B@646059, B@646926, B@647844.
- **Open questions:** none.

### `CallRoom.signal`
- **Called from:** the call hook's WebRTC code:
  * **Offers** come from the newcomer to each seated member (on the first `callers`), and from a member who **starts a screen share** to each peer that had no video sender (renegotiation: `E.current.add(r.addTrack(t,e));let a=await r.createOffer()` B@647569).
  * **Answers** come from whoever received an offer.
  * **Candidates** come from both sides as ICE trickles.
- **Request:** `{type:"signal", to:<seat number>, kind:"offer"|"answer"|"candidate", data}`.
  * For an offer or answer, `data = {sdp:string, type:"offer"|"answer"}`.
  * For a candidate, `data = RTCIceCandidate.toJSON()` = `{candidate, sdpMid, sdpMLineIndex, usernameFragment}`.
- **Response used by UI:** the relayed `{type:"signal", from:<seat number>, kind, data}`:
  * offer → `setRemoteDescription`, apply buffered candidates, `createAnswer`, send the answer back;
  * answer → applied only if that peer is in `have-local-offer`;
  * candidate → added, or buffered until the remote description exists (B@644552–645300).
- **UI error handling:** none. Signals with a non-number `from`, or from the user's own seat, are dropped silently (`` if(typeof t!=`number`||t===h.current)return; ``).
- **Behaviour (inferred):**
  1. The sender must be seated; otherwise drop (high, security).
  2. `to` must be a number naming a seat in this room other than the sender's. `kind` must be one of the three. `data` must be an object. Enforce a size cap (§13). Otherwise drop (high).
  3. Forward **only** to the socket that holds seat `to`, as `{type:"signal", from:<sender's seat from server state, never from the client>, kind, data}` (high: the client requires a numeric `from`).
  4. Seat `to` is *held* (owner briefly disconnected, §11) → queue the signal and deliver it when the seat is restored; drop the queue if the seat is released (low).
  5. Never broadcast signals, and never send `to` back.
- **Who may call it:** seated connections in the same room.
- **Side effects:** none.
- **Evidence:** B@642788, B@643962, B@644882, B@645038, B@645226, B@647569.
- **Open questions:** 7 (relay server).

### `CallRoom.leave`
- **Called from:** the **Leave the call** button, the back arrow in the call header, and the browser Back button while in a call (`` window.addEventListener(`popstate`,e) `` B@626533). Each does `send({type:"leave"})` and then closes the socket at once.
- **Request:** `{type:"leave"}`.
- **Response used by UI:** none. The client is already idle and its socket is closed.
- **UI error handling:** none.
- **Behaviour (inferred, high):** release the seat at once, drop any queued signals for it, and broadcast `callers` without it. The other browsers then close their peer for that seat, which removes the tile.
- **Who may call it:** seated connections.
- **Side effects:** none.
- **Evidence:** B@642480, B@642509.
- **Open questions:** none.

### Socket close (no message)
- **When:**
  * **Clean close by the client.** The SDK `close()` sends code 1000. This happens on: page unmount or SPA navigation (the effect cleanup is `(0,_.useEffect)(()=>()=>{O()},[O])` B@642585, which closes **without** sending `leave`), after `denied`, after the 16 s timeout, and right after `leave`.
  * **Page unload or reload.** The browser sends 1001.
  * **Network loss or heartbeat reconnect.** The server usually sees an abnormal close (1006), or nothing until it detects silence.
- **Behaviour:** see §11. Summary:
  * After 1000 or 1001 (or `leave`): release the seat now and broadcast.
  * After an abnormal close: **hold** the seat for a short grace period so a reconnect can resume it.
  * A superseded socket's close (4408) is ignored.
  * A listener's close needs no broadcast.

---

## 8. Seats and how `callers` lists are built

| Rule | Why | Confidence |
|---|---|---|
| Seats are JSON **numbers** (integers) | Client drops signals whose `from` is not a number. Names are looked up with `e.seat===Number(key)` (B@627531, B@626291). | high |
| Seats are unique per room and **never reused** during the room's life (a counter in DO storage, so hibernation or eviction cannot reset it while sockets exist) | If seat *N* left and a newcomer got *N* in the same `callers` update, the other browsers would keep the old peer object for *N* and feed the newcomer's offer into it | high (derived) |
| Start at 1 (avoid 0) | The join-retry timer tests `if(h.current)` for truthiness (B@645456). Seat 0 would only work because `you` also clears the timer | medium |
| One entry per seat, **sorted by join order** (= ascending seat) | The pop-up says "`callers[0].name` is calling", so the first entry should be whoever started the call | medium |
| Entry fields: `seat` (required), `name` (required). Optional: `muted`, `video`, `sharing`. | The UI reads only `seat`, `name` and the array length | high (what is read), low (extras) |
| `name` = the member's `full_name` | The registry's display name everywhere (chat messages show `member_name`). The UI falls back to "Member" / "A member". | medium (Open question 10) |
| No private data: no user id, email, member number or connection id | Listeners can be opened by anyone who knows the area id | high (security) |
| Include **seated and held** seats. Exclude listeners, pending, denied. | Held seats must stay listed, or the peers tear down their connections (§11) | low (design) |

**When to send `callers`:**

| Trigger | Recipients |
|---|---|
| Listener connects | That listener (snapshot) |
| Seat added (join), released (leave, clean close, grace expired, removal) | All listeners + all seated sockets |
| `state` changed (optional) | All listeners + all seated sockets |
| Join retry from an already-seated socket; seat restored after reconnect | That socket only (after `you`) |

**Ordering rule (high):** the joiner must receive `you` **before** the first `callers` that contains its own seat. If `callers` came first, the client would go live with no own seat and offer to itself. A DO sends per socket in order, so call `send(you)` before `broadcast(callers)`.

Recommendation (low): do not send `callers` to call connections that are not yet seated. It is not strictly needed: the client would go live early and its offers would still be relayed correctly once its `join` is processed. But it keeps a denied user from briefly seeing the list.

---

## 9. Mesh topology, WebRTC flow and permissions

### 9.1 Who offers to whom (high)
* **Newcomer → everyone already seated.** On its first `callers`, the newcomer offers to each seat ≠ its own that it has no peer for (`for(let e of r)e!==h.current&&!y.current.has(e)&&await C(e)`).
* **Existing members never offer to a newcomer.** They create the peer lazily when the offer arrives (`f(t)` = get-or-create, B@644634) and answer.
* **Screen share** in a call where a peer has no video sender: the sharer adds the track and sends a **new offer** to that peer (renegotiation). Otherwise it swaps the track in place (`await i.replaceTrack(t)` B@647519). Stopping a share swaps back to the camera or to nothing without renegotiating (`await e.replaceTrack(t||null)` B@646799).
* Camera flip also swaps tracks in place (no signalling).
* Each peer connection carries the local audio, plus video if the user started a video call. A video call falls back to audio-only if the camera fails (B@643312).

```mermaid
sequenceDiagram
  participant N as Newcomer (call hook)
  participant W as Worker
  participant R as CallRoom DO (room = area id)
  participant A as Seated member A
  participant L as Listeners (area pages)
  N->>W: POST …/actors/CallRoom/connection-token {room, connection_id}
  W-->>N: 200 {websocket_url, token}
  N->>R: WebSocket upgrade (…&token=…)
  N->>R: {"type":"join","area_id":room}
  N->>R: {"type":"state","muted":false,"video":true,"sharing":false}
  R-->>N: {"type":"you","seat":7}
  R-->>N: {"type":"callers","callers":[{seat:3,name:"A"},{seat:7,name:"N"}]}
  R-->>A: same callers
  R-->>L: same callers
  N->>R: {"type":"signal","to":3,"kind":"offer","data":{sdp,type}}
  R-->>A: {"type":"signal","from":7,"kind":"offer","data":…}
  A->>R: {"type":"signal","to":7,"kind":"answer","data":…}
  R-->>N: {"type":"signal","from":3,"kind":"answer","data":…}
  N->>R: signal kind "candidate" (to 3), repeated
  A->>R: signal kind "candidate" (to 7), repeated
  Note over N,A: Media flows directly N <-> A (STUN only)
```
(Seat numbers 3 and 7 are only an example.)

### 9.2 ICE servers (high)
```js
var vD={iceServers:[{urls:`stun:stun.l.google.com:19302`}]}      // B@641032
let A=(0,_.useCallback)(e=>{let t=new RTCPeerConnection(vD)       // B@642620
```
* STUN only. There is no TURN relay, and the server cannot supply ICE servers, because they are hard-coded.
* Members behind strict NATs or firewalls may fail to connect media even though the signalling works. Adding TURN needs a bundle patch (the project already has a patch mechanism, `scripts/patches.json`) plus a paid TURN service (Open question 7).

### 9.3 Permission checks the server must do

| Check | Where | Source of the rule | Confidence |
|---|---|---|---|
| Caller is signed in (authenticated user) | Mint (401) | Page is behind the sign-in guard; SDK identity model | high |
| Caller has a Member record (`Member.user_id = user.id`) | Mint → token verdict → `denied` on join | Names come from members; chat posts are by members | medium |
| ChatArea `room` exists | Mint (listener 403) / `denied` | UI text "Chat area not found." (B@649595) | medium |
| Not banned from the area | Mint (listener 403) / `denied` | Call panel hidden when `c.is_banned`; UI text "You are banned from this area." (B@653688) | high (UI gate) |
| Can read the area: rank at or above `rank_min`, **or** a stage pass (exactly one rank below, passes allowed), **and** for `visibility:"private"` areas the guest-list rule | Mint (listener 403) / `denied` | Call panel only under `c.can_read`. UI texts: "This area is reserved for … and above" (B@630985), "Private — guest list only" (B@636022), "A stage pass lets the rank just below this area step in for a fee." **Compute it with the same helper as `chatAction.get`; do not re-implement it** (see the chatAction spec) | high (that it is gated), medium (exact rules live in chatAction) |
| Stage-pass holders (read-only in chat): may they join calls? | Join | UI shows call buttons regardless of `can_post` ("You hold a stage pass for this area — reading only." B@625175) | Open question 1 |
| `join.area_id` equals the room | Join | Room = area id | low |
| Sender seated, `to` is a real seat, `from` set by server | Signal | Prevents spoofing and eavesdropping on signalling | high (security) |
| Access lost during a call (banned, removed from guest list, area made private, rank change) → remove | Pushed by `chatAction` `ban` / `unwhitelist` / `customize` to the DO via stub RPC, e.g. `recheck({userId?})`. The DO sends `denied` with a reason, releases the seat and broadcasts. | Not visible in the bundle | low (Open question 4) |

Owners and moderators get no call-moderation controls (no kick, no mute-others) anywhere in the UI (high). So the DO needs no moderator commands.

---

## 10. Denials, failures and what the UI shows

### 10.1 Server-sent `denied` reasons (our wording, the original texts are not in the bundle)

The UI shows `reason` verbatim, in red under the Voice/Video buttons, after tearing the call down. An empty or missing reason shows **"This call is not open to you."** (high, B@644208).

| Case | Proposed `reason` | Wording basis |
|---|---|---|
| Token has no member (signed-in user never enrolled) | "Only registered members can join calls." | ours (low) |
| Chat area no longer exists | "Chat area not found." | UI's own text, B@649595 (medium) |
| Banned from the area | "You are banned from this area." | UI's own text, B@653688 (medium) |
| Rank below the area's rank, no stage pass | "This area is reserved for {Rank title} and above." (title from the rank table, e.g. "Chartered Member") | UI's own text pattern, B@630985 (medium) |
| Private area, not on the guest list | "This area is private — guest list only." | adapted from "Private — guest list only" (low) |
| `area_id` mismatch, or any other refusal | *(empty, so the UI shows "This call is not open to you.")* | UI default (high) |
| Stage-pass holder, only if the owner says calls are not included | "A stage pass lets you read this area, not join its calls." | ours (low), Open question 1 |
| Room full, only if the owner sets a limit | "This call is full." | ours (low), Open question 2 |
| Removed during a call (ban etc.) | Same text as the matching row above | ours (low), Open question 4 |
| Reconnected socket that cannot be restored (§11) | "Your connection dropped. Start the call again." | ours (low) |

### 10.2 Failures the client produces itself (no server involvement)

| Text shown | When | Evidence |
|---|---|---|
| "This browser cannot open a call. Open the app in Safari or Chrome." | No `getUserMedia` | B@643072 |
| "Your browser is blocking the microphone. Tap the lock icon in the address bar, allow the microphone, then start the call again." | `NotAllowedError` / `SecurityError` | B@641205 |
| "No microphone was found on this device." | `NotFoundError` / `OverconstrainedError` | B@641205+ |
| "Another app is using your microphone. Close it and try again." | `NotReadableError` | B@641205+ |
| "A call could not start on this device." | Other media errors without a message | B@641205+ |
| "This device has no other camera to switch to." | Flip camera fails | B@646297 |
| "The browser blocked the screen share. Allow screen sharing and try again." | `getDisplayMedia` refused | B@647231 |
| **"The call room is not answering yet. Try again in a few seconds."** | No `you` received ~16 s after start: timer every 4 s, joins re-sent at 4, 8 and 12 s, gives up at the 4th tick | B@645517 |

The microphone is requested **before** any connection, so a refused microphone never reaches the server (high, B@642976–643450).

---

## 11. Disconnects, reconnects and timeouts

**The client never re-joins by itself after a reconnect.** The join-retry timer stops for good once `you` arrives, and there is no "socket reopened" hook in the app. So after a network blip the browser is back on a new socket with the same connection id. It still believes it is live and still holds its WebRTC peers (high, B@645456, SDK `modules/actors.js:107-126`). Everything below exists to cope with that.

| Situation | What the server sees | Required / recommended server action | Confidence |
|---|---|---|---|
| Leave button / back | `leave`, then close 1000 | Release now; broadcast | high |
| SPA navigation away, denial, 16 s timeout | Close 1000 without `leave` | Release now; broadcast | high (the cleanup closes without `leave`) |
| Tab closed / reload | Close 1001 | Release now; broadcast | medium |
| Network loss, phone sleep, heartbeat reconnect | Abnormal close (1006) or silence | **Hold** the seat: keep it in `callers`, queue signals addressed to it, start a grace timer | low (design) |
| Same connection id + same user reconnects while held, and does **not** send `join` | New socket, no `join` | **Restore**: attach the seat to the new socket, flush queued signals, send `you` (same seat) and `callers` to it. No broadcast needed. | low (design) |
| Same connection id reconnects while held, and **sends `join`** (a fresh page, e.g. reload after a crash) | New socket, `join` first | Release the old seat (broadcast), then seat it fresh with a **new** number | low (design) |
| Grace expires | — | Release; broadcast | low |
| Participant socket opens, never joins, has no held seat (zombie after a release) | No `join` | Send `denied` "Your connection dropped. Start the call again." so the user sees what happened and can rejoin | low |
| Half-open socket (browser vanished) | Pings stop arriving | Periodic sweep while seats exist: with auto-response, read `getWebSocketAutoResponseTimestamp(ws)`; if stale, treat as an abnormal close | low |
| New socket with a `_pk` that is still live in the room | Upgrade | 409; a non-live one with the same user is superseded (4408), and that close is not a leave | high (Base44 rule) |

To tell "a fresh page sends `join`" apart from "a reconnect sends nothing": a fresh page's `join` is the very first frame it sends after open (it was queued before open, B@645338). So the DO can wait a short moment after a held-seat reconnect before restoring (§13).

**Why holding matters.** When a seat disappears from `callers`, every other browser closes its peer for that seat (`r.includes(e)||_(e)`). Existing members never re-offer. So a released-then-restored seat would have no media with anyone (high, derived).

**Minimum viable alternative** (if holding is deferred):
* Release on every close.
* Answer a participant socket that never sends `join` with the "Your connection dropped…" denial.
* Calls then survive no network blip, but the user is told and can rejoin.

---

## 12. Limits

| Limit | Value | Source |
|---|---|---|
| Participants per call | **Not set in the bundle.** The layout shows 1 remote full-screen, more in a 2-column grid (B@627567). Mesh cost grows with every participant: each browser uploads its stream to every other. | Open question 2 |
| Calls per area | One (room = area) | high |
| Join answer deadline | `you` must arrive within ~16 s | high (B@645456–645687) |
| Heartbeat | Pong within 3 s of each 1 s ping | high (B@408807) |
| Connect timeout per attempt | 4 s (client) | high (B@402263) |
| Message size | No client-side limit. Offers with video are typically a few kilobytes. Candidates are small. | engineering cap, §13 |
| Fees | None shown for calls. "Once your rank or a stage pass opens it, reading and writing cost nothing." The fee table `gE={start:20,join:1,stageView:3e4,…}` (B@570217) has a `join` entry that **no screen uses**. | Open question 3 |

---

## 13. Durable Object implementation notes (engineering, not owner questions)

* **Binding:** `CALL_ROOM` (already planned in `wrangler.jsonc`); `idFromName(areaId)`.
* **Hibernation:**
  * Accept with `ctx.acceptWebSocket(ws, [kind, connId])`.
  * Call `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"__ping"}','{"type":"__pong"}'))` in the constructor. These are the exact strings the SDK sends and expects (SHIM:840-852).
  * Keep per-socket facts in `serializeAttachment` (kind, connId, userId, memberId, name, seat, state, access verdict, deniedAt), so they survive eviction. Keep the seat counter and held seats in `ctx.storage`.
* **Timers:** use one DO alarm, multiplexed, for grace expiry, restore delay and the stale sweep. Pending `setTimeout`s keep the DO awake.
* **Parameters** (pick values within these constraints; none of them is an app rule):

| Parameter | Constraint from the sources |
|---|---|
| Token TTL | Re-minted on every attempt. Base44 uses ≤ 300 s with ±30 s skew (CLI `actor-compat.ts:100-101`) |
| Hold grace | ≥ worst-case client redial: backoff up to 10 s + 4 s connect timeout + mint time (B@402263) |
| Restore delay | Long enough for the first queued frame (`join`) to arrive after open (about one round trip) |
| Stale sweep threshold | The SDK pings every 1 s. Base44 treats > 3 s of silence as "not live" (SHIM:685, `LIVE_MS = 3e3`) |
| Inbound frame cap | Comfortably above a video SDP. Drop larger frames. |
| Queued signals per held seat | Small cap; drop on release |

* **Mid-call revocation:** expose an internal DO method, for example `recheck(userId?)` or `eject(userId, reason)`. Call it from `chatAction` after `ban`, `unwhitelist`, `customize` (visibility) and `setStagePass`. It re-evaluates access for seated sockets and sends `denied` to those who lost it (Open question 4).
* **No entity writes.** The DO only needs read access: the mint precomputes access. If the DO re-checks access itself, it can read D1 directly.
* **What happens today in the scaffold (`src/index.ts`):**
  * `/api/apps/:appId/actors/*` answers **503**. That is a fallback status, so the SDK switches to `/parties/CallRoom/<room>`, which answers **404**. partysocket then retries forever (up to every 10 s per open area page, for listeners too).
  * Pressing Voice call shows "The call room is not answering yet. Try again in a few seconds." after ~16 s.
  * Until Phase 7, answering the mint with **403** would stop the listener retries at once. Participants would still see the same 16 s message.

---

## 14. Could not determine

* The original CallRoom server code. None of the sources contain it, so the exact denial texts, the extra `callers` fields, and the timing (snapshot to un-joined call connections or not) are unknown.
* Whether the original server checked rank, guest list, ban and stage pass at all, or relied on the UI hiding the buttons. We require the checks regardless.
* Whether the original held seats across reconnects, limited participants, or ejected members banned mid-call.
* Whether the unused `join: 1` fee entry was meant for calls.
* The exact ChatArea access rules. They belong to `chatAction.get` and its spec; this spec only requires reusing them.

---

## 15. Server-side state machine

### 15.1 Per connection
```
                         upgrade OK (valid token)
                                   │
              ┌────────────────────┴─────────────────────┐
     id starts "listen-"                          participant id
              │                                          │
              ▼                                          ▼
        ┌──────────┐                             ┌──────────────┐
        │ LISTENER │──close──▶ (gone)            │   PENDING    │◀───────────────┐
        └──────────┘                             └──────────────┘                │
     on enter: send callers snapshot      join & verdict ok │   │ join & verdict not ok    │
     on every change: send callers        (+room not full)  │   └──────────▶ DENIED ──client closes──▶ (gone)
                                                            ▼                   ▲
                                                     ┌──────────────┐           │ access lost (recheck)
       state → store (+ broadcast callers)  ┌───────▶│    SEATED    │───────────┘
       signal → relay to seat `to`          │        └──────────────┘
       join → resend you (+callers to self) │          │        │
                                            │  leave / close 1000|1001      abnormal close / stale sweep
                                            │          │        │
                                            │          ▼        ▼
                                            │      RELEASED   ┌──────────┐ grace expired ──▶ RELEASED
                                            │      (broadcast)│   HELD   │ (signals to it are queued)
                                            │                 └──────────┘
                                            │   same connId+user reconnects, no join within restore delay
                                            └───────────────── (restore: attach seat, flush queue, send you + callers)
       same connId reconnects and sends join while HELD → release old seat (broadcast) → PENDING → new seat
       PENDING with no join after restore delay and no held seat → DENIED ("Your connection dropped…")
```

### 15.2 Per room

| Room state | Meaning | Becomes |
|---|---|---|
| **EMPTY** | No sockets, no held seats | **WATCHED** on any connect. While EMPTY the DO may hibernate or be evicted. The seat counter persists in storage. |
| **WATCHED** | Listeners and/or pending sockets only, zero seats | **IN_CALL** on the first accepted join; **EMPTY** when the last socket closes |
| **IN_CALL** | ≥ 1 seated or held seat. The stale sweep alarm runs. | **WATCHED** when the last seat is released (broadcast an empty `callers: []`, so pop-ups disappear); **EMPTY** if no sockets remain either |

### 15.3 Event → action table

| Event | Guard | Actions |
|---|---|---|
| Upgrade | Token invalid | 401 (no upgrade) |
| Upgrade | `_pk` live in room | 409 |
| Upgrade | `_pk` stale in room, same user | Supersede old socket (4408, not a leave), continue |
| Connect | Listener | Send `callers` snapshot |
| Connect | Participant with held seat | Arm restore delay |
| Connect | Participant, no held seat | Arm "no join" check (zombie detection) |
| `__ping` | any | Auto-reply `__pong` (does not wake the DO) |
| `join` | Listener | Ignore |
| `join` | Seated on this socket | Send `you` (same seat) + `callers` to self |
| `join` | Verdict not ok / area mismatch / room full | Send `denied{reason}`, mark DENIED |
| `join` | Held seat for this connId | Release old seat + broadcast, then as below |
| `join` | Otherwise | `seat=++counter`, store, send `you`, broadcast `callers` |
| `state` | Seated | Store booleans (optional broadcast) |
| `signal` | Seated, valid `to` | Relay `{type:"signal", from:seat, kind, data}` to `to`'s socket, or queue if `to` is held |
| `signal` | Otherwise | Drop |
| `leave` | Seated | Release + broadcast |
| Close 1000/1001 | Seated | Release + broadcast |
| Close other / stale | Seated | HELD, arm grace |
| Close | Superseded (4408) | Nothing |
| Alarm: restore delay over | Held seat, no `join` yet | Restore |
| Alarm: grace over | Still held | Release + broadcast |
| Alarm: no-join check | Participant still PENDING, no held seat | `denied` "Your connection dropped. Start the call again." |
| Internal `recheck` / `eject` | Access lost | `denied{reason}`, release + broadcast; listener of that user gets `callers: []` |

---

## 16. Open questions for the owner

1. **Can people with a stage pass join calls?** A stage pass lets someone one rank below read an area but not write in it. The app still shows them the call buttons. Should they be able to talk on the area's calls? *If you don't answer, we will assume yes: anyone who can open the area can join its calls.*
2. **Is there a maximum number of people on one call?** The app sets none. Each person's phone or computer sends its sound and video to every other person directly, so calls get choppy as more people join. *If you don't answer, we will assume no limit.*
3. **Should joining a call cost CAP?** The app's price list has an unused "join" price of 1 CAP. No screen mentions a call fee, and the app says reading and writing in an area cost nothing. *If you don't answer, we will assume calls are free.*
4. **If someone loses access while on a call, should they be dropped at once?** For example: they are banned from the area, taken off a private area's guest list, or the area is made private. *If you don't answer, we will assume yes: they are removed immediately and see a short message saying why.*
5. **Can one member be on the same call twice?** For example from a phone and a laptop, or two browser tabs. *If you don't answer, we will assume yes: both stay on, and they appear twice with the same name.*
6. **Should people who cannot open an area still see its "… is calling" pop-up?** For example someone banned, someone whose rank is too low, or someone not on the guest list. On Base44 the pop-up could appear for them even though they could not join. *If you don't answer, we will assume no: only people who can join see the pop-up.*
7. **Do you want a relay server so calls work on strict networks?** The app only uses Google's free connection helper. Some members on office, school or mobile networks may hear and see nothing, even though the call says it is connected. A relay server fixes this, but it costs money for each minute it is used and needs a small change to the app's page code. *If you don't answer, we will assume no relay server: calls work exactly as they did on Base44.*
8. **Should the app keep any record of calls?** For example who joined, when and for how long, or a line in the chat such as "Anna started a call". The Base44 version showed nothing like this. *If you don't answer, we will assume no records and no chat lines.*
9. **Are the refusal messages in section 10.1 worded the way you want?** Example: "You are banned from this area." *If you don't answer, we will use them as written.*
10. **Which name should others see on a call?** For example the member's full name as written in the registry, or something shorter. *If you don't answer, we will use the registry's full name, the same name shown on their chat messages.*
