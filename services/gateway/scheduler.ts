/**
 * Gateway scheduler (the engine moved from api/cron.ts unchanged; the loop
 * and admission now follow OpenClaw's GatewayScheduler shape):
 *
 *   ONE host timer armed for the earliest due job (no 1s polling):
 *     wake → due query (enabled, next <= now, unreserved)
 *       → admit into the cron lane + reserve atomically (running_at_ms)
 *       → dispatch the payload (agentTurn → analysis run, command → shell)
 *       → finalize: history row, outcome, backoff or next occurrence
 *       → re-arm for the new earliest due job
 *
 * Downtime coalesces: a wake finds every overdue job and fires each once
 * (the old catch-up behavior), then re-arms forward. Any mutation of
 * next_run_at_ms (create/edit/delete/finalize) re-arms immediately so a
 * sooner deadline is never missed. croner interprets cron expressions;
 * due-collection, reservation, admission, dispatch, finalization and
 * startup recovery live here. One process owns the DB, so the reservation
 * is the whole concurrency story (design's fleet staggering skipped:
 * nothing to spread across — ponytail).
 */

import { Cron } from "croner";
import { execFile } from "node:child_process";
import type { SQLInputValue } from "node:sqlite";
import { z } from "zod";
import {
  insertCronJobRow,
  listCronJobRows,
  getCronJobRow,
  updateCronJobRow,
  deleteCronJobRow,
  reserveCronJob,
  listDueCronJobRows,
  minNextRunAtMs,
  clearStaleCronReservations,
  insertCronRunRow,
  listCronRunRows,
  pruneCronRunRows,
  type CronJobRow,
} from "../db/repo.js";
import { log } from "../api/logger.js";
import { publish } from "./hub.js";
import { laneAcquire, laneHasRoom, laneRelease, laneSize, type Lane } from "./lanes.js";

export { MAX_CONCURRENT_RUNS } from "./lanes.js";

// ── Schema ──────────────────────────────────────────────────────────────────

export type Schedule =
  | { kind: "at"; atMs: number }
  | { kind: "every"; intervalMs: number }
  | { kind: "cron"; expression: string; timezone?: string };

export type Payload =
  | {
      kind: "agentTurn";
      symbol: string;
      share_name?: string;
      source: string;
      plugin_ids?: string[];
      skills?: string[];
      model?: string | null;
      system_prompt?: string | null;
      max_steps?: number | null;
      /** Per-run MCP allowlist (server names) — the same list a single run stores. */
      mcp_enabled?: string[];
      /** Agent card to ride — absent = the built-in default agent. */
      agent_id?: string | null;
      /** The agent type's own inputs, keyed by the spec's `key` — a
       *  portfolio run carries `portfolio` here. */
      inputs?: Record<string, string>;
    }
  | { kind: "command"; command: string; timeoutMs?: number }
  /** One fire = one batch run over a whole watchlist (stock × linked agent). */
  | { kind: "watchlistBatch"; watchlist_id: string; agent_ids?: string[] }
  /** One fire = one workflow run (chains defined in services/workflows/). */
  | { kind: "workflowRun"; workflow_slug: string };

export interface CronJob {
  id: string;
  user_id: string;
  enabled: boolean;
  schedule: Schedule;
  payload: Payload;
  state: {
    nextRunAtMs: number | null;
    runningAtMs: number | null;
    lastRunAtMs: number | null;
    lastRunId: string | null;
    lastStatus: string | null;
    lastError: string | null;
    lastDurationMs: number | null;
    consecutiveErrors: number;
  };
  created_at: string;
}

/** The retry ladder from the design: 30s, 1m, 5m, 15m, 60m (capped). */
export const BACKOFF_MS = [30_000, 60_000, 300_000, 900_000, 3_600_000] as const;

/** Clock-jump safety net: never sleep longer than this without re-checking
 *  the due query (missed time is caught up on the wake regardless). */
