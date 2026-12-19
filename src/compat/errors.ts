import type { Context } from "hono";

// Base44's API answers errors as JSON with `message` (and `detail`); the bundled
// UI reads `error.response.data.error` for function calls, so we send both keys.
export function apiError(c: Context, status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 501 | 503, message: string) {
  return c.json({ message, detail: message, error: message }, status);
}

export function notMigrated(c: Context, what: string) {
  return apiError(c, 501, `${what} is not available yet on the new server.`);
}
