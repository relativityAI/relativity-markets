/**
 * The engine — deepagents IS the harness now.
 *
 * One `createDeepAgent` per run: the agent researches AND writes via its own
 * loop — domain tools, native filesystem (per-run dir on disk), skills by
 * progressive disclosure (pinned for the run), planning via write_todos, and
 * human-in-the-loop interrupts from the agent definition. The old plan/
 * canvas/loop choreography is gone; what survives is the CONTRACT this
 * module keeps: RunOptions in, RunResult out (status/document/errors/trace/
 * budgetUsed/verdict/workspace), with the exact TraceEvent vocabulary the
 * client timeline already renders.
 *
 * Report assembly is a plain stitch, exactly as before: the agent's
 * `report_write` calls land schema-validated sections on the ReportCanvas;
 * attachChartData + renderFigures finish the document.
 */

import { join } from "node:path";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, statSync, existsSync } from "node:fs";
import { createDeepAgent, FilesystemBackend, CompositeBackend, LocalShellBackend } from "deepagents";
import { createMiddleware, todoListMiddleware, contextEditingMiddleware, ClearToolUsesEdit, summarizationMiddleware } from "langchain";
import { Command } from "@langchain/langgraph";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type { StructuredTool } from "@langchain/core/tools";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import { promptDoc, shouldSaveWorkspace } from "./config.js";
import { applyVariables, datedPrompt, hasSeriesTool, type SystemPrompt } from "./prompts.js";
import { sectionContractMarkdown, plotReferenceMarkdown } from "./report/reference.js";
import { reportStructureOf, type HarnessSkill } from "./skills.js";
import { pluginSkillsDir, stagePluginTools } from "./plugins.js";
import type { InterruptOn } from "./store.js";
import type { Budget, TraceEvent } from "./types.js";
import { friendlyError } from "./types.js";
import { TraceMapper, type RunStats } from "./trace.js";
import { langfuseCallbacks } from "./tracing.js";
import { getCheckpointer } from "./checkpointer.js";
import { ReportCanvas, validateComposed } from "./report/canvas.js";
import { createRoundBudgetMiddleware, type RoundBudgetState } from "./round-budget.js";
import { extractSources } from "./report/sources.js";
import { reportWriteTool } from "./tools/report-write.js";
import { wrapUntrusted } from "./tools/index.js";
import { allBlocks, countCharts, sectionHeadings, type ReportDocument, type Source } from "./report/document.js";
import { attachChartData, renderFigures } from "./report/builder.js";
import { getPriceHistory } from "./marketdata.js";
import { gradeReport, reportDigest, type Verdict } from "./report/verdict.js";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

/** What a run needs to know about its profile: a display name and the
 *  optional human-in-the-loop gates. (Agents as a concept are gone; this is
 *  the structural remnant RunOptions keeps for naming + HITL.) */
export interface RunProfile {
  name: string;
  interruptOn?: InterruptOn;
}

export interface RunOptions {
  runId: string;
  userId: string;
  model: BaseChatModel;
  agent: RunProfile;
  /** Selected plugins — their skills dirs are the deepagents skill sources. */
  pluginIds: string[];
  /** Resolved skills (all skills of the selected plugins) — discovered by the
   *  SkillsMiddleware from the mounted sources; report structures pinned in
   *  the system prompt. */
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
  /** Grade the verdict AFTER the stitch (default true). API passes false and grades later. */
  grade?: boolean;
  /** Previous run's workspace snapshot — restored into the run dir first. */
  initialWorkspace?: Record<string, string>;
  saveWorkspace?: boolean;
  onEvent?: (event: TraceEvent) => void;
  /** Fires after every report_write with the live document (caller throttles). */
  onCanvas?: (canvas: ReportCanvas) => void;
  /** Fires once at run end with the compacted workspace snapshot. */
  onWorkspace?: (snapshot: Record<string, string>) => void;
  abortSignal?: AbortSignal;
}

export type RunStatus = "completed" | "partial" | "failed";

export interface RunResult {
  status: RunStatus;
  document: ReportDocument;
  errors: string[];
  trace: TraceEvent[];
  budgetUsed: RunStats;
  canvas: ReportCanvas;
  rejectedSections: number;
  verdict: Verdict | null;
  workspace: Record<string, string>;
  workspaceFull?: Record<string, string>;
  /** Set when the run ended on a human-in-the-loop interrupt. */
  pendingInterrupt?: { tool: string; args: unknown }[];
}

