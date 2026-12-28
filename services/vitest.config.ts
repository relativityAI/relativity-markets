import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests must never open the developer's live SQLite file — one suite
    // imports the API (top-level initPlugins) and would migrate/backfill it.
    env: { SQLITE_PATH: "data/test.db" },
    // default excludes (node_modules) + built output — stale compiled test
    // copies in dist/ otherwise get picked up and double-count.
    // Vendored plugin packs under harness/plugins/ carry their OWN upstream
    // test suites (node:test, their own deps); they aren't ours to run and
    // would make this suite depend on third-party repo health.
    exclude: ["**/node_modules/**", "dist/**", "**/harness/plugins/**", "data/**"],
  },
});
