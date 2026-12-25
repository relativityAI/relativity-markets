// Post-build: copy runtime assets into dist/ (cross-platform — no `cp`).
// Run by `npm run build` in services/, after tsc.
import { cpSync, existsSync } from "node:fs";

// taxonomy/data: config.ts resolves it as <dist>/taxonomy/data — without it
// every group/sector/peers endpoint serves [] (load() marks itself done first).
for (const d of ["config", "assets", "workflows/definitions", "taxonomy/data"]) cpSync(d, `dist/${d}`, { recursive: true });
cpSync("harness/assets", "dist/harness/assets", { recursive: true });
// Agent cards: schema + defaults + the built-in default agent + AGENTS.md.
cpSync("harness/agents", "dist/harness/agents", { recursive: true });
if (existsSync("harness/agent-defaults"))
  cpSync("harness/agent-defaults", "dist/harness/agent-defaults", { recursive: true });