const WAKE_MAX_MS = 5 * 60_000;
/** One-shot job: exhausts the ladder, then disables itself. */
const AT_MAX_FAILURES = 5;
/** cron_runs rows kept per job (finalize trims). */
const HISTORY_KEEP = 100;
const COMMAND_DEFAULT_TIMEOUT_MS = 300_000;
const COMMAND_MAX_BUFFER = 64 * 1024;

// ── Validation ──────────────────────────────────────────────────────────────

const scheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("at"), atMs: z.number().int().positive() }),
  z.object({ kind: z.literal("every"), intervalMs: z.number().int().min(1_000) }),
  z.object({
    kind: z.literal("cron"),
    expression: z.string().min(1).max(200),
    timezone: z.string().optional(),
  }),
]);

const payloadSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("agentTurn"),
    symbol: z.string().min(1),
    share_name: z.string().optional(),
    source: z.string().min(1),
    plugin_ids: z.array(z.string()).optional(),
    skills: z.array(z.string()).optional(),
    model: z.string().nullable().optional(),
    system_prompt: z.string().nullable().optional(),
    max_steps: z.number().int().nullable().optional(),
    mcp_enabled: z.array(z.string()).optional(),
    agent_id: z.string().max(64).nullable().optional(),
    inputs: z.record(z.string(), z.string().max(4_000)).optional(),
  }),
  z.object({
    kind: z.literal("command"),
    command: z.string().min(1).max(4_000),
    timeoutMs: z.number().int().min(1_000).max(3_600_000).optional(),
  }),
  z.object({
    kind: z.literal("watchlistBatch"),
    watchlist_id: z.string().min(1).max(64),
    agent_ids: z.array(z.string().max(64)).max(50).optional(),
  }),
  z.object({
    kind: z.literal("workflowRun"),
    workflow_slug: z.string().min(1).max(64),
  }),
]);

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const out = schema.safeParse(value);
  if (!out.success) {
    const issue = out.error.issues[0];
    const where = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    throw new Error(`invalid ${what}: ${where}${issue?.message ?? "unparsable"}`);
  }
  return out.data;
}

function validateCron(schedule: { expression: string; timezone?: string }): void {
  if (schedule.timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: schedule.timezone });
    } catch {
      throw new Error(`invalid timezone: ${schedule.timezone}`);
    }
  }
  try {
    new Cron(schedule.expression, schedule.timezone ? { timezone: schedule.timezone } : {});
  } catch {
    throw new Error(`invalid cron expression: ${schedule.expression}`);
  }
}

export function parseScheduleBody(value: unknown): Schedule {
  const schedule = parseOrThrow(scheduleSchema, value, "schedule");
  if (schedule.kind === "cron") validateCron(schedule);
  return schedule;
}

export function parsePayloadBody(value: unknown): Payload {
  return parseOrThrow(payloadSchema, value, "payload");
}

export function parseJobBody(body: unknown): { schedule: Schedule; payload: Payload } {
  const b = (body ?? {}) as Record<string, unknown>;
  return { schedule: parseScheduleBody(b.schedule), payload: parsePayloadBody(b.payload) };
}

// ── Next-run math ───────────────────────────────────────────────────────────

/** First occurrence strictly after `fromMs`; null = never (spent one-shot). */
export function computeNextRunAtMs(schedule: Schedule, fromMs: number): number | null {
  if (schedule.kind === "at") return schedule.atMs > fromMs ? schedule.atMs : null;
  if (schedule.kind === "every") return fromMs + schedule.intervalMs;
  const c = new Cron(schedule.expression, schedule.timezone ? { timezone: schedule.timezone } : {});
  const next = c.nextRun(new Date(fromMs));
  return next ? next.getTime() : null;
}

/** Next due time after `now` for a scheduled fire of `due`. Fixed intervals
 *  anchor on the fired due time (no drift); occurrences missed during
 *  downtime are skipped — one catch-up fire, then forward. Cron keeps
 *  wall-clock alignment by recomputing from `now`. */
function nextAfterFire(schedule: Schedule, due: number, now: number): number | null {
  if (schedule.kind === "at") return null;
  if (schedule.kind === "every") {
    const missed = Math.floor((now - due) / schedule.intervalMs);
    return due + (missed + 1) * schedule.intervalMs;
  }
  return computeNextRunAtMs(schedule, now);
}

