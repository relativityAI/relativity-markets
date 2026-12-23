/**
 * SQLite data access for the tables the app uses (schedules, analysis_runs,
 * api_usage, builder_sessions). JSON columns are TEXT here and
 * parsed/stringified at this seam so callers see consistent shapes.
 */
import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { getSqlite, fromJson, toJson } from "./sqlite.js";


const now = () => new Date().toISOString();

/** node:sqlite's prepared-statement param type — object entries go through this. */
const sqlVal = (v: unknown): SQLInputValue => v as SQLInputValue;

// ── Agent cards (the modular agent system — whole card as one JSON column) ──

export interface AgentCardRow {
  id: string;
  user_id: string;
  card: string;
  created_at: string;
  updated_at: string;
}

export async function listAgentCardRows(userId: string): Promise<AgentCardRow[]> {
  return getSqlite()
    .prepare("SELECT * FROM user_agents WHERE user_id = ? ORDER BY created_at, id")
    .all(userId) as unknown as AgentCardRow[];
}

export async function getAgentCardRow(userId: string, id: string): Promise<AgentCardRow | null> {
  const row = getSqlite().prepare("SELECT * FROM user_agents WHERE user_id = ? AND id = ?").get(userId, id);
  return (row as unknown as AgentCardRow) ?? null;
}

export async function insertAgentCardRow(row: Record<string, any>): Promise<void> {
  const r: Record<string, any> = { created_at: now(), updated_at: now(), ...row };
  getSqlite()
    .prepare("INSERT INTO user_agents (id, user_id, card, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run(r.id, r.user_id, r.card, r.created_at, r.updated_at);
}

export async function updateAgentCardRow(userId: string, id: string, patch: Record<string, any>): Promise<void> {
  const sets: string[] = [];
  const vals: SQLInputValue[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || k === "id" || k === "user_id") continue;
    sets.push(`${k} = ?`);
    vals.push(sqlVal(v));
  }
  if (!sets.length) return;
  getSqlite()
    .prepare(`UPDATE user_agents SET ${sets.join(", ")} WHERE user_id = ? AND id = ?`)
    .run(...vals, userId, id);
}

export async function deleteAgentCardRow(userId: string, id: string): Promise<void> {
  getSqlite().prepare("DELETE FROM user_agents WHERE user_id = ? AND id = ?").run(userId, id);
}

// ── Plugins (metadata rows; the files live on disk) ─────────────────────────

/** Where a plugin's files live: vendored Relativity pack, user import, or the
 *  relativity-hub cache (synced read-only at boot — never edited in place). */
export type PluginOrigin = "relativity" | "custom" | "hub";

export interface PluginRow {
  id: string;
  name: string;
  display_name: string;
  description: string;
  origin: PluginOrigin;
  verified: number;
  listed_date: string | null;
  version: string | null;
  version_date: string | null;
  license: string | null;
  safety: string | null;
  sources: { label: string; url: string }[];
  categories: string[];
  developer_url: string | null;
  install_source: string | null;
  /** Optional ISO-2 country the plugin targets (""/null = all countries). */
  country: string | null;
  /** Custom image URL (""/null = the generated avatar). */
  avatar: string | null;
  created_at?: string;
  updated_at?: string;
}

const PLUGIN_JSON_COLS = ["sources", "categories"] as const;

function pluginRowOut(r: any): PluginRow {
  const row = { ...r } as Record<string, unknown>;
  for (const c of PLUGIN_JSON_COLS) row[c] = fromJson(row[c], []);
  return row as unknown as PluginRow;
}

function pluginRowIn(row: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    out[k] = (PLUGIN_JSON_COLS as readonly string[]).includes(k) && v != null ? toJson(v) : v;
  }
  return out;
}

export async function listPluginRows(): Promise<PluginRow[]> {
  return listPluginRowsSync();
}

/** Sync readers — node:sqlite is synchronous under the async convention;
 *  the plugin store is sync (scan + merge) so it needs the rows inline. */
export function listPluginRowsSync(): PluginRow[] {
  return getSqlite().prepare("SELECT * FROM plugins ORDER BY display_name ASC").all().map(pluginRowOut) as PluginRow[];
}

export function getPluginRowSync(id: string): PluginRow | null {
  const r = getSqlite().prepare("SELECT * FROM plugins WHERE id = ?").get(id) as any;
  return r ? pluginRowOut(r) : null;
}

export async function getPluginRow(id: string): Promise<PluginRow | null> {
  return getPluginRowSync(id);
}