// ── Run filesystem ──────────────────────────────────────────────────────────

/**
 * The write-the-report nudge — appended as a fresh user message when a run
 * ended cleanly with ZERO sections on the canvas. Run eab86620 died exactly
 * here: the final report_write call was truncated mid-JSON, LangGraph saw no
 * tool call, and the stream closed "normally" with nothing stitched.
 */
const RESUME_NUDGE =
  "You reached the end of the run without writing any report sections. Do NOT gather more evidence. " +
  "Write the report NOW: call report_write once per section — one section per call, small calls " +
  "complete while one giant call gets cut off — using only the evidence already in this " +
  "conversation and the workspace. If a planned section has no evidence, write it with what you " +
  "have and state what is missing.";

export function runWorkspaceDir(runId: string): string {
  return join(process.cwd(), "data", "runs", runId, "workspace");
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

let langfuseHandlers: unknown[] = [];

/**
 * Evidence boundary — the context diet, at the only chokepoint every tool
 * result passes through. A result over the threshold is stored VERBATIM as a
 * receipt file in the run workspace (/evidence/eN.json) and attached to the
 * ToolMessage as `artifact` (never sent to the model); the in-context copy
 * the model sees is a short digest with a pointer. The model keeps
 * conclusions, the harness keeps receipts: trace mining (sources, chart
 * tokens) still reads the full payload via the artifact, and the agent can
 * re-read a slice with read_file instead of re-fetching.
 *
 * This is the structural fix for replay bloat — a 20K-char web page fetched
 * at step 10 no longer rides every later model call. The LangChain
 * context-editing middleware below is the second layer: once context still
 * grows past 40K, older tool results (now small digests or receipts) clear
 * with a placeholder, keeping the last few for continuity.
 */
const EVIDENCE_THRESHOLD = 4_000; // chars — below this the model sees everything
const EVIDENCE_KEEP = 2_600; // head chars the model sees of a big result

function createEvidenceGuard(workspaceDir: string, emit?: (e: TraceEvent) => void) {
  const evidenceDir = join(workspaceDir, "evidence");
  let n = 0;
  return createMiddleware({
    name: "EvidenceGuard",
    wrapToolCall: async (request, handler) => {
      const result = await handler(request);
      if (!(result instanceof ToolMessage) || result.status === "error") return result;
      const full = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
      if (full.length <= EVIDENCE_THRESHOLD) return result;
      const id = `e${++n}`;
      try {
        mkdirSync(evidenceDir, { recursive: true });
        writeFileSync(join(evidenceDir, `${id}.json`), full);
      } catch {
        return result; // no receipt possible — better to keep the full copy than lose data
      }
      const digest =
        full.slice(0, EVIDENCE_KEEP) +
        `\n\n📦 [Result too big for context — ${full.length.toLocaleString()} chars total. The FULL result is saved at /evidence/${id}.json — use read_file (offset/limit) for more. Don't re-fetch this data.]`;
      emit?.({ type: "log", text: `📦 Evidence: ${request.toolCall?.name ?? "tool"} result (${full.length.toLocaleString()} chars) stored as /evidence/${id}.json — the model received a ${EVIDENCE_KEEP.toLocaleString()}-char digest.` });
      return new ToolMessage({
        content: digest,
        tool_call_id: result.tool_call_id,
        name: result.name,
        status: result.status,
        // The receipt rides along — never sent to the model, the harness reads it.
        artifact: full,
      } as never);
    },
  });
}

/**
 * Context editing (LangChain's model-agnostic version of Anthropic's
 * clear_tool_uses): past the trigger, older tool results are replaced with a
 * placeholder, keeping the most recent few. Excluded: report_write (canvas
 * confirmations) and write_todos (plan state) — both are tiny and load-bearing.
 * Defense-in-depth behind the evidence guard above.
 */
function createContextEditingMiddleware() {
  return contextEditingMiddleware({
    edits: [
      new ClearToolUsesEdit({
        trigger: { tokens: 40_000 },
        keep: { messages: 4 },
        excludeTools: ["report_write", "write_todos"],
        placeholder: "[cleared — result was processed earlier; the full receipt is in /evidence/ or the workspace]",
      }),
    ],
  });
}

/**
 * Summarization backstop — if a run STILL grows past 80K tokens of history,
 * the oldest messages compress into one summary with the run's own model.
 * Rarely fires once the evidence guard + clearing are active.
 */
function createSummarizationMiddleware(model: BaseChatModel) {
  return summarizationMiddleware({
    model,
    trigger: { tokens: 80_000 },
    keep: { messages: 16 },
  });
}

/**
 * Tool errors are RESULTS, not loop crashes — a flaky MCP endpoint (or a
 * tool bug) must surface to the model as an error ToolMessage and the loop
 * keeps going, exactly like the old registry's behavior. The domain tools
 * already return error-shaped objects; this guard catches the ones that
 * still throw (network failures, upstream 500s).
 *
 * The same chokepoint marks web-sourced MCP output as untrusted data: the
 * built-in search used to wrap results itself; MCP tools don't.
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
 * Time-pressure nudges — the old prepareStep deadline escalation, as
 * middleware. Half the budget gone with nothing on the canvas → "start
 * writing"; 80% gone → final warning. Fires once per threshold, only when
 * the agent hasn't written a single section. Each nudge is ALSO emitted to
 * the trace as a log line, so the agent workspace shows exactly what the
 * agent was told (silent instruction = invisible run).
 */
function createTimePressureMiddleware(
  canvas: ReportCanvas,
  budgetMs: number,
  t0: number,
  emit?: (e: TraceEvent) => void,
) {
  const fired = { half: false, final: false };
  return createMiddleware({
    name: "TimePressure",
    beforeModel: () => {
      if (canvas.sectionCount() > 0) return undefined;
      const elapsed = Date.now() - t0;
      // Persistent trailing reminder, like the old harness's prepareStep: the
      // model sees it on EVERY model call past the threshold until it writes.
      if (elapsed >= budgetMs * 0.8) {
        if (!fired.final) {
          fired.final = true;
          emit?.({ type: "log", text: "⏳ Time check: the run is nearly out of time and nothing is written — the agent was told: \"Your next tool calls should be report_write calls with the evidence you have — partial sections beat no report.\"" });
        }
        console.log("[engine] time-pressure: final phase reminder active");
        return {
          messages: [new HumanMessage("⏳ REMINDER (final phase): the run is nearly out of time and no sections are written. Your next tool calls should be report_write calls with the evidence you have — partial sections beat no report.")],
        };
      }
      if (elapsed >= budgetMs * 0.5) {
        if (!fired.half) {
          fired.half = true;
          emit?.({ type: "log", text: "⏳ Time check: half the budget is used and no sections are written — the agent was told: \"Stop researching — call report_write now with the evidence you have.\"" });
        }
        console.log("[engine] time-pressure: half-budget reminder active");
        return {
          messages: [new HumanMessage("⏳ REMINDER: half the budget is used and no sections are written yet. Stop researching — call report_write now with the evidence you have.")],
        };
      }
      return undefined;
    },
  });
}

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
    // ponytail: 60s command ceiling — raise if skill scripts legitimately run longer.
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

function buildSystemPrompt(o: {
  skills: HarnessSkill[];
  template: SystemPrompt | null;
  toolNames: string[];
  budget: Budget;
}): string {
  const agentsDoc = promptDoc((o as { systemPromptName?: string }).systemPromptName ?? "agents") || promptDoc("agents");
  const seriesOk = hasSeriesTool(o.toolNames);
  const slots: Record<string, string | undefined> = {
    section_contract: sectionContractMarkdown(),
    plot_reference: plotReferenceMarkdown(seriesOk),
  };
  const fill = (text: string) => applyVariables(text, slots);
  const generated = [
    /\{\{\s*section_contract\s*\}\}/.test(agentsDoc)
      ? ""
      : `## Report sections\nreport_write accepts only these typed section blocks — any other type is rejected:\n${sectionContractMarkdown()}`,
    /\{\{\s*plot_reference\s*\}\}/.test(agentsDoc) ? "" : `## Plots\n${plotReferenceMarkdown(seriesOk)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const structureParts = o.skills
    .map((s) => {
      const text = reportStructureOf(s);
      return text ? `### ${s.id}\n${text}` : null;
    })
    .filter((x): x is string => !!x);
  const structure = structureParts.length
    ? [
        "The report this run produces MUST follow this structure and these writing standards. They override any default formatting habit — including section shapes suggested elsewhere in the skill body. Where the skill body and this structure disagree on presentation, THIS STRUCTURE WINS: present the same findings the way the structure prescribes.",
        "",
        ...structureParts,
      ].join("\n\n")
    : "";
  const skillNote = o.skills.length
    ? `## Skills\nYour operating skills for this run: ${o.skills.map((s) => s.id).join(", ")}. Their full SKILL.md files are pinned below and their reference files live under each skill's directory on the filesystem — read them with read_file when the instructions call for them.`
    : "";
  const budgetNote = [
    "## Run budget",
    `You have about ${o.budget.maxSteps} model rounds for the whole run (one round = one model turn, which may fire several tool calls)${o.budget.maxMs ? ` and ${Math.round(o.budget.maxMs / 60_000)} minutes` : ""}, plus a ${o.budget.maxTokens >= 1_000_000 ? `${Math.round(o.budget.maxTokens / 1_000_000)}M` : `${Math.round(o.budget.maxTokens / 1000)}K`} token budget counted over input+output.`,
    `The final ${WRITE_RESERVE_ROUNDS} rounds are reserved for writing: when the round or token budget runs out, research tools are switched off and report_write is all that's left. Batch your research and begin writing sections with report_write once you have enough evidence — an unreported analysis is a failed run.`,
    "Write sections one report_write call at a time as you go — several small calls beat one giant call, which risks being cut off and lost.",
    "Keep the plan current: call write_todos to mark an item completed (and the next one in_progress) as soon as you finish it — the live plan display reads those updates and shows nothing until you do.",
  ].join("\n");
  // No soul/philosophy block: an agent's behavior comes from the prompt doc,
  // its skill, and the budget — persona prose no longer reaches the run.
  return [fill(agentsDoc), structure, skillNote, budgetNote, generated].filter(Boolean).join("\n\n");
}

