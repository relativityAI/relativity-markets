import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Repo opens its DB lazily from config — point it at a throwaway file before
// the first import (config caches the env at module load).
const dir = mkdtempSync(join(tmpdir(), "relativity-stale-"));
process.env.SQLITE_PATH = join(dir, "test.db");
const repo = await import("../repo.js");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("failStaleRunRows", () => {
  it("fails runs with no DB write for the window, spares live ones — old age alone is not failure", async () => {
    // Long run but actively writing (trace flushes touch updated_at).
    repo.insertRunRow({
      id: "live",
      user_id: "local",
      status: "RUNNING",
      symbol: "A",
      share_name: "A",
      agent_name: "test",
      started_at: new Date(Date.now() - 30 * 60_000).toISOString(), // started 30 min ago
      updated_at: new Date().toISOString(), // wrote seconds ago
    });
    // Genuinely stuck: started AND last write 20 min ago.
    repo.insertRunRow({
      id: "stuck",
      user_id: "local",
      status: "RUNNING",
      symbol: "B",
      share_name: "B",
      agent_name: "test",
      started_at: new Date(Date.now() - 20 * 60_000).toISOString(),
      updated_at: new Date(Date.now() - 16 * 60_000).toISOString(),
    });

    repo.failStaleRunRows("Run timed out with no progress.", 15 * 60_000);

    const rows = await repo.listRunRows("local");
    expect(rows.find((r) => r.id === "live")!.status).toBe("RUNNING");
    const stuck = rows.find((r) => r.id === "stuck")!;
    expect(stuck.status).toBe("FAILED");
    expect(stuck.error).toBe("Run timed out with no progress.");
  });
});