export async function upsertPluginRow(row: Record<string, any>): Promise<PluginRow> {
  const r = pluginRowIn(row);
  r.updated_at = r.updated_at ?? now();
  r.created_at = r.created_at ?? now();
  const cols = Object.keys(r);
  getSqlite()
    .prepare(`INSERT OR REPLACE INTO plugins (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .run(...cols.map((c) => sqlVal(r[c])));
  return (await getPluginRow(String(r.id)))!;
}

export async function deletePluginRow(id: string): Promise<void> {
  getSqlite().prepare("DELETE FROM plugins WHERE id = ?").run(id);
}

// ── Analysis runs ───────────────────────────────────────────────────────────

const RUN_JSON_COLS = ["report", "trace", "workspace", "skill_outputs", "market_snapshot", "inputs"] as const;
const RUN_JSON_LIST_COLS = ["skill_ids", "plugin_ids", "mcp_enabled"] as const;

export interface RunRow {
  id: string;
  user_id: string;
  status: string | null;
  symbol: string;
  share_name: string;
  agent_name: string;
  /** The agent card this run rides ("default" for the built-in one). */
  agent_id?: string | null;
  model: string | null;
  source: string | null;
  run_mode?: string | null;
  skill_id?: string | null;
  skill_ids?: string[] | null;
  plugin_ids?: string[] | null;
  mcp_enabled?: string[] | null;
  /** 0 = the run started without the yfinance toolbox; null = pre-v16 / on. */
  yahoo_enabled?: number | null;
  system_prompt?: string | null;
  /** The run's per-type inputs (the New Run form's fields) — null for runs
   *  that predate them or rode a type that declares none. */
  inputs?: Record<string, string> | null;
  report?: Record<string, unknown> | null;
  trace?: unknown[] | null;
  workspace?: Record<string, string> | null;
  skill_outputs?: unknown[] | null;
  market_snapshot?: Record<string, unknown> | null;
  duration?: number | null;
  /** LLM tokens the run consumed — copied from its trace's usage event. */
  tokens_in?: number | null;
  tokens_out?: number | null;
  error?: string | null;
  total_score?: number | null;
  quantitative_score?: number | null;
  qualitative_score?: number | null;
  fit_low?: number | null;
  fit_high?: number | null;
  coverage?: number | null;
  started_at?: string | null;
  created_at?: string;
  updated_at?: string;
  /** List summaries only: the report's verdict extracted via json_extract. */
  verdict?: Record<string, unknown> | null;
  [k: string]: unknown;
}

function runRowOut(r: any): RunRow {
  const row = { ...r } as Record<string, unknown>;
  for (const c of RUN_JSON_COLS) row[c] = fromJson(row[c], null);
  for (const c of RUN_JSON_LIST_COLS) row[c] = fromJson(row[c], null);
  return row as RunRow;
}

function runRowIn(row: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    out[k] = ((RUN_JSON_COLS as readonly string[]).includes(k) || (RUN_JSON_LIST_COLS as readonly string[]).includes(k)) && v != null ? toJson(v) : v;
  }
  return out;
}

export async function insertRunRow(row: Record<string, any>): Promise<void> {
  const r = runRowIn(row);
  if (!r.created_at) r.created_at = now();
  if (!r.updated_at) r.updated_at = r.created_at as string;
  const cols = Object.keys(r);
  getSqlite()
    .prepare(`INSERT OR REPLACE INTO analysis_runs (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .run(...cols.map((c) => sqlVal(r[c])));
}

export async function updateRunRow(id: string, patch: Record<string, any>): Promise<void> {
  const r = runRowIn(patch);
  r.updated_at = r.updated_at as string || now();
  const cols = Object.keys(r);
  if (!cols.length) return;
  getSqlite()
    .prepare(`UPDATE analysis_runs SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
    .run(...cols.map((c) => sqlVal(r[c])), id);
}

export async function updateRunRowForUser(userId: string, id: string, patch: Record<string, any>): Promise<void> {
  const r = runRowIn(patch);
  r.updated_at = r.updated_at as string || now();
  const cols = Object.keys(r);
  if (!cols.length) return;
  getSqlite()
    .prepare(`UPDATE analysis_runs SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND user_id = ?`)
    .run(...cols.map((c) => sqlVal(r[c])), id, userId);
}

/**
 * One run row.
 *
 * `workspace: true` also brings back the agent's working directory — every
 * plan, source and knowledge-base file it wrote (up to ~20MB), which costs
 * ~350ms of blob read + JSON.parse before a byte reaches the client. Only a
 * resume restores it, so every other read leaves the column out of the SELECT.
 */
export async function getRunRow(userId: string, id: string, opts: { workspace?: boolean } = {}): Promise<RunRow | null> {
  const cols = opts.workspace ? "*" : runReadColumns();
  const r = getSqlite().prepare(`SELECT ${cols} FROM analysis_runs WHERE id = ? AND user_id = ?`).get(id, userId) as any;
  return r ? runRowOut(r) : null;
}

/** Every analysis_runs column but `workspace`. Read from the live schema on
 *  each call, so a migration that adds a column can never leave this behind. */
function runReadColumns(): string {
  return (getSqlite().prepare("PRAGMA table_info(analysis_runs)").all() as Array<{ name: string }>)
    .map((c) => c.name)
    .filter((name) => name !== "workspace")
    .join(", ");
}

export async function listRunRows(userId: string): Promise<RunRow[]> {
  return getSqlite().prepare("SELECT * FROM analysis_runs WHERE user_id = ?").all(userId).map(runRowOut);
}

/** List payload: summary columns only, verdict extracted from the report json
 *  (the PostgREST `report->verdict` select flattened it to a `verdict` key). */
export async function listRunSummaries(userId: string): Promise<RunRow[]> {
  const rows = getSqlite()
    .prepare(
      `SELECT id, user_id, symbol, share_name, agent_name, agent_id, run_mode, skill_id, skill_ids, plugin_ids, mcp_enabled, system_prompt, inputs,
              status, total_score, quantitative_score, qualitative_score, coverage, fit_low, fit_high,
              duration, tokens_in, tokens_out, model, source, error, workflow_run_id, started_at, created_at, updated_at,
              json_extract(report, '$.verdict') AS verdict
       FROM analysis_runs WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(userId) as any[];
  return rows.map((r) => ({
    ...r,
    skill_ids: fromJson(r.skill_ids, null),
    plugin_ids: fromJson(r.plugin_ids, null),
    mcp_enabled: fromJson(r.mcp_enabled, null),
    inputs: fromJson(r.inputs, null),
    verdict: fromJson(r.verdict, null),
  }));
}

// ── Run token backfill (one-time: rows written before the token columns) ────

/**
 * Runs that finished before v14 still carry their usage event in the trace —
 * copy the tally across so older periods aren't blank on the insights tab.
 * One pass, then stamped in app_meta; unreadable traces stay at zero.
 */
export function backfillRunTokens(): void {
  if (getMeta("run_tokens_backfilled") === "1") return;
  const rows = getSqlite()
    .prepare(
      `SELECT id, trace FROM analysis_runs
       WHERE tokens_in = 0 AND tokens_out = 0 AND trace LIKE '%"usage"%'`,
    )
    .all() as Array<{ id: string; trace: string }>;
  const upd = getSqlite().prepare("UPDATE analysis_runs SET tokens_in = ?, tokens_out = ? WHERE id = ?");
  for (const r of rows) {
    try {
      const trace = JSON.parse(r.trace || "[]");
      if (!Array.isArray(trace)) continue;
      for (let i = trace.length - 1; i >= 0; i--) {
        const ev = trace[i];
        if (ev?.type !== "usage" || !ev.value) continue;
        const input = Math.max(0, Math.round(Number(ev.value.tokens_in) || 0));
        const output = Math.max(0, Math.round(Number(ev.value.tokens_out) || 0));
        if (input + output > 0) upd.run(input, output, r.id);
        break;
      }
    } catch {
      // a trace that won't parse contributes nothing — leave it at zero
    }
  }
  setMeta("run_tokens_backfilled", "1");
}

export async function deleteRunRow(userId: string, id: string): Promise<boolean> {
  // Returns whether a row actually died — the delete route 404s otherwise, so
  // a wrong-user or already-gone id never masquerades as a successful delete.
  const r = getSqlite().prepare("DELETE FROM analysis_runs WHERE id = ? AND user_id = ?").run(id, userId);
  return r.changes > 0;
}

// ── Plugin backfill (one-time: rows created before plugin_ids existed) ──────

/** Runs that predate the plugins column — skill_ids + agent_name feed the map. */
export function listRunsMissingPlugins(): { id: string; skill_ids: string[] | null; agent_name: string }[] {
  return getSqlite()
    .prepare("SELECT id, skill_ids, agent_name FROM analysis_runs WHERE plugin_ids IS NULL")
    .all()
    .map((r: any) => ({ ...r, skill_ids: fromJson<string[] | null>(r.skill_ids, null) })) as any;
}

export function setRunPluginIds(id: string, pluginIds: string[]): void {
  getSqlite().prepare("UPDATE analysis_runs SET plugin_ids = ? WHERE id = ?").run(toJson(pluginIds), id);
}

/** Fail every PENDING/RUNNING row (in-process runs die with the process).
 *  Progress signal = updated_at: trace/report flushes touch it every ~1.5s, so
 *  a run only matches this when nothing has written for 15 min — genuinely
 *  stuck, not merely long. (started_at was wrong: it failed live 15+ min runs.) */
export function failStaleRunRows(error: string, olderThanMs: number): void {
  const cutoff = new Date(Date.now() - olderThanMs).toISOString();
  getSqlite()
    .prepare(
      `UPDATE analysis_runs SET status = 'FAILED', error = ?, updated_at = ?
       WHERE status IN ('PENDING','RUNNING') AND (? = 0 OR (updated_at IS NOT NULL AND updated_at < ?))`,
    )
    .run(error, now(), olderThanMs, cutoff);
}

// ── Cron jobs (a payload on a schedule) ─────────────────────────────────────
// State lives on the row: next run, run reservation, last-run outcome and
// the failure streak the backoff ladder reads.

export interface CronJobRow {
  id: string;
  user_id: string;
  enabled: number;
  schedule_kind: string;
  schedule_json: string;
  payload_kind: string;
  payload_json: string;
  next_run_at_ms: number | null;
  running_at_ms: number | null;
  last_run_at_ms: number | null;
  last_status: string | null;
  last_error: string | null;
  last_duration_ms: number | null;
  last_run_id: string | null;
  consecutive_errors: number;
  created_at: string;
  updated_at: string;
}

export function insertCronJobRow(row: Record<string, any>): CronJobRow {
  const r: Record<string, any> = { ...row };
  if (!r.id) r.id = randomUUID();
  if (!r.created_at) r.created_at = now();
  if (!r.updated_at) r.updated_at = now();
  const cols = Object.keys(r);
  getSqlite()
    .prepare(`INSERT INTO cron_jobs (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .run(...cols.map((c) => (r as Record<string, unknown>)[c] as SQLInputValue));
  return getSqlite().prepare("SELECT * FROM cron_jobs WHERE id = ?").get(r.id) as unknown as CronJobRow;
}

export function listCronJobRows(userId: string): CronJobRow[] {
  return getSqlite()
    .prepare("SELECT * FROM cron_jobs WHERE user_id = ? ORDER BY created_at DESC")
    .all(userId) as unknown as CronJobRow[];
}

export function getCronJobRow(id: string): CronJobRow | null {
  return (getSqlite().prepare("SELECT * FROM cron_jobs WHERE id = ?").get(id) as unknown as CronJobRow | undefined) ?? null;
}

export function deleteCronJobRow(userId: string, id: string): void {
  getSqlite().prepare("DELETE FROM cron_jobs WHERE id = ? AND user_id = ?").run(id, userId);
}

export function updateCronJobRow(id: string, patch: Record<string, SQLInputValue>): void {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  getSqlite()
    .prepare(`UPDATE cron_jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => patch[k]), now(), id);
}

/** Jobs due right now: enabled, past their next run, unreserved. */
export function listDueCronJobRows(nowMs: number): CronJobRow[] {
  return getSqlite()
    .prepare(
      "SELECT * FROM cron_jobs WHERE enabled = 1 AND next_run_at_ms IS NOT NULL AND next_run_at_ms <= ? AND running_at_ms IS NULL",
    )
    .all(nowMs) as unknown as CronJobRow[];
}

/** Earliest pending deadline across enabled jobs — what the gateway's single
 *  wake timer arms for (null = no job due, ever). */
export function minNextRunAtMs(): number | null {
  const row = getSqlite()
    .prepare("SELECT MIN(next_run_at_ms) AS n FROM cron_jobs WHERE enabled = 1 AND next_run_at_ms IS NOT NULL")
    .get() as { n: number | null } | undefined;
  return row?.n ?? null;
}

/** Atomic claim: only one dispatcher may hold a job's reservation. */
export function reserveCronJob(id: string, atMs: number): boolean {
  const res = getSqlite()
    .prepare("UPDATE cron_jobs SET running_at_ms = ?, updated_at = ? WHERE id = ? AND running_at_ms IS NULL")
    .run(atMs, now(), id);
  return res.changes > 0;
}

/** Reservations die with the process — boot clears the leftovers, leaving an
 *  "interrupted by restart" history row so a cut-off fire stays visible
 *  (the job itself re-fires via the boot tick; this is the receipt). */
export function clearStaleCronReservations(): void {
  const db = getSqlite();
  const stale = db
    .prepare("SELECT id, user_id, running_at_ms FROM cron_jobs WHERE running_at_ms IS NOT NULL")
    .all() as unknown as { id: string; user_id: string; running_at_ms: number }[];
  const nowMs = Date.now();
  for (const row of stale) {
    insertCronRunRow({
      job_id: row.id,
      user_id: row.user_id,
      trigger: "schedule",
      status: "ERROR",
      started_at_ms: row.running_at_ms,
      finished_at_ms: nowMs,
      duration_ms: nowMs - row.running_at_ms,
      error: "interrupted by restart",
    });
  }
  db.prepare("UPDATE cron_jobs SET running_at_ms = NULL WHERE running_at_ms IS NOT NULL").run();
}

// ── Cron runs (history, newest first) ───────────────────────────────────────

export interface CronRunRow {
  id: string;
  job_id: string;
  user_id: string;
  trigger: string;
  status: string;
  started_at_ms: number;
  finished_at_ms: number | null;
  duration_ms: number | null;
  error: string | null;
  run_id: string | null;
  created_at: string;
}

export function insertCronRunRow(row: Record<string, any>): void {
  const r: Record<string, any> = { ...row };
  if (!r.id) r.id = randomUUID();
  if (!r.created_at) r.created_at = now();
  const cols = Object.keys(r);
  getSqlite()
    .prepare(`INSERT INTO cron_runs (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .run(...cols.map((c) => (r as Record<string, unknown>)[c] as SQLInputValue));
}

export function listCronRunRows(jobId: string, limit = 20): CronRunRow[] {
  return getSqlite()
    .prepare("SELECT * FROM cron_runs WHERE job_id = ? ORDER BY started_at_ms DESC LIMIT ?")
    .all(jobId, limit) as unknown as CronRunRow[];
}

/** History cap: keep the newest `keep` rows per job (finalize trims). */
export function pruneCronRunRows(jobId: string, keep: number): void {
  getSqlite()
    .prepare(
      `DELETE FROM cron_runs WHERE job_id = ? AND id NOT IN (
         SELECT id FROM cron_runs WHERE job_id = ? ORDER BY started_at_ms DESC, id DESC LIMIT ?
       )`,
    )
    .run(jobId, jobId, keep);
}

// ── Watchlists ───────────────────────────────────────────────────────────────
// One row per named list; `items` is the JSON array of watched symbols. Runs
// are joined on the client from the analyses already loaded on the home page.

export interface WatchlistItem {
  symbol: string;
  source?: string;
  name?: string;
}

export interface WatchlistRow {
  id: string;
  user_id: string;
  name: string;
  items: WatchlistItem[];
  created_at: string;
  updated_at: string;
}

function watchlistRowOut(r: any): WatchlistRow {
  return { ...r, items: fromJson<WatchlistItem[]>(r.items, []) };
}

export async function listWatchlistRows(userId: string): Promise<WatchlistRow[]> {
  return getSqlite()
    .prepare("SELECT * FROM watchlists WHERE user_id = ? ORDER BY created_at ASC")
    .all(userId)
    .map(watchlistRowOut);
}

export async function getWatchlistRow(userId: string, id: string): Promise<WatchlistRow | null> {
  const r = getSqlite()
    .prepare("SELECT * FROM watchlists WHERE id = ? AND user_id = ?")
    .get(id, userId) as any;
  return r ? watchlistRowOut(r) : null;
}

export async function insertWatchlistRow(row: {
  user_id: string;
  name: string;
  items?: WatchlistItem[];
}): Promise<WatchlistRow> {
  const id = randomUUID();
  getSqlite()
    .prepare("INSERT INTO watchlists (id, user_id, name, items) VALUES (?, ?, ?, ?)")
    .run(id, row.user_id, row.name, toJson(row.items ?? []));
  const out = getSqlite().prepare("SELECT * FROM watchlists WHERE id = ?").get(id) as any;
  return watchlistRowOut(out);
}

export async function updateWatchlistRow(
  userId: string,
  id: string,
  patch: { name?: string; items?: WatchlistItem[] },
): Promise<WatchlistRow | null> {
  const sets: string[] = [];
  const vals: SQLInputValue[] = [];
  if (patch.name !== undefined) { sets.push("name = ?"); vals.push(sqlVal(patch.name)); }
  if (patch.items !== undefined) { sets.push("items = ?"); vals.push(sqlVal(toJson(patch.items))); }
  if (!sets.length) return getWatchlistRow(userId, id);
  sets.push("updated_at = ?");
  vals.push(sqlVal(now()));
  vals.push(sqlVal(id), sqlVal(userId));
  const res = getSqlite()
    .prepare(`UPDATE watchlists SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`)
    .run(...vals);
  return res.changes ? getWatchlistRow(userId, id) : null;
}

export async function deleteWatchlistRow(userId: string, id: string): Promise<boolean> {
  return getSqlite()
    .prepare("DELETE FROM watchlists WHERE id = ? AND user_id = ?")
    .run(id, userId).changes > 0;
}

// ── watchlist agents + batch runs ────────────────────────────────────────────
// A watchlist links the user's global agent cards (watchlist_agents). Each
// batch run (batch_runs) fans out one analysis run per stock × agent, tagged
// analysis_runs.batch_id so progress aggregates read straight off run rows.

export interface BatchRunRow {
  id: string;
  user_id: string;
  watchlist_id: string;
  agent_ids: string[];
  total: number;
  status: string;
  created_at: string;
  updated_at: string;
}

function batchRowOut(r: any): BatchRunRow {
  return { ...r, agent_ids: fromJson<string[]>(r.agent_ids, []) };
}

export function insertBatchRunRow(row: {
  id: string;
  user_id: string;
  watchlist_id: string;
  agent_ids: string[];
  total: number;
}): BatchRunRow {
  getSqlite()
    .prepare(
      "INSERT INTO batch_runs (id, user_id, watchlist_id, agent_ids, total, status) VALUES (?, ?, ?, ?, ?, 'RUNNING')",
    )
    .run(row.id, row.user_id, row.watchlist_id, JSON.stringify(row.agent_ids), row.total);
  return getBatchRunRow(row.id)!;
}

export function getBatchRunRow(id: string): BatchRunRow | null {
  const r = getSqlite().prepare("SELECT * FROM batch_runs WHERE id = ?").get(id) as any;
  return r ? batchRowOut(r) : null;
}

/** The watchlist's most recent batch — what the progress bar renders (idle
 *  bars show the last batch's state, per the Q9 decision). */
export function getLatestBatchRunRow(userId: string, watchlistId: string): BatchRunRow | null {
  const r = getSqlite()
    .prepare("SELECT * FROM batch_runs WHERE user_id = ? AND watchlist_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(userId, watchlistId) as any;
  return r ? batchRowOut(r) : null;
}

export function updateBatchRunStatus(id: string, status: string): void {
  getSqlite()
    .prepare("UPDATE batch_runs SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .run(status, id);
}

/** One row per (symbol, agent) pair the batch dispatched — the raw counts
 *  the progress aggregate classifies, plus run id + verdict so the UI can
 *  link each cell to its run. */
export function batchRunStatusRows(batchId: string): {
  id: string;
  symbol: string;
  agent_id: string | null;
  status: string | null;
  verdict: string | null;
}[] {
  return getSqlite()
    .prepare(
      `SELECT id, symbol, agent_id, status, json_extract(report, '$.verdict') AS verdict
       FROM analysis_runs WHERE batch_id = ?`,
    )
    .all(batchId) as any;
}

export function listWatchlistAgentIds(watchlistId: string): string[] {
  return (getSqlite()
    .prepare("SELECT agent_id FROM watchlist_agents WHERE watchlist_id = ? ORDER BY agent_id")
    .all(watchlistId) as any[]).map((r) => r.agent_id as string);
}

export function linkWatchlistAgent(userId: string, watchlistId: string, agentId: string): void {
  getSqlite()
    .prepare("INSERT OR IGNORE INTO watchlist_agents (watchlist_id, agent_id, user_id) VALUES (?, ?, ?)")
    .run(watchlistId, agentId, userId);
}

export function unlinkWatchlistAgent(userId: string, watchlistId: string, agentId: string): boolean {
  return (
    getSqlite()
      .prepare("DELETE FROM watchlist_agents WHERE watchlist_id = ? AND agent_id = ? AND user_id = ?")
      .run(watchlistId, agentId, userId).changes > 0
  );
}

// ── portfolios ───────────────────────────────────────────────────────────────
// One JSON payload per portfolio (`data`: trades, dividends, benchmarks,
// interviews, navSeries). Everything derived — holdings, XIRR, P&L — is
// computed client-side from that payload.

export interface PortfolioRow {
  id: string;
  user_id: string;
  name: string;
  data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

function portfolioRowOut(r: any): PortfolioRow {
  return { ...r, data: fromJson<Record<string, unknown>>(r.data, {}) };
}

export async function listPortfolioRows(userId: string): Promise<PortfolioRow[]> {
  return getSqlite()
    .prepare("SELECT * FROM portfolios WHERE user_id = ? ORDER BY created_at ASC")
    .all(userId)
    .map(portfolioRowOut);
}

export async function getPortfolioRow(userId: string, id: string): Promise<PortfolioRow | null> {
  const r = getSqlite()
    .prepare("SELECT * FROM portfolios WHERE id = ? AND user_id = ?")
    .get(id, userId) as any;
  return r ? portfolioRowOut(r) : null;
}

export async function insertPortfolioRow(row: {
  user_id: string;
  name: string;
  data?: Record<string, unknown>;
}): Promise<PortfolioRow> {
  const id = randomUUID();
  getSqlite()
    .prepare("INSERT INTO portfolios (id, user_id, name, data) VALUES (?, ?, ?, ?)")
    .run(id, row.user_id, row.name, toJson(row.data ?? {}));
  const out = getSqlite().prepare("SELECT * FROM portfolios WHERE id = ?").get(id) as any;
  return portfolioRowOut(out);
}

export async function updatePortfolioRow(
  userId: string,
  id: string,
  patch: { name?: string; data?: Record<string, unknown> },
): Promise<PortfolioRow | null> {
  const sets: string[] = [];
  const vals: SQLInputValue[] = [];
  if (patch.name !== undefined) { sets.push("name = ?"); vals.push(sqlVal(patch.name)); }
  if (patch.data !== undefined) { sets.push("data = ?"); vals.push(sqlVal(toJson(patch.data))); }
  if (!sets.length) return getPortfolioRow(userId, id);
  sets.push("updated_at = ?");
  vals.push(sqlVal(now()));
  vals.push(sqlVal(id), sqlVal(userId));
  const res = getSqlite()
    .prepare(`UPDATE portfolios SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`)
    .run(...vals);
  return res.changes ? getPortfolioRow(userId, id) : null;
}

export async function deletePortfolioRow(userId: string, id: string): Promise<boolean> {
  return getSqlite()
    .prepare("DELETE FROM portfolios WHERE id = ? AND user_id = ?")
    .run(id, userId).changes > 0;
}

// ── portfolio chat ───────────────────────────────────────────────────────────
// Conversations with the portfolio manager, kept in their OWN tables on
// purpose: a chat turn is never a research report, so it never lands in
// `analysis_runs`, never enters the research list and never runs the report
// contract. A message stores its own trace, so reopening a thread shows the
// same steps the run page showed — as history, not as a run.

export interface ChatSessionRow {
  id: string;
  user_id: string;
  portfolio_id: string;
  /** First user message, trimmed — the dropdown's label. */
  title: string;
  created_at: string;
  updated_at: string;
  /** Message count — rides the list payload for the session menu. */
  message_count?: number;
}

/** Assistant turns move pending → running → complete | error. */
export type ChatMessageStatus = "pending" | "running" | "complete" | "error";

export interface ChatMessageRow {
  id: string;
  session_id: string;
  user_id: string;
  seq: number;
  role: "user" | "assistant";
  text: string;
  status: ChatMessageStatus;
  error: string | null;
  /** The turn's trace in the persisted/SSE row shape the timeline renders. */
  trace: unknown[];
  model: string | null;
  agent_id: string | null;
  created_at: string;
  updated_at: string;
}

function chatMessageOut(r: any): ChatMessageRow {
  return { ...r, trace: fromJson<unknown[]>(r.trace, []) };
}

export async function listChatSessionRows(userId: string, portfolioId: string): Promise<ChatSessionRow[]> {
  return getSqlite()
    .prepare(
      `SELECT s.*, (SELECT count(*) FROM chat_messages m WHERE m.session_id = s.id) AS message_count
       FROM chat_sessions s WHERE s.user_id = ? AND s.portfolio_id = ?
       ORDER BY s.updated_at DESC`,
    )
    .all(userId, portfolioId) as unknown as ChatSessionRow[];
}

export async function getChatSessionRow(userId: string, id: string): Promise<ChatSessionRow | null> {
  const r = getSqlite()
    .prepare("SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?")
    .get(id, userId) as any;
  return r ?? null;
}

export async function insertChatSessionRow(row: {
  user_id: string;
  portfolio_id: string;
  title?: string;
}): Promise<ChatSessionRow> {
  const id = randomUUID();
  getSqlite()
    .prepare("INSERT INTO chat_sessions (id, user_id, portfolio_id, title) VALUES (?, ?, ?, ?)")
    .run(id, row.user_id, row.portfolio_id, row.title ?? "");
  return (await getChatSessionRow(row.user_id, id))!;
}

/** Bump the session (and optionally retitle it) — every landed message does. */
export async function touchChatSessionRow(
  userId: string,
  id: string,
  patch: { title?: string } = {},
): Promise<void> {
  const sets: string[] = ["updated_at = ?"];
  const vals: SQLInputValue[] = [sqlVal(now())];
  if (patch.title !== undefined) {
    sets.push("title = ?");
    vals.push(sqlVal(patch.title));
  }
  vals.push(sqlVal(id), sqlVal(userId));
  getSqlite()
    .prepare(`UPDATE chat_sessions SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`)
    .run(...vals);
}

export async function deleteChatSessionRow(userId: string, id: string): Promise<boolean> {
  const own = await getChatSessionRow(userId, id);
  if (!own) return false;
  // No FK cascade declared (the schema stays dependency-free) — delete the
  // thread with the session.
  getSqlite().prepare("DELETE FROM chat_messages WHERE session_id = ? AND user_id = ?").run(id, userId);
  getSqlite().prepare("DELETE FROM chat_sessions WHERE id = ? AND user_id = ?").run(id, userId);
  return true;
}

export async function listChatMessageRows(sessionId: string): Promise<ChatMessageRow[]> {
  return getSqlite()
    .prepare("SELECT * FROM chat_messages WHERE session_id = ? ORDER BY seq ASC")
    .all(sessionId)
    .map(chatMessageOut);
}

export async function getChatMessageRow(userId: string, id: string): Promise<ChatMessageRow | null> {
  const r = getSqlite()
    .prepare("SELECT * FROM chat_messages WHERE id = ? AND user_id = ?")
    .get(id, userId) as any;
  return r ? chatMessageOut(r) : null;
}

export async function insertChatMessageRow(row: {
  session_id: string;
  user_id: string;
  role: "user" | "assistant";
  text?: string;
  status?: ChatMessageStatus;
  model?: string | null;
  agent_id?: string | null;
}): Promise<ChatMessageRow> {
  const id = randomUUID();
  const seq = (
    getSqlite()
      .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM chat_messages WHERE session_id = ?")
      .get(row.session_id) as { n: number }
  ).n;
  getSqlite()
    .prepare(
      `INSERT INTO chat_messages (id, session_id, user_id, seq, role, text, status, model, agent_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      row.session_id,
      row.user_id,
      seq,
      row.role,
      row.text ?? "",
      row.status ?? (row.role === "assistant" ? "pending" : "complete"),
      row.model ?? null,
      row.agent_id ?? null,
    );
  return (await getChatMessageRow(row.user_id, id))!;
}

/** Write a turn's progress/final state. `trace` replaces the whole array —
 *  the collector flushes the full list, same as a run row. */
export async function updateChatMessageRow(
  id: string,
  patch: {
    text?: string;
    status?: ChatMessageStatus;
    error?: string | null;
    trace?: unknown[];
    model?: string;
  },
): Promise<void> {
  const sets: string[] = [];
  const vals: SQLInputValue[] = [];
  if (patch.text !== undefined) { sets.push("text = ?"); vals.push(sqlVal(patch.text)); }
  if (patch.status !== undefined) { sets.push("status = ?"); vals.push(sqlVal(patch.status)); }
  if (patch.error !== undefined) { sets.push("error = ?"); vals.push(sqlVal(patch.error)); }
  if (patch.trace !== undefined) { sets.push("trace = ?"); vals.push(sqlVal(toJson(patch.trace))); }
  if (patch.model !== undefined) { sets.push("model = ?"); vals.push(sqlVal(patch.model)); }
  if (!sets.length) return;
  sets.push("updated_at = ?");
  vals.push(sqlVal(now()), sqlVal(id));
  getSqlite().prepare(`UPDATE chat_messages SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
}

/** True while a turn is still in flight — the API answers 409 instead of
 *  letting a second send race the first inside one session. */
export async function chatSessionHasLiveTurn(sessionId: string): Promise<boolean> {
  return !!getSqlite()
    .prepare("SELECT 1 AS x FROM chat_messages WHERE session_id = ? AND status IN ('pending','running') LIMIT 1")
    .get(sessionId);
}

// ── api_usage / builder_sessions / app_meta ─────────────────────────────────

export interface UsageRow {
  day: string;
  provider: string;
  key_ref: string;
  model_id: string;
  requests: number;
  tokens_in: number;
  tokens_out: number;
  failures: number;
}

export function flushApiUsage(rows: UsageRow[]): void {
  const stmt = getSqlite().prepare(
    `INSERT INTO api_usage (day, provider, key_ref, model_id, requests, tokens_in, tokens_out, failures)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (day, provider, key_ref, model_id) DO UPDATE SET
       requests = excluded.requests, tokens_in = excluded.tokens_in,
       tokens_out = excluded.tokens_out, failures = excluded.failures`,
  );
  for (const r of rows) stmt.run(r.day, r.provider, r.key_ref, r.model_id, r.requests, r.tokens_in, r.tokens_out, r.failures);
}

export function insertBuilderSessionTurn(sessionId: string, userId: string, turnIndex: number, userMessage: string, draft: unknown, annotations: unknown, sources: unknown): void {
  getSqlite()
    .prepare(
      `INSERT INTO builder_sessions (session_id, user_id, turn_index, user_message, agent_draft_snapshot, annotations, sources)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(sessionId, userId, turnIndex, userMessage, toJson(draft), toJson(annotations), toJson(sources));
}

export function getMeta(key: string): string | null {
  const r = getSqlite().prepare("SELECT value FROM app_meta WHERE key = ?").get(key) as any;
  return r?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  getSqlite()
    .prepare("INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

// ── Workflows — chains of runs (input → agent-run → card steps) ─────────────

export interface WorkflowRunRow {
  id: string;
  user_id: string;
  workflow_slug: string;
  name: string;
  status: string;
  trigger: string;
  context: Record<string, unknown>;
  total_steps: number;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface WorkflowStepRow {
  id: string;
  workflow_run_id: string;
  seq: number;
  node_id: string;
  kind: string;
  label: string;
  status: string;
  config: Record<string, unknown>;
  entity: string | null;
  analysis_run_id: string | null;
  output: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** Detail reads only: the linked run's display fields + report excerpt. */
  share_name?: string | null;
  agent_name?: string | null;
  run_status?: string | null;
  verdict?: Record<string, unknown> | null;
  excerpt?: string | null;
}

export interface OpportunityCardRow {
  id: string;
  user_id: string;
  kind: string;
  workflow_run_id: string | null;
  analysis_run_id: string | null;
  title: string;
  one_liner: string;
  payload: Record<string, unknown>;
  created_at: string;
  /** Joined off analysis_runs (graded in the background — always live). */
  verdict?: Record<string, unknown> | null;
  run_status?: string | null;
  agent_name?: string | null;
  agent_id?: string | null;
  symbol?: string | null;
  share_name?: string | null;
  source?: string | null;
}

function workflowRunOut(r: any): WorkflowRunRow {
  return { ...r, context: fromJson<Record<string, unknown>>(r.context, {}) };
}

function workflowStepOut(r: any): WorkflowStepRow {
  const out = { ...r, config: fromJson<Record<string, unknown>>(r.config, {}), output: fromJson<Record<string, unknown> | null>(r.output, null) };
  if ("verdict" in out) out.verdict = fromJson<Record<string, unknown> | null>(out.verdict, null);
  return out;
}

export function insertWorkflowRunRow(row: {
  id: string;
  user_id: string;
  workflow_slug: string;
  name: string;
  status?: string;
  trigger?: string;
  total_steps?: number;
}): void {
  getSqlite()
    .prepare(
      `INSERT INTO workflow_runs (id, user_id, workflow_slug, name, status, trigger, total_steps, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'RUNNING' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END)`,
    )
    .run(row.id, row.user_id, row.workflow_slug, row.name, row.status ?? "QUEUED", row.trigger ?? "manual", row.total_steps ?? 0, row.status ?? "QUEUED");
}

export function updateWorkflowRunRow(id: string, patch: Record<string, any>): void {
  const cols = Object.keys(patch);
  if (!cols.length) return;
  getSqlite()
    .prepare(`UPDATE workflow_runs SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
    .run(...cols.map((c) => (patch[c] === undefined ? null : patch[c])), id);
}

export function getWorkflowRunRow(id: string): WorkflowRunRow | null {
  const r = getSqlite().prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id) as any;
  return r ? workflowRunOut(r) : null;
}

export function getWorkflowRunRowForUser(userId: string, id: string): WorkflowRunRow | null {
  const r = getSqlite().prepare("SELECT * FROM workflow_runs WHERE id = ? AND user_id = ?").get(id, userId) as any;
  return r ? workflowRunOut(r) : null;
}

export function listWorkflowRunRows(userId: string, limit = 100): WorkflowRunRow[] {
  return (getSqlite()
    .prepare("SELECT * FROM workflow_runs WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(userId, limit) as any[]).map(workflowRunOut);
}

/** Live RUNNING steps of a workflow run — the abort path's run ids. */
export function runningAnalysisRunIds(workflowRunId: string): string[] {
  return (getSqlite()
    .prepare(`SELECT id FROM analysis_runs WHERE workflow_run_id = ? AND status IN ('PENDING','RUNNING','PROCESSING')`)
    .all(workflowRunId) as any[]).map((r) => r.id as string);
}

/** Collective token totals per workflow run — one GROUP BY over the child
 *  analysis runs, so a flow run's row shows the real cost of every node. */
export function workflowTokenTotals(
  runIds: string[],
): Map<string, { tokens_in: number; tokens_out: number; runs: number }> {
  const out = new Map<string, { tokens_in: number; tokens_out: number; runs: number }>();
  if (!runIds.length) return out;
  const marks = runIds.map(() => "?").join(",");
  const rows = getSqlite()
    .prepare(
      `SELECT workflow_run_id AS id, COALESCE(SUM(tokens_in),0) AS tokens_in,
              COALESCE(SUM(tokens_out),0) AS tokens_out, COUNT(*) AS runs
       FROM analysis_runs WHERE workflow_run_id IN (${marks}) GROUP BY workflow_run_id`,
    )
    .all(...runIds) as any[];
  for (const r of rows) out.set(r.id, { tokens_in: r.tokens_in, tokens_out: r.tokens_out, runs: r.runs });
  return out;
}

export function insertWorkflowStepRow(row: {
  id: string;
  workflow_run_id: string;
  seq: number;
  node_id: string;
  kind: string;
  label: string;
  status?: string;
  config?: Record<string, unknown>;
  entity?: string | null;
  analysis_run_id?: string | null;
  output?: Record<string, unknown> | null;
  started_at?: string | null;
}): void {
  getSqlite()
    .prepare(
      `INSERT INTO workflow_steps (id, workflow_run_id, seq, node_id, kind, label, status, config, entity, analysis_run_id, output, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.workflow_run_id,
      row.seq,
      row.node_id,
      row.kind,
      row.label,
      row.status ?? "PENDING",
      toJson(row.config ?? {}),
      row.entity ?? null,
      row.analysis_run_id ?? null,
      row.output != null ? toJson(row.output) : null,
      row.started_at ?? new Date().toISOString(),
    );
}

export function updateWorkflowStepRow(id: string, patch: Record<string, any>): void {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = k === "config" || k === "output" ? (v == null ? null : toJson(v)) : v;
  }
  const cols = Object.keys(out);
  if (!cols.length) return;
  getSqlite()
    .prepare(`UPDATE workflow_steps SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
    .run(...cols.map((c) => out[c]), id);
}

export function listWorkflowStepRows(workflowRunId: string): WorkflowStepRow[] {
  return (getSqlite()
    .prepare("SELECT * FROM workflow_steps WHERE workflow_run_id = ? ORDER BY seq")
    .all(workflowRunId) as any[]).map(workflowStepOut);
}

/** Steps + the linked run's display fields and a report excerpt — one read
 *  feeds the whole "summary of decisions" timeline. */
export function listWorkflowStepDetails(workflowRunId: string): WorkflowStepRow[] {
  return (getSqlite()
    .prepare(
      `SELECT s.*, r.share_name, r.agent_name, r.status AS run_status,
              json_extract(r.report, '$.verdict') AS verdict,
              substr(json_extract(r.report, '$.markdown'), 1, 280) AS excerpt
       FROM workflow_steps s
       LEFT JOIN analysis_runs r ON r.id = s.analysis_run_id
       WHERE s.workflow_run_id = ? ORDER BY s.seq`,
    )
    .all(workflowRunId) as any[])
    .map((r) => {
      const out = workflowStepOut(r);
      out.verdict = fromJson<Record<string, unknown> | null>(r.verdict, null);
      out.excerpt = r.excerpt ?? null;
      return out;
    });
}

export function insertOpportunityCardRow(row: {
  id: string;
  user_id: string;
  kind: string;
  workflow_run_id?: string | null;
  analysis_run_id?: string | null;
  title: string;
  one_liner?: string;
  payload?: Record<string, unknown>;
}): void {
  getSqlite()
    .prepare(
      `INSERT INTO opportunity_cards (id, user_id, kind, workflow_run_id, analysis_run_id, title, one_liner, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.user_id,
      row.kind,
      row.workflow_run_id ?? null,
      row.analysis_run_id ?? null,
      row.title,
      row.one_liner ?? "",
      toJson(row.payload ?? {}),
    );
}

/** Cards for the opportunities feed, verdict/status live off the source run
 *  (the background grade may land long after the card was written). */
export function listOpportunityCardRows(userId: string, kind?: string): OpportunityCardRow[] {
  return (getSqlite()
    .prepare(
      `SELECT c.*, json_extract(r.report, '$.verdict') AS verdict,
              r.status AS run_status, r.agent_name, r.agent_id, r.symbol, r.share_name, r.source
       FROM opportunity_cards c
       LEFT JOIN analysis_runs r ON r.id = c.analysis_run_id
       WHERE c.user_id = ? AND (? = '' OR c.kind = ?)
       ORDER BY c.created_at DESC, c.rowid DESC`,
    )
    .all(userId, kind ?? "", kind ?? "") as any[])
    .map((r) => {
      const out = { ...r, payload: fromJson<Record<string, unknown>>(r.payload, {}) } as OpportunityCardRow;
      out.verdict = fromJson<Record<string, unknown> | null>(r.verdict, null);
      return out;
    });
}