/** Model rounds reserved for writing — the write phase starts here, not only
 *  after the budget dies. Without it the agent spent 100% of its budget
 *  gathering (runs 5e7354fb/f1300068 wrote only in the forced write phase). */
const WRITE_RESERVE_ROUNDS = 3;

async function createRunAgent(
  o: RunOptions,
  toolNames: string[],
  canvas: ReportCanvas,
  notify: () => void,
  sources: () => Source[],
  /** Trace emitter — time-pressure nudges surface in the agent workspace. */
  emit?: (e: TraceEvent) => void,
  /** Live LLM token tally (the run's TraceMapper stats) — feeds the token budget. */
  tokenStats?: RunStats,
) {
  const { backend, skills } = backendFor(runWorkspaceDir(o.runId), o.pluginIds);
  const interruptOn: InterruptOn | undefined = o.agent.interruptOn;
  // Budget in model rounds — the caller resets/retunes it between stream
  // invocations (the write-now resume starts in write mode, round 1).
  const roundState: RoundBudgetState = {
    rounds: 0,
    // The last few rounds are RESERVED for writing: the agent no longer gets
    // to spend the whole budget gathering and write only from the leftovers.
    writeFrom: Math.max(1, o.budget.maxSteps - WRITE_RESERVE_ROUNDS),
    ceilingAt: o.budget.maxSteps + 6,
    // Token budget (total input+output): whichever limit spends first flips
    // the run into its write phase — enforced on the mapper's live stats.
    ...(tokenStats
      ? { tokens: { max: o.budget.maxTokens, used: () => tokenStats.inputTokens + tokenStats.tokens } }
      : {}),
  };
  const agent = createDeepAgent({
    model: o.model,
    systemPrompt: buildSystemPrompt({ ...o, toolNames }),
    tools: [...o.tools, reportWriteTool({ canvas, notify, sources })],
    backend,
    ...(skills.length ? { skills } : {}),
    middleware: [
      // Evidence guard FIRST — outermost tool wrapper, so it digests the final
      // (untrusted-wrapped) content and everything downstream sees receipts.
      createEvidenceGuard(runWorkspaceDir(o.runId), emit),
      todoListMiddleware(),
      toolErrorGuard,
      // Time pressure only means something when a wall-clock cap exists.
      ...(o.budget.maxMs ? [createTimePressureMiddleware(canvas, o.budget.maxMs, Date.now(), emit)] : []),
      createContextEditingMiddleware(),
      createSummarizationMiddleware(o.model),
      // Round budget LAST — innermost, so a refusal ToolMessage still passes
      // outward through the evidence guard and the web-wrap chokepoint.
      createRoundBudgetMiddleware(roundState, canvas, emit),
    ],
    checkpointer: await getCheckpointer(),
    name: o.agent.name,
    ...(interruptOn && Object.keys(interruptOn).length ? { interruptOn } : {}),
  });
  return { agent, roundState };
}

