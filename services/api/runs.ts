/**
 * Run orchestration: one place that knows how to execute a harness agent
 * against a symbol and persist the run into `analysis_runs`.
 *
 * Shared by POST /analysis (fire-and-forget) and POST /harness/agents/:id/run
 * (synchronous). index.ts owns HTTP; this module owns the run lifecycle:
 * compile → tools → key/model fallback loop → throttled snapshots → persist.
 * Interrupts pause the run row (RUNNING + note); POST /analysis/:id/resume
 * applies decisions via resumeAgent.
 */

import { randomUUID } from "node:crypto";
import { keyPool } from "./keypool.js";
import { getGroup, GROUP_KEY } from "../shared/taxonomy.js";
import { fetchUserKeys } from "./provision.js";
import { runMcpEntries, defaultMcpEnabled, mcpKeyContext } from "./mcp.js";
import { log } from "../shared/log.js";
import { getModels } from "./models.js";
import type { TraceEvent } from "../harness/types.js";
import type { TraceRowEvent } from "../harness/trace.js";
import { TraceCollector } from "../harness/trace.js";
import { resolveAgentCardForRun, cardToRunInputs } from "../harness/agents/store.js";
import { formatRunInputs, validateRunInputs, type AgentCard } from "../harness/agents/schema.js";
import { renderPrompt } from "../harness/agents/promptFiles.js";
import { workflowPrompt } from "../workflows/prompts.js";

/** The assignment a run opens with: an explicit override, else a prompt per
 *  agent type (agents/prompts/<type>.md), plus whatever the form handed it.
 *  Fresh runs and resumes share it, so a re-anchored task is never a
 *  different document than the original. */
function composeAssignment(o: {
  promptOverride?: string;
  /** Task prompt doc (agents/prompts/) — the def's way of picking a prompt
   *  that isn't its type's. Absent = the card type's own doc. */
  promptFile?: string;
  cardType?: string | undefined;
  symbol: string;
  source: string;
  skill: string;
  group: ReturnType<typeof getGroup>;
  inputs: Record<string, string> | null | undefined;
  /** Appended after the inputs — portfolio context, chat history. Override
   *  replaces the whole thing, matching the old `||` short-circuit. */
  tail?: string;
}): string {
  if (o.promptOverride) return o.promptOverride;
  return (
    renderPrompt(o.promptFile || o.cardType || "", {
      symbol: o.symbol,
      source: o.source,
      skill: o.skill,
      group: o.group ? "1" : "",
      level: o.group?.level.replace(/_/g, " "),
      name: o.group?.name,
      count: o.group?.count,
      key: o.group?.key,
    }) +
    formatRunInputs(o.cardType, o.inputs) +
    (o.tail ?? "")
  );
}
import {
  insertRunRow,
  updateRunRow,
  getRunRow,
  getPortfolioRow,
  listChatMessageRows,
  updateChatMessageRow,
  touchChatSessionRow,
  type PortfolioRow,
  type ChatMessageRow,
} from "../db/repo.js";
import { harnessStore } from "../db/harness-store.js";
import {
  getPlugin,
  pluginSkillIds,
  pluginsForSkills,
  selectRunSkills,
  compileAgent,
  clampBudget,
  runAgent,
  resumeAgent,
  buildModel,
  buildRunTools,
  type ToolSourcesConfig,
  loadRunFileConfig,
  resolveRunConfig,
  getSystemPrompt,
  gradeReport,
  portfolioFactsFor,
  isFastQuestion,
  RETRYABLE_ERROR,
  type Budget,
  type RunResult,
  type ResumeOptions,
  type ReviewDecision,
  type RunProfile,
  type SystemPrompt,
  type TraceEvent as HarnessTraceEvent,
  type Verdict,
} from "../harness/index.js";
import { bootTracing } from "../harness/index.js";

// Tracing loads once at import time (no-op without env keys).
void bootTracing();

/** The provider's cheapest-looking model (titler-style side calls want small);
 *  falls back to the given model when nothing cheap is listed. */
function pickSmallModel(provider: string, fallback: string): string {
  const ids = getModels().filter((m) => m.id.split("/")[0] === provider).map((m) => m.id);
  return ids.find((id) => /mini|flash|haiku|nano|small|lite/i.test(id.split("/")[1] ?? "")) ?? fallback;
}

/** Verdict AFTER the report is already persisted — the titler pattern: one
 *  background call on the provider's smallest model, off the critical path.
 *  Fire-and-forget; failures only cost the badge. Returns the verdict (null
 *  on any failure) so callers can await the same grading themselves. */
async function gradeInBackground(markdown: string, modelId: string, llmKeys: Record<string, string>, runId: string): Promise<Verdict | null> {
  try {
    const id = pickSmallModel(keyPool.modelProvider(modelId), modelId);
    const { apiKey } = keyPool.pickKey(id, llmKeys);
    const verdict = await gradeReport({ text: markdown, model: buildModel(id, llmKeys as LlmKeys, apiKey) });
    if (!verdict) return null;
    await updateRunRow(runId, { report: { markdown, verdict } }).catch((e: any) =>
      log.warn("harness", `background verdict failed for run ${runId}: ${e?.message || e}`),
    );
    return verdict;
  } catch (e: any) {
    log.warn("harness", `background verdict error for run ${runId}: ${e?.message || e}`);
    return null;
  }
}

// buildModel rides the harness barrel import above; LlmKeys is a type.
import type { LlmKeys } from "../harness/model.js";

export interface HarnessRunResult {
  status: string;
  /** The agent's report markdown ("" when the run wrote none). */
  report: string;
  errors: string[];
  verdict?: Verdict | null;
  runId: string;
}

/** Harness event list → the snake_case trace persisted with the run. */
export function toLegacyTrace(events: HarnessTraceEvent[]): TraceRowEvent[] {
  return events.map((e: any, i: number) => ({
    seq: i + 1,
    ts: Date.now() + i,
    type: e.type,
    key: e.taskId ?? e.tool ?? e.type,
    ...serverTraceFields(e),
  }));
}

/**
 * Final trace row carrying the run's LLM token tally — the mapper collects
 * usage_metadata that would otherwise die with the process (the run table has
 * no token columns). RunMetadata reads it to feed the cost meter and the
 * tokens-in/out rows.
 */
