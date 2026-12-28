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
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync, existsSync } from "node:fs";
import { createDeepAgent, FilesystemBackend, CompositeBackend, LocalShellBackend } from "deepagents";
import { createMiddleware, todoListMiddleware, summarizationMiddleware } from "langchain";
import { Command } from "@langchain/langgraph";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { StructuredTool } from "@langchain/core/tools";
import { HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { promptDoc, shouldSaveWorkspace } from "./config.js";
import { datedPrompt, type SystemPrompt } from "./prompts.js";
import { promptFile, renderPrompt } from "./agents/promptFiles.js";
import { modelLimits, contextLimitFor } from "./model-limits.js";
import { pluginDir, pluginSkillsDir, stagePluginTools } from "./plugins.js";
import { wrapUntrusted, getToolCatalog } from "./tools/index.js";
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

/** A card's tool list restricts the tools the static catalog knows. MCP
 *  tools and anything the catalog hasn't listed still ride — a card must not
 *  silently drop a source it can't see (a new buildRunTools tool, a MCP). */
const CATALOG_TOOLS = new Set(getToolCatalog().map((t) => t.name));

function applyToolAllowlist(tools: StructuredTool[], allowed: string[]): StructuredTool[] {
  return allowed.length ? tools.filter((t) => allowed.includes(t.name) || !CATALOG_TOOLS.has(t.name)) : tools;
}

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
  /** "analysis" (default) = the research harness: AGENTS.md, the dated task,
   *  todos and a report.md the engine reads back. "chat" = a conversation:
   *  the card's own instructions over a chat role, no report contract, and
   *  the answer comes back as the last message (RunResult.report carries it).
   *  The loop, the tools and the trace are identical either way. */
  mode?: "analysis" | "chat";
  /** Chat-mode role doc name in agents/prompts/ — absent = portfolio-chat. */
  symbol: string;
  source: string;
  prompt: string;
  budget: Budget;
  /** Agent-card knobs (deepagents passthrough) — absent = deepagents defaults. */
  permissions?: unknown[];
  subagents?: unknown[];
  /** The card's free-text instructions — rides as its own section; AGENTS.md
   *  stays the base doc (it ships with every agent). */
  instructions?: string;
  /** false = plain filesystem backend (no shell `execute`); absent = shell on. */
  allowCodeExecution?: boolean;
  /** false = no todo-list middleware/write_todos; absent = on. */
  todoList?: boolean;
  /** Min gap between model calls (agent-card max_rpm); absent = unlimited. */
  maxRpm?: number;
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

/** User-initiated continue: no forced mode, just "carry on". The assignment
 *  itself rides `## Task` (composeAssignment) — this is only the nudge, and it
 *  lives in agents/prompts/continue.md like every other prompt. */

export function runWorkspaceDir(runId: string): string {
  return join(process.cwd(), "data", "runs", runId, "workspace");
}

/** The report markdown as it stands on disk; "" when absent/unreadable.
 *  The agent may nest it (the shell's real `/root` has misled it once): the
 *  root file wins, else the shallowest `report.md` anywhere in the workspace. */
export function readReport(workspaceDir: string): string {
  try {
    return readFileSync(join(workspaceDir, REPORT_FILE), "utf8");
  } catch {
    // fall through — look anywhere in the tree
  }
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry);
      try {
        if (statSync(path).isDirectory()) walk(path);
        else if (entry === REPORT_FILE) found.push(path);
      } catch {
        // unreadable entry — skip
      }
    }
  };
  walk(workspaceDir);
  // Shortest path = shallowest (a stray `/root/report.md` sorts after `/report.md`).
  found.sort((a, b) => a.length - b.length);
  if (!found.length) return "";
  try {
    return readFileSync(found[0], "utf8");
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
 * Summarization backstop — ONE simple rule: compact when 40% of the SELECTED
 * MODEL's real context window (config/models.yaml) is full. Models without a
 * catalog entry use 0.4 × the 200K heuristic. The summary prompt preserves the
 * agent's numbers — a lost result forces it to redo the work (the re-derive
 * loop that made one run 13 identical calculations).
 */
