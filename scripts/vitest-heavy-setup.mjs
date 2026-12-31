// Vitest globalSetup — makes even a direct `npx vitest run` (agents don't
// always go through npm scripts) take the same machine-wide lock that
// scripts/heavy.mjs uses, so two test runs can never pile up workers on top
// of each other. When heavy.mjs already holds the lock it marks the env
// var RELATIVITY_HEAVY_HELD=1 and we skip — otherwise we'd deadlock waiting
// on ourselves.
import { acquire } from "./lock.mjs";

let release = null;

export async function setup() {
    if (process.env.RELATIVITY_HEAVY_HELD === "1") return;
    release = await acquire({ label: `vitest:${process.cwd()}` });
}

export async function teardown() {
    if (release) release();
}
