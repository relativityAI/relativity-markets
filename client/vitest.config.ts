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
        globals: true,
        // jsdom interaction tests are slow under a loaded runner — the 5s
        // default flaked whole passes on a busy dev box. 15s keeps the
        // suite honest about failures, not about machine speed.
        testTimeout: 15_000,
    },
});