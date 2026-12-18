import { describe, expect, it, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Repo opens its DB lazily from config — point it at a throwaway file before
// the first import (config caches the env at module load).
const dir = mkdtempSync(join(tmpdir(), "relativity-portfolios-"));
process.env.SQLITE_PATH = join(dir, "test.db");
const repo = await import("../repo.js");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("portfolios repo", () => {
  it("ships the schema version that carries the portfolios table", async () => {
    const { SCHEMA_VERSION } = await import("../sqlite.js");
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(10);
  });

  it("round-trips a portfolio row with its JSON payload", async () => {
    const row = await repo.insertPortfolioRow({
      user_id: "u1",
      name: "My Portfolio",
      data: { trades: [{ id: "t1", symbol: "RELIANCE", qty: 10 }], navSeries: {} },
    });
    expect(row.id).toBeTruthy();
    expect((row.data as any).trades).toHaveLength(1);

    const got = await repo.getPortfolioRow("u1", row.id);
    expect(got!.name).toBe("My Portfolio");
    expect((got!.data as any).trades[0].symbol).toBe("RELIANCE");
  });

  it("scopes rows per user and supports list/update/delete", async () => {
    const a = await repo.insertPortfolioRow({ user_id: "u1", name: "A", data: {} });
    await repo.insertPortfolioRow({ user_id: "u2", name: "B", data: {} });

    const u1Rows = await repo.listPortfolioRows("u1");
    expect(u1Rows.some((r) => r.id === a.id)).toBe(true);
    expect(u1Rows.some((r) => r.name === "B")).toBe(false);

    // Another user cannot read or mutate the row.
    expect(await repo.getPortfolioRow("u2", a.id)).toBeNull();
    expect(await repo.updatePortfolioRow("u2", a.id, { name: "hacked" })).toBeNull();
    expect(await repo.deletePortfolioRow("u2", a.id)).toBe(false);

    const updated = await repo.updatePortfolioRow("u1", a.id, { name: "Renamed", data: { trades: [] } });
    expect(updated!.name).toBe("Renamed");
    expect(updated!.updated_at >= a.updated_at).toBe(true);

    expect(await repo.deletePortfolioRow("u1", a.id)).toBe(true);
    expect(await repo.getPortfolioRow("u1", a.id)).toBeNull();
  });
});
