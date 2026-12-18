import { describe, expect, it } from "vitest";
import { combineGold, mfapiNavToCandles, type Candle } from "../altPrices.js";

const c = (date: string, close: number): Candle => ({ date, open: close, high: close, low: close, close, volume: 1 });

describe("mfapiNavToCandles", () => {
  it("maps dd-mm-yyyy NAV rows to ascending daily candles", () => {
    const out = mfapiNavToCandles([
      { date: "16-12-2026", nav: "233.55700" },
      { date: "22-05-2024", nav: "185.27200" },
      { date: "15-12-2026", nav: "234.70900" },
    ]);
    expect(out.map((x) => x.date)).toEqual(["2024-05-22", "2026-12-15", "2026-12-16"]);
    const first = out[0];
    expect(first).toMatchObject({ date: "2024-05-22", open: 185.272, close: 185.272, volume: 0 });
  });

  it("drops malformed rows instead of fabricating points", () => {
    const out = mfapiNavToCandles([
      { date: "bad", nav: "100" },
      { date: "01-01-2024", nav: "not-a-number" },
      { date: "01-01-2024", nav: "-5" },
      { date: "02-01-2024", nav: "101.5" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].close).toBe(101.5);
  });
});

describe("combineGold", () => {
  it("converts COMEX USD/oz × USDINR to INR per gram on shared dates", () => {
    const gc = [c("2024-07-15", 2428.8999), c("2024-07-16", 2467.8)];
    const fx = [c("2024-07-15", 83.5876), c("2024-07-17", 83.6)];
    const out = combineGold(gc, fx);
    // Only the shared date survives; 2428.9 × 83.5876 / 31.1035 ≈ ₹6,527/g.
    expect(out).toHaveLength(1);
    expect(out[0].date).toBe("2024-07-15");
    expect(out[0].close).toBeCloseTo(6527.43, 1);
    expect(out[0].open).toBe(out[0].close);
  });

  it("skips legs with missing or non-finite rates", () => {
    const out = combineGold([c("2024-07-15", NaN), c("2024-07-16", 2400)], [c("2024-07-16", 83)]);
    expect(out).toHaveLength(1);
    expect(out[0].date).toBe("2024-07-16");
  });
});
