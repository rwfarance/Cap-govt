import { Hono } from "hono";
import type { AppEnv } from "../env";

// Platform endpoints the bundled SDK calls on boot or in the background.
export const appRoutes = new Hono<AppEnv>();

// Read by the app's AuthContext on boot. Live Base44 answers exactly this shape.
appRoutes.get("/apps/public/prod/public-settings/by-id/:appId", (c) =>
  c.json({ id: c.req.param("appId"), public_settings: "public_without_login" }),
);

// Base44 page-view logging and analytics batches: accepted and dropped.
appRoutes.post("/app-logs/:appId/log-user-in-app/:page", (c) => c.body(null, 204));
appRoutes.post("/apps/:appId/analytics/track/batch", (c) => c.body(null, 204));
