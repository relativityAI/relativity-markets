/**
 * Trigger.dev project config — cloud compute for the Opportunities feed.
 * GitHub Actions only tests and deploys (its terms forbid using Actions as
 * part of a serverless product); the scheduled runs live here.
 *
 * Layout notes for this monorepo:
 *  - dirs: the tasks live in services/trigger/.
 *  - legacyDevProcessCwdBehaviour: false → cwd is the build dir, which
 *    mirrors the repo — services code resolves its plugins/data paths off cwd.
 *  - additionalFiles: the harness reads prompts, agent cards, skills,
 *    taxonomy and model config from disk at runtime; esbuild only bundles
 *    imports, so these static trees are copied into the build at their repo
 *    paths (the runner sets SERVICES_ROOT to match).
 *  - project ref comes from TRIGGER_PROJECT_REF (a GitHub Actions secret).
 */
import { defineConfig } from "@trigger.dev/sdk";
import { additionalFiles } from "@trigger.dev/build/extensions/core";

export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "",
  // Small 1x (0.5 vCPU / 0.5 GB) — the free-plan default; step 1's local
  // measurement decides whether the run fits (time AND memory).
  machine: "small-1x",
  // 60m hard cap — the runner self-terminates at 55m to reject cleanly.
  maxDuration: 3600,
  // The repo requires Node ≥ 22.13 (node:sqlite).
  runtime: "node-22",
  dirs: ["./services/trigger"],
  legacyDevProcessCwdBehaviour: false,
  retries: {
    enabledInDev: false,
    default: { maxAttempts: 2, minTimeoutInMs: 5000, maxTimeoutInMs: 60_000, factor: 2, randomize: true },
  },
  build: {
    extensions: [
      additionalFiles({
        files: [
          "services/harness/agents/prompts/**",
          "services/harness/agents/builtin/**",
          "services/harness/agents/*.json",
          "services/harness/config/**",
          "services/harness/plugins/**",
          "services/assets/**",
          "services/taxonomy/data/**",
          "services/config/models.yaml",
        ],
      }),
    ],
  },
});
