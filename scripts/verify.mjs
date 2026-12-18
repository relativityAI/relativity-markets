#!/usr/bin/env node
/**
 * Verification gate — Phase 0 of docs/2026-12-18-interface-review-and-improvement-plan.md.
 *
 *   typecheck  must pass outright (root: services + client) — green since 2026-12-18
 *   test       must pass outright (root: services + client) — green since 2026-12-18
 *   lint       client carries LEGACY errors (see .github/workflows/ci.yml:
 *              "gate once those counts hit zero"). This gate blocks NEW errors:
 *              the count may fall, never rise. Drive it to zero, then set
 *              STRICT_LINT = true to make lint hard-fail like the others.
 *
 * Exit code 0 = all gates passed. Anything else = fail; the first failing
 * gate's output tail is printed above the summary.
 */
import { spawnSync } from "node:child_process";

const LINT_ERROR_BASELINE = 281; // legacy debt as of 2026-12-18 — only ever goes down
const STRICT_LINT = false;

const results = [];

function run(name, cmd, args) {
    const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    if (r.error) {
        results.push({ name, ok: false, detail: String(r.error) });
        return { out, ok: false };
    }
    return { out, ok: r.status === 0, status: r.status };
}

function tail(out, lines = 25) {
    return out.split("\n").filter(Boolean).slice(-lines).join("\n");
}

// 1. typecheck (root script covers services + client)
console.log("→ typecheck (services + client) …");
const tc = run("typecheck", "npm", ["run", "typecheck"]);
results.push({ name: "typecheck", ok: tc.ok, out: tc.out, hard: true });

// 2. tests (root script covers services + client)
console.log("→ test (services + client) …");
const tst = run("test", "npm", ["test"]);
results.push({ name: "test", ok: tst.ok, out: tst.out, hard: true });

// 3. lint — parse the problem count, compare against the legacy baseline
console.log("→ lint (client, baseline gate) …");
const lint = run("lint", "npm", ["run", "lint"]);
const m = lint.out.match(/✖\s+(\d+)\s+problems\s+\((\d+)\s+errors?,\s+(\d+)\s+warnings?\)/);
let lintOk;
let lintDetail;
if (!m) {
    // eslint crashed instead of reporting problems — always a failure
    lintOk = false;
    lintDetail = "lint produced no problem count (crash?)";
} else {
    const errors = Number(m[2]);
    lintOk = STRICT_LINT ? lint.ok : errors <= LINT_ERROR_BASELINE;
    lintDetail = `${errors} errors / ${m[3]} warnings (baseline ${LINT_ERROR_BASELINE}${STRICT_LINT ? ", strict" : ""})`;
}
results.push({ name: "lint", ok: lintOk, out: lint.out, detail: lintDetail, hard: STRICT_LINT });

// summary
console.log("\n══ verify ══");
let failed = false;
for (const r of results) {
    const mark = r.ok ? "PASS" : "FAIL";
    if (!r.ok) failed = true;
    console.log(`  ${mark}  ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
    if (!r.ok) {
        console.log("        ── output tail ──");
        console.log(tail(r.out).replace(/^/gm, "        "));
    }
}
console.log(failed ? "\nverify: FAIL" : "\nverify: PASS");
process.exit(failed ? 1 : 0);