export function backoffFor(consecutiveErrors: number): number {
  return BACKOFF_MS[Math.min(consecutiveErrors, BACKOFF_MS.length - 1)];
}

// ── Row ↔ API shape ─────────────────────────────────────────────────────────

const parseJson = <T>(v: string, fallback: T): T => {
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};

export function toCronJob(row: CronJobRow): CronJob {
  return {
    id: row.id,
    user_id: row.user_id,
    enabled: !!row.enabled,
    schedule: parseJson<Schedule>(row.schedule_json, { kind: "every", intervalMs: 86_400_000 }),
    payload: parseJson<Payload>(row.payload_json, { kind: "command", command: "true" }),
    state: {
      nextRunAtMs: row.next_run_at_ms ?? null,
      runningAtMs: row.running_at_ms ?? null,
      lastRunAtMs: row.last_run_at_ms ?? null,
      lastRunId: row.last_run_id ?? null,
      lastStatus: row.last_status ?? null,
      lastError: row.last_error ?? null,
      lastDurationMs: row.last_duration_ms ?? null,
      consecutiveErrors: row.consecutive_errors ?? 0,
    },
    created_at: row.created_at,
  };
}

// ── CRUD (routes call these) ────────────────────────────────────────────────

export async function createCronJob(userId: string, body: unknown): Promise<CronJob> {
  const { schedule, payload } = parseJobBody(body);
  const row = insertCronJobRow({
    user_id: userId,
    enabled: 1,
    schedule_kind: schedule.kind,
    schedule_json: JSON.stringify(schedule),
    payload_kind: payload.kind,
    payload_json: JSON.stringify(payload),
    next_run_at_ms: computeNextRunAtMs(schedule, Date.now()),
  });
  rearm();
  return toCronJob(row);
}

export async function listCronJobs(userId: string): Promise<CronJob[]> {
  return listCronJobRows(userId).map(toCronJob);
}

export async function getCronJob(userId: string, id: string): Promise<CronJob | null> {
  const row = getCronJobRow(id);
  return row && row.user_id === userId ? toCronJob(row) : null;
}

/** Partial update: `enabled`, and/or a replacement schedule / payload —
 *  both revalidated, schedule re-anchored to now. Null = no such job. */
export async function updateCronJob(userId: string, id: string, body: unknown): Promise<CronJob | null> {
  const row = getCronJobRow(id);
  if (!row || row.user_id !== userId) return null;
  const patch: Record<string, SQLInputValue> = {};
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.enabled !== undefined) patch.enabled = b.enabled ? 1 : 0;
  if (b.schedule !== undefined) {
    const schedule = parseScheduleBody(b.schedule);
    patch.schedule_kind = schedule.kind;
    patch.schedule_json = JSON.stringify(schedule);
    patch.next_run_at_ms = computeNextRunAtMs(schedule, Date.now());
  }
  if (b.payload !== undefined) {
    const payload = parsePayloadBody(b.payload);
    patch.payload_kind = payload.kind;
    patch.payload_json = JSON.stringify(payload);
  }
  // Re-enabling a spent one-shot: give it its run back.
  if (b.enabled === true && row.next_run_at_ms == null) {
    patch.next_run_at_ms = computeNextRunAtMs(parseJson<Schedule>(row.schedule_json, { kind: "every", intervalMs: 86_400_000 }), Date.now());
  }
  updateCronJobRow(id, patch);
  rearm();
  return toCronJob(getCronJobRow(id)!);
}

export function deleteCronJob(userId: string, id: string): void {
  deleteCronJobRow(userId, id);
  rearm();
}

// ── History ─────────────────────────────────────────────────────────────────

export function listCronRuns(jobId: string, limit = 20) {
  return listCronRunRows(jobId, limit);
}

/** Occurrences of one job inside [fromMs, toMs] — what the calendars render.
 *  ponytail: dense `every` schedules truncate at `cap` (500); calendars
 *  render a month, raise it if a wider window ever needs every tick. */