function usageTraceEvent(stats: { inputTokens?: number; tokens?: number; peakInput?: number; lastInput?: number; toolCalls?: number; steps?: number; userMessages?: number }): TraceRowEvent {
  return {
    seq: Number.MAX_SAFE_INTEGER,
    ts: Date.now(),
    type: "usage",
    key: "usage",
    value: {
      tokens_in: Math.max(0, Math.round(stats.inputTokens ?? 0)),
      tokens_out: Math.max(0, Math.round(stats.tokens ?? 0)),
      peak_input: Math.max(0, Math.round(stats.peakInput ?? 0)),
      last_input: Math.max(0, Math.round(stats.lastInput ?? 0)),
      tool_calls: Math.max(0, Math.round(stats.toolCalls ?? 0)),
      // Model rounds — RunMetadata shows them beside the tool-call count.
      steps: Math.max(0, Math.round(stats.steps ?? 0)),
      user_messages: Math.max(0, Math.round(stats.userMessages ?? 0)),
    },
  };
}

/** Harness loop/canvas event → the snake_case fields every UI trace consumer reads. */
function serverTraceFields(e: any): Omit<TraceRowEvent, "seq" | "ts" | "type" | "key"> {
  if (e.type === "usage") {
    return {
      value: {
        tokens_in: Math.max(0, Math.round(e.tokensIn ?? 0)),
        tokens_out: Math.max(0, Math.round(e.tokensOut ?? 0)),
        total_in: Math.max(0, Math.round(e.totalIn ?? 0)),
        peak_input: Math.max(0, Math.round(e.peakInput ?? 0)),
        last_input: Math.max(0, Math.round(e.lastInput ?? 0)),
        steps: Math.max(0, Math.round(e.steps ?? 0)),
        tool_calls: Math.max(0, Math.round(e.toolCalls ?? 0)),
      },
    };
  }
  if (e.type === "budget") {
    return {
      value: {
        max_steps: Math.max(0, Math.round(e.maxSteps ?? 0)),
        ...(e.maxMs ? { max_ms: Math.max(0, Math.round(e.maxMs)) } : {}),
        ...(e.contextLimit ? { context_limit: Math.max(0, Math.round(e.contextLimit)) } : {}),
        ...(e.maxOutput ? { max_output: Math.max(0, Math.round(e.maxOutput)) } : {}),
      },
    };
  }
  return {
    text: e.text,
    tool: e.tool,
    tool_call_id: e.toolCallId,
    args: e.args,
    result: e.result,
    status: e.status === "ok" ? "OK" : e.status === "error" ? "ERR" : e.status,
    duration_ms: e.durationMs,
    score: e.score,
    summary: e.summary,
    error: e.error,
    phase: e.phase,
    label: e.label,
  };
}

interface RunHarnessOptions {
  existingRunId?: string;
  promptOverride?: string;
  /** Selected plugins — their skill routes mount for the run. */
  pluginIds?: string[];
  /** Explicit skill selection (New Run's checkboxes); absent = every skill
   *  of the selected plugins. */
  skillIds?: string[];
  /** Per-run MCP allowlist (server names); absent = every configured source. */
  mcpEnabled?: string[];
  /** Off = the run gets no yfinance tools. Absent/true = default toolbox on. */
  yahooEnabled?: boolean;
  budgetOverride?: { maxSteps?: number };
  /** The agent card this run rides — resolved by startAnalysisRun. */
  agentCard?: AgentCard;
  /** The run's per-type inputs (already validated by startAnalysisRun) —
   *  appended to the prompt so the agent knows what it was handed. */
  inputs?: Record<string, string> | null;
  /** Prior turns of a portfolio chat, pre-formatted and capped by the API —
   *  appended after the portfolio block so a follow-up reads as a thread. */
  history?: string;
  /** Failure text from the attempt this run replaces — Retry clears the row's
   *  error, so it is carried here and re-published with the final notes. */
  priorError?: string;
  /** Extra research context appended after the composed prompt (a chained
   *  workflow agent hands its predecessor's report along). */
  extraContext?: string;
  /** Workflow agent runs ride chat mode: no report contract, the answer comes
   *  back as the run's final message (see harness RunOptions.mode). */
  mode?: "analysis" | "chat";
  /** Task prompt doc (agents/prompts/) — absent = a prompt per agent type
   *  (agents/prompts/<type>.md). */
  promptFile?: string;
}

/** Agent-card max_retry_limit → the model client's retry ladder (langchain
 *  withRetry). Absent = the client's own default. */
function withMaxRetries<T>(model: T, maxRetries?: number): T {
  if (maxRetries == null) return model;
  return (model as any).withRetry({ maxRetries }) as T;
}

/** Display label for a plugin selection (raw ids as the fallback). */
export function pluginLabel(pluginIds: string[]): string {
  return pluginIds.map((id) => getPlugin(id, harnessStore)?.display_name ?? id).filter(Boolean).join(", ");
}

/** The compile profile for a run: name + the run's chosen skills — an exact
 *  selection when one was stored (New Run's checkboxes), else every skill of
 *  the selected plugins (legacy rows fall back to their stored skill ids). */
function compileProfile(pluginIds: string[], label: string, selected?: string[] | null) {
  const ids = selected?.length
    ? [...new Set(selected)]
    : [...new Set(pluginIds.flatMap((p) => pluginSkillIds(p)))];
  return { name: label, skillIds: ids, allowedTools: [] as string[], budget: clampBudget({}) };
}

/** In-process kill switch: runId → the live agent stream. `settled` resolves
 *  when the run's final write lands, so a cancel response means the row
 *  already reflects the stop. */
interface LiveRun {
  ctrl: AbortController;
  settled: Promise<void>;
  finish: () => void;
}
const runAborts = new Map<string, LiveRun>();

/** Abort the in-process run (bounded wait for its final write). False when
 *  nothing is live for that id — stale rows get flipped by the caller. */
export async function abortRun(runId: string): Promise<boolean> {
  const live = runAborts.get(runId);
  if (!live) return false;
  live.ctrl.abort();
  await Promise.race([live.settled, new Promise((r) => setTimeout(r, 8000).unref?.())]);
  return true;
}

/**
 * Run a plugin-powered analysis against a symbol: compile the profile, wire
 * the data tools (websearch + MCP data tools, per-run enabled set), execute
 * the deepagents loop with key/model fallback, persist the run, and return
 * the typed document.
 */
/** Group keys ride the same `symbol` field — detect and resolve them once
 *  (GROUP_KEY lives in taxonomy.ts, shared with the prompt preview). */