function runConfig(o: { runId: string; budget: Budget; abortSignal?: AbortSignal }): Record<string, unknown> {
  return {
    configurable: { thread_id: o.runId },
    // recursionLimit counts graph super-steps. Measured on the checkpoints of
    // runs 5cde77d5/eb73bf77: 96 = 2 boot + 15 model rounds × 6 (each round ≈
    // before_model middleware branches + model_request + after_model/tools),
    // so ×6 per round is exact for this middleware chain. RoundBudget (see
    // above) is the real stop condition — it ends the loop at writeFrom + 6
    // rounds; this graph backstop only has to never fire before that ceiling
    // (writeFrom + 6 rounds = maxSteps + 6) plus the final-answer round.
    // The old ×maxSteps+6 fired FIRST (run 5cde77d5: crash, zero sections) —
    // the +8 gives one full round of margin beyond the ceiling.
    recursionLimit: (o.budget.maxSteps + 8) * 6 + 6,
    callbacks: langfuseHandlers,
    // The kill switch (abortRun) rides this signal; the wall-clock timer
    // passes its own when a maxMs cap exists.
    ...(o.abortSignal ? { signal: o.abortSignal } : {}),
  };
}

/** Load the Langfuse handler once (async) — call at server boot. */
export async function bootTracing(): Promise<void> {
  langfuseHandlers = await langfuseCallbacks();
}