export function occurrencesOfJob(job: CronJob, fromMs: number, toMs: number, cap = 500): number[] {
  const out: number[] = [];
  const { schedule } = job;
  if (schedule.kind === "at") {
    if (schedule.atMs >= fromMs && schedule.atMs <= toMs) out.push(schedule.atMs);
    return out;
  }
  if (schedule.kind === "every") {
    // Full pattern history from creation — the calendar shows past fires too.
    const anchor = +new Date(job.created_at);
    if (!Number.isFinite(anchor) || anchor > toMs) return out;
    const k = Math.max(0, Math.ceil((fromMs - anchor) / schedule.intervalMs));
    for (let t = anchor + k * schedule.intervalMs; t <= toMs && out.length < cap; t += schedule.intervalMs) out.push(t);
    return out;
  }
  const c = new Cron(schedule.expression, schedule.timezone ? { timezone: schedule.timezone } : {});
  let t = c.nextRun(new Date(fromMs - 1));
  while (t && t.getTime() <= toMs && out.length < cap) {
    out.push(t.getTime());
    t = c.nextRun(t);
  }
  return out;
}

// ── Execution ───────────────────────────────────────────────────────────────

type RunResult = { status: "OK" | "ERROR"; error?: string; runId?: string; startedAtMs: number };
type Trigger = "schedule" | "manual";

const asError = (e: unknown): Error =>
  e instanceof Error ? e : new Error(typeof e === "string" ? e : ((e as any)?.message || String(e)));

function runCommand(payload: { command: string; timeoutMs?: number }): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const timeoutMs = payload.timeoutMs ?? COMMAND_DEFAULT_TIMEOUT_MS;
    execFile(
      "sh",
      ["-c", payload.command],
      { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: COMMAND_MAX_BUFFER },
      (err, stdout, stderr) => {
        if (!err) return resolve({ ok: true });
        const timedOut = (err as any).killed === true && (err as any).signal === "SIGKILL";
        if (timedOut) return resolve({ ok: false, error: `command timed out after ${timeoutMs}ms` });
        const detail = (stderr || stdout || "").trim();
        resolve({ ok: false, error: detail.slice(-COMMAND_MAX_BUFFER) || err.message });
      },
    );
  });
}

async function execute(payload: Payload, userId: string, startedAtMs: number): Promise<RunResult> {
  if (payload.kind === "command") {
    const { ok, error } = await runCommand(payload);
    return { status: ok ? "OK" : "ERROR", error, startedAtMs };
  }
  if (payload.kind === "watchlistBatch") {
    // One fire = launch one batch; the fan-out runs on its own lanes, so this
    // returns immediately (history records "batch started", not its duration).
    const { startWatchlistBatch } = await import("../api/batch.js"); // light: repo + lanes only
    const out = await startWatchlistBatch({
      userId,
      watchlistId: payload.watchlist_id,
      agentIds: payload.agent_ids,
      lane: "cron",
    });
    log.info("[cron]", `watchlist batch ${out.id} started (${out.total} runs)`);
    return { status: "OK", startedAtMs };
  }
  if (payload.kind === "workflowRun") {
    // One fire = one workflow run; its fan-out rides the main lanes like a
    // manual run, so this returns immediately ("workflow started").
    const { startWorkflowRun } = await import("../workflows/engine.js"); // light: repo + lanes
    const id = await startWorkflowRun({ userId, slug: payload.workflow_slug, trigger: "schedule" });
    log.info("[cron]", `workflow ${payload.workflow_slug} started (${id})`);
    return { status: "OK", startedAtMs };
  }
  // Lazy runs.ts loader — the heavy harness graph loads on the first actually
  // due job, not at server boot. One shared import promise so concurrent
  // dispatches don't each pay module resolution.
  loadRuns ||= import("../api/runs.js");
  const { startAnalysisRun } = await loadRuns;
  const completion = new Promise<{ err: Error | null; runId?: string }>((resolve) => {
    startAnalysisRun({
      userId,
      symbol: payload.symbol,
      shareName: payload.share_name,
      source: payload.source,
      pluginIds: payload.plugin_ids,
      skillIds: payload.skills,
      model: payload.model ?? undefined,
      systemPrompt: payload.system_prompt ?? undefined,
      mcpEnabled: payload.mcp_enabled,
      agentId: payload.agent_id ?? undefined,
      inputs: payload.inputs ?? null,
      budget: {
        ...(payload.max_steps ? { maxSteps: payload.max_steps } : {}),
      },
      onDone: (err, runId) => resolve({ err, runId }),
    }).catch((e) => resolve({ err: asError(e) }));
  });
  const { err, runId } = await completion;
  return { status: err ? "ERROR" : "OK", error: err?.message, runId, startedAtMs };
}

