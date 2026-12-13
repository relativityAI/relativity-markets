import { describe, expect, it } from "vitest";
import { priceChangeSince, verdictBand, verdictForRun } from "./insights.js";
import type { Candle } from "../marketdata.js";

const candle = (date: string, close: number): Candle => ({
  date,
  open: close,
  high: close,
  low: close,
  close,
  volume: 0,
});

describe("verdictForRun", () => {
  it("prefers the harness report verdict word", () => {
    expect(verdictForRun({ verdict: "Good", total_score: 10 })).toBe("Good");
  });

  it("falls back to the legacy score band", () => {
    expect(verdictForRun({ verdict: null, total_score: 92 })).toBe("Outstanding");
    expect(verdictForRun({ verdict: "", total_score: 71 })).toBe("Strong");
    expect(verdictForRun({ verdict: undefined, total_score: 55 })).toBe("Fair");
    expect(verdictForRun({ verdict: null, total_score: 40 })).toBe("Underwhelming");
    expect(verdictForRun({ verdict: null, total_score: 12 })).toBe("Subpar");
  });

  it("is null when the run has neither", () => {
    expect(verdictForRun({ verdict: null, total_score: null })).toBeNull();
    expect(verdictForRun({ verdict: "   ", total_score: undefined })).toBeNull();
  });
});

describe("verdictBand", () => {
  it("maps both verdict vocabularies onto 1–5", () => {
    expect(verdictBand("Very Poor")).toBe(1);
    expect(verdictBand("Subpar")).toBe(1);
    expect(verdictBand("Poor")).toBe(2);
    expect(verdictBand("Underwhelming")).toBe(2);
    expect(verdictBand("Fair")).toBe(3);
    expect(verdictBand("Hold")).toBe(3);
    expect(verdictBand("Good")).toBe(4);
    expect(verdictBand("Buy")).toBe(4);
    expect(verdictBand("Excellent")).toBe(5);
    expect(verdictBand("Outstanding")).toBe(5);
  });

  it("is case-insensitive and null for unknown words", () => {
    expect(verdictBand("  excellent ")).toBe(5);
    expect(verdictBand("something else")).toBeNull();
    expect(verdictBand(null)).toBeNull();
  });
});

describe("priceChangeSince", () => {
  const candles = [
    candle("2026-01-02", 100),
    candle("2026-01-05", 105),
    candle("2026-01-06", 110),
    candle("2026-01-07", 120),
  ];

  it("measures from the close on or before the verdict date", () => {
    const move = priceChangeSince(candles, "2026-01-05T14:00:00.000Z");
    expect(move).toMatchObject({ from_date: "2026-01-05", at: 105, current: 120 });
    expect(move!.change_pct).toBeCloseTo((120 - 105) / 105 * 100);
  });

  it("uses the first candle after a date before the history starts", () => {
    expect(priceChangeSince(candles, "2025-12-01")?.from_date).toBe("2026-01-02");
  });

  it("is null without candles or a usable date", () => {
    expect(priceChangeSince([], "2026-01-05")).toBeNull();
    expect(priceChangeSince(candles, null)).toBeNull();
    expect(priceChangeSince(candles, "not-a-date")).toBeNull();
  });
});