function createSummarizationMiddleware(model: BaseChatModel, modelId?: string) {
  const id = modelId || (model as { modelName?: string; model?: string }).modelName || (model as { model?: string }).model || "";
  // contextLimitFor, not the flat 200K heuristic: a custom/local model gets a
  // conservative window so compaction fires BEFORE it overflows.
  const limit = contextLimitFor(id);
  return summarizationMiddleware({
    model,
    trigger: { tokens: Math.round(limit * 0.4) },
    keep: { messages: 16 },
    summaryPrompt: promptFile("summary"),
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

/** Deterministic data fetches — identical args must mean identical data, so an
 *  exact repeat is pure waste (a run once made the same web_search 3x). */
const DUP_GUARDED = new Set([
  ...WEB_TOOLS,
  "quote", "quoteSummary", "chart", "historical", "options",
  "trendingSymbols", "recommendationsBySymbol", "insights",
  "fundamentalsTimeSeries", "screener", "list_constituents", "list_groups", "search_groups",
]);

/** JSON with keys sorted — the model builds the same arg object in different
 *  orders ({modules,symbol} vs {symbol,modules}), and an order-sensitive sig
 *  called quoteSummary twice for identical data. */
function stableSig(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableSig).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableSig(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

const toolDupGuard = (cache: Map<string, string>) =>
  createMiddleware({
    name: "ToolDupGuard",
    wrapToolCall: async (request, handler) => {
      const call = request.toolCall;
      if (!call || !DUP_GUARDED.has(call.name)) return handler(request);
      const sig = call.name + "|" + stableSig(call.args ?? {});
      const cached = cache.get(sig);
      if (cached !== undefined) {
        console.warn(`[engine] duplicate ${call.name} call served from cache`);
        return new ToolMessage({
          content: `Duplicate call — identical to an earlier ${call.name} in this run. That result: ${cached}`,
          tool_call_id: call.id ?? "",
          name: call.name,
          status: "success",
        });
      }
      const result = await handler(request);
      if (result instanceof ToolMessage && result.status !== "error") {
        cache.set(sig, typeof result.content === "string" ? result.content : JSON.stringify(result.content));
      }
      return result;
    },
  });
export { toolDupGuard };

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
 * skill sources (multi-plugin, multi-skill). Local-machine skills mount as
 * their own read-only routes (/local/<skill>/). An agent card may disable
 * code execution (allow_code_execution: false → plain filesystem, no shell).
 */
export function backendFor(
  workspaceDir: string,
  pluginIds: string[],
  skills: HarnessSkill[] = [],
  allowCodeExecution = true,
) {
  const fs = allowCodeExecution
    ? new LocalShellBackend({
        rootDir: workspaceDir,
        virtualMode: true,
        timeout: 60,
        // No inherited env: the shell must not see the server's API keys/
        // tokens. HOME = the workspace so `~` writes land in the run folder
        // (also gives the agent a consistent "home = my folder" view).
        inheritEnv: false,
        env: {
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: workspaceDir,
          LANG: "C.UTF-8",
        },
      })
    : new FilesystemBackend({ rootDir: workspaceDir, virtualMode: true });
  const routes: Record<string, FilesystemBackend> = {};
  const sources: string[] = [];
  // Skills tell the agent to run their scripts, but the shell only ever sees
  // the workspace while file tools read the routes below. Stage each attached
  // skill's FULL folder (SKILL.md + references + scripts) into the workspace
  // under the same path the file tools serve — virtual paths all resolve
  // under the workspace root (how /tmp already works), so /plugins/... and
  // /local/... become real for execute too. Dest-exists skip keeps resumes cheap.
  const stageSkill = (src: string, dest: string) => {
    if (!existsSync(join(src, "SKILL.md")) || existsSync(dest)) return;
    try {
      cpSync(src, dest, { recursive: true, filter: (f) => !/__pycache__|\.pyc$/.test(f) });
    } catch (e) {
      console.warn(`[engine] skill staging failed for ${src}: ${friendlyError(String(e))}`);
    }
  };
  for (const id of pluginIds) {
    const dir = pluginSkillsDir(id); // the derived mirror: <skill>/SKILL.md
    const clone = pluginDir(id); // the full vendored plugin
    if (!dir || !clone) {
      console.warn(`[engine] plugin "${id}" has no skills — skipping`);
      continue;
    }
    const route = `/plugins/${id}/skills/`;
    routes[route] = new FilesystemBackend({ rootDir: dir, virtualMode: true });
    sources.push(route);
    // Stage the ENTIRE plugin — tools, references, docs, everything upstream
    // ships — so the shell and file tools see the full tree. Dest-exists skip
    // keeps resumes cheap.
    const dest = join(workspaceDir, "plugins", id);
    if (!existsSync(dest)) {
      try {
        cpSync(clone, dest, { recursive: true, filter: (f) => !/__pycache__|\.pyc$/.test(f) });
      } catch (e) {
        console.warn(`[engine] plugin staging failed for ${id}: ${friendlyError(String(e))}`);
      }
    }
  }
  for (const s of skills) {
    if (s.source === "builtin" || !s.dir || !existsSync(s.dir)) continue;
    // Read-only route at the skill's own dir: /local/<skill>/SKILL.md.
    if (s.source === "local") {
      routes[`/local/${s.id}/`] = new FilesystemBackend({ rootDir: s.dir, virtualMode: true });
    }
    stageSkill(s.dir, join(workspaceDir, "local", s.id));
  }
  return { backend: Object.keys(routes).length ? new CompositeBackend(fs, routes) : fs, skills: sources };
}

export function buildSystemPrompt(o: {
  template: SystemPrompt | null;
  systemPromptName?: string;
  skills: HarnessSkill[];
  /** The run's assignment — lives in the SYSTEM message so the summarizer
   *  can never compress it away (a run that forgets its task drifts). */
  task?: string;
  /** false = the card disabled the todo list; the prompt must not mention it. */
  todoList?: boolean;
  /** The card's free-text instructions — a section after AGENTS.md, never a
   *  replacement for it. */
  instructions?: string;
  /** "chat" drops AGENTS.md, the task and the plan for a conversational role
   *  agents/prompts/portfolio-chat.md). */
  mode?: "analysis" | "chat";
  /** Chat-mode role doc name in agents/prompts/ — absent = portfolio-chat. */
  /** The agent's display name — the chat role speaks as it. */
  agentName?: string;
}): string {
  const parts: string[] = [];
  if (o.mode === "chat") {
    // A conversation, not a research assignment: no AGENTS.md (its whole
    // contract is "write report.md"), no ## Task, no ## Plan.
    parts.push(renderPrompt("portfolio-chat", { agent: o.agentName || "your portfolio manager" }));
    if (o.instructions) parts.push("## Instructions\n" + o.instructions);
    // No "## Skills" block here: deepagents' SkillsMiddleware already appends
    // its own section listing every skill with its exact SKILL.md path.
    return parts.join("\n\n");
  }
  const agentsDoc = (o.template?.body || promptDoc(o.systemPromptName ?? "agents") || promptDoc("agents") || "").trim();
  if (agentsDoc) parts.push(agentsDoc);
  if (o.instructions) parts.push("## Instructions\n" + o.instructions);
  if (o.task) parts.push("## Task\n" + o.task);
  // The round/wall-clock budget is enforced by the loop, never narrated to the
  // model: "no time pressure, 500 rounds" reads as permission to burn turns,
  // which is the waste we're avoiding.
  if (o.todoList !== false) {
    parts.push("## Plan\n" + renderPrompt("plan"));
  }
  return parts.join("\n\n");
}

async function createRunAgent(o: RunOptions & { tools: StructuredTool[]; task?: string }) {
  const workspaceDir = runWorkspaceDir(o.runId);
  const { backend, skills } = backendFor(workspaceDir, o.pluginIds, o.skills, o.allowCodeExecution !== false);
  const interruptOn: InterruptOn | undefined = o.agent.interruptOn;
  // A chat never plans in todos — the reply is the deliverable, and a todo
  // list in a conversation reads as noise.
  const todoList = o.mode === "chat" ? false : o.todoList;
  const middleware = [
    ...(todoList !== false ? [todoListMiddleware()] : []),
    toolErrorGuard,
    largeResultPaths,
    toolDupGuard(new Map()),
    createSummarizationMiddleware(o.model, o.modelId),
    ...(o.maxRpm ? [rateLimitMiddleware(o.maxRpm)] : []),
    ...(o.subagents?.length ? [] : [noTaskToolMiddleware()]),
  ];
  const agent = createDeepAgent({
    model: o.model,
    systemPrompt: buildSystemPrompt({
      template: o.template,
      systemPromptName: o.systemPromptName,
      skills: o.skills,
      task: o.task,
      todoList,
      instructions: o.instructions,
      mode: o.mode,
      agentName: o.agent.name,
    }),
    tools: o.tools,
    backend,
    ...(skills.length ? { skills } : {}),
    middleware,
    checkpointer: await getCheckpointer(),
    name: o.agent.name,
    ...(interruptOn && Object.keys(interruptOn).length ? { interruptOn } : {}),
    // Agent-card passthrough — deepagents' own params, verbatim.
    ...(o.permissions?.length ? { permissions: o.permissions as never } : {}),
    ...(o.subagents?.length ? { subagents: o.subagents as never } : {}),
  });
  return agent;
}

/** Agent-card max_rpm: minimum gap between model calls. deepagents ships no
 *  rate limiter — ponytail: per-run only; a global per-key limiter if
 *  throughput across concurrent runs ever matters. */
function rateLimitMiddleware(maxRpm: number) {
  const minGapMs = 60_000 / maxRpm;
  let nextAt = 0;
  return createMiddleware({
    name: "RateLimit",
    wrapModelCall: async (request, handler) => {
      const wait = nextAt - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      nextAt = Date.now() + minGapMs;
      return handler(request);
    },
  });
}

/**
 * deepagents evicts an oversized tool result to `<workspace>/large_tool_results/…`
 * and hands the model the VIRTUAL absolute path. read_file resolves that, the
 * shell does not (its cwd IS the workspace) — so the model burns turns cat-ing
 * a path that only exists inside the virtual FS. Hand back the workspace-relative
 * path: the shell runs it as-is, and read_file/grep/glob resolve it the same way
 * (a card ships no permission rules, so the backend takes relative paths).
 *
 * Runs on the MODEL REQUEST, not the tool result: deepagents' FilesystemMiddleware
 * sits OUTER to every custom middleware, so a wrapToolCall rewrite would run
 * before the eviction ever happened. The request always carries the evicted
 * state, so this sees the notice every round.
 */
const LARGE_RESULT_DIR = "/large_tool_results/";
const largeResultPaths = createMiddleware({
  name: "LargeResultPaths",
  wrapModelCall: async (request, handler) =>
    handler({
      ...request,
      messages: request.messages.map((m) => {
        if (!(m instanceof ToolMessage)) return m;
        const fix = (s: string) => s.replaceAll(LARGE_RESULT_DIR, "large_tool_results/");
        const rebuilt = (content: unknown) =>
          new ToolMessage({
            content: content as any,
            tool_call_id: m.tool_call_id,
            ...(m.name ? { name: m.name } : {}),
            ...(m.status ? { status: m.status } : {}),
          });
        if (typeof m.content === "string") {
          return m.content.includes(LARGE_RESULT_DIR) ? rebuilt(fix(m.content)) : m;
        }
        if (!Array.isArray(m.content)) return m;
        let touched = false;
        const content = (m.content as any[]).map((b: any) => {
          if (b?.type !== "text" || typeof b?.text !== "string" || !b.text.includes(LARGE_RESULT_DIR)) return b;
          touched = true;
          return { ...b, text: fix(b.text) };
        });
        return touched ? rebuilt(content) : m;
      }),
    }),
});

/** Cards with no configured subagents don't use delegation; hide the default
 *  deepagents `task` tool so it doesn't add schema/cost or tempt fan-out. */
function noTaskToolMiddleware() {
  return createMiddleware({
    name: "NoTaskTool",
    wrapModelCall: async (request, handler) =>
      handler({
        ...request,
        tools: request.tools.filter((t) => (t as { name?: string }).name !== "task"),
      }),
  });
}

function runConfig(o: { runId: string; budget: Budget; abortSignal?: AbortSignal }): Record<string, unknown> {
  return {
    configurable: { thread_id: o.runId },
    // Pin updates-mode explicitly. A workflow node calls this run inside its
    // own LangGraph execution context, and the inherited __pregel_task_id
    // forces streamMode ["values"] (pregel _defaults) — raw state chunks the
    // trace mapper can't read, so the whole timeline goes silent. Updates is
    // the normal root-run shape; explicit config beats the ambient force.
    streamMode: "updates",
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
  const chat = o.mode === "chat";
  // AGENTS.md is never seeded into the workspace — it reaches the model as
  // part of the system prompt (buildSystemPrompt), which is the only place a
  // run's contract needs to live.

  emit(
    chat
      ? { type: "phase", phase: "run", label: "Agent", detail: "One agent turn: read the context, use the tools it needs, answer in chat" }
      : { type: "phase", phase: "run", label: "Agent", detail: "One deep agent loop: gather evidence, plan with todos, write report.md" },
  );
  // The run's configured limits + the model's real windows (config/models.yaml)
  // — the UI's gauges, the context meter and the summarizer all read this.
  const modelId = o.modelId || (o.model as { modelName?: string; model?: string }).modelName || (o.model as { model?: string }).model || "";
  const limits = modelLimits(modelId);
  emit({
    type: "budget",
    maxSteps: o.budget.maxSteps,
    ...(o.budget.maxMs ? { maxMs: o.budget.maxMs } : {}),
    // Same window the summarizer uses, so the gauge's denominator matches it.
    ...(modelId ? { contextLimit: contextLimitFor(modelId) } : {}),
    ...(limits?.maxOutput ? { maxOutput: limits.maxOutput } : {}),
  });

  const baseTools: StructuredTool[] = applyToolAllowlist(o.tools, o.allowedTools);

  const mapper = new TraceMapper(emit, { answersAsThoughts: !chat });
  // Research opens on the dated assignment (also its SYSTEM `## Task`) — the
  // caller composed it from the agent type's own prompt doc; chat opens on
  // whatever the user typed, the caller having wrapped it with the portfolio
  // context and the thread. No assignment = no `## Task`.
  const userPrompt = chat || !o.prompt ? "" : datedPrompt(o.prompt);
  const agent = await createRunAgent({ ...o, tools: baseTools, task: userPrompt || undefined });

  const input = {
    messages: [{ role: "user" as const, content: o.prompt || userPrompt || "Hello" }],
  };

  const budgetUsed: RunStats = { steps: 0, tokens: 0, inputTokens: 0, peakInput: 0, lastInput: 0, toolCalls: 0, userMessages: 0 };
  let endedOnInterrupt = false;
  // Terminal cause — what actually ended the loop, for the run's error row.
  let terminalCause: string | null = null;
  /** Set only when the loop died on a real crash (not a budget or a stop) —
   *  a crashed chat's "answer" is an accident, not a deliverable. */
  let crashed = false;
  let stoppedByUser = false;
  // Exact round budget — the mapper counts every model round (AIMessage) on
  // the live stream; maxSteps stops the run here, not via a graph-step guess.
  let roundBudgetHit = false;
  // Token budget — same graceful stop, counted off the mapper's cumulative
  // input+output tokens (input grows every round, which a step count misses).
  let tokenBudgetHit = false;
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
      // Same graceful stop for the token budget — input tokens grow every
      // round, so this is the bound a step count alone leaves open.
      if (!tokenBudgetHit && o.budget.maxTokens && mapper.stats.inputTokens + mapper.stats.tokens >= o.budget.maxTokens) {
        tokenBudgetHit = true;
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
    crashed = !(stoppedByUser || roundBudgetHit || tokenBudgetHit || aborted || recursion);
    terminalCause = stoppedByUser
      ? "stopped by the user — keeping what was written"
      : roundBudgetHit
        ? "hit the round budget — keeping what was written"
        : tokenBudgetHit
          ? "hit the token budget — keeping what was written"
          : aborted
          ? "hit the wall-clock budget — keeping what was written"
          : recursion
            ? "hit the round backstop — keeping what was written"
            : `the agent loop crashed — ${friendlyError(e?.message || String(e))}`;
    emit({ type: "log", text: terminalCause });
    if (!aborted && !stoppedByUser && !recursion && e?.stack) console.error("[engine] crash stack:", e.stack);
  }
  if (wallClockTimer) clearTimeout(wallClockTimer);

  // A chat's answer IS its final message — there is no second chance call.
  // Ending with none is a failure, the same rule the SDKs apply to a run
  // that stops before producing a final output.
  const chatAnswer = chat ? mapper.finalAnswer() : "";

  Object.assign(budgetUsed, mapper.stats);

  // Research reads the file the agent wrote; a chat has no file — its answer
  // is the last message the model produced (RunResult.report carries it).
  // A research run that never wrote report.md but DID end on an answer ships
  // that answer: the report is never lost to a missing file. The gate keeps
  // the true-empty case failing with its honest reason — no crash, no
  // interrupt, and a model that actually said something.
  const fileReport = chat ? "" : readReport(workspaceDir).trim();
  const answerFallback =
    !chat && !fileReport && !crashed && !endedOnInterrupt && !mapper.endedEmpty && mapper.hasAnswer();
  const report = chat ? chatAnswer : fileReport || (answerFallback ? mapper.finalAnswer() : "");
  const status: RunStatus = endedOnInterrupt
    ? "partial"
    : crashed && chat
      ? // A crashed chat has no file to fall back on: whatever message the
        // mapper happened to hold is not an answer — fail it honestly.
        "failed"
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
        ? chat
          ? "the model ended on an empty reply — its whole reply budget went to hidden reasoning (no text, no tool call)"
          : "the model ended on an empty reply — its whole reply budget went to hidden reasoning (no text, no tool call), so the loop ended before report.md was written"
        : chat
          ? "the model stopped without answering"
          : "the model stopped without writing report.md",
    );
  }
  if (report.trim() && !chat) {
    emit({
      type: "log",
      text: answerFallback
        ? `Report from the final message (no ${REPORT_FILE}) — ${(report.length / 1000).toFixed(1)}k chars, ${status}`
        : `Report read from ${REPORT_FILE} — ${(report.length / 1000).toFixed(1)}k chars, ${status}`,
    });
  }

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
  /** Tool allowlist — absent = all (the fresh-run profile's pick rides here
   *  only when an agent card configured tools). */
  allowedTools?: string[];
  template: SystemPrompt | null;
  systemPromptName?: string;
  symbol: string;
  source: string;
  /** The run's original assignment, re-anchored as `## Task` — the thread
   *  being resumed may have summarized it away. Absent = no task section. */
  task?: string;
  /** Agent-card knobs (deepagents passthrough) — absent = deepagents defaults. */
  permissions?: unknown[];
  subagents?: unknown[];
  instructions?: string;
  allowCodeExecution?: boolean;
  /** false = no todo-list middleware/write_todos; absent = on. */
  todoList?: boolean;
  maxRpm?: number;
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
  // A resume can only continue what the thread actually holds. If this run's
  // thread has no saved state (the process died before the graph wrote one,
  // or the state was cleared), the continuation below IS a fresh start — say
  // so in the timeline rather than quietly redoing the run.
  let priorState = true;
  try {
    const tuple = await (await getCheckpointer()).getTuple({ configurable: { thread_id: o.runId } } as never);
    priorState = tuple != null;
  } catch {
    // A saver hiccup must not block the resume — assume there is state and
    // let the stream prove it.
    priorState = true;
  }
  const workspaceDir = runWorkspaceDir(o.runId);
  mkdirSync(workspaceDir, { recursive: true });
  const agent = await createRunAgent({
    runId: o.runId,
    userId: o.userId,
    model: o.model,
    agent: o.agent,
    pluginIds: o.pluginIds,
    skills: o.skills,
    allowedTools: o.allowedTools ?? [],
    // Same allowlist rule as a fresh run (applyToolAllowlist): a card's tool
    // list filters the known tools; MCP/unknown ones still ride.
    tools: applyToolAllowlist(o.tools, o.allowedTools ?? []),
    template: o.template,
    systemPromptName: o.systemPromptName,
    symbol: o.symbol,
    source: o.source,
    prompt: "",
    // Resumes re-anchor the assignment in the system message — the thread
    // being resumed may have summarized its task away.
    task: o.task ? datedPrompt(o.task) : undefined,
    budget: o.budget,
    ...(o.permissions?.length ? { permissions: o.permissions } : {}),
    ...(o.subagents?.length ? { subagents: o.subagents } : {}),
    ...(o.instructions ? { instructions: o.instructions } : {}),
    ...(o.allowCodeExecution !== undefined ? { allowCodeExecution: o.allowCodeExecution } : {}),
    ...(o.todoList !== undefined ? { todoList: o.todoList } : {}),
    ...(o.maxRpm ? { maxRpm: o.maxRpm } : {}),
  } as RunOptions & { task?: string });
  emit({
    type: "phase",
    phase: "run",
    label: "Resumed",
    detail: !priorState
      ? "No saved state on this run — starting over"
      : continued
        ? "Continuing the run — finishing the report"
        : "Human decisions applied — continuing the run",
  });
  emit({
    type: "log",
    text: !priorState
      ? "⚠️ Resumed by the user — this run has no saved state to continue from, so the agent starts over."
      : continued
        ? "▶️ Resumed by the user — the agent continues the run and finishes the report."
        : `▶️ Resumed by the user — ${decisions!.length} human decision(s) applied, the run continues.`,
  });
  const mapperResume = new TraceMapper(emit);
  const resumeInput: unknown = continued
    ? { messages: [new HumanMessage(renderPrompt("continue"))] }
    : new Command({ resume: { decisions } });
  const budgetUsed: RunStats = { steps: 0, tokens: 0, inputTokens: 0, peakInput: 0, lastInput: 0, toolCalls: 0, userMessages: 0 };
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

  // Same rule as a fresh run: no report file but a real answer → the answer
  // IS the report (a resume that ends on the model's reply must not fail).
  const fileReport = readReport(workspaceDir).trim();
  const answerFallback = !fileReport && !mapperResume.endedEmpty && mapperResume.hasAnswer();
  const report = fileReport || (answerFallback ? mapperResume.finalAnswer() : "");
  const status: RunStatus = report.trim() ? "completed" : "failed";
  const workspace = compactWorkspace(workspaceDir);
  emit({
    type: "log",
    text: answerFallback
      ? `Report from the final message (no ${REPORT_FILE}) — ${(report.length / 1000).toFixed(1)}k chars, ${status}`
      : `Report read from ${REPORT_FILE} — ${(report.length / 1000).toFixed(1)}k chars, ${status}`,
  });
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