export async function runHarnessSymbol(
  userId: string,
  symbol: string,
  source: string,
  requestedModel?: string,
  requestedSystemPrompt?: string,
  o: RunHarnessOptions = {},
): Promise<HarnessRunResult | null> {
  const t0 = Date.now();
  // Register the kill switch before ANY async setup — a cancel that lands
  // during key fetch / tool build must still find the entry.
  const runId = o.existingRunId ?? randomUUID();
  const abort = new AbortController();
  let markSettled!: () => void;
  const settled = new Promise<void>((resolve) => {
    markSettled = resolve;
  });
  // Every exit path funnels through finish(): drop the entry, then let an
  // awaiting cancel endpoint read the final row.
  const finish = () => {
    runAborts.delete(runId);
    markSettled();
  };
  runAborts.set(runId, { ctrl: abort, settled, finish });
  const pluginIds = o.pluginIds ?? [];
  // The card's saved settings fill in what the request didn't specify —
  // explicit values (request args) always win over the card.
  const cardInputs = o.agentCard ? cardToRunInputs(o.agentCard) : null;
  const label = o.agentCard?.name || pluginLabel(pluginIds) || "Run";
  const profile = compileProfile(pluginIds, label, o.skillIds);
  if (cardInputs?.tools.length) profile.allowedTools = cardInputs.tools;

  // A sector/industry run: `symbol` is a taxonomy key — resolve the group so
  // the prompt reads naturally and the agent gets pointed at list_constituents.
  const group = GROUP_KEY.test(symbol) ? getGroup(symbol) : null;

  // A run handed a portfolio (the portfolio-manager type) rides its full
  // context and history — resolved once here, where every entry point
  // (form, portfolio page, schedule) composes its prompt.
  const portfolioBlock = await portfolioContextBlock(userId, o.inputs);

  // The named prompt (explicit request) picks the base doc; the card's
  // free-text instructions always ride as their own section — AGENTS.md
  // ships with every agent either way.
  const systemPrompt = requestedSystemPrompt || undefined;
  const template: SystemPrompt | null = getSystemPrompt(systemPrompt || "");
  const compiled = compileAgent(userId, profile, {
    template,
    vars: {
      symbol,
      title: group?.name ?? symbol,
      date: new Date().toISOString().slice(0, 10),
      source,
      agent: label,
      entity_kind: group ? group.level : "stock",
      entity_name: group?.name ?? symbol,
    },
  });
  const { llmKeys, prefs } = await fetchUserKeys(userId);
  // Precedence: request override > card's llm (unless "default_llm") > the
  // key pool's quota-aware default. harness.config.json's model is CLI-only —
  // resolveRunConfig defaults it to a fixed id, so honoring it here would pin
  // every API run (and break keyless/custom-provider users).
  let modelId = requestedModel || cardInputs?.model || keyPool.getDefaultModel(llmKeys);
  const { config: cliCfg } = loadRunFileConfig();
  const resolved = resolveRunConfig(process.env, cliCfg);
  // Precedence: request override > HARNESS_* env / harness.config.json > built-ins.
  // compileProfile's budget IS the built-ins (clampBudget({})), so it goes first
  // and must not shadow the config file — that field was silently dead before.
  const budget: Budget = clampBudget({ ...compiled.budget, ...resolved.budget, ...o.budgetOverride });
  // Wall-clock backstop: maxMs is off by default (DEFAULT_BUDGET.maxMs is
  // undefined) — a run ends on the wall clock only when one is configured.
  // Otherwise it ends on the step budget or the workspace kill switch
  // (abortRun). Runs end silently: the model is never told a round or time
  // budget exists, because narrating one invites it to burn turns.
  // Settings → MCP: the user's own servers join the toolbox, the ones they
  // switched off drop out of the default allowlist.
  const mcpEntries = runMcpEntries(resolved.tools?.mcp ?? [], prefs);
  const toolsCfg: ToolSourcesConfig = { ...(resolved.tools ?? {}), mcp: mcpEntries };
  const mcpEnabled = o.mcpEnabled ?? defaultMcpEnabled(mcpEntries, prefs);

  // Live trace: every loop event is published to the SSE hub while the run is
  // going, and a throttled copy is persisted so a restart doesn't blank the panel.
  const collector = new TraceCollector(runId, async (events) => {
    try {
      await updateRunRow(runId, { trace: events });
    } catch {
      // trace persistence is best-effort; the final write is authoritative
    }
  });

  // Throttled report + workspace snapshots mid-run (UI polls GET /analysis/:id).
  let lastReportFlush = 0;
  const flushReport = async (markdown: string, force = false) => {
    const now = Date.now();
    if (!force && now - lastReportFlush < 3000) return;
    lastReportFlush = now;
    try {
      await updateRunRow(runId, { report: { markdown } });
    } catch (e: any) {
      log.warn("harness", `report snapshot failed for run ${runId}: ${e?.message || e}`);
    }
  };
  let lastWorkspaceFlush = 0;
  const flushWorkspace = async (snapshot: Record<string, string>, force = false) => {
    const now = Date.now();
    if (!force && now - lastWorkspaceFlush < 5000) return;
    lastWorkspaceFlush = now;
    try {
      await updateRunRow(runId, { workspace: snapshot });
    } catch (e: any) {
      log.warn("harness", `workspace snapshot failed for run ${runId}: ${e?.message || e}`);
    }
  };

  // Transient provider failures must not kill the run: rotate to a fresh key,
  // and if the provider stays exhausted, fall back to another model.
  let result: RunResult | undefined;
  let lastError: any;
  // MCP sources that could not connect — the run continues without them and
  // says so (trace log + run notes).
  let toolsSkipped: string[] = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const provider = keyPool.modelProvider(modelId);
    const { apiKey, keyRef } = keyPool.pickKey(modelId, llmKeys);
    try {
      // Re-run of an existing row: restore its workspace so the agent resumes
      // research instead of starting from nothing.
      let initialWorkspace: Record<string, string> | undefined;
      if (o.existingRunId) {
        try {
          const row = await getRunRow(userId, o.existingRunId, { workspace: true });
          initialWorkspace = (row?.workspace as Record<string, string> | null) ?? undefined;
        } catch {
          // row unreadable — run fresh
        }
      }
      const { tools, close, skipped } = await buildRunTools(toolsCfg, process.env, {
        symbol,
        source,
        // Per-server credentials for keyFrom entries (custom MCP keys) and the
        // web-search provider's key + pin (absent pin → auto-detect; no key at
        // all → web_search is omitted and the navbar flags setup).
        ...mcpKeyContext(mcpEntries, llmKeys),
        webProvider: prefs.web_search_provider || undefined,
        webKeys: llmKeys,
        mcpEnabled,
        yahooEnabled: o.yahooEnabled,
      });
      toolsSkipped = skipped;
      try {
      result = await runAgent({
        runId,
        userId,
        model: withMaxRetries(buildModel(modelId, llmKeys as LlmKeys, apiKey), cardInputs?.maxRetryLimit),
        modelId,
        agent: { name: label },
        pluginIds,
        skills: compiled.skills,
        allowedTools: compiled.allowedTools,
        tools,
        template: compiled.template,
        systemPromptName: systemPrompt,
        // The report contract lives in workflows/prompts/report-writer.md
        // (AGENTS.md no longer carries it — research agents stay compile-free).
        instructions: [cardInputs?.instructions, workflowPrompt("report-writer")].filter(Boolean).join("\n\n"),
        symbol,
        source,
        // The prompt the agent opens with: the type's own objective, plus
        // whatever the form handed it (screen criteria, region, portfolio…).
        prompt:
          composeAssignment({
            promptOverride: o.promptOverride,
            promptFile: o.promptFile,
            cardType: o.agentCard?.type,
            symbol,
            source,
            skill: compiled.skills[0]?.id ?? "the assigned skill",
            group,
            inputs: o.inputs,
            tail: portfolioBlock + historyBlock(o.history),
          }) + (o.extraContext ? `\n\n${o.extraContext}` : ""),
        budget,
        mode: o.mode,
        // Agent-card knobs — absent fields keep deepagents' own defaults.
        ...(cardInputs?.permissions.length ? { permissions: cardInputs.permissions } : {}),
        ...(cardInputs?.subagents.length ? { subagents: cardInputs.subagents } : {}),
        ...(cardInputs?.maxRpm ? { maxRpm: cardInputs.maxRpm } : {}),
        allowCodeExecution: cardInputs?.allowCodeExecution ?? true,
        todoList: cardInputs?.todoList ?? true,
        abortSignal: abort.signal,
        initialWorkspace,
        onEvent: (e) => {
          const ev = e as any;
          collector.push(ev.type, ev.taskId ?? ev.tool ?? ev.type, serverTraceFields(ev));
        },
        onReport: (markdown) => {
          void flushReport(markdown);
        },
        onWorkspace: (snapshot) => {
          void flushWorkspace(snapshot);
        },
      });
      } finally {
        await close();
      }
      keyPool.recordUsage({ provider, keyRef, modelId, requests: 1, tokensOut: result.budgetUsed.tokens });
      break;
    } catch (e: any) {
      lastError = e;
      const msg = String(e?.message || e);
      if (attempt >= 3 || !RETRYABLE_ERROR.test(msg)) {
        finish();
        throw e;
      }
      keyPool.markFailure(provider, keyRef);
      const next = keyPool.getDefaultModel(llmKeys);
      log.warn("harness", `run ${runId} attempt ${attempt}/3 failed on ${modelId}: ${msg} — falling back to ${next || "same model"}`);
      if (next && next !== modelId) {
        // Never switch models silently: say it on the live trace and record the
        // model that actually ran (Retry/resume reuse row.model).
        collector.push("log", "model", { text: `Model ${modelId} failed — continuing on ${next}` });
        await updateRunRow(runId, { model: next }).catch(() => {});
        modelId = next;
      }
      await new Promise((r) => setTimeout(r, 750 * attempt));
    }
    // `close()` is called in the inner finally above once tools are built;
    // there is no close to call if buildRunTools itself threw.
  }
  if (!result) {
    finish();
    throw lastError;
  }
  if (toolsSkipped.length) {
    collector.push("log", "mcp", {
      text: `Data source${toolsSkipped.length === 1 ? "" : "s"} unavailable — continuing without ${toolsSkipped.join(", ")}`,
    });
  }
  await collector.flush().catch(() => {});
  await flushReport(result.report, true).catch(() => {});

  // A "partial" run is still a renderable report — COMPLETED with notes, not
  // ERROR. A run paused on an interrupt stays RUNNING (resume continues it);
  // only a run that produced nothing is ERROR.
  const paused = !!result.pendingInterrupt;
  // The kill switch wins: a stop the user asked for is final — ship whatever
  // was written, but never resurrect the row back to COMPLETED/ERROR.
  const stopped = abort.signal.aborted || (await getRunRow(userId, runId))?.status === "CANCELED";
  const legacyStatus = result.status === "failed" ? "ERROR" : "COMPLETED";
  const notes = [...result.errors];
  if (result.status === "failed") notes.unshift("run produced no report");
  if (toolsSkipped.length) notes.push(`unavailable data sources: ${toolsSkipped.join(", ")} — the run continued without them`);
  if (o.priorError?.trim()) notes.push(`previous attempt: ${o.priorError.replace(/\s+/g, " ").trim()}`);
  const payload = {
    status: stopped ? "CANCELED" : paused ? "RUNNING" : legacyStatus,
    symbol,
    // share_name deliberately absent: the update path must not clobber the
    // real company name stored at insert with the bare symbol.
    agent_name: label,
    model: modelId,
    source,
    report: { markdown: result.report },
    trace: [...toLegacyTrace(result.trace), usageTraceEvent(result.budgetUsed)],
    tokens_in: Math.max(0, Math.round(result.budgetUsed?.inputTokens ?? 0)),
    tokens_out: Math.max(0, Math.round(result.budgetUsed?.tokens ?? 0)),
    workspace: result.workspace,
    duration: Math.round((Date.now() - t0) / 1000),
    error: stopped ? "Canceled by the user." : notes.length ? notes.join("\n") : null,
    updated_at: new Date().toISOString(),
  };
  if (o.existingRunId) {
    try {
      await updateRunRow(o.existingRunId, payload);
    } catch (e: any) {
      log.warn("harness", `final run write failed for ${o.existingRunId}: ${e?.message || e}`);
    }
    if (result.status !== "failed" && !paused && !stopped) void gradeInBackground(result.report, modelId, llmKeys, o.existingRunId);
    finish();
    return { status: paused ? "paused" : result.status, report: result.report, errors: result.errors, verdict: null, runId: o.existingRunId };
  }
  const row: Record<string, any> = {
    id: runId,
    user_id: userId,
    ...payload,
    share_name: symbol, // insert path only — updates keep the stored name
    plugin_ids: pluginIds,
    skill_ids: compiled.skills.map((s) => s.id),
    mcp_enabled: o.mcpEnabled ?? null,
    yahoo_enabled: o.yahooEnabled == null ? null : o.yahooEnabled ? 1 : 0,
    system_prompt: systemPrompt ?? null,
    created_at: new Date().toISOString(),
  };
  try {
    await insertRunRow(row);
  } catch (e: any) {
    finish();
    throw new Error(`run persist failed: ${e?.message || e}`);
  }
  if (result.status !== "failed" && !paused && !stopped) void gradeInBackground(result.report, modelId, llmKeys, runId);
  finish();
  return { status: paused ? "paused" : result.status, report: result.report, errors: result.errors, verdict: null, runId };
}

