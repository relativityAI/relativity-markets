/**
 * The engine — deepagents IS the harness.
 *
 * One `createDeepAgent` per run: the agent researches AND writes via its own
 * loop — domain tools, native filesystem (per-run dir on disk), skills by
 * progressive disclosure (mounted routes), planning via write_todos, and
 * human-in-the-loop interrupts. The harness keeps the agent ALIVE (context
 * hygiene, errors-as-results) and never PUSHES it: no write modes, no budget
 * nagging, no output gates.
 *
 * The report is a FILE: the agent writes `report.md` in its workspace with its
 * own file tools — advanced markdown with HTML and inline SVG. The engine
 * reads it at run end (and periodically mid-run for the live preview).
 */

import { join } from "node:path";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, statSync, existsSync } from "node:fs";
import { createDeepAgent, FilesystemBackend, CompositeBackend, LocalShellBackend } from "deepagents";
import { createMiddleware, todoListMiddleware, summarizationMiddleware } from "langchain";
import { Command } from "@langchain/langgraph";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { StructuredTool } from "@langchain/core/tools";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import { promptDoc, shouldSaveWorkspace } from "./config.js";
import { datedPrompt, type SystemPrompt } from "./prompts.js";
import { modelLimits } from "./model-limits.js";
import { pluginSkillsDir, stagePluginTools } from "./plugins.js";
import { wrapUntrusted } from "./tools/index.js";
import type { HarnessSkill } from "./skills.js";
import type { InterruptOn } from "./store.js";
import type { Budget, TraceEvent } from "./types.js";
import { friendlyError } from "./types.js";
import { TraceMapper, type RunStats } from "./trace.js";
import { langfuseCallbacks, bootTracing, getLangfuseHandlers } from "./tracing.js";
// The barrel keeps exporting bootTracing for runs.ts compat; engine itself
// only reads the handler list.
export { bootTracing } from "./tracing.js";
import { getCheckpointer } from "./checkpointer.js";

/** What a run needs to know about its profile: a display name and the
 *  optional human-in-the-loop gates. */
export interface RunProfile {
  name: string;
  interruptOn?: InterruptOn;
}

export interface RunOptions {
  runId: string;
  userId: string;
  model: BaseChatModel;
  /** Catalog id of the model ("opencode/deepseek-v4.1-flash") — looks up the
   *  model's real context/output limits. Falls back to the instance's
   *  provider-local name when absent. */
  modelId?: string;
  agent: RunProfile;
  /** Selected plugins — their skills dirs are the deepagents skill sources. */
  pluginIds: string[];
  /** Resolved skills — mounted on the filesystem; the agent discovers them
   *  (progressive disclosure), nothing is pinned into the prompt. */
  skills: HarnessSkill[];
  /** Tool allowlist (empty = all). */
  allowedTools: string[];
  /** Domain tools (LangChain StructuredTool[]), built by the composition root. */
  tools: StructuredTool[];
  template: SystemPrompt | null;
  /** Named system prompt (agent.yaml prompts.<name>); absent/unknown → default. */
  systemPromptName?: string;
  symbol: string;
  source: string;
  prompt: string;
  budget: Budget;
  /** Previous run's workspace snapshot — restored into the run dir first. */
  initialWorkspace?: Record<string, string>;
  saveWorkspace?: boolean;
  onEvent?: (event: TraceEvent) => void;
  /** Fires when the agent's report file changes (caller throttles). */
  onReport?: (markdown: string) => void;
  /** Live-preview poll interval in ms (tests shrink it). */
  reportEveryMs?: number;
  /** Fires once at run end with the compacted workspace snapshot. */
  onWorkspace?: (snapshot: Record<string, string>) => void;
  abortSignal?: AbortSignal;
}

export type RunStatus = "completed" | "partial" | "failed";

export interface RunResult {
  status: RunStatus;
  /** The agent's report — the raw markdown of workspace/report.md. */
  report: string;
  errors: string[];
  trace: TraceEvent[];
  budgetUsed: RunStats;
  workspace: Record<string, string>;
  workspaceFull?: Record<string, string>;
  /** Set when the run ended on a human-in-the-loop interrupt. */
  pendingInterrupt?: { tool: string; args: unknown }[];
}

// ── Run filesystem ──────────────────────────────────────────────────────────

/** The report is this file in the run workspace, written by the agent itself. */
export const REPORT_FILE = "report.md";

