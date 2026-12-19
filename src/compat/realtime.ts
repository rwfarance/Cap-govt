import type { Context } from "hono";
import type { AppEnv } from "../env";

// Base44's realtime channel is socket.io over a WebSocket at /ws-user-apps/socket.io/.
// This is the decided launch behaviour, contract.md 4.3 (a): open the Engine.IO
// session, then answer the namespace CONNECT ("40") with CONNECT_ERROR ("44").
// The client then destroys the socket and never retries; the chat keeps working
// through its 2-second poll. A 404 instead would make it reconnect forever.
// Live delivery (contract.md 4.3 b, a Durable Object hub) can replace this later.
const DECLINE = JSON.stringify({ message: "Live updates are off; messages refresh every few seconds." });

export function declineRealtime(c: Context<AppEnv>) {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    return c.json({ code: 3, message: "Bad request" }, 400);
  }
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  const sid = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  server.send(`0${JSON.stringify({ sid, upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1000000 })}`);
  server.addEventListener("message", (event) => {
    const data = typeof event.data === "string" ? event.data : "";
    if (data.startsWith("40")) {
      server.send(`44${DECLINE}`);
      server.close(1000, "realtime disabled");
    }
  });
  return new Response(null, { status: 101, webSocket: client });
}
