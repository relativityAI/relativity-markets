/**
 * Watchlist batch runs — every linked agent × every stock in one list.
 *
 * POST /watchlists/:id/batch-runs inserts a batch_runs row, then fans the
 * (stock × agent) pairs through the SAME admission lanes a manual run rides:
 * the dispatcher loops the pairs, taking a lane slot per pair (lanes no longer
 * bound concurrency — they track in-flight runs), so a 150-run batch never
 * blocks the request, never 429s the caller, and never
 * starves single runs. Runs carry analysis_runs.batch_id; progress is a
 * GROUP-style read over those rows — no summary table (Q1: ~50 p99 reads).
 *
 * Durability (Q6): completed runs are never re-executed; the existing stale
 * run sweep fails zombie rows. A batch whose dispatch died mid-way keeps an
 * honest count (pending = pairs that never got a row) — `status` flips to
 * COMPLETED only when every pair is terminal, and back if a retry reopens one.
 */
import { randomUUID } from "node:crypto";
import { laneAcquire, laneRelease, type Lane } from "../gateway/lanes.js";
import {
  getWatchlistRow,
  insertBatchRunRow,
  getLatestBatchRunRow,
  batchRunStatusRows,
  updateBatchRunStatus,
  listWatchlistAgentIds,
  type BatchRunRow,
} from "../db/repo.js";
import { log } from "../shared/log.js";

/** Run status buckets — mirrors client/src/lib/runStatus.ts: anything we
 *  don't know is still ongoing, so an unexpected status can't fake "done". */
const DONE = new Set(["completed", "complete", "success"]);
const FAILED = new Set(["error", "failed", "canceled", "cancelled", "timeout", "budget_exhausted"]);

export interface BatchCounts {
  total: number;
  completed: number;
  ongoing: number;
  failed: number;
  /** Pairs with no run row yet — queued behind the lanes, or lost to a crash. */
  pending: number;
}

/** One dispatched (stock × agent) run — drives the per-stock agent strip:
 *  which agent is done/pending, its verdict, and the run to link to. */
export interface BatchRunEntry {
  run_id: string;
  symbol: string;
  agent_id: string | null;
  status: string | null;
  verdict: string | null;
}

export interface BatchProgress extends BatchCounts {
  id: string;
  status: string;
  created_at: string;
  by_symbol: Record<string, BatchCounts>;
  runs: BatchRunEntry[];
}

function fail(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function startWatchlistBatch(o: {
  userId: string;
  watchlistId: string;
  /** Explicit subset; absent = every linked agent. */
  agentIds?: string[];
  /** Manual batches ride `main` (the button's pool); scheduled ones `cron`. */
  lane?: Lane;
}): Promise<{ id: string; total: number }> {
  const wl = await getWatchlistRow(o.userId, o.watchlistId);
  if (!wl) throw fail(404, "Watchlist not found");
  const agentIds = (o.agentIds?.length ? o.agentIds : listWatchlistAgentIds(wl.id)).filter(Boolean);
  const items = (wl.items || []).filter((i) => i && i.symbol);
  const total = items.length * agentIds.length;
  if (!total) {
    throw fail(400, items.length ? "Link at least one agent to this watchlist first." : "This watchlist has no stocks.");
  }
  const batch = insertBatchRunRow({
    id: randomUUID(),
    user_id: o.userId,
    watchlist_id: wl.id,
    agent_ids: agentIds,
    total,
  });
  void dispatchBatch(batch, items, o.lane ?? "main");
  return { id: batch.id, total };
}

/** Fire-and-forget fan-out: acquire a lane slot per pair, launch, release the
 *  slot when the run settles (onDone fires exactly once — runs.ts contract). */
async function dispatchBatch(
  batch: BatchRunRow,
  items: { symbol: string; source?: string; name?: string }[],
  lane: Lane,
): Promise<void> {
  try {
    const { startAnalysisRun } = await import("./runs.js"); // lazy: heavy harness graph
    for (const item of items) {
      for (const agentId of batch.agent_ids) {
        const slot = randomUUID();
        while (!laneAcquire(lane, slot)) await sleep(2000); // backpressure, not 429
        try {
          await startAnalysisRun({
            userId: batch.user_id,
            symbol: item.symbol,
            shareName: item.name,
            source: String(item.source || "NSE").toUpperCase(),
            agentId,
            batchId: batch.id,
            onDone: () => laneRelease(lane, slot),
          });
        } catch (e: any) {
          laneRelease(lane, slot);
          log.warn("[batch]", `${batch.id} ${item.symbol}/${agentId} failed to start: ${e?.message || e}`);
        }
      }
    }
  } catch (e: any) {
    log.warn("[batch]", `${batch.id} dispatch died: ${e?.message || e}`);
  }
}

/** Latest batch + aggregate counts for one watchlist (the progress bars).
 *  One pass over the batch's run rows; the by-symbol split feeds the
 *  per-stock bars without a second request. */
export function batchProgressFor(userId: string, watchlistId: string): BatchProgress | null {
  const batch = getLatestBatchRunRow(userId, watchlistId);
  if (!batch) return null;
  const perSymbol: Record<string, BatchCounts> = {};
  const symbolTotal = batch.agent_ids.length;
  const runs: BatchRunEntry[] = [];
  let completed = 0;
  let ongoing = 0;
  let failed = 0;
  for (const r of batchRunStatusRows(batch.id)) {
    runs.push({
      run_id: r.id,
      symbol: r.symbol,
      agent_id: r.agent_id,
      status: r.status,
      verdict: r.verdict == null ? null : String(r.verdict),
    });
    const key = String(r.status || "").trim().toLowerCase();
    const bucket = DONE.has(key) ? "completed" : FAILED.has(key) ? "failed" : "ongoing";
    const c =
      perSymbol[r.symbol] ||
      (perSymbol[r.symbol] = { total: symbolTotal, completed: 0, ongoing: 0, failed: 0, pending: 0 });
    c[bucket]++;
    if (bucket === "completed") completed++;
    else if (bucket === "ongoing") ongoing++;
    else failed++;
  }
  const pending = Math.max(0, batch.total - completed - ongoing - failed);
  for (const c of Object.values(perSymbol)) c.pending = Math.max(0, c.total - c.completed - c.ongoing - c.failed);
  // Every pair terminal → done. A dispatch that died mid-way leaves pairs
  // pending forever with status RUNNING — the counts stay honest either way.
  const status = ongoing === 0 && completed + failed >= batch.total ? "COMPLETED" : "RUNNING";
  if (status !== batch.status) updateBatchRunStatus(batch.id, status);
  return {
    id: batch.id,
    status,
    created_at: batch.created_at,
    total: batch.total,
    completed,
    ongoing,
    failed,
    pending,
    by_symbol: perSymbol,
    runs,
  };
}