/** User-initiated continue: no forced mode, just "carry on, finish the report". */
const CONTINUE_NUDGE =
  "Continue your run. If research is still needed, do it — then write/finish the " +
  "report at report.md in your workspace with your file tools, following the report " +
  "format in your instructions.";

export function runWorkspaceDir(runId: string): string {
  return join(process.cwd(), "data", "runs", runId, "workspace");
}

/** The report markdown as it stands on disk; "" when absent/unreadable. */
export function readReport(workspaceDir: string): string {
  try {
    return readFileSync(join(workspaceDir, REPORT_FILE), "utf8");
  } catch {
    return "";
  }
}

const SPILL_THRESHOLD = 16_000;

/** Compact a workspace dir → {path: content}; large files keep their head. */
export function compactWorkspace(dir: string, full = false): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (base: string, rel: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(base);
    } catch {
      return;
    }
    for (const entry of entries) {
      const p = join(base, entry);
      const relPath = rel ? `${rel}/${entry}` : entry;
      try {
        if (statSync(p).isDirectory()) walk(p, relPath);
        else if (statSync(p).size <= SPILL_THRESHOLD || full) out[`/${relPath}`] = readFileSync(p, "utf8");
        else out[`/${relPath}`] = `${readFileSync(p, "utf8").slice(0, 2_000)}\n… [truncated — use read_file]`;
      } catch {
        // unreadable — skip
      }
    }
  };
  walk(dir, "");
  return out;
}

function hydrateWorkspace(dir: string, snapshot: Record<string, string>): void {
  for (const [path, content] of Object.entries(snapshot)) {
    const rel = path.replace(/^\/+/, "");
    if (!rel || rel.includes("..")) continue;
    const dest = join(dir, rel);
    try {
      mkdirSync(join(dest, ".."), { recursive: true });
      writeFileSync(dest, content);
    } catch {
      // skip unwritable entries — the run continues fresh
    }
  }
}

// ── deepagent assembly (shared by run + resume) ─────────────────────────────

/**
 * Summarization backstop — when the transcript grows past ~80% of the
 * SELECTED MODEL's real context window (config/models.yaml), the oldest
 * messages compress into one summary with the run's own model. Unknown
 * models keep the old conservative 80K trigger.
 */
function createSummarizationMiddleware(model: BaseChatModel, modelId?: string) {
  const id = modelId || (model as { modelName?: string; model?: string }).modelName || (model as { model?: string }).model || "";
  const realLimit = modelLimits(id)?.contextLimit;
  const trigger = realLimit ? Math.round(realLimit * 0.8) : 80_000;
  return summarizationMiddleware({
    model,
    trigger: { tokens: trigger },
    keep: { messages: 16 },
  });
}

/**
 * Tool errors are RESULTS, not loop crashes — a flaky MCP endpoint (or a
 * tool bug) must surface to the model as an error ToolMessage and the loop
 * keeps going. The same chokepoint marks web-sourced MCP output as untrusted
 * data: the built-in search wraps results itself; MCP tools don't.
 */
const WEB_TOOLS = new Set([
  "web_search", "web_read", "search",
  "financial_news", "market_sentiment", "combined_analysis",
]);

const toolErrorGuard = createMiddleware({
  name: "ToolErrorGuard",
  wrapToolCall: async (request, handler) => {
    let result: Awaited<ReturnType<typeof handler>>;
    try {
      result = await handler(request);
    } catch (e: any) {
      const text = `Error: ${friendlyError(e?.message || String(e))}`;
      console.warn(`[engine] tool ${request.toolCall?.name} failed: ${text}`);
      return new ToolMessage({
        content: text,
        tool_call_id: request.toolCall?.id ?? "",
        name: request.toolCall?.name,
        status: "error",
      });
    }
    if (result instanceof ToolMessage && WEB_TOOLS.has(request.toolCall?.name ?? "")) {
      const text = typeof result.content === "string"
        ? result.content
        : JSON.stringify(result.content);
      return new ToolMessage({
        content: wrapUntrusted(request.toolCall?.name ?? "web", text),
        tool_call_id: result.tool_call_id,
        name: result.name,
        status: result.status,
      });
    }
    return result;
  },
});

