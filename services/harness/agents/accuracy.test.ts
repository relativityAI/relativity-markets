import { describe, expect, it } from "vitest";
import { forwardReturn, hitRate, rankIC, samplesAt, score } from "./accuracy.js";
import type { Candle } from "../marketdata.js";

const candle = (date: string, close: number): Candle => ({
  date,
  open: close,
  high: close,
  low: close,
  close,
  volume: 0,
});

/** A straight line over `n` days so a horizon lands exactly on a candle. */
function line(start: string, from: number, to: number, n: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i <= n; i++) {
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    out.push(candle(d.toISOString().slice(0, 10), from + ((to - from) * i) / n));
  }
  return out;
}

describe("forwardReturn", () => {
  const candles = line("2026-01-01", 100, 150, 30);

  it("measures the move from the verdict to the horizon", () => {
    expect(forwardReturn(candles, "2026-01-01T09:00:00.000Z", 30)).toBeCloseTo(50);
  });

  it("is null when history hasn't reached the horizon", () => {
    expect(forwardReturn(candles, "2026-01-01", 90)).toBeNull();
  });

  it("is null without candles or a usable date", () => {
    expect(forwardReturn([], "2026-01-01", 30)).toBeNull();
    expect(forwardReturn(candles, "not-a-date", 30)).toBeNull();
    expect(forwardReturn(candles, null, 30)).toBeNull();
  });
});

describe("rankIC", () => {
  const rising = (band: number, ret: number) => ({ band, ret });

  it("is +1 when verdicts and returns are perfectly ordered", () => {
    const samples = [rising(1, -9), rising(2, -3), rising(4, 4), rising(5, 11)];
    expect(rankIC(samples)).toBeCloseTo(1);
  });

  it("is −1 when the agent is exactly backwards", () => {
    const samples = [rising(1, 11), rising(2, 4), rising(4, -3), rising(5, -9)];
    expect(rankIC(samples)).toBeCloseTo(-1);
  });

  it("averages ranks over ties instead of dropping them", () => {
    const samples = [rising(4, -5), rising(4, 5), rising(1, -5), rising(1, 5)];
    expect(rankIC(samples)).toBeCloseTo(0);
  });

  it("is null below three pairs or with a flat side", () => {
    expect(rankIC([{ band: 4, ret: 2 }])).toBeNull();
    expect(rankIC([rising(1, 1), rising(1, 2), rising(1, 3)])).toBeNull();
  });
});

describe("hitRate", () => {
  it("counts directional calls only", () => {
    const h = hitRate([
      { band: 4, ret: 3 }, // called up, went up → hit
      { band: 5, ret: -2 }, // called up, went down → miss
      { band: 2, ret: -8 }, // called down, went down → hit
      { band: 3, ret: 9 }, // Fair: no call
      { band: 1, ret: 0 }, // flat: no call
    ]);
    expect(h).toEqual({ hits: 2, calls: 3, rate: 2 / 3 });
  });

  it("has no rate when nothing was called", () => {
    expect(hitRate([{ band: 3, ret: 4 }]).rate).toBeNull();
  });
});

describe("score", () => {
  it("reports nulls rather than a number it cannot support", () => {
    expect(score([])).toEqual({ ic: null, hit_rate: null, hits: 0, calls: 0, n: 0 });
  });

  it("counts only the verdicts it could score", () => {
    const candles = line("2026-01-01", 100, 130, 60);
    const runs = [
      { created_at: "2026-01-02", verdict: "Excellent" },
      { created_at: "2026-02-25", verdict: "Poor" }, // horizon not reached
      { created_at: "2026-01-05", verdict: null, total_score: null }, // no verdict
    ];
    const samples = samplesAt(runs, candles, 30);
    expect(samples).toHaveLength(1);
    expect(score(samples).n).toBe(1);
  });

  it("holds the score steady when a newer run lands inside the window", () => {
    const candles = line("2026-01-01", 100, 130, 60);
    const settled = [
      { created_at: "2026-01-02", verdict: "Excellent" },
      { created_at: "2026-01-05", verdict: "Poor" },
    ];
    const before = score(samplesAt(settled, candles, 30));
    // Run the agent again: the fresh verdict has no month behind it yet, so
    // it joins neither the correlation nor the hit rate.
    const after = score(samplesAt([...settled, { created_at: "2026-02-25", verdict: "Poor" }], candles, 30));
    expect(after).toEqual(before);
    expect(before.n).toBe(2);
  });
});