/** Resume a paused (interrupted) run with human decisions. */
export async function resumePausedRun(
  userId: string,
  runId: string,
  decisions: ReviewDecision[],
): Promise<HarnessRunResult | null> {
  return resumeRun(userId, runId, decisions);
}

/** Resume a failed/canceled run WITHOUT decisions — the result page's Resume
 *  button. The agent gets one bounded "write the report now" round on the same
 *  checkpointer thread; evidence already gathered and sections already written
 *  are kept. Sentinels: "missing" (no row), "running" (still live or paused on
 *  an interrupt — that row resumes through the decisions flow), "started". */
export async function resumeUnfinishedRun(
  userId: string,
  runId: string,
): Promise<"missing" | "running" | "started"> {
  const row = await getRunRow(userId, runId);
  if (!row) return "missing";
  if (String(row.status || "") === "RUNNING") return "running";
  // Flip to RUNNING before launching so a second click hits the 409 while the
  // resume is in flight; the UI polls the row like a fresh run.
  await updateRunRow(runId, { status: "RUNNING", updated_at: new Date().toISOString() });
  void resumeRun(userId, runId, undefined).catch(async (e: any) => {
    console.error(`resume run ${runId} failed:`, e);
    await updateRunRow(runId, { status: "ERROR", error: e?.message || "resume failed" }).catch(() => {});
  });
  return "started";
}