/**
 * Workspace = LocalShellBackend: native shell `execute` inside the run's own
 * workspace dir (timeout-bounded), so plugin scripts actually run. Selected
 * plugins mount as read-only routes; their skills dirs are the deepagents
 * skill sources (multi-plugin, multi-skill).
 */
function backendFor(workspaceDir: string, pluginIds: string[]) {
  const fs = new LocalShellBackend({
    rootDir: workspaceDir,
    virtualMode: true,
    timeout: 60,
    inheritEnv: true, // PATH/HOME so python etc. resolve; cwd stays the workspace
  });
  const routes: Record<string, FilesystemBackend> = {};
  const sources: string[] = [];
  for (const id of pluginIds) {
    const dir = pluginSkillsDir(id);
    if (!dir) {
      console.warn(`[engine] plugin "${id}" has no skills dir — skipping`);
      continue;
    }
    const route = `/plugins/${id}/skills/`;
    routes[route] = new FilesystemBackend({ rootDir: dir, virtualMode: true });
    sources.push(route);
  }
  return { backend: sources.length ? new CompositeBackend(fs, routes) : fs, skills: sources };
}

export function buildSystemPrompt(o: {
  template: SystemPrompt | null;
  systemPromptName?: string;
  skills: HarnessSkill[];
  budget: Budget;
  /** The run's assignment — lives in the SYSTEM message so the summarizer
   *  can never compress it away (a run that forgets its task drifts). */
  task?: string;
}): string {
  const agentsDoc = (o.template?.body || promptDoc(o.systemPromptName ?? "agents") || promptDoc("agents") || "").trim();
  const parts: string[] = [];
  if (agentsDoc) parts.push(agentsDoc);
  if (o.task) parts.push("## Task\n" + o.task);
  if (o.skills.length) {
    parts.push(
      "## Skills\n" +
        `Your skills for this run: ${o.skills.map((s) => s.id).join(", ")}. Each lives on the ` +
        "filesystem under /plugins/<plugin>/skills/<skill>/ (SKILL.md plus reference files). Read " +
        "them with read_file when the work calls for them — nothing is pre-loaded.",
    );
  }
  parts.push(
    "## Run budget\n" +
      `This run has no forced phases and no time pressure from the harness — you decide when to ` +
      `research and when to write. The hard limit is exactly ${o.budget.maxSteps} model rounds` +
      `${o.budget.maxMs ? ` and ${Math.round(o.budget.maxMs / 60_000)} minutes` : ""}; if you hit it, ` +
      "whatever is in report.md ships as the report. Keep the plan current with write_todos as you go.",
  );
  return parts.join("\n\n");
}

async function createRunAgent(o: RunOptions & { tools: StructuredTool[]; task?: string }) {
  const workspaceDir = runWorkspaceDir(o.runId);
  const { backend, skills } = backendFor(workspaceDir, o.pluginIds);
  const interruptOn: InterruptOn | undefined = o.agent.interruptOn;
  const agent = createDeepAgent({
    model: o.model,
    systemPrompt: buildSystemPrompt({ template: o.template, systemPromptName: o.systemPromptName, skills: o.skills, budget: o.budget, task: o.task }),
    tools: o.tools,
    backend,
    ...(skills.length ? { skills } : {}),
    middleware: [
      todoListMiddleware(),
      toolErrorGuard,
      createSummarizationMiddleware(o.model, o.modelId),
    ],
    checkpointer: await getCheckpointer(),
    name: o.agent.name,
    ...(interruptOn && Object.keys(interruptOn).length ? { interruptOn } : {}),
  });
  return agent;
}

function runConfig(o: { runId: string; budget: Budget; abortSignal?: AbortSignal }): Record<string, unknown> {
  return {
    configurable: { thread_id: o.runId },
    // Emergency safeguard ONLY — the round budget (maxSteps) is enforced
    // exactly on the model-call stream (runAgent/resumeAgent). This cap is
    // 8× headroom so it can only fire if that enforcement fails.
    recursionLimit: o.budget.maxSteps * 8 + 64,
    callbacks: getLangfuseHandlers(),
    ...(o.abortSignal ? { signal: o.abortSignal } : {}),
  };
}

// ── The run ─────────────────────────────────────────────────────────────────

