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
import { getGroup } from "./taxonomy.js";
import { fetchUserKeys } from "./provision.js";
import { runMcpEntries, defaultMcpEnabled, mcpKeyContext } from "./mcp.js";
import { log } from "./logger.js";
import type { TraceEvent } from "../harness/types.js";
import type { TraceRowEvent } from "../harness/trace.js";
import { TraceCollector } from "../harness/trace.js";
import { insertRunRow, updateRunRow, getRunRow, failStaleRunRows } from "../db/repo.js";
import {
  getPlugin,
  pluginSkillIds,
  pluginsForSkills,
  selectRunSkills,
  compileAgent,
  clampBudget,
  runAgent,
  resumeAgent,
  buildRunTools,
  type ToolSourcesConfig,
  loadRunFileConfig,
  resolveRunConfig,
  getSystemPrompt,
  gradeReport,
  reportDigest,
  RETRYABLE_ERROR,
  type Budget,
  type ReportDocument,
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

/** Verdict AFTER the report is already persisted — off the request's critical
 *  path (the UI shows the finished report seconds earlier; the badge lands
 *  when grading returns). Fire-and-forget; failures only cost the badge. */
async function gradeInBackground(document: ReportDocument, modelId: string, llmKeys: Record<string, string>, runId: string): Promise<void> {
  try {
    const digest = reportDigest(document);
    const { apiKey } = keyPool.pickKey(modelId, llmKeys);
    const verdict = await gradeReport({ text: digest, model: buildModel(modelId, llmKeys, apiKey) });
    if (!verdict) return;
    await updateRunRow(runId, { report: { ...document, verdict } }).catch((e: any) =>
      log.warn("harness", `background verdict failed for run ${runId}: ${e?.message || e}`),
    );
  } catch (e: any) {
    log.warn("harness", `background verdict error for run ${runId}: ${e?.message || e}`);
  }
}

// buildModel lives in the harness model layer now.
import { buildModel, type LlmKeys } from "../harness/model.js";

export interface HarnessRunResult {
  status: string;
  document: ReportDocument;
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
function usageTraceEvent(stats: { inputTokens?: number; tokens?: number; peakInput?: number; toolCalls?: number; steps?: number }): TraceRowEvent {
  return {
    seq: Number.MAX_SAFE_INTEGER,
    ts: Date.now(),
    type: "usage",
    key: "usage",
    value: {
      tokens_in: Math.max(0, Math.round(stats.inputTokens ?? 0)),
      tokens_out: Math.max(0, Math.round(stats.tokens ?? 0)),
      peak_input: Math.max(0, Math.round(stats.peakInput ?? 0)),
      tool_calls: Math.max(0, Math.round(stats.toolCalls ?? 0)),
      // Model rounds — RunMetadata shows them beside the tool-call count.
      steps: Math.max(0, Math.round(stats.steps ?? 0)),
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
        steps: Math.max(0, Math.round(e.steps ?? 0)),
        tool_calls: Math.max(0, Math.round(e.toolCalls ?? 0)),
      },
    };
  }
  if (e.type === "budget") {
    return {
      value: {
        max_steps: Math.max(0, Math.round(e.maxSteps ?? 0)),
        max_tokens: Math.max(0, Math.round(e.maxTokens ?? 0)),
        ...(e.maxMs ? { max_ms: Math.max(0, Math.round(e.maxMs)) } : {}),
      },
    };
  }
  return {
    text:
      e.type === "canvas_block"
        ? `${e.status === "done" ? "✓" : "✗"} ${e.taskTitle}${e.summary ? ` — ${e.summary}` : ""}`
        : e.text,
    tool: e.tool,
    tool_call_id: e.toolCallId,
    args: e.args,
    result: e.type === "canvas_block" ? { taskId: e.taskId, sectionCount: e.sectionCount, status: e.status } : e.result,
    status: e.status === "ok" ? "OK" : e.status === "error" ? "ERR" : e.status,
    duration_ms: e.durationMs,
    score: e.score,
    summary: e.summary,
    error: e.error,
    phase: e.phase,
    label: e.type === "canvas_block" ? e.taskTitle : e.label,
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
  budgetOverride?: { maxSteps?: number; maxTokens?: number };
  /** Failure text from the attempt this run replaces — Retry clears the row's
   *  error, so it is carried here and re-published with the final notes. */
  priorError?: string;
}

/** Display label for a plugin selection (raw ids as the fallback). */
export function pluginLabel(pluginIds: string[]): string {
  return pluginIds.map((id) => getPlugin(id)?.display_name ?? id).filter(Boolean).join(", ");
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
/** Group keys ride the same `symbol` field — detect and resolve them once. */
const GROUP_KEY = /^(IN|US):(SECTOR|INDUSTRY_GROUP|INDUSTRY|BASIC_INDUSTRY|SUB_INDUSTRY):.+/;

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
  const label = pluginLabel(pluginIds) || "Run";
  const profile = compileProfile(pluginIds, label, o.skillIds);

  // A sector/industry run: `symbol` is a taxonomy key — resolve the group so
  // the prompt reads naturally and the agent gets pointed at resolve_group.
  const group = GROUP_KEY.test(symbol) ? getGroup(symbol) : null;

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
  let modelId = requestedModel || keyPool.getDefaultModel(llmKeys);
  const { config: cliCfg } = loadRunFileConfig();
  const resolved = resolveRunConfig(process.env, cliCfg);
  // Precedence: request override > HARNESS_* env / harness.config.json > built-ins.
  // compileProfile's budget IS the built-ins (clampBudget({})), so it goes first
  // and must not shadow the config file — that field was silently dead before.
  const budget: Budget = clampBudget({ ...compiled.budget, ...resolved.budget, ...o.budgetOverride });
  // Wall-clock backstop: maxMs defaults to 12 minutes (DEFAULT_BUDGET), which
  // also arms the run's half/final time-pressure reminders. Runs end on the
  // wall clock, the step/token budget, or the workspace kill switch (abortRun).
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
  let lastCanvasFlush = 0;
  const flushCanvas = async (doc: ReportDocument, force = false) => {
    const now = Date.now();
    if (!force && now - lastCanvasFlush < 3000) return;
    lastCanvasFlush = now;
    try {
      await updateRunRow(runId, { report: doc });
    } catch (e: any) {
      log.warn("harness", `canvas snapshot failed for run ${runId}: ${e?.message || e}`);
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
          const row = await getRunRow(userId, o.existingRunId);
          initialWorkspace = (row?.workspace as Record<string, string> | null) ?? undefined;
        } catch {
          // row unreadable — run fresh
        }
      }
      const { tools, close, skipped } = await buildRunTools(toolsCfg, process.env, {
        symbol,
        source,
        // Per-server credentials for keyFrom entries (custom MCP keys) and
        // the user's Tavily key (absent → DuckDuckGo search / Jina Reader).
        ...mcpKeyContext(mcpEntries, llmKeys),
        tavilyKey: llmKeys["tavily"] || undefined,
        mcpEnabled,
      });
      toolsSkipped = skipped;
      try {
      result = await runAgent({
        runId,
        userId,
        model: buildModel(modelId, llmKeys as LlmKeys, apiKey),
        agent: { name: label },
        pluginIds,
        skills: compiled.skills,
        allowedTools: compiled.allowedTools,
        tools,
        template: compiled.template,
        systemPromptName: systemPrompt,
        symbol,
        source,
        prompt:
          o.promptOverride ||
          (group
            ? `Analyze the ${group.level.replace(/_/g, " ")} "${group.name}" (${source}, ${group.count} constituents). ` +
              `First call resolve_group with key "${group.key}" for the constituent list, then use the tools to gather the evidence a rigorous sector research report needs for ${group.name}.`
            : `Analyze ${symbol} (${source}). Use the tools to gather the evidence a rigorous research report needs for ${symbol}.`),
        budget,
        grade: false,
        abortSignal: abort.signal,
        initialWorkspace,
        onEvent: (e) => {
          const ev = e as any;
          collector.push(ev.type, ev.taskId ?? ev.tool ?? ev.type, serverTraceFields(ev));
        },
        onCanvas: (canvas) => {
          void flushCanvas(canvas.document());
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
      if (next && next !== modelId) modelId = next;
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
  await flushCanvas(result.document, true).catch(() => {});

  // A "partial" run is still a renderable report — COMPLETED with notes, not
  // ERROR. A run paused on an interrupt stays RUNNING (resume continues it);
  // only a run that produced nothing is ERROR.
  const paused = !!result.pendingInterrupt;
  // The kill switch wins: a stop the user asked for is final — ship whatever
  // was written, but never resurrect the row back to COMPLETED/ERROR.
  const stopped = abort.signal.aborted || (await getRunRow(userId, runId))?.status === "CANCELED";
  const legacyStatus = result.status === "failed" ? "ERROR" : "COMPLETED";
  const notes = [...result.errors];
  // Partial = three causes: open todos, a rejected section, or an interrupt.
  // Only this one isn't already in result.errors — say what actually happened.
  if (result.status === "partial" && !paused && result.rejectedSections)
    notes.unshift(`${result.rejectedSections} report section(s) were rejected by the section contract and are not in the report`);
  if (result.status === "failed") notes.unshift("run produced no valid sections");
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
    report: result.verdict ? { ...result.document, verdict: result.verdict } : result.document,
    trace: [...toLegacyTrace(result.trace), usageTraceEvent(result.budgetUsed)],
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
    if (!result.verdict && result.status !== "failed" && !paused && !stopped) void gradeInBackground(result.document, modelId, llmKeys, o.existingRunId);
    finish();
    return { status: paused ? "paused" : result.status, document: result.document, errors: result.errors, verdict: result.verdict, runId: o.existingRunId };
  }
  const row: Record<string, any> = {
    id: runId,
    user_id: userId,
    ...payload,
    share_name: symbol, // insert path only — updates keep the stored name
    plugin_ids: pluginIds,
    skill_ids: compiled.skills.map((s) => s.id),
    mcp_enabled: o.mcpEnabled ?? null,
    system_prompt: systemPrompt ?? null,
    created_at: new Date().toISOString(),
  };
  try {
    await insertRunRow(row);
  } catch (e: any) {
    finish();
    throw new Error(`run persist failed: ${e?.message || e}`);
  }
  if (!result.verdict && result.status !== "failed" && !paused && !stopped) void gradeInBackground(result.document, modelId, llmKeys, runId);
  finish();
  return { status: paused ? "paused" : result.status, document: result.document, errors: result.errors, verdict: result.verdict, runId };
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

  const { llmKeys, prefs } = await fetchUserKeys(userId);
  const modelId = (row.model as string) || keyPool.getDefaultModel(llmKeys);
  const { apiKey } = keyPool.pickKey(modelId, llmKeys);
  const template = getSystemPrompt(systemPrompt || "");
  const compiled = compileAgent(userId, profile, { template });
  const { config: cliCfg } = loadRunFileConfig();
  const resolved = resolveRunConfig(process.env, cliCfg);
  const mcpEntries = runMcpEntries(resolved.tools?.mcp ?? [], prefs);
  const toolsCfg: ToolSourcesConfig = { ...(resolved.tools ?? {}), mcp: mcpEntries };
  const { tools, close, skipped } = await buildRunTools(toolsCfg, process.env, {
    symbol,
    source,
    ...mcpKeyContext(mcpEntries, llmKeys),
    tavilyKey: llmKeys["tavily"] || undefined,
    mcpEnabled: row.mcp_enabled ?? defaultMcpEnabled(mcpEntries, prefs),
  });
  if (skipped.length) {
    log.warn("harness", `resume ${runId} continuing without: ${skipped.join(", ")}`);
  }

  const collector = new TraceCollector(runId, async (events) => {
    try {
      await updateRunRow(runId, { trace: events });
    } catch {}
  });

  const t0 = Date.now();
  let result: Awaited<ReturnType<typeof resumeAgent>>;
  try {
  result = await resumeAgent(
    {
      runId,
      userId,
      model: buildModel(modelId, llmKeys as LlmKeys, apiKey),
      agent: { name: label },
      pluginIds,
      skills: compiled.skills,
      tools,
      template: compiled.template,
      systemPromptName: systemPrompt ?? undefined,
      symbol,
      source,
      // The previous attempt's stitched report — restored onto the canvas so a
      // resumed partial run keeps every section it already shipped.
      initialDocument: (row.report ?? null) as ResumeOptions["initialDocument"],
      onEvent: (e) => {
        const ev = e as any;
        collector.push(ev.type, ev.taskId ?? ev.tool ?? ev.type, serverTraceFields(ev));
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
    report: result.document,
    trace: [...priorTrace, ...toLegacyTrace(result.trace), usageTraceEvent(result.budgetUsed)],
    workspace: result.workspace,
    duration: Math.round((Date.now() - t0) / 1000),
    error: result.errors.length ? result.errors.join("\n") : null,
    updated_at: new Date().toISOString(),
  }).catch((e: any) => log.warn("harness", `resume persist failed for ${runId}: ${e?.message || e}`));
  if (!result.verdict && result.status !== "failed") void gradeInBackground(result.document, modelId, llmKeys, runId);
  return { status: result.status, document: result.document, errors: result.errors, verdict: result.verdict, runId };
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
  model?: string;
  systemPrompt?: string;
  prompt?: string;
  budget?: { maxSteps?: number; maxTokens?: number };
  /** Completion signal for schedulers: null when the run finishes, the error
   *  when it dies — with the run id either way. Fires once. */
  onDone?: (err: Error | null, runId?: string) => void;
}

/**
 * Insert the placeholder row and launch the run in the background; returns the
 * run id immediately (POST /analysis responds before the run finishes, and the
 * cron engine fires the exact same path).
 */
export async function startAnalysisRun(o: StartAnalysisRunOpts): Promise<string> {
  // Skill-only callers (no pluginIds) — derive their plugins here so those
  // runs keep loading the right skills.
  const pluginIds = o.pluginIds?.length ? o.pluginIds : pluginsForSkills(o.skillIds ?? []);
  const label = pluginLabel(pluginIds) || "Legacy";
  // The requested skills are the run's selection (filtered to the plugins);
  // absent → every skill of the plugins.
  const skillIds = selectRunSkills(pluginIds, o.skillIds);

  const runId = randomUUID();
  const runRow = {
    id: runId,
    user_id: o.userId,
    status: "RUNNING",
    symbol: o.symbol,
    share_name: o.shareName || o.symbol,
    agent_name: label,
    model: o.model || null,
    source: o.source,
    skill_ids: skillIds.length ? skillIds : (o.skillIds ?? null),
    plugin_ids: pluginIds,
    mcp_enabled: o.mcpEnabled ?? null,
    system_prompt: o.systemPrompt ?? null,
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
    { existingRunId: runId, promptOverride: o.prompt, pluginIds, skillIds, mcpEnabled: o.mcpEnabled, budgetOverride: o.budget },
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

const STALE_RUN_MS = 15 * 60 * 1000;

/** Fail analysis_runs stuck in PENDING/RUNNING (in-process runs don't survive a
 *  restart, and a hung model call would otherwise leave a run "running" forever). */
export async function sweepStaleRuns(reason: string, olderThanMs: number): Promise<void> {
  try {
    failStaleRunRows(reason, olderThanMs);
  } catch (e: any) {
    log.warn("[sweeper]", `stale-run sweep error: ${e?.message || e}`);
  }
}

/** Boot + periodic calls used by the server's listen callback. */
export function startStaleRunSweeper(): void {
  void sweepStaleRuns("Server restarted while this run was in progress.", 0);
  setInterval(() => void sweepStaleRuns("Run timed out with no progress.", STALE_RUN_MS), 60_000).unref?.();
}