/** Shared resume path: rebuild the toolbox + agent on the run's checkpointer
 *  thread, then apply human decisions (interrupt resumes) or send the
 *  write-the-report nudge (unfinished resumes), and persist the stitch. */
async function resumeRun(
  userId: string,
  runId: string,
  decisions?: ReviewDecision[],
): Promise<HarnessRunResult | null> {
  const nudged = !decisions?.length;
  const row = await getRunRow(userId, runId);
  if (!row) return null;
  const symbol = String(row.symbol ?? "");
  const source = String(row.source ?? "SEC");
  const systemPrompt = (row.system_prompt as string | null) ?? undefined;
  // Plugin selection is persisted on the row; rows from before plugins fall
  // back to their skill_ids (and the stored label for display continuity).
  const pluginIds = row.plugin_ids?.length ? row.plugin_ids : pluginsForSkills(row.skill_ids ?? []);
  const label = String(row.agent_name ?? "") || pluginLabel(pluginIds) || "Run";
  const profile = compileProfile(pluginIds, label, row.skill_ids);
  // The run's agent card — same resolution as a fresh run (missing/corrupt →
  // default), so resumes keep the card's tools/prompt/knobs.
  const card = await resolveAgentCardForRun(userId, String(row.agent_id ?? ""), harnessStore);
  const cardInputs = cardToRunInputs(card);
  if (cardInputs.tools.length) profile.allowedTools = cardInputs.tools;

  const { llmKeys, prefs } = await fetchUserKeys(userId);
  const modelId = (row.model as string) || keyPool.getDefaultModel(llmKeys);
  const { apiKey } = keyPool.pickKey(modelId, llmKeys);
  const template: SystemPrompt | null = getSystemPrompt(systemPrompt || "");
  const compiled = compileAgent(userId, profile, { template });
  const { config: cliCfg } = loadRunFileConfig();
  const resolved = resolveRunConfig(process.env, cliCfg);
  // Resumes ride the run's configured budget — same precedence as a fresh run.
  const budget: Budget = clampBudget(resolved.budget);
  const mcpEntries = runMcpEntries(resolved.tools?.mcp ?? [], prefs);
  const toolsCfg: ToolSourcesConfig = { ...(resolved.tools ?? {}), mcp: mcpEntries };
  const { tools, close, skipped } = await buildRunTools(toolsCfg, process.env, {
    symbol,
    source,
    ...mcpKeyContext(mcpEntries, llmKeys),
    webProvider: prefs.web_search_provider || undefined,
    webKeys: llmKeys,
    mcpEnabled: row.mcp_enabled ?? defaultMcpEnabled(mcpEntries, prefs),
    yahooEnabled: row.yahoo_enabled == null ? undefined : row.yahoo_enabled !== 0,
  });
  if (skipped.length) {
    log.warn("harness", `resume ${runId} continuing without: ${skipped.join(", ")}`);
  }

  const collector = new TraceCollector(runId, async (events) => {
    try {
      await updateRunRow(runId, { trace: events });
    } catch {}
  });

  // Throttled report snapshots mid-resume (same as the fresh-run path).
  let lastReportFlush = 0;
  const flushReport = async (markdown: string) => {
    const now = Date.now();
    if (now - lastReportFlush < 3000) return;
    lastReportFlush = now;
    try {
      await updateRunRow(runId, { report: { markdown } });
    } catch {}
  };

  const t0 = Date.now();
  let result: Awaited<ReturnType<typeof resumeAgent>>;
  try {
  result = await resumeAgent(
    {
      runId,
      userId,
      model: withMaxRetries(buildModel(modelId, llmKeys as LlmKeys, apiKey), cardInputs.maxRetryLimit),
      modelId,
      agent: { name: label },
      pluginIds,
      skills: compiled.skills,
      tools,
      ...(cardInputs.tools.length ? { allowedTools: cardInputs.tools } : {}),
      template: compiled.template,
      systemPromptName: systemPrompt ?? undefined,
      // The report contract lives in workflows/prompts/report-writer.md
      // (AGENTS.md no longer carries it — research agents stay compile-free).
      instructions: [cardInputs.instructions, workflowPrompt("report-writer")].filter(Boolean).join("\n\n"),
      symbol,
      source,
      // Re-anchor the assignment: the thread may have summarized its task
      // away, and a resume needs the SAME document the run opened with.
      task: composeAssignment({
        cardType: card.type,
        symbol,
        source,
        skill: compiled.skills[0]?.id ?? "the assigned skill",
        group: GROUP_KEY.test(symbol) ? getGroup(symbol) : null,
        inputs: (row.inputs as Record<string, string> | null) ?? null,
      }),
      budget,
      // Agent-card knobs — absent fields keep deepagents' own defaults.
      ...(cardInputs.permissions.length ? { permissions: cardInputs.permissions } : {}),
      ...(cardInputs.subagents.length ? { subagents: cardInputs.subagents } : {}),
      ...(cardInputs.maxRpm ? { maxRpm: cardInputs.maxRpm } : {}),
      allowCodeExecution: cardInputs.allowCodeExecution,
      todoList: cardInputs.todoList,
      onEvent: (e) => {
        const ev = e as any;
        collector.push(ev.type, ev.taskId ?? ev.tool ?? ev.type, serverTraceFields(ev));
      },
      onReport: (markdown) => {
        void flushReport(markdown);
      },
    } satisfies ResumeOptions & { onEvent: (e: HarnessTraceEvent) => void },
    decisions,
  );
  } finally {
    await close();
  }
  await collector.flush().catch(() => {});

  // A nudge resume keeps the run's earlier timeline ahead of the new events so
  // the workspace still tells the whole story; an interrupt resume starts its
  // trace at the decision point (existing behavior).
  const priorTrace = nudged && Array.isArray(row.trace) ? row.trace : [];
  const legacyStatus = result.status === "failed" ? "ERROR" : "COMPLETED";
  await updateRunRow(runId, {
    status: legacyStatus,
    report: { markdown: result.report },
    trace: [...priorTrace, ...toLegacyTrace(result.trace), usageTraceEvent(result.budgetUsed)],
    // A resume adds its own segment's tally to whatever the run already spent.
    tokens_in: Math.max(0, Math.round(Number(row?.tokens_in) || 0) + Math.round(result.budgetUsed?.inputTokens ?? 0)),
    tokens_out: Math.max(0, Math.round(Number(row?.tokens_out) || 0) + Math.round(result.budgetUsed?.tokens ?? 0)),
    workspace: result.workspace,
    duration: Math.round((Date.now() - t0) / 1000),
    error: result.errors.length ? result.errors.join("\n") : null,
    updated_at: new Date().toISOString(),
  }).catch((e: any) => log.warn("harness", `resume persist failed for ${runId}: ${e?.message || e}`));
  if (result.status !== "failed") void gradeInBackground(result.report, modelId, llmKeys, runId);
  return { status: result.status, report: result.report, errors: result.errors, verdict: null, runId };
}