export async function runAgent(o: RunOptions): Promise<RunResult> {
  const trace: TraceEvent[] = [];
  const emit = (e: TraceEvent) => {
    trace.push(e);
    o.onEvent?.(e);
  };
  const workspaceDir = runWorkspaceDir(o.runId);
  mkdirSync(workspaceDir, { recursive: true });
  if (o.initialWorkspace && Object.keys(o.initialWorkspace).length) {
    hydrateWorkspace(workspaceDir, o.initialWorkspace);
  }
  stagePluginTools(workspaceDir, o.pluginIds);
  const agentsDoc = promptDoc(o.systemPromptName ?? "agents") || promptDoc("agents");
  const agentsPath = join(workspaceDir, "AGENTS.md");
  if (agentsDoc && !existsSync(agentsPath)) {
    try {
      writeFileSync(agentsPath, agentsDoc);
    } catch {
      // seeding is best-effort
    }
  }

  emit({ type: "phase", phase: "run", label: "Agent", detail: "One deep agent loop: gather evidence, plan with todos, write report.md" });
  // The run's configured limits + the model's real windows (config/models.yaml)
  // — the UI's gauges, the context meter and the summarizer all read this.
  const modelId = o.modelId || (o.model as { modelName?: string; model?: string }).modelName || (o.model as { model?: string }).model || "";
  const limits = modelLimits(modelId);
  emit({
    type: "budget",
    maxSteps: o.budget.maxSteps,
    ...(o.budget.maxMs ? { maxMs: o.budget.maxMs } : {}),
    ...(limits?.contextLimit ? { contextLimit: limits.contextLimit } : {}),
    ...(limits?.maxOutput ? { maxOutput: limits.maxOutput } : {}),
  });

  const baseTools: StructuredTool[] = o.allowedTools.length
    ? o.tools.filter((t) => o.allowedTools.includes(t.name))
    : o.tools;

  const mapper = new TraceMapper(emit);
  const userPrompt = datedPrompt(
    `Analyze ${o.symbol} (${o.source}). Use the tools to gather the evidence a rigorous research report needs for ${o.symbol}, then write the report to report.md in your workspace.`,
  );
  const agent = await createRunAgent({ ...o, tools: baseTools, task: userPrompt });

  const input = {
    messages: [{ role: "user" as const, content: o.prompt || userPrompt }],
  };

  const budgetUsed: RunStats = { steps: 0, tokens: 0, inputTokens: 0, peakInput: 0, toolCalls: 0, userMessages: 0 };
  let endedOnInterrupt = false;
  // Terminal cause — what actually ended the loop, for the run's error row.
  let terminalCause: string | null = null;
  let stoppedByUser = false;
  // Exact round budget — the mapper counts every model round (AIMessage) on
  // the live stream; maxSteps stops the run here, not via a graph-step guess.
  let roundBudgetHit = false;
  // Wall-clock backstop: budget.maxMs aborts the stream mid-run; whatever is
  // already in report.md ships as the report. Off unless maxMs is configured.
  const wallClock = new AbortController();
  const wallClockTimer = o.budget.maxMs ? setTimeout(() => wallClock.abort(), o.budget.maxMs) : null;
  // Live report preview: re-read report.md as the stream advances (chunk-gap
  // pacing — real model calls leave seconds between chunks) and hand changed
  // markdown to the caller, which throttles persistence.
  let lastReport = "";
  let lastPoll = 0;
  const pollReport = () => {
    if (!o.onReport) return;
    const now = Date.now();
    if (now - lastPoll < (o.reportEveryMs ?? 4_000)) return;
    lastPoll = now;
    const md = readReport(workspaceDir);
    if (md && md !== lastReport) {
      lastReport = md;
      o.onReport(md);
    }
  };
  const consumeStream = async (stream: AsyncIterable<unknown>) => {
    for await (const chunk of stream) {
      const [mode, data] = Array.isArray(chunk) && typeof chunk[0] === "string" ? chunk : ([undefined, chunk] as const);
      if (mode !== undefined && mode !== "updates") continue;
      const interrupts = (data as Record<string, unknown>)?.["__interrupt__"];
      if (Array.isArray(interrupts) && interrupts.length) endedOnInterrupt = true;
      mapper.feed(data);
      pollReport();
      // The exact round budget: one AIMessage per stream chunk-set = one
      // model invocation. At maxSteps, stop the graceful way — whatever
      // report.md holds ships as the report.
      if (!roundBudgetHit && mapper.stats.steps >= o.budget.maxSteps) {
        roundBudgetHit = true;
        wallClock.abort();
      }
    }
  };
  try {
    const stream = await agent.stream(input, runConfig({ ...o, abortSignal: o.abortSignal ?? wallClock.signal }) as never);
    await consumeStream(stream);
  } catch (e: any) {
    stoppedByUser = !!o.abortSignal?.aborted && !wallClock.signal.aborted;
    const aborted = wallClock.signal.aborted || e?.name === "AbortError";
    const recursion = /recursion limit/i.test(String(e?.message || e));
    terminalCause = stoppedByUser
      ? "stopped by the user — keeping what was written"
      : roundBudgetHit
        ? "hit the round budget — keeping what was written"
        : aborted
          ? "hit the wall-clock budget — keeping what was written"
          : recursion
            ? "hit the round backstop — keeping what was written"
            : `the agent loop crashed — ${friendlyError(e?.message || String(e))}`;
    emit({ type: "log", text: terminalCause });
    if (!aborted && !stoppedByUser && !recursion && e?.stack) console.error("[engine] crash stack:", e.stack);
  }
  if (wallClockTimer) clearTimeout(wallClockTimer);
  Object.assign(budgetUsed, mapper.stats);

  const report = readReport(workspaceDir);
  const status: RunStatus = endedOnInterrupt
    ? "partial"
    : report.trim()
      ? (o.abortSignal?.aborted || wallClock.signal.aborted)
        ? "partial"
        : "completed"
      : (o.abortSignal?.aborted && !wallClock.signal.aborted)
        ? "partial"
        : "failed";
  const errors: string[] = [];
  if (endedOnInterrupt) errors.push("run paused for human approval (interrupt) — resume with POST /analysis/:id/resume");
  if (terminalCause) errors.push(terminalCause);
  if (!report.trim() && !endedOnInterrupt && !stoppedByUser) {
    errors.push(
      mapper.endedEmpty
        ? "the model ended on an empty reply — its whole reply budget went to hidden reasoning (no text, no tool call), so the loop ended before report.md was written"
        : "the model stopped without writing report.md",
    );
  }
  if (report.trim()) emit({ type: "log", text: `Report read from ${REPORT_FILE} — ${(report.length / 1000).toFixed(1)}k chars, ${status}` });

  const saveFull = shouldSaveWorkspace(o.saveWorkspace);
  const workspace = compactWorkspace(workspaceDir);
  const workspaceFull = saveFull ? compactWorkspace(workspaceDir, true) : undefined;
  o.onWorkspace?.(workspace);

  return {
    status,
    report,
    errors,
    trace,
    budgetUsed,
    workspace,
    workspaceFull,
    ...(endedOnInterrupt ? { pendingInterrupt: lastInterruptRequests(trace) } : {}),
  };
}

