import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests must never open the developer's live SQLite file — suites hit
    // db/repo directly (and one imports the API's route table) and would
    // otherwise migrate/backfill the developer's real database.
    env: { SQLITE_PATH: "data/test.db" },
    // Serialize test runs machine-wide — covers raw `npx vitest` that
    // bypasses the npm script wrapper (scripts/heavy.mjs).
    globalSetup: ["../scripts/vitest-heavy-setup.mjs"],
    // Cap worker count: each fork loads langgraph/deepagents (hundreds of
    // MB), so vitest's default of ~1 worker per core can demand 3-4 GB on
    // its own. See scripts/heavy.mjs for the cross-run serialization.
    maxWorkers: 4,
    // Slow under a loaded runner — 15s keeps the suite honest about failures, not about machine speed (same as client/vitest.config.ts).
    testTimeout: 15_000,
    // default excludes (node_modules) + built output — stale compiled test
    // copies in dist/ otherwise get picked up and double-count.
    // Vendored plugin packs under harness/plugins/ carry their OWN upstream
    // test suites (node:test, their own deps); they aren't ours to run and
    // would make this suite depend on third-party repo health.
    exclude: ["**/node_modules/**", "dist/**", "**/harness/plugins/**", "data/**"],
  },
});
