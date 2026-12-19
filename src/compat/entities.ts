import { Hono } from "hono";
import type { AppEnv } from "../env";
import { apiError } from "./errors";

// Phase 2 stub: every entity reads as empty so the UI renders.
// Phase 3 replaces this with D1-backed queries and per-entity permissions.
export const entityRoutes = new Hono<AppEnv>();

// Signed-out until auth lands in Phase 4.
entityRoutes.get("/User/me", (c) => apiError(c, 401, "You must be logged in"));
entityRoutes.get("/:entity/v2/list", (c) => c.json({ items: [], next_cursor: null, has_more: false }));
entityRoutes.get("/:entity/count", (c) => c.json({ count: 0 }));
entityRoutes.post("/:entity/aggregate", (c) => c.json({ rows: [], truncated: false }));
entityRoutes.get("/:entity/:id", (c) => apiError(c, 404, "Record not found"));
entityRoutes.get("/:entity", (c) => c.json([]));
entityRoutes.on(["POST", "PUT", "PATCH", "DELETE"], "/*", (c) => apiError(c, 501, "Saving is not available yet on the new server."));