export interface StartAnalysisRunOpts {
  userId: string;
  symbol: string;
  /** Company display name ("NVIDIA") — stored as share_name so list search can match it. */
  shareName?: string;
  source: string;
  /** Selected plugins (the UI requires ≥1). */
  pluginIds?: string[];
  /** Legacy skill ids — used to derive plugins when pluginIds is absent and
   *  kept on the row for display. */
  skillIds?: string[];
  /** Per-run MCP allowlist (server names); absent = all configured. */
  mcpEnabled?: string[];
  /** Off = the run starts without the yfinance toolbox. Absent = on. */
  yahooEnabled?: boolean;
  model?: string;
  systemPrompt?: string;
  prompt?: string;
  /** The New Run form's per-type inputs, keyed by the spec's `key`. Absent =
   *  nothing to validate (legacy payloads carry none); null = the
   *  caller already stored a validated set. */
  inputs?: Record<string, unknown> | null;
  budget?: { maxSteps?: number };
  /** Prior turns of a portfolio chat (pre-formatted text) — rides the prompt
   *  as a thread. Capped at 8 KB by the API. */
  history?: string;
  /** The agent card to ride — absent = the built-in default agent. */
  agentId?: string;
  /** Watchlist batch this run belongs to — drives the batch progress bars. */
  batchId?: string;
  /** Workflow run this run is a step of — the research table's "Workflow →". */
  workflowRunId?: string;
  /** Predecessor research appended after the prompt (chained workflow agents). */
  extraContext?: string;
  /** Workflow agent runs ride chat mode (no report contract; the final
   *  message is the run's report — see harness RunOptions.mode). */
  mode?: "analysis" | "chat";
  /** Task prompt doc (agents/prompts/) — absent = a prompt per agent type. */
  promptFile?: string;
  /** Completion signal for schedulers: null when the run finishes, the error
   *  when it dies — with the run id either way. Fires once. */
  onDone?: (err: Error | null, runId?: string) => void;
}

/** A run handed a portfolio (the portfolio-manager type) gets its full
 *  context and history in the prompt: the row's whole payload as JSON.
 *  Every entry point that carries the `portfolio` input — the New Run form,
 *  the portfolio page, a schedule — routes through here, so none of them
 *  ships the data itself. Empty string when no portfolio was handed. */
async function portfolioContextBlock(
  userId: string,
  inputs: Record<string, unknown> | null | undefined,
): Promise<string> {
  const id = typeof inputs?.portfolio === "string" ? inputs.portfolio : "";
  if (!id) return "";
  const row = await getPortfolioRow(userId, id);
  if (!row) return `\n\n${renderPrompt("portfolio-missing", { id })}`;
  return portfolioContextFor(row);
}

/** The context block for a row the caller already holds (the chat turn reads
 *  the portfolio once and builds both its guard and its prompt from it). */
function portfolioContextFor(row: PortfolioRow): string {
  const json = JSON.stringify(row.data);
  // ponytail: hand-entered navSeries can grow without bound — cap the dump at
  // ~80KB; upgrade path is a server-side summary if real payloads hit it.
  const body = json.length > 80_000 ? `${json.slice(0, 80_000)}… (truncated)` : json;
  return (
    `\n\nFull portfolio context and history for "${row.name}" as JSON (updated ${row.updated_at}):\n` +
    `\`\`\`json\n${body}\n\`\`\``
  );
}

/** Prior turns of a portfolio-manager chat, pre-formatted by the client and
 *  capped here. Empty string when a run carries no thread. */
function historyBlock(history?: string): string {
  if (!history) return "";
  const body = history.slice(0, 8000);
  return `\n\n${renderPrompt("history")}\n${body}`;
}

/**
 * Insert the placeholder row and launch the run in the background; returns the
 * run id immediately (POST /analysis responds before the run finishes, and the
 * cron engine fires the exact same path).
 */
