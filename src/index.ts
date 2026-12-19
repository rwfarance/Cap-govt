import { Hono } from "hono";
import type { AppEnv } from "./env";
import { appRoutes } from "./compat/app";
import { entityRoutes } from "./compat/entities";
import { apiError, notMigrated } from "./compat/errors";
import { declineRealtime } from "./compat/realtime";

const app = new Hono<AppEnv>();

// The bundle only ever talks to its own app id; refuse anything else.
app.use("/api/apps/:appId/*", async (c, next) => {
  const appId = c.req.param("appId");
  if (appId !== "public" && appId !== "auth" && appId !== c.env.APP_ID) return apiError(c, 404, "App not found");
  await next();
});

app.route("/api", appRoutes);
app.route("/api/apps/:appId/entities", entityRoutes);

// Not migrated yet: answered explicitly so the UI shows its own error text.
app.all("/api/apps/:appId/auth/*", (c) => notMigrated(c, "Signing in"));
app.all("/api/apps/auth/*", (c) => notMigrated(c, "Signing in"));
app.all("/api/apps/:appId/functions/:name", (c) => notMigrated(c, c.req.param("name")));
app.all("/api/apps/:appId/integration-endpoints/*", (c) => notMigrated(c, "File upload"));
app.all("/api/apps/:appId/actors/*", (c) => apiError(c, 503, "The call room is not available yet."));
app.all("/functions/siteBalanceApi", (c) => notMigrated(c, "The balance API"));

// Base44's realtime socket: declined politely (the chat already polls every 2 s).
app.get("/ws-user-apps/socket.io/", declineRealtime);
app.all("/ws-user-apps/*", (c) => c.body(null, 404));
app.all("/parties/*", (c) => c.body(null, 404));
app.all("/media/*", (c) => apiError(c, 404, "File not found"));
app.all("/api/*", (c) => apiError(c, 404, "Not found"));

// Everything else is the static frontend (SPA fallback handled by the assets config).
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
