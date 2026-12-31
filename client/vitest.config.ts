import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
            "@harness": fileURLToPath(new URL("../services/harness", import.meta.url)),
        },
    },
    test: {
        environment: "jsdom",
        setupFiles: ["./src/test/setup.ts"],
        // Serialize test runs machine-wide — covers raw `npx vitest` that
        // bypasses the npm script wrapper (scripts/heavy.mjs).
        globalSetup: ["../scripts/vitest-heavy-setup.mjs"],
        globals: true,
        // Cap worker count: vitest defaults to ~1 worker per core, and each
        // jsdom worker holds several hundred MB. With the dev server and a
        // browser already resident, 7 workers exhausts a 15 GB box and the
        // machine thrashes in swap (scripts/heavy.mjs serializes runs across
        // the repo; this bounds a single run's peak).
        maxWorkers: 4,
        // jsdom interaction tests are slow under a loaded runner — the 5s
        // default flaked whole passes on a busy dev box. 15s keeps the
        // suite honest about failures, not about machine speed.
        testTimeout: 15_000,
    },
});