/** agent node — runs a harness agent, plain and simple. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { NodeType, NodeCtx } from "./types.js";
import { RefSchema } from "../dsl.js";
import { ArtifactSchema } from "../state.js";

const AgentConfig = z.object({
  agentTypes: z.array(z.string()).default([]),
  defaultAgent: z.string().optional(),
  /** Refs to upstream reports riding as extraContext. */
  context: z.array(RefSchema).default([]),
  /** Cap on the upstream context's total size, in chars. Defaults to 16k;
   *  a node that ingests several full reports (a team lead) raises it. */
  contextChars: z.number().int().min(1_000).max(400_000).optional(),
  bounds: z
    .object({
      maxSteps: z.number().int().min(1).max(5000).optional(),
      maxMs: z.number().int().min(30_000).optional(),
      maxTokens: z.number().int().min(1000).optional(),
    })
    .default({}),
});
type AgentConfigType = z.infer<typeof AgentConfig>;

export const agentNode: NodeType<AgentConfigType> = {
  configSchema: AgentConfig,
  outputs: { report: ArtifactSchema },
  run: async (ctx: NodeCtx & { config: AgentConfigType }) => {
    const { userId, config, state, resolveString, model, signal, trace, put } = ctx;

    // ── 1. Resolve the agent card ──────────────────────────────────────
    const { resolveAgentCardForRun, cardToRunInputs } = await import("../../harness/agents/store.js");
    const { harnessStore } = await import("../../db/harness-store.js");
    const card = await resolveAgentCardForRun(userId, config.defaultAgent, harnessStore);
    const cardInputs = cardToRunInputs(card);

    // ── 2. Compile: skills, tool allowlist, system prompt ─────────────
    const { compileAgent } = await import("../../harness/compile.js");
    const { getSystemPrompt } = await import("../../harness/prompts.js");
    const { pluginsForSkills } = await import("../../harness/plugins.js");
    const compiled = compileAgent(userId, {
      name: card.name,
      skillIds: cardInputs.skillIds,
      allowedTools: cardInputs.tools,
      budget: { maxSteps: config.bounds.maxSteps ?? 500, maxMs: config.bounds.maxMs, maxTokens: config.bounds.maxTokens, cbSessions: 3, cbSessionSteps: 8 },
    }, { template: getSystemPrompt("") });

    // ── 3. Build tools ─────────────────────────────────────────────────
    const { buildRunTools } = await import("../../harness/tools/sources.js");
    const { loadRunFileConfig, resolveRunConfig } = await import("../../harness/run-config.js");
    const { config: fileCfg } = loadRunFileConfig();
    const resolved = resolveRunConfig(process.env, fileCfg);
    // One Settings read for everything it owns: the stored keys, the MCP
    // servers (merged with the config exactly as api/runs does) and the
    // web-search pin. No key = search falls back to env inside credentialFor.
    let webKeys: Record<string, string> = ctx.llmKeys ?? {};
    let prefs: Record<string, string> = {};
    try {
      const { fetchUserKeys } = await import("../../api/provision.js");
      const stored = await fetchUserKeys(userId);
      if (!Object.keys(webKeys).length) webKeys = stored.llmKeys;
      prefs = stored.prefs ?? {};
    } catch { /* no keys — search falls back to env vars inside credentialFor */ }
    // Run-level toggles from the form/CLI (input.config): yahoo on/off, a
    // pinned search provider, an MCP allowlist. Absent = the defaults below.
    const runCfg = (state.input.config ?? {}) as Record<string, unknown>;
    // Search pin: a PRESENT webProvider in run config is an explicit choice
    // ("auto" included) and beats the stored Settings pin; only an absent key
    // falls back to prefs — same precedence api/runs uses.
    const { resolvePin } = await import("../../harness/tools/web/runtime.js");
    const webPin =
      typeof runCfg.webProvider === "string"
        ? resolvePin(runCfg.webProvider) || undefined // "auto" → undefined → key auto-detect
        : resolvePin(prefs.web_search_provider ?? "") || undefined;
    // The user's own MCP servers join the toolbox, the ones they switched off
    // drop out — the same merge + default allowlist api/runs applies.
    const { runMcpEntries, defaultMcpEnabled } = await import("../../api/mcp.js");
    const mcpEntries = runMcpEntries(resolved.tools?.mcp ?? [], prefs);
    const mcpEnabled = Array.isArray(runCfg.mcp) && runCfg.mcp.length ? (runCfg.mcp as string[]) : defaultMcpEnabled(mcpEntries, prefs);
    const { tools, close, skipped } = await buildRunTools({ ...(resolved.tools ?? {}), mcp: mcpEntries }, process.env, {
      symbol: state.input.symbol,
      source: state.input.source,
      userId,
      store: harnessStore,
      webKeys,
      ...(webPin ? { webProvider: webPin } : {}),
      ...(runCfg.yahoo === false ? { yahooEnabled: false } : {}),
      ...(mcpEnabled ? { mcpEnabled } : {}),
    });
    if (skipped.length) trace({ type: "log", text: `mcp skipped: ${skipped.join(", ")}` });

    // ── 4. Build model — the card's pinned llm wins over the run default ─
    const m = await model(cardInputs.model);
    const modelId = cardInputs.model ?? resolved.model;

    // ── 5. Compose prompt: entity + upstream context ───────────────────
    const { renderWorkflowPrompt } = await import("../prompts.js");
    // resolveString, not resolve: a report ref resolves to an Artifact
    // OBJECT, and resolveString is what reads its content off disk — with
    // plain resolve the filter below silently dropped every upstream report.
    const upstream = config.context
      .map((ref) => resolveString(ref))
      .filter((v) => !!v.trim());
    let prompt = renderWorkflowPrompt("research-task", {
      name: state.input.name,
      symbol: state.input.symbol,
      market: state.input.entity === "market" ? "1" : "",
      group: state.input.entity === "group" ? "1" : "",
      portfolio: state.input.entity === "portfolio" ? "1" : "",
    });
    if (upstream.length) {
      const wrapper = renderWorkflowPrompt("prior-research", { once: "1", count: upstream.length });
      prompt = wrapper + "\n\n" + upstream.join("\n\n---\n\n").slice(0, config.contextChars ?? 16_000) + "\n\n" + prompt;
    }

    // ── 6. Run the agent ───────────────────────────────────────────────
    const nodeRunId = randomUUID();
    const { runWorkspaceDir } = await import("../../harness/engine.js");
    const workspace = runWorkspaceDir(nodeRunId);
    trace({ type: "log", text: `agent "${card.name}" starting` });
    const { runAgent } = await import("../../harness/engine.js");
    try {
      const result = await runAgent({
        runId: nodeRunId,
        userId,
        model: m,
        modelId,
        agent: { name: card.name },
        pluginIds: pluginsForSkills(compiled.skills.map((s) => s.id)),
        skills: compiled.skills,
        allowedTools: compiled.allowedTools,
        tools,
        template: compiled.template,
        instructions: cardInputs.instructions || undefined,
        symbol: state.input.symbol,
        source: state.input.source,
        prompt,
        budget: compiled.budget,
        abortSignal: signal,
        ...(cardInputs.permissions.length ? { permissions: cardInputs.permissions } : {}),
        ...(cardInputs.subagents.length ? { subagents: cardInputs.subagents } : {}),
        ...(cardInputs.maxRpm ? { maxRpm: cardInputs.maxRpm } : {}),
        allowCodeExecution: cardInputs.allowCodeExecution,
        todoList: cardInputs.todoList,
        onEvent: (e) => trace(e),
      });

      const report = result.report || "";
      if (!report.trim()) {
        throw new Error(`research produced no findings${result.errors.length ? `: ${result.errors[0]}` : " — the agent ended without an answer"}`);
      }
      const artifact = await put({
        kind: "report",
        title: `${state.input.name} — ${card.name}`,
        mimeType: "text/markdown",
        content: report,
      });
      return { report: artifact, workspace };
    } finally {
      await close();
    }
  },
};
