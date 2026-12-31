// Exclusive per-repo lock for heavy build/test runs. Shared by
// scripts/heavy.mjs (which wraps npm scripts) and the vitest globalSetup
// (which covers direct `npx vitest` invocations that bypass npm scripts).
//
// Recovery is pid-based: a lock whose holder process is dead (crash, kill,
// OOM) is stolen on the next attempt, so a wedged run can't block the repo
// forever. Age is a second backstop (60 min).
import { openSync, writeSync, closeSync, unlinkSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const key = createHash("sha1").update(repoRoot).digest("hex").slice(0, 12);
export const lockPath = join(tmpdir(), `relativity-heavy-${key}.lock`);

const WAIT_MS = 60 * 60 * 1000; // queue up to 60 min, then run anyway
const STALE_MS = 60 * 60 * 1000; // steal locks older than 60 min

const pidAlive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

const tryAcquire = (label) => {
    try {
        const fd = openSync(lockPath, "wx");
        writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), cmd: label }));
        closeSync(fd);
        return true;
    } catch (e) {
        if (e.code !== "EEXIST") throw e;
        try {
            const raw = JSON.parse(readFileSync(lockPath, "utf8"));
            const age = Date.now() - (raw.at || statSync(lockPath).mtimeMs);
            if (pidAlive(raw.pid) && age <= STALE_MS) return false;
        } catch {
            // Unreadable or vanished — treat as free; fall through to steal.
        }
        try {
            unlinkSync(lockPath);
        } catch {
            // another waiter stole it first — next round decides.
        }
        return false;
    }
};

/** Acquire the lock, waiting up to waitMs. Resolves to a release() fn, or
 *  null if the wait expired (caller proceeds unlocked). */
export async function acquire({ label = "heavy", waitMs = WAIT_MS } = {}) {
    const deadline = Date.now() + waitMs;
    for (;;) {
        if (tryAcquire(label)) {
            let held = true;
            return () => {
                if (held) {
                    held = false;
                    try {
                        unlinkSync(lockPath);
                    } catch {
                        /* already gone */
                    }
                }
            };
        }
        if (Date.now() > deadline) {
            console.error(`[heavy] waited ${Math.round(waitMs / 60000)} min for lock (${label}) — proceeding without it`);
            return null;
        }
        await new Promise((r) => setTimeout(r, 1000));
    }
}
