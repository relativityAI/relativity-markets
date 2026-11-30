import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Repo opens its DB lazily from config — point it at a throwaway file before
// the first import (config caches the env at module load).
const dir = mkdtempSync(join(tmpdir(), "relativity-cron-"));
process.env.SQLITE_PATH = join(dir, "test.db");
const repo = await import("../repo.js");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("clearStaleCronReservations", () => {
  it("records an interrupted-run history row per cleared reservation", () => {
    const startedAt = Date.now() - 5_000;
    const job = repo.insertCronJobRow({
      user_id: "u1",
      enabled: 1,
      schedule_kind: "every",
      schedule_json: JSON.stringify({ kind: "every", intervalMs: 60_000 }),
      payload_kind: "command",
      payload_json: JSON.stringify({ kind: "command", command: "true" }),
      next_run_at_ms: Date.now(),
      running_at_ms: startedAt,
    });

    repo.clearStaleCronReservations();

    const rows = repo.listCronRunRows(job.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      job_id: job.id,
      trigger: "schedule",
      status: "ERROR",
      error: "interrupted by restart",
      started_at_ms: startedAt,
      finished_at_ms: expect.any(Number),
    });
    expect(repo.getCronJobRow(job.id)!.running_at_ms).toBeNull();

    // Idempotent: nothing reserved → nothing written on the next boot.
    repo.clearStaleCronReservations();
    expect(repo.listCronRunRows(job.id)).toHaveLength(1);
  });
});