/** The pending action requests from the trace (for the resume UI). */
export function lastInterruptRequests(trace: TraceEvent[]): { tool: string; args: unknown }[] {
  // The mapper narrates interrupts as ONE phase event whose detail is the
  // full JSON actionRequests array. The LAST one is this run's pending set.
  for (let i = trace.length - 1; i >= 0; i--) {
    const e = trace[i];
    if (e.type === "phase" && e.label.startsWith("Awaiting approval")) {
      try {
        const parsed = JSON.parse(e.detail ?? "[]") as { name: string; args: unknown }[];
        return parsed.map((req) => ({ tool: req.name, args: req.args }));
      } catch {
        return [];
      }
    }
  }
  return [];
}

// ── Human-in-the-loop resume ────────────────────────────────────────────────

export interface ResumeOptions {
  runId: string;
  userId: string;
  model: BaseChatModel;
  /** Catalog id of the model — for real context/output limits. */
  modelId?: string;
  /** The run's configured budget — resumes ride the same limits, never a
   *  hardcoded side number. */
  budget: Budget;
  agent: RunProfile;
  pluginIds: string[];
  skills: HarnessSkill[];
  tools: StructuredTool[];
  template: SystemPrompt | null;
  systemPromptName?: string;
  symbol: string;
  source: string;
  onEvent?: (event: TraceEvent) => void;
  onReport?: (markdown: string) => void;
  /** Live-preview poll pacing (tests shrink it). */
  reportEveryMs?: number;
  abortSignal?: AbortSignal;
}

export type ReviewDecision =
  | { type: "approve" }
  | { type: "reject"; message?: string }
  | { type: "edit"; editedAction: { name: string; args: Record<string, unknown> } }
  | { type: "respond"; message?: string };