export async function startAnalysisRun(o: StartAnalysisRunOpts): Promise<string> {
  // The agent card rides every run: request values beat the card, the card
  // beats built-in defaults (resolution falls back to "default"). Resolved
  // first so a card-shipped repo skill exists before plugin derivation.
  const card = await resolveAgentCardForRun(o.userId, o.agentId, harnessStore);
  const cardInputs = cardToRunInputs(card);
  // Request inputs are checked against the card's own type (unknown keys
  // dropped, a missing required value throws INVALID_RUN_INPUTS → the API
  // answers 400). Callers with no inputs — the scheduler — skip the check.
  const inputs = o.inputs == null ? null : validateRunInputs(card.type, o.inputs);
  // Skill-only callers (no pluginIds) — derive their plugins here so those
  // runs keep loading the right skills. Explicit selection beats the card's.
  const requested = o.skillIds?.length ? o.skillIds : cardInputs.skillIds.length ? cardInputs.skillIds : undefined;
  const pluginIds = o.pluginIds?.length ? o.pluginIds : pluginsForSkills(requested ?? []);
  const label = card.name;
  // The requested skills are the run's selection (filtered to the plugins);
  // absent → the card's skills, else every skill of the plugins.
  const skillIds = selectRunSkills(pluginIds, requested);

  const runId = randomUUID();
  const runRow = {
    id: runId,
    user_id: o.userId,
    status: "RUNNING",
    symbol: o.symbol,
    share_name: o.shareName || o.symbol,
    agent_name: label,
    agent_id: card.id,
    batch_id: o.batchId ?? null,
    workflow_run_id: o.workflowRunId ?? null,
    model: o.model || cardInputs.model || null,
    source: o.source,
    skill_ids: skillIds.length ? skillIds : (o.skillIds ?? null),
    plugin_ids: pluginIds,
    mcp_enabled: o.mcpEnabled ?? null,
    yahoo_enabled: o.yahooEnabled == null ? null : o.yahooEnabled ? 1 : 0,
    system_prompt: o.systemPrompt ?? null,
    inputs,
    started_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await insertRunRow(runRow);

  runHarnessSymbol(
    o.userId,
    o.symbol,
    o.source,
    o.model,
    o.systemPrompt,
    { existingRunId: runId, promptOverride: o.prompt, promptFile: o.promptFile, mode: o.mode, pluginIds, skillIds, mcpEnabled: o.mcpEnabled, yahooEnabled: o.yahooEnabled, budgetOverride: o.budget, agentCard: card, inputs, history: o.history, extraContext: o.extraContext },
  ).then((result) => {
    if (!result) throw new Error("run did not start");
    o.onDone?.(null, runId);
  }).catch(async (e: any) => {
    console.error("background analysis run failed:", e);
    await updateRunRow(runId, { status: "ERROR", error: e?.message || "run failed" }).catch(() => {});
    o.onDone?.(e instanceof Error ? e : new Error(String(e?.message || e)), runId);
  });
  return runId;
}

// ── portfolio chat ───────────────────────────────────────────────────────────

/** Model rounds a chat turn may spend — a couple of tool calls, never a report.
 *  The bounded answer round (engine) catches the turns that still run dry. */
const CHAT_MAX_STEPS = 16;
/** Thread budget for the prompt: same 8 turns / 8 KB the chat always had. */
const CHAT_HISTORY_TURNS = 8;
const CHAT_HISTORY_CHARS = 8000;

export interface ChatTurnOpts {
  userId: string;
  sessionId: string;
  /** The assistant placeholder row this turn fills in. */
  messageId: string;
  portfolioId: string;
  /** The agent card to ride — absent = the resolved default manager. */
  agentId?: string;
  /** Requested model id; blank = the card's, else the user's default. */
  model?: string;
  /** The user's message, verbatim. */
  text: string;
}

/**
 * One portfolio-chat turn.
 *
 * Same loop, same toolbox and same trace as a research run — so the panel
 * shows real reasoning and real tool steps — but in the engine's `chat` mode:
 * the chat role instead of AGENTS.md, no ## Task, no todos, no report.md, and
 * the answer comes back as the model's last message. It writes ONLY to
 * `chat_messages` (status + throttled trace): a conversation never becomes a
 * row in `analysis_runs`, never enters the research list, never runs the
 * report/verdict harness.
 */
export async function runChatTurn(o: ChatTurnOpts): Promise<void> {
  // The portfolio rides as the run's entity context for the data tools; a
  // chat has no ticker of its own, so it uses the same synthetic key the
  // portfolio manager's runs use.
  const symbol = `PORTFOLIO-MANAGER:${o.portfolioId}`;
  const source = "NSE";
  await updateChatMessageRow(o.messageId, { status: "running" }).catch(() => {});

  try {
    const card = await resolveAgentCardForRun(o.userId, o.agentId, harnessStore);
    const cardInputs = cardToRunInputs(card);
    const label = card.name;
    const requested = cardInputs.skillIds.length ? cardInputs.skillIds : undefined;
    const pluginIds = pluginsForSkills(requested ?? []);
    const skillIds = selectRunSkills(pluginIds, requested);
    const profile = compileProfile(pluginIds, label, skillIds);
    if (cardInputs.tools.length) profile.allowedTools = cardInputs.tools;
    const compiled = compileAgent(o.userId, profile, { template: null });

    const { llmKeys, prefs } = await fetchUserKeys(o.userId);
    const modelId = o.model?.trim() || cardInputs.model || keyPool.getDefaultModel(llmKeys);
    const { config: cliCfg } = loadRunFileConfig();
    const resolved = resolveRunConfig(process.env, cliCfg);
    // Pure portfolio questions are answered from the facts sheet alone — for
    // those no toolbox is built at all, so the turn starts without waiting on
    // any connection and burns one model round instead of sixteen.
    const fast = isFastQuestion(o.text);
    const budget = clampBudget({ ...compiled.budget, ...resolved.budget, maxSteps: fast ? 1 : CHAT_MAX_STEPS });

    // The same MCP/web toolbox a research run gets — the steps a chat shows
    // are the steps the agent really took.
    const mcpEntries = runMcpEntries(resolved.tools?.mcp ?? [], prefs);
    const toolsCfg: ToolSourcesConfig = { ...(resolved.tools ?? {}), mcp: mcpEntries };
    // A chat never connects an MCP source: each one costs a connection per
    // turn, and a conversation reads its own portfolio from the facts sheet.
    const mcpEnabled: string[] = [];

    // Live trace → the message row (throttled, like a run row), so the panel
    // polls one GET and watches the steps land.
    const collector = new TraceCollector(o.messageId, async (events) => {
      try {
        await updateChatMessageRow(o.messageId, { trace: events });
      } catch {
        // trace persistence is best-effort; the final write is authoritative
      }
    });

    const built = fast
      ? null
      : await buildRunTools(toolsCfg, process.env, {
          symbol,
          source,
          userId: o.userId,
          store: harnessStore,
          ...mcpKeyContext(mcpEntries, llmKeys),
          webProvider: prefs.web_search_provider || undefined,
          webKeys: llmKeys,
          mcpEnabled,
        });
    const tools = built?.tools ?? [];
    const skipped = built?.skipped ?? [];

    let result: RunResult;
    try {
      const portfolio = await getPortfolioRow(o.userId, o.portfolioId);
      if (!portfolio) throw new Error("This portfolio no longer exists.");
      const prior = await listChatMessageRows(o.sessionId);
      // The facts sheet first — the same bytes every turn of a session, so a
      // prefix-caching provider reads it once instead of re-paying for it
      // behind the history. History next, the question last: the newest thing
      // in context is the thing being asked. Rows saved before the sheet
      // existed render "" and fall back to the raw payload until their next save.
      const prompt = [
        portfolioFactsFor(portfolio) || portfolioContextFor(portfolio),
        historyBlock(chatThread(prior, o.messageId)),
        `\n\nThe user's latest message:\n${o.text}`,
      ]
        .join("")
        .trim();

      const provider = keyPool.modelProvider(modelId);
      const { apiKey, keyRef } = keyPool.pickKey(modelId, llmKeys);
      result = await runAgent({
        runId: o.messageId,
        userId: o.userId,
        model: withMaxRetries(buildModel(modelId, llmKeys as LlmKeys, apiKey), cardInputs.maxRetryLimit),
        modelId,
        agent: { name: label },
        pluginIds,
        skills: compiled.skills,
        allowedTools: compiled.allowedTools,
        tools,
        // No template: chat mode builds its own role prompt and never reads
        // AGENTS.md, the named system prompt or the dated task.
        template: null,
        mode: "chat",
        instructions: cardInputs.instructions,
        symbol,
        source,
        prompt,
        budget,
        ...(cardInputs.permissions.length ? { permissions: cardInputs.permissions } : {}),
        ...(cardInputs.subagents.length ? { subagents: cardInputs.subagents } : {}),
        ...(cardInputs.maxRpm ? { maxRpm: cardInputs.maxRpm } : {}),
        allowCodeExecution: cardInputs.allowCodeExecution ?? true,
        // A conversation has no plan to keep and no report to write.
        todoList: false,
        saveWorkspace: false,
        onEvent: (e) => {
          const ev = e as any;
          collector.push(ev.type, ev.taskId ?? ev.tool ?? ev.type, serverTraceFields(ev));
        },
      });
      keyPool.recordUsage({ provider, keyRef, modelId, requests: 1, tokensOut: result.budgetUsed.tokens });
    } finally {
      await built?.close();
    }

    if (skipped.length) {
      collector.push("log", "mcp", {
        text: `Data source${skipped.length === 1 ? "" : "s"} unavailable — continuing without ${skipped.join(", ")}`,
      });
    }
    await collector.flush().catch(() => {});

    const answer = (result.report || "").trim();
    const failed = !answer || result.status === "failed";
    await updateChatMessageRow(o.messageId, {
      text: result.report || "",
      status: failed ? "error" : "complete",
      error: failed ? result.errors.join("\n") || "The agent returned no answer." : null,
      model: modelId,
    });
    await touchChatSessionRow(o.userId, o.sessionId).catch(() => {});
  } catch (e: any) {
    log.warn("chat", `turn ${o.messageId} failed: ${e?.message || e}`);
    await updateChatMessageRow(o.messageId, {
      status: "error",
      error: e?.message || "The turn failed.",
    }).catch(() => {});
  }
}

/**
 * The prior thread as `User: …\nAssistant: …` blocks, newest-last inside the
 * budget. A turn still in flight — or one that failed — contributes its
 * question only: the model is never handed an answer that doesn't exist.
 */
function chatThread(messages: ChatMessageRow[], excludeId: string): string {
  const turns: { user: string; assistant?: string }[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.id === excludeId || m.role !== "user") continue;
    const next = messages[i + 1];
    const answer =
      next && next.role === "assistant" && next.status === "complete" && next.text ? next.text : undefined;
    turns.push({ user: m.text, assistant: answer });
  }
  const blocks: string[] = [];
  let size = 0;
  for (let i = turns.length - 1; i >= 0 && blocks.length < CHAT_HISTORY_TURNS; i--) {
    const t = turns[i];
    const block = t.assistant ? `User: ${t.user}\nAssistant: ${t.assistant}` : `User: ${t.user}`;
    const sep = blocks.length ? 2 : 0;
    if (size + sep + block.length > CHAT_HISTORY_CHARS) {
      if (!blocks.length) blocks.push(block.slice(0, CHAT_HISTORY_CHARS));
      break;
    }
    blocks.unshift(block);
    size += sep + block.length;
  }
  return blocks.join("\n\n");
}

