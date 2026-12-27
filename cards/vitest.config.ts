import { readFileSync } from "node:fs";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the Workers runtime (workerd) with a local D1 database per test file.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        workers: [{ name: "home", modules: true, compatibilityDate: "2026-08-06", script: readFileSync(path.join(import.meta.dirname, "test/home-stub.js"), "utf8") }],
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
          ADMIN_CODE: "5550100200300", // a made-up test number, not the real master number
          SESSION_KEY: "test-session-key-not-secret",
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