/** Resume a paused run with human decisions — or, with no decisions, continue
 *  an unfinished run (the Resume button on failed runs). */
export async function resumeAgent(o: ResumeOptions, decisions?: ReviewDecision[]): Promise<RunResult> {
  const trace: TraceEvent[] = [];
  const emit = (e: TraceEvent) => {
    trace.push(e);
    o.onEvent?.(e);
  };
  const continued = !decisions?.length;
  const workspaceDir = runWorkspaceDir(o.runId);
  mkdirSync(workspaceDir, { recursive: true });
  const agentsDoc = promptDoc(o.systemPromptName ?? "agents") || promptDoc("agents");
  const agentsPath = join(workspaceDir, "AGENTS.md");
  if (agentsDoc && !existsSync(agentsPath)) {
    try {
      writeFileSync(agentsPath, agentsDoc);
    } catch {
      // best-effort
    }
  }
  const agent = await createRunAgent({
    runId: o.runId,
    userId: o.userId,
    model: o.model,
    agent: o.agent,
    pluginIds: o.pluginIds,
    skills: o.skills,
    allowedTools: [],
    tools: o.tools,
    template: o.template,
    systemPromptName: o.systemPromptName,
    symbol: o.symbol,
    source: o.source,
    prompt: "",
    // Resumes re-anchor the assignment in the system message — the thread
    // being resumed may have summarized its task away.
    task: datedPrompt(
      `Analyze ${o.symbol} (${o.source}). Finish gathering any remaining evidence, then write the report to report.md in your workspace.`,
    ),
    budget: o.budget,
  } as RunOptions & { task?: string });
  emit({
    type: "phase",
    phase: "run",
    label: "Resumed",
    detail: continued ? "Continuing the run — finishing the report" : "Human decisions applied — continuing the run",
  });
  emit({
    type: "log",
    text: continued
      ? "▶️ Resumed by the user — the agent continues the run and finishes the report."
      : `▶️ Resumed by the user — ${decisions!.length} human decision(s) applied, the run continues.`,
  });
  const mapperResume = new TraceMapper(emit);
  const resumeInput: unknown = continued
    ? { messages: [new HumanMessage(CONTINUE_NUDGE)] }
    : new Command({ resume: { decisions } });
  const budgetUsed: RunStats = { steps: 0, tokens: 0, inputTokens: 0, peakInput: 0, toolCalls: 0, userMessages: 0 };
  let lastReport = "";
  let lastPoll = 0;
  const pollReport = () => {
    if (!o.onReport) return;
    const now = Date.now();
    if (now - lastPoll < (o.reportEveryMs ?? 4_000)) return;
    lastPoll = now;
    const md = readReport(workspaceDir);
    if (md && md !== lastReport) {
      lastReport = md;
      o.onReport(md);
    }
  };
  try {
    const stream = await agent.stream(
      resumeInput as never,
      runConfig({ runId: o.runId, budget: o.budget, abortSignal: o.abortSignal }) as never,
    );
    let roundBudgetHit = false;
    for await (const chunk of stream) {
      mapperResume.feed(chunk);
      pollReport();
      // Same exact round budget as a fresh run — counts THIS invocation's
      // model rounds; whatever report.md holds ships as the report.
      if (mapperResume.stats.steps >= o.budget.maxSteps) {
        roundBudgetHit = true;
        break;
      }
    }
    if (roundBudgetHit) emit({ type: "log", text: "hit the round budget — keeping what was written" });
  } catch (e: any) {
    emit({ type: "log", text: `resume crashed — ${friendlyError(e?.message || String(e))}` });
  }
  Object.assign(budgetUsed, mapperResume.stats);

  const report = readReport(workspaceDir);
  const status: RunStatus = report.trim() ? "completed" : "failed";
  const workspace = compactWorkspace(workspaceDir);
  emit({ type: "log", text: `Report read from ${REPORT_FILE} — ${(report.length / 1000).toFixed(1)}k chars, ${status}` });
  return {
    status,
    report,
    errors: report.trim()
      ? []
      : [
          mapperResume.endedEmpty
            ? "the model ended on an empty reply again — no text, no tool call, so the resumed loop ended before report.md was written"
            : "resumed run wrote no report",
        ],
    trace,
    budgetUsed,
    workspace,
  };
}