// ── The run ─────────────────────────────────────────────────────────────────

/** Compact token count for run notes — 626K / 5.0M. */
function fmtTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}K`;
}

/**
 * Chart `data` tokens resolve from structured tool results; MCP tools return
 * text/tables/images, so the server fetches the price series itself at
 * assembly (keyless Yahoo chart client — same data the old built-in tool
 * returned). Best-effort: no history = tokens stay unresolved.
 */
async function chartPreload(o: { symbol: string; source: string }): Promise<unknown[]> {
  try {
    const h = await getPriceHistory(o.symbol, "2y", o.source);
    return h ? [h] : [];
  } catch {
    return [];
  }
}

export async function runAgent(o: RunOptions): Promise<RunResult> {
  const trace: TraceEvent[] = [];
  const emit = (e: TraceEvent) => {
    trace.push(e);
    o.onEvent?.(e);
  };
  const canvas = new ReportCanvas(o.symbol);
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

  emit({ type: "phase", phase: "run", label: "Agent", detail: "One deep agent loop: gather evidence, plan with todos, write the report" });
  // The run's configured limits — the UI's used/limit gauges ("9/15 rounds ·
  // 626K/5M tokens") read this. Emitted once, never overridden by resumes.
  emit({ type: "budget", maxSteps: o.budget.maxSteps, maxTokens: o.budget.maxTokens, ...(o.budget.maxMs ? { maxMs: o.budget.maxMs } : {}) });

  const toolNames = o.tools.map((t) => t.name);
  const baseTools: StructuredTool[] = o.allowedTools.length
    ? o.tools.filter((t) => o.allowedTools.includes(t.name))
    : o.tools;
  const notify = () => o.onCanvas?.(canvas);

  // The mapper owns the live token tally the RoundBudget middleware enforces
  // against budget.maxTokens — it must exist before the agent does.
  const mapper = new TraceMapper(emit);
  const { agent, roundState } = await createRunAgent({ ...o, tools: baseTools }, toolNames, canvas, notify, () => extractSources(trace), emit, mapper.stats);

  const userPrompt = datedPrompt(
    `Analyze ${o.symbol} (${o.source}). Use the tools to gather the evidence a rigorous research report needs for ${o.symbol}.`,
  );
  const input = {
    messages: [{ role: "user" as const, content: o.prompt || userPrompt }],
    ...(o.skills.length ? { pinnedSkills: o.skills.map((s) => s.id) } : {}),
  };

  const budgetUsed = { steps: 0, tokens: 0, inputTokens: 0, peakInput: 0, toolCalls: 0 };
  let endedOnInterrupt = false;
  // Wall-clock backstop: budget.maxMs aborts the stream mid-run; the stitch
  // below keeps whatever the agent already wrote (partial run).
  const wallClock = new AbortController();
  const wallClockTimer = o.budget.maxMs ? setTimeout(() => wallClock.abort(), o.budget.maxMs) : null;
  // updates-mode chunk pump, shared by the run and its write-the-report resume.
  const consumeStream = async (stream: AsyncIterable<unknown>) => {
    for await (const chunk of stream) {
      // streamMode arrays yield [mode, data] tuples; a single mode yields raw data.
      const [mode, data] = Array.isArray(chunk) && typeof chunk[0] === "string" ? chunk : ([undefined, chunk] as const);
      if (mode !== undefined && mode !== "updates") continue;
      const interrupts = (data as Record<string, unknown>)?.["__interrupt__"];
      if (Array.isArray(interrupts) && interrupts.length) endedOnInterrupt = true;
      mapper.feed(data);
    }
  };
  let streamEnded = false;
  /** The loop died on the graph's recursion limit — the step budget ran out
   *  with the model still calling tools (run 5cde77d5). Recoverable: the
   *  write-now resume below turns the crash into a report. */
  let budgetExhausted = false;
  try {
    const stream = await agent.stream(input, runConfig({ ...o, abortSignal: o.abortSignal ?? wallClock.signal }) as never);
    await consumeStream(stream);
    streamEnded = true;
    budgetUsed.steps = mapper.stats.steps;
    budgetUsed.tokens = mapper.stats.tokens;
    budgetUsed.inputTokens = mapper.stats.inputTokens;
    budgetUsed.peakInput = mapper.stats.peakInput;
    budgetUsed.toolCalls = mapper.stats.toolCalls;
  } catch (e: any) {
    budgetExhausted = /recursion limit/i.test(String(e?.message || e));
    const stopped = !!o.abortSignal?.aborted && !wallClock.signal.aborted;
    const aborted = wallClock.signal.aborted || e?.name === "AbortError";
    emit({ type: "log", text: stopped ? "stopped by the user — keeping what was written" : aborted ? "run hit the wall-clock budget — keeping what was written" : budgetExhausted ? "🔁 The run ran out of rounds before the report was finished — resuming once to write the report from the evidence already gathered." : `agent loop crashed — ${friendlyError(e?.message || String(e))}` });
    // The recursion backstop is an expected, recovered condition now — no stack dump.
    if (!aborted && !budgetExhausted && e?.stack) console.error("[engine] crash stack:", e.stack);
  }

  // The agent ended without writing anything: one resume round-trip on the
  // same checkpointer thread, nudging it to write the report from the evidence
  // it already gathered (run eab86620 lost 8 minutes exactly here). Covers
  // BOTH the clean end and the recursion-limit crash above — run 5cde77d5's
  // twin (fb7c9427) showed the same nudge, run by hand, landing 5 sections.
  // Skipped on interrupts (the resume flow owns those), user stops, and
  // wall-clock stops.
  if (
    (streamEnded || budgetExhausted) &&
    !endedOnInterrupt &&
    !o.abortSignal?.aborted &&
    !wallClock.signal.aborted &&
    canvas.sectionCount() === 0
  ) {
    emit({ type: "log", text: "🔁 No sections were written — the harness resumes the run once with this instruction: \"Write the report NOW: call report_write once per section, one section per call, using only the evidence already gathered.\"" });
    // Fresh budget in write mode from round 1: the nudge resume exists to
    // write, and its ceiling keeps the graph limit (96 at 8 rounds) out of
    // reach — the resume of run fb7c9427 crashed on its own limit mid-write.
    roundState.rounds = 0;
    roundState.writeFrom = 1;
    roundState.ceilingAt = Math.min(o.budget.maxSteps, 8) + 2;
    try {
      const resumeStream = await agent.stream(
        { messages: [new HumanMessage(RESUME_NUDGE)] },
        runConfig({ ...o, abortSignal: o.abortSignal ?? wallClock.signal, budget: { ...o.budget, maxSteps: Math.min(o.budget.maxSteps, 8) } }) as never,
      );
      await consumeStream(resumeStream);
    } catch (e: any) {
      emit({ type: "log", text: `resume attempt crashed — ${friendlyError(e?.message || String(e))}` });
    }
  }
  if (wallClockTimer) clearTimeout(wallClockTimer);
  Object.assign(budgetUsed, mapper.stats);
  notify();

  // ── STITCH — sections land exactly as the agent wrote them. ───────────────
  canvas.setSources(extractSources(trace));
  canvas.pruneToCitedSources();
  const document = canvas.document();
  attachChartData(document, trace, undefined, await chartPreload(o));
  renderFigures(document);

  const loopErrors: string[] = [];
  if (endedOnInterrupt) loopErrors.push("run paused for human approval (interrupt) — resume with POST /analysis/:id/resume");
  if (budgetExhausted)
    loopErrors.push(
      `the run ran out of rounds (${o.budget.maxSteps} model rounds) before the report was finished — raise max model rounds for more room`,
    );
  if (roundState.tokenSpent)
    loopErrors.push(
      `the run hit its token budget (${fmtTokens(mapper.stats.inputTokens + mapper.stats.tokens)} of ${fmtTokens(o.budget.maxTokens)} in+out) and was switched to write mode — raise max_tokens if the report came out thinner than planned`,
    );

  // Completion gate — open todo items ship PARTIAL, never "completed".
  const gate: string[] = [];
  try {
    const state = (await agent.getState(runConfig(o) as any)) as { values?: { todos?: { content: string; status: string }[] } } | undefined;
    const todos = state?.values?.todos ?? [];
    const open = todos.filter((t) => t.status !== "completed");
    // The agent's own checkboxes are unreliable — models rarely tick them once
    // the write phase begins. A run ships "partial" only when fewer sections
    // landed than the plan promised.
    if (todos.length && open.length && canvas.sectionCount() < todos.length) {
      gate.push(
        `run ended before the plan was finished — ${open.length} of ${todos.length} todo(s) still open, ${canvas.sectionCount()} section(s) written — ${open
          .map((t) => t.content.slice(0, 60))
          .join("; ")}`,
      );
    }
  } catch {
    // state unreadable — skip the gate
  }

  const errors = [...loopErrors, ...gate];
  const rejectedSections = trace
    .filter((e) => e.type === "tool_result" && e.tool === "report_write" && e.status === "ok")
    .filter((e) => {
      const r = (e as any).result ?? {};
      return (r.rejected?.length ?? 0) > 0 && !(r.added > 0);
    })
    .reduce((n, e) => n + (((e as any).result?.rejected as unknown[] | undefined)?.length ?? 0), 0);
  const wroteAny = canvas.sectionCount() > 0;
  if (!wroteAny && rejectedSections) {
    errors.push(`every report_write was rejected (${rejectedSections} section(s)) — no valid section reached the canvas`);
  }
  if (!wroteAny && !errors.length) errors.push("agent finished without writing any sections");
  const salvagedSections = trace
    .filter((e) => e.type === "tool_result" && e.tool === "report_write")
    .reduce((n, e) => n + (Number((e as any).result?.salvaged) || 0), 0);
  const status: RunStatus = endedOnInterrupt
    ? "partial"
    : !wroteAny
      ? "failed"
      : rejectedSections > 0 || gate.length > 0
        ? "partial"
        : "completed";
  emit({
    type: "log",
    text: `Report stitched — ${document.sections.length} sections, ${status}${salvagedSections ? ` (${salvagedSections} section(s) auto-repaired to meet the section contract)` : ""}`,
  });

  let verdict: Verdict | null = null;
  if (o.grade !== false && wroteAny && !o.abortSignal?.aborted) {
    const digest = reportDigest(document);
    verdict = await gradeReport({ text: digest, model: o.model, abortSignal: o.abortSignal });
    emit({ type: "log", text: verdict ? `report verdict: ${verdict}` : "report verdict unavailable" });
  }

  const saveFull = shouldSaveWorkspace(o.saveWorkspace);
  const workspace = compactWorkspace(workspaceDir);
  const workspaceFull = saveFull ? compactWorkspace(workspaceDir, true) : undefined;
  o.onWorkspace?.(workspace);

  return {
    status,
    document,
    errors,
    trace,
    budgetUsed,
    canvas,
    rejectedSections,
    verdict,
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
  agent: RunProfile;
  pluginIds: string[];
  skills: HarnessSkill[];
  tools: StructuredTool[];
  template: SystemPrompt | null;
  systemPromptName?: string;
  symbol: string;
  source: string;
  /** The run's previously stitched document — its sections are restored onto
   *  the canvas so a resumed partial run keeps what was already written. */
  initialDocument?: ReportDocument | null;
  onEvent?: (event: TraceEvent) => void;
  onCanvas?: (canvas: ReportCanvas) => void;
  onWorkspace?: (snapshot: Record<string, string>) => void;
  abortSignal?: AbortSignal;
}

/** One decision per pending actionRequest, in order. */
export type ReviewDecision =
  | { type: "approve" }
  | { type: "reject"; message?: string }
  | { type: "edit"; editedAction: { name: string; args: Record<string, unknown> } }
  | { type: "respond"; message?: string };

/** Resume a paused run with human decisions — or, with no decisions, nudge an
 *  unfinished run to write its report now (the Resume button on failed runs). */
export async function resumeAgent(o: ResumeOptions, decisions?: ReviewDecision[]): Promise<RunResult> {
  const trace: TraceEvent[] = [];
  const emit = (e: TraceEvent) => {
    trace.push(e);
    o.onEvent?.(e);
  };
  const nudged = !decisions?.length;
  const initialDoc = o.initialDocument;
  const canvas = new ReportCanvas(
    o.symbol,
    initialDoc && typeof initialDoc.title === "string" ? initialDoc.title : undefined,
    initialDoc?.subtitle,
  );
  // Restore the previous attempt's sections first — a resumed partial run must
  // not ship a report that dropped what it had already written.
  if (Array.isArray(initialDoc?.sections) && initialDoc!.sections.length) {
    canvas.appendSections(initialDoc!.title?.trim() || "Report", initialDoc!.sections);
  }
  const notify = () => o.onCanvas?.(canvas);
  // The mapper's live tally feeds the resume's own token budget too.
  const mapper = new TraceMapper(emit);
  // Nudge resumes write the report: 8 rounds. HITL resumes drive to completion.
  const resumeBudget: Budget = nudged
    ? { maxSteps: 8, maxTokens: 2_000_000, cbSessions: 1, cbSessionSteps: 1 }
    : { maxSteps: 100, maxTokens: 2_000_000, cbSessions: 1, cbSessionSteps: 1 };
  const { agent, roundState } = await createRunAgent(
    {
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
      budget: resumeBudget,
      grade: false,
    },
    o.tools.map((t) => t.name),
    canvas,
    notify,
    () => extractSources(trace),
    emit,
    mapper.stats,
  );
  // A nudge resume exists to write: write mode from round 1, research tools
  // refused. The run of fb7c9427 resumed by hand crashed on its own graph
  // limit (54) mid-write — the ceiling + the raised recursionLimit in
  // runConfig keep the whole resume inside the budget it was promised.
  if (nudged) {
    roundState.writeFrom = 1;
    roundState.ceilingAt = resumeBudget.maxSteps + 2;
  }
  emit({
    type: "phase",
    phase: "run",
    label: "Resumed",
    detail: nudged ? "Continuing the run — writing the report from the evidence gathered" : "Human decisions applied — continuing the run",
  });
  emit({
    type: "log",
    text: nudged
      ? "▶️ Resumed by the user — the agent continues with this instruction: \"Write the report NOW: call report_write once per section, one section per call, using only the evidence already gathered.\""
      : `▶️ Resumed by the user — ${decisions!.length} human decision(s) applied, the run continues.`,
  });
  const resumeInput: unknown = nudged
    ? { messages: [new HumanMessage(RESUME_NUDGE)] }
    : new Command({ resume: { decisions } });
  try {
    const stream = await agent.stream(resumeInput as never, runConfig({ ...o, runId: o.runId, budget: resumeBudget }) as never);
    for await (const chunk of stream) {
      mapper.feed(chunk);
    }
  } catch (e: any) {
    emit({ type: "log", text: `resume crashed — ${friendlyError(e?.message || String(e))}` });
  }
  notify();

  canvas.setSources(extractSources(trace));
  canvas.pruneToCitedSources();
  const document = canvas.document();
  attachChartData(document, trace, undefined, await chartPreload(o));
  renderFigures(document);

  const wroteAny = canvas.sectionCount() > 0;
  const status: RunStatus = !wroteAny ? "failed" : "completed";
  const workspace = compactWorkspace(runWorkspaceDir(o.runId));
  o.onWorkspace?.(workspace);
  emit({ type: "log", text: `Report stitched — ${document.sections.length} sections, ${status}` });
  return {
    status,
    document,
    errors: wroteAny ? [] : ["resumed run wrote no sections"],
    trace,
    budgetUsed: mapper.stats,
    canvas,
    rejectedSections: 0,
    verdict: null,
    workspace,
  };
}

// Keep the helpers the old barrel exported (same vocabulary, deepagents loop).
export { validateComposed, countCharts, sectionHeadings, allBlocks };