// ── Engine ──────────────────────────────────────────────────────────────────

let loadRuns: Promise<typeof import("../api/runs.js")> | null = null;

// ── Next-wake timer (OpenClaw's GatewayScheduler: one timer, earliest due) ──

let wakeTimer: ReturnType<typeof setTimeout> | null = null;
let started = false;

/** Arm the single host timer for the earliest due job. Called after every
 *  mutation of next_run_at_ms (create/edit/delete/finalize) and after each
 *  wake — a sooner deadline is never left sleeping behind an armed one. */
function rearm(): void {
  if (!started) return;
  if (wakeTimer) clearTimeout(wakeTimer);
  const next = minNextRunAtMs();
  const delay = next == null ? WAKE_MAX_MS : Math.min(Math.max(0, next - Date.now()), WAKE_MAX_MS);
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    void tick().finally(rearm); // one wake drains every overdue job, then re-arms
  }, delay);
  wakeTimer.unref?.();
}

/** Failure alerting (OpenClaw's failureAlert analog): one ping when a streak
 *  crosses the threshold, one when it recovers — not per-error spam.
 *  Fire-and-forget with a hard timeout: a webhook outage can never block or
 *  fail scheduling. Unset URL = off. */
function notifyFailureTransition(job: CronJob, prev: number, cur: number, result: RunResult): void {
  const url = process.env.CRON_FAILURE_WEBHOOK;
  if (!url) return;
  const threshold = Number(process.env.CRON_FAILURE_THRESHOLD || 3);
  const event = cur >= threshold && prev < threshold ? "failing" : cur === 0 && prev >= threshold ? "recovered" : null;
  if (!event) return;
  void fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      event,
      job_id: job.id,
      error: result.error ?? null,
      consecutive_errors: cur,
      last_run_at_ms: result.startedAtMs,
    }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {});
}

async function finalize(job: CronJob, trigger: Trigger, result: RunResult): Promise<void> {
  const now = Date.now();
  const durationMs = now - result.startedAtMs;
  // Re-read: the job may have been edited (or re-enabled) mid-run.
  const fresh = getCronJobRow(job.id);
  const schedule = fresh ? parseJson<Schedule>(fresh.schedule_json, job.schedule) : job.schedule;
  const prevErrors = fresh?.consecutive_errors ?? job.state.consecutiveErrors;
  const errors = result.status === "OK" ? 0 : prevErrors + 1;

  const patch: Record<string, SQLInputValue> = {
    running_at_ms: null,
    last_run_at_ms: result.startedAtMs,
    last_status: result.status,
    last_error: result.error ?? null,
    last_duration_ms: durationMs,
    last_run_id: result.runId ?? null,
    consecutive_errors: errors,
  };
  notifyFailureTransition(job, prevErrors, errors, result);
  if (trigger === "schedule") {
    if (schedule.kind === "at") {
      // One-shot: retries on the ladder, then spent (disabled once exhausted).
      if (result.status === "OK" || errors >= AT_MAX_FAILURES) {
        patch.next_run_at_ms = null;
        if (errors >= AT_MAX_FAILURES) patch.enabled = 0;
      } else {
        patch.next_run_at_ms = now + backoffFor(errors);
      }
    } else if (result.status === "OK") {
      patch.next_run_at_ms = nextAfterFire(schedule, job.state.nextRunAtMs ?? now, now);
    } else {
      patch.next_run_at_ms = now + backoffFor(errors);
    }
  }
  updateCronJobRow(job.id, patch);
  publish("cron", job.user_id, {
    event: "done",
    job_id: job.id,
    trigger,
    status: result.status,
    duration_ms: durationMs,
    run_id: result.runId ?? null,
    error: result.error ?? null,
  });
  rearm(); // next_run_at_ms moved — the armed wake may now be too late

  insertCronRunRow({
    job_id: job.id,
    user_id: job.user_id,
    trigger,
    status: result.status,
    started_at_ms: result.startedAtMs,
    finished_at_ms: now,
    duration_ms: durationMs,
    error: result.error ?? null,
    run_id: result.runId ?? null,
  });
  pruneCronRunRows(job.id, HISTORY_KEEP);
}

