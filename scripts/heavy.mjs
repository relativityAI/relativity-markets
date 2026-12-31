#!/usr/bin/env node
// Run a heavy command (build / typecheck / test / lint / knip) under an
// exclusive machine-wide lock, at lower CPU priority, with a heap ceiling.
//
// Why this exists: every one of those commands is a memory/CPU snowball —
// vitest alone spawns ~4-7 workers (each loading langgraph or jsdom), tsc
// and vite build each want 2-4 GB — and agents (or an agent + the
// developer) run them concurrently. On a 15 GB box that exhausts RAM in
// seconds, spills into swap, and the whole desktop freezes.
//
// With this wrapper, concurrent heavy runs QUEUE (one at a time, up to a
// 60-min safety valve) instead of piling up, and they run at nice 10 so
// the desktop keeps the CPU when they do run. The lock itself lives in
// scripts/lock.mjs; the vitest globalSetup (scripts/vitest-heavy-setup.mjs)
// shares it so raw `npx vitest` runs are covered too.
//
// Usage: node ../scripts/heavy.mjs <command> [args...]
import { spawn } from "node:child_process";
import { acquire } from "./lock.mjs";

const args = process.argv.slice(2);
if (args.length === 0) {
    console.error("usage: heavy.mjs <command> [args...]");
    process.exit(2);
}

const release = await acquire({ label: args.join(" ") });
const held = release !== null;
process.on("exit", () => {
    if (held && release) release();
});

// Heap ceiling if the caller didn't set one — bounds pathological runs even
// when someone invokes this script directly instead of via npm.
const env = { ...process.env };
if (!String(env.NODE_OPTIONS || "").includes("max-old-space-size")) {
    env.NODE_OPTIONS = `${env.NODE_OPTIONS || ""} --max-old-space-size=3072`.trim();
}
// Tells the vitest globalSetup that the lock is already ours (no self-deadlock).
env.RELATIVITY_HEAVY_HELD = "1";

// nice on POSIX: a build must never freeze the desktop. Windows has no nice.
const cmd = process.platform === "win32" ? args[0] : "nice";
const cmdArgs = process.platform === "win32" ? args.slice(1) : ["-n", "10", ...args];

const child = spawn(cmd, cmdArgs, { stdio: "inherit", env });
const forward = (sig) => {
    try {
        child.kill(sig);
    } catch {
        /* already gone */
    }
};
process.on("SIGINT", () => forward("SIGINT"));
process.on("SIGTERM", () => forward("SIGTERM"));

child.on("error", (err) => {
    console.error(`[heavy] failed to start ${args[0]}: ${err.message}`);
    process.exit(127);
});
child.on("exit", (code, signal) => {
    process.exit(signal ? 1 : (code ?? 1));
});
