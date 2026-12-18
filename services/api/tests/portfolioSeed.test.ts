import { describe, expect, it } from "vitest";
import { defaultPortfolioData } from "../portfolioSeed.js";

describe("defaultPortfolioData (seed for a new user)", () => {
  const now = new Date("2026-12-15T06:00:00Z");
  const seed = defaultPortfolioData(now);

  it("spans all five asset kinds across five holdings", () => {
    const openKinds = new Set<string>();
    const qty = new Map<string, number>();
    for (const t of seed.trades) {
      const q = (qty.get(t.symbol) ?? 0) + (t.side === "buy" ? t.qty : -t.qty);
      qty.set(t.symbol, q);
      if (q > 0) openKinds.add(t.kind);
    }
    expect([...openKinds].sort()).toEqual(["bond", "etf", "mutual_fund", "other", "stock"]);
    expect([...qty.values()].filter((q) => q > 0)).toHaveLength(5);
  });

  it("ships eight trades with exactly one realized sale", () => {
    expect(seed.trades).toHaveLength(8);
    expect(seed.trades.filter((t) => t.side === "sell")).toHaveLength(1);
    // Dates span 17 Mar 2024 → Dec 2024 (the spec's date pill).
    const dates = seed.trades.map((t) => t.date).sort();
    expect(dates[0]).toBe("2024-03-17");
    expect(dates.at(-1)).toBe("2024-12-03");
  });

  it("has three dividend payouts, one in the current FY", () => {
    expect(seed.dividends).toHaveLength(3);
    const fy2627 = seed.dividends.filter((d) => d.recordDate >= "2026-04-01" && d.recordDate <= "2027-03-31");
    expect(fy2627).toHaveLength(1);
    expect(fy2627[0].type).toBe("Final");
    expect(fy2627[0].shares * fy2627[0].perShare).toBeCloseTo(120, 0);
  });

  it("defaults the Nifty 50 benchmark and seeds no interview content", () => {
    expect(seed.benchmarks).toEqual([{ symbol: "^NSEI", label: "Nifty 50" }]);
    // Fake interview entries were removed — the tab shows "Coming soon" until
    // a real feed exists.
    expect(seed.interviews).toEqual([]);
  });

  it("routes every non-listed holding at a real feed — no synthetic series", () => {
    expect(Object.keys(seed.navSeries)).toHaveLength(0);
    expect(seed.priceSources).toEqual({
      HDFCMIDCAP: { kind: "mf", schemeCode: 118989 },
      SGB: { kind: "gold" },
      PPF: { kind: "accrual", ratePct: 7.1, anchor: 25000, from: "2024-04-08" },
    });
    // Yahoo-listed holdings (stocks, the ETF) carry no override — they price live.
    expect(seed.priceSources.RELIANCE).toBeUndefined();
    expect(seed.priceSources.NIFTYBEES).toBeUndefined();
  });

  it("uses real market prices as the demo buy prices", () => {
    const byId = Object.fromEntries(seed.trades.map((t) => [t.id, t]));
    // Actual NAV on 22 May 2024, actual NIFTY BeES close on 10 Jun 2024,
    // actual gold ₹/gram on 15 Jul 2024 (GC=F × USDINR ÷ 31.1035).
    expect(byId["seed-t3"].price).toBeCloseTo(185.27, 2);
    expect(byId["seed-t4"].price).toBeCloseTo(257.94, 2);
    expect(byId["seed-t5"].price).toBeCloseTo(6528, 0);
    // Total seeded capital ≈ ₹3.03L across five kinds.
    const invested = seed.trades.reduce(
      (a, t) => a + (t.side === "buy" ? t.qty * t.price : 0) - (t.side === "sell" ? t.qty * t.price : 0),
      0,
    );
    expect(invested).toBeGreaterThan(280_000);
    expect(invested).toBeLessThan(330_000);
  });
});
