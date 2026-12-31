/**
 * report node — the Writer Agent: compiles upstream research into the final
 * report. Runs the same harness as any agent (a real loop, tools, budget),
 * but with `workflows/prompts/report-writer.md` as its system prompt and
 * the definition JSON's `instruction` as its only extra direction: compile,
 * don't research. Evidence rides the prompt; no domain tools are needed —
 * the filesystem tools (write_file/read_file) come from the backend.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { NodeType, NodeCtx } from "./types.js";
import { RefSchema } from "../dsl.js";
import { ArtifactSchema } from "../state.js";

const ReportConfig = z.object({
  /** Refs to upstream outputs (the research agent's findings). */
  evidence: z.array(RefSchema).default([]),
  /** Optional ref to an agent node's workspace path — hydrated into the
   *  writer's own workspace so it can read the raw notes/data files. */
  workspace: RefSchema.optional(),
  /** Simple compile-only direction — lives in the definition JSON. */
  instruction: z.string().min(1),
  bounds: z
    .object({
      maxSteps: z.number().int().min(1).max(5000).optional(),
      maxMs: z.number().int().min(30_000).optional(),
      maxTokens: z.number().int().min(1000).optional(),
    })
    .default({}),
});
type ReportConfigType = z.infer<typeof ReportConfig>;

export const reportNode: NodeType<ReportConfigType> = {
  configSchema: ReportConfig,
  outputs: { report: ArtifactSchema },
  run: async (ctx: NodeCtx & { config: ReportConfigType }) => {
    const { userId, config, state, resolveString, model, signal, trace, put } = ctx;

    // ── 1. Evidence: the upstream findings, capped ──────────────────────
    const evidence = config.evidence
      .map((ref) => resolveString(ref))
      .filter((s) => s.trim())
      .join("\n\n---\n\n")
      // 120k, not 60k: a full 8-section final report (tables + 10-item
      // checklist + catalysts) routinely clears 60k, and a silent slice here
      // hands the writer a truncated document.
      .slice(0, 120_000);
    trace({ type: "log", text: `writer: ${config.evidence.length} evidence ref(s) · ${(evidence.length / 1000).toFixed(1)}k chars` });

    // ── 2. The writer agent: existing report prompt, simple instruction ─
    const m = await model();
    const { workflowPrompt, renderWorkflowPrompt } = await import("../prompts.js");
    const { runAgent } = await import("../../harness/engine.js");
    const template = {
      id: "report-writer",
      name: "Report writer",
      description: "",
      body: workflowPrompt("report-writer"),
    };
    const nodeRunId = randomUUID();
    // Hydrate the writer with the research workspace when a ref is given —
    // raw notes and data files ride along beside the findings text.
    let initialWorkspace: Record<string, string> | undefined;
    if (config.workspace) {
      const wsPath = resolveString(config.workspace);
      if (wsPath) {
        try {
          const { compactWorkspace } = await import("../../harness/engine.js");
          initialWorkspace = compactWorkspace(wsPath);
        } catch { /* no workspace — findings text alone */ }
      }
    }
    const result = await runAgent({
      runId: nodeRunId,
      userId,
      model: m,
      agent: { name: "Report Writer" },
      pluginIds: [],
      skills: [],
      allowedTools: [],
      tools: [],
      template,
      instructions: config.instruction,
      todoList: false,
      ...(initialWorkspace ? { initialWorkspace } : {}),
      symbol: state.input.symbol,
      source: state.input.source,
      prompt: renderWorkflowPrompt("report-writer-task", { evidence }),
      budget: {
        maxSteps: config.bounds.maxSteps ?? 100,
        maxMs: config.bounds.maxMs,
        maxTokens: config.bounds.maxTokens,
        cbSessions: 3,
        cbSessionSteps: 8,
      },
      abortSignal: signal,
      onEvent: (e) => trace(e),
    });

    if (!result.report.trim()) {
      throw new Error(`writer produced no report${result.errors.length ? `: ${result.errors[0]}` : ""}`);
    }
    const artifact = await put({
      kind: "report",
      title: `${state.input.name} — report`,
      mimeType: "text/markdown",
      content: result.report,
    });
    return { report: artifact };
  },
};