/** Re-launch a failed run in place — same row (workspace and all), fresh
 *  execution. The Retry button on the run result page calls this; the
 *  answer distinguishes "gone" from "not actually failed" from "go". */
export async function retryFailedRun(
  userId: string,
  runId: string,
): Promise<"missing" | "not-failed" | "started"> {
  const row = await getRunRow(userId, runId);
  if (!row) return "missing";
  const status = String(row.status ?? "").toLowerCase();
  if (!["failed", "error", "budget_exhausted"].includes(status)) return "not-failed";

  const pluginIds = row.plugin_ids?.length ? row.plugin_ids : pluginsForSkills(row.skill_ids ?? []);
  // The retry republishes this row, which overwrites `error` — keep the text.
  const priorError = row.error ? String(row.error) : "";
  const card = await resolveAgentCardForRun(userId, String(row.agent_id ?? ""), harnessStore);
  await updateRunRow(runId, {
    status: "RUNNING",
    error: null,
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  runHarnessSymbol(
    userId,
    String(row.symbol ?? ""),
    String(row.source ?? "SEC"),
    (row.model as string) || undefined,
    (row.system_prompt as string | null) ?? undefined,
    {
      existingRunId: runId,
      pluginIds,
      skillIds: row.skill_ids ?? undefined,
      mcpEnabled: row.mcp_enabled ?? undefined,
      agentCard: card,
      inputs: (row.inputs as Record<string, string> | null) ?? null,
      ...(priorError ? { priorError } : {}),
    },
  ).then((result) => {
    if (!result) throw new Error("run did not start");
  }).catch(async (e: any) => {
    console.error("retry run failed:", e);
    await updateRunRow(runId, { status: "ERROR", error: e?.message || "run failed" }).catch(() => {});
  });
  return "started";
}

/** Start a NEW run from an existing run's saved settings — the result page's
 *  Rerun. Same symbol, source, agent, model, skills, system prompt and MCP
 *  allowlist; a fresh row and workspace (unlike Retry, which republishes the
 *  failed row). A live run is refused so a double-click can't fork it. */
export async function rerunRun(
  userId: string,
  runId: string,
  opts: { onDone?: (err: Error | null, runId?: string) => void } = {},
): Promise<{ id: string } | "missing" | "running"> {
  const row = await getRunRow(userId, runId);
  if (!row) return "missing";
  const status = String(row.status ?? "").toLowerCase();
  if (["pending", "running", "processing"].includes(status)) return "running";

  const pluginIds = row.plugin_ids?.length ? row.plugin_ids : pluginsForSkills(row.skill_ids ?? []);
  const id = await startAnalysisRun({
    userId,
    symbol: String(row.symbol ?? ""),
    shareName: row.share_name ? String(row.share_name) : undefined,
    source: String(row.source ?? "SEC"),
    pluginIds: pluginIds.length ? pluginIds : undefined,
    skillIds: row.skill_ids ?? undefined,
    mcpEnabled: row.mcp_enabled ?? undefined,
    yahooEnabled: row.yahoo_enabled == null ? undefined : row.yahoo_enabled !== 0,
    model: (row.model as string) || undefined,
    systemPrompt: (row.system_prompt as string | null) ?? undefined,
    agentId: row.agent_id ? String(row.agent_id) : undefined,
    inputs: row.inputs ?? null,
    onDone: opts.onDone,
  });
  return { id };
}