async function dispatch(job: CronJob, trigger: Trigger, lane: Lane): Promise<void> {
  const startedAtMs = Date.now();
  publish("cron", job.user_id, { event: "fired", job_id: job.id, trigger });
  try {
    await finalize(job, trigger, await execute(job.payload, job.user_id, startedAtMs));
  } catch (e: any) {
    log.warn("[cron]", `job ${job.id} crashed: ${e?.message || e}`);
    await finalize(job, trigger, { status: "ERROR", error: e?.message || String(e), startedAtMs }).catch(() => {});
  } finally {
    laneRelease(lane, job.id);
  }
}

export async function tick(): Promise<void> {
  try {
    const now = Date.now();
    for (const row of listDueCronJobRows(now)) {
      if (!laneHasRoom("cron")) break;
      if (!laneAcquire("cron", row.id)) continue;
      // Atomic claim: the persisted reservation blocks re-selection even if
      // another dispatcher (manual run) races this wake.
      if (!reserveCronJob(row.id, now)) {
        laneRelease("cron", row.id);
        continue;
      }
      const job = toCronJob(row);
      job.state.runningAtMs = now;
      log.info("[cron]", `firing ${job.id} (${job.schedule.kind})`);
      void dispatch(job, "schedule", "cron");
    }
  } catch (e: any) {
    log.warn("[cron]", `tick error: ${e?.message || e}`);
  }
}

/** Manual trigger (cron.run): reserve + dispatch now, recorded as `manual`
 *  — it does not move the schedule (finalization only reschedules on
 *  `schedule` triggers). Rides the main lane: a full cron lane must never
 *  block the button. */
export async function runCronJobNow(
  userId: string,
  id: string,
): Promise<{ ok: boolean; alreadyRunning?: boolean; error?: string }> {
  const row = getCronJobRow(id);
  if (!row || row.user_id !== userId) return { ok: false };
  if (!laneAcquire("main", id)) return { ok: false, error: "All run lanes are busy — try again in a moment." };
  if (!reserveCronJob(id, Date.now())) {
    laneRelease("main", id);
    return { ok: true, alreadyRunning: true };
  }
  void dispatch(toCronJob(row), "manual", "main");
  return { ok: true };
}

/** Boot: recover stale reservations (they died with the previous process),
 *  then arm the wake — a job due across downtime catches up once. */
export function startCronService(): void {
  clearStaleCronReservations();
  started = true;
  rearm(); // delay 0 when something is already due → immediate catch-up wake
}

/** Shutdown drain: wait (bounded) for in-flight runs so a restart doesn't cut
 *  work mid-flight. Returns false if the grace elapsed with runs still live —
 *  the boot-time recovery handles those. */
export async function drainActiveCronRuns(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (laneSize("main") + laneSize("cron") > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
  }
  return laneSize("main") + laneSize("cron") === 0;
}

/** For tests: stop the loop. In-flight dispatches release their lane slot on
 *  settle (lanes self-maintain — nothing to clear). */
export function stopCronService(): void {
  started = false;
  if (wakeTimer) clearTimeout(wakeTimer);
  wakeTimer = null;
}
