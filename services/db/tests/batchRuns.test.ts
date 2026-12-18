import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Repo opens its DB lazily from config — point it at a throwaway file before
// the first import (config caches the env at module load).
const dir = mkdtempSync(join(tmpdir(), "relativity-batch-"));
process.env.SQLITE_PATH = join(dir, "test.db");
const repo = await import("../repo.js");
const { getSqlite } = await import("../sqlite.js");
const { batchProgressFor } = await import("../../api/batch.js");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("watchlist batch runs", () => {
  it("v11 schema: batch columns and link tables exist", () => {
    const db = getSqlite();
    const runCols = (db.prepare("PRAGMA table_info(analysis_runs)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(runCols).toContain("batch_id");
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name);
    expect(tables).toContain("batch_runs");
    expect(tables).toContain("watchlist_agents");
  });

  it("links and unlinks global agents on a watchlist", async () => {
    const wl = await repo.insertWatchlistRow({ user_id: "local", name: "L", items: [{ symbol: "A" }] });
    repo.linkWatchlistAgent("local", wl.id, "growth");
    repo.linkWatchlistAgent("local", wl.id, "value");
    repo.linkWatchlistAgent("local", wl.id, "growth"); // idempotent
    expect(repo.listWatchlistAgentIds(wl.id)).toEqual(["growth", "value"]);
    expect(repo.unlinkWatchlistAgent("local", wl.id, "value")).toBe(true);
    expect(repo.unlinkWatchlistAgent("local", wl.id, "value")).toBe(false);
    expect(repo.listWatchlistAgentIds(wl.id)).toEqual(["growth"]);
  });

  it("aggregates batch progress: counts, per-symbol split, status flip", async () => {
    const wl = await repo.insertWatchlistRow({ user_id: "local", name: "B", items: [{ symbol: "A" }, { symbol: "B" }] });
    const batch = repo.insertBatchRunRow({
      id: "b1",
      user_id: "local",
      watchlist_id: wl.id,
      agent_ids: ["growth", "value"],
      total: 4,
    });

    // No rows yet: nothing done, everything pending, still RUNNING.
    const empty = batchProgressFor("local", wl.id)!;
    expect(empty).toMatchObject({ id: "b1", total: 4, completed: 0, ongoing: 0, failed: 0, pending: 4, status: "RUNNING" });

    const run = (id: string, symbol: string, agent_id: string, status: string, report?: Record<string, unknown>) =>
      repo.insertRunRow({ id, user_id: "local", batch_id: "b1", symbol, agent_id, status, share_name: symbol, agent_name: agent_id, ...(report ? { report } : {}) });
    await run("r1", "A", "growth", "COMPLETED", { verdict: "Good" });
    await run("r2", "A", "value", "RUNNING");
    await run("r3", "B", "growth", "ERROR");
    // r4 (B/value) never dispatched — stays pending.

    const p = batchProgressFor("local", wl.id)!;
    expect(p).toMatchObject({ total: 4, completed: 1, ongoing: 1, failed: 1, pending: 1, status: "RUNNING" });
    expect(p.by_symbol.A).toEqual({ total: 2, completed: 1, ongoing: 1, failed: 0, pending: 0 });
    expect(p.by_symbol.B).toEqual({ total: 2, completed: 0, ongoing: 0, failed: 1, pending: 1 });
    expect(repo.getBatchRunRow("b1")!.status).toBe("RUNNING");
    // Per-pair entries for the agent strip: run id + verdict ride along.
    expect(p.runs).toHaveLength(3);
    expect(p.runs.find((r) => r.run_id === "r1")).toEqual({
      run_id: "r1",
      symbol: "A",
      agent_id: "growth",
      status: "COMPLETED",
      verdict: "Good",
    });

    // Finish the running pair and land the last one: every pair terminal →
    // status flips to COMPLETED with honest counts.
    await run("r2", "A", "value", "COMPLETED");
    await run("r4", "B", "value", "CANCELED");
    const done = batchProgressFor("local", wl.id)!;
    expect(done).toMatchObject({ total: 4, completed: 2, ongoing: 0, failed: 2, pending: 0, status: "COMPLETED" });

    // A retry reopens a row → status flips back (self-healing, no sweeper).
    await run("r3", "B", "growth", "RUNNING");
    expect(batchProgressFor("local", wl.id)!.status).toBe("RUNNING");
  });

  it("null when the watchlist never ran a batch, 404-safe for other users", async () => {
    const wl = await repo.insertWatchlistRow({ user_id: "local", name: "C", items: [] });
    expect(batchProgressFor("local", wl.id)).toBeNull();
    expect(batchProgressFor("someone-else", wl.id)).toBeNull();
  });
});
