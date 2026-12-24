import { describe, it, expect, vi } from "vitest";
import {
  buildLots,
  buildSummary,
  xirr,
  twrrForHolding,
  trailingReturns,
  returnsByFY,
  allocationBy,
  allocationSlices,
  dailyMovers,
  median,
  bestWorstDay,
  windowReturn,
  periodStats,
} from "@/lib/portfolio/math";
import { loadFx } from "@/lib/portfolio/fx";
import { buildFacts } from "@/lib/portfolio/facts";
import { setDisplayCurrency } from "@/lib/portfolio/format";
import type { PortfolioData, Trade, NavPoint } from "@/lib/portfolio/types";

/* ── fixtures ──────────────────────────────────────────────────────────────── */

const t = (over: Partial<Trade> & Pick<Trade, "date" | "side" | "symbol" | "qty" | "price">): Trade => ({
  id: `t-${over.date}-${over.symbol}-${over.side}-${over.qty}`,
  name: over.symbol,
  kind: "stock",
  source: "manual",
  ...over,
});

const data = (over: Partial<PortfolioData>): PortfolioData => ({
  trades: [],
  dividends: [],
  benchmarks: [{ symbol: "^NSEI", label: "Nifty 50" }],
  interviews: [],
  navSeries: {},
  ...over,
});

/** Straight-line daily close series from a start date (UTC-parsed). */
function series(start: string, days: number, price: (d: number) => number): NavPoint[] {
  const out: NavPoint[] = [];
  const base = new Date(`${start}T00:00:00Z`);
  for (let i = 0; i < days; i++) {
    const d = new Date(base.getTime() + i * 86_400_000);
    out.push({ date: d.toISOString().slice(0, 10), price: price(i) });
  }
  return out;
}

/* ── FIFO lots ─────────────────────────────────────────────────────────────── */

describe("buildLots (FIFO)", () => {
  it("consumes the oldest lots first on a sale", () => {
    const { realized, lots } = buildLots([
      t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 }),
      t({ date: "2024-06-10", side: "buy", symbol: "AAA", qty: 10, price: 120 }),
      t({ date: "2024-11-12", side: "sell", symbol: "AAA", qty: 15, price: 130 }),
    ]);
    expect(realized).toHaveLength(1);
    expect(realized[0].qty).toBe(15);
    // FIFO takes lot 1 whole (10 @100) then 5 from lot 2 (10 @120).
    expect(realized[0].bought).toBe(10 * 100 + 5 * 120); // 1600
    expect(realized[0].sold).toBe(15 * 130); // 1950
    expect(realized[0].gain).toBe(350);
    expect(realized[0].term).toBe("short"); // < 12 months
    expect(realized[0].stcg).toBe(350);
    expect(realized[0].ltcg).toBe(0);
    // 5 shares left in lot 2 at 120.
    expect(lots).toHaveLength(1);
    expect(lots[0].remaining).toBe(5);
    expect(lots[0].avgCost).toBe(120);
  });

  it("classifies a >12-month hold as long term", () => {
    const { realized } = buildLots([
      t({ date: "2024-03-17", side: "buy", symbol: "AAA", qty: 10, price: 100 }),
      t({ date: "2025-05-01", side: "sell", symbol: "AAA", qty: 10, price: 150 }),
    ]);
    expect(realized[0].term).toBe("long");
    expect(realized[0].ltcg).toBe(500);
    expect(realized[0].stcg).toBe(0);
  });

  it("classifies a same-day round trip as intraday", () => {
    const { realized } = buildLots([
      t({ date: "2024-09-05", side: "buy", symbol: "AAA", qty: 10, price: 100 }),
      t({ date: "2024-09-05", side: "sell", symbol: "AAA", qty: 10, price: 110 }),
    ]);
    expect(realized[0].term).toBe("intraday");
    expect(realized[0].intraday).toBe(100);
    expect(realized[0].stcg).toBe(0);
    expect(realized[0].ltcg).toBe(0);
  });

  it("allocates trade charges into the cost basis", () => {
    const { realized } = buildLots([
      t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100, charges: 20 }),
      t({ date: "2024-05-10", side: "sell", symbol: "AAA", qty: 10, price: 120, charges: 10 }),
    ]);
    expect(realized[0].gain).toBe(200 - 20 - 10);
    expect(realized[0].charges).toBe(30);
  });
});

/* ── XIRR / TWRR ───────────────────────────────────────────────────────────── */

describe("xirr", () => {
  it("solves a simple one-year hold at 10%", () => {
    const r = xirr([
      { date: "2024-04-01", amount: -10000 },
      { date: "2025-04-01", amount: 11000 },
    ]);
    expect(r).not.toBeNull();
    expect(r!).toBeCloseTo(0.1, 4);
  });

  it("returns null without a negative cashflow", () => {
    expect(xirr([{ date: "2024-04-01", amount: 100 }])).toBeNull();
  });

  it("returns null for a single flow", () => {
    expect(xirr([{ date: "2024-04-01", amount: -100 }])).toBeNull();
  });
});

describe("twrrForHolding", () => {
  it("chains daily returns across a flat period", () => {
    // Flat price, no flows → TWRR 0%.
    const pts = series("2024-04-01", 10, () => 100);
    const r = twrrForHolding(
      [t({ date: "2024-04-01", side: "buy", symbol: "AAA", qty: 10, price: 100 })],
      pts,
      "2024-04-10",
    );
    expect(r).not.toBeNull();
    expect(r!).toBeCloseTo(0, 6);
  });

  it("tracks price appreciation when bought at day 1", () => {
    const pts = series("2024-04-01", 11, (i) => 100 + i); // 100 → 110
    const r = twrrForHolding(
      [t({ date: "2024-04-01", side: "buy", symbol: "AAA", qty: 10, price: 100 })],
      pts,
      "2024-04-11",
    );
    expect(r!).toBeCloseTo(0.1, 4);
  });
});

/* ── summary ───────────────────────────────────────────────────────────────── */

describe("buildSummary", () => {
  const trades = [
    t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100, kind: "stock", industry: "IT" }),
    t({ date: "2024-04-10", side: "buy", symbol: "BBB", qty: 5, price: 200, kind: "mutual_fund" }),
  ];
  // AAA rises 100 → 120; BBB flat at 200.
  const aaa = series("2024-04-10", 21, (i) => 100 + i);
  const bbb = series("2024-04-10", 21, () => 200);

  it("computes holdings, value, P&L and weights", () => {
    const s = buildSummary(data({ trades }), { AAA: aaa, BBB: bbb }, { asOf: "2024-04-30" });
    expect(s.holdings).toHaveLength(2);
    const h = s.holdings.find((x) => x.symbol === "AAA")!;
    expect(h.qty).toBe(10);
    expect(h.avgCost).toBe(100);
    expect(h.invested).toBe(1000);
    expect(h.price).toBe(120);
    expect(h.value).toBe(1200);
    expect(h.pnl).toBe(200);
    expect(h.pnlPct).toBeCloseTo(20, 4);
    expect(h.industry).toBe("IT");
    expect(h.weight).toBeCloseTo(1200 / (1200 + 1000), 6);
    expect(s.invested).toBe(2000);
    expect(s.currentValue).toBe(2200);
    expect(s.totalPnl).toBe(200);
    expect(s.unrealized).toBe(200);
    expect(s.dateFrom).toBe("2024-04-10");
    expect(s.dateTo).toBe("2024-04-30");
  });

  it("reports today's move from the last two closes", () => {
    const s = buildSummary(data({ trades }), { AAA: aaa, BBB: bbb }, { asOf: "2024-04-30" });
    // AAA: 119 → 120 = +10 INR on a prior value of 1190+1000.
    expect(s.todayChange).toBeCloseTo(10 * (120 - 119), 4);
    expect(s.todayChangePct).toBeCloseTo((10 / 2190) * 100, 4);
  });

  it("carries forward prices for symbols without a series (navSeries)", () => {
    const s = buildSummary(
      data({
        trades: [t({ date: "2024-04-10", side: "buy", symbol: "MMM", qty: 10, price: 50, kind: "bond" })],
        navSeries: { MMM: series("2024-04-10", 21, (i) => 50 + i) },
      }),
      {},
      { asOf: "2024-04-30" },
    );
    expect(s.holdings[0].price).toBe(70);
    expect(s.currentValue).toBe(700);
  });

  it("books realized + dividends in the current FY", () => {
    const s = buildSummary(
      data({
        trades: [
          t({ date: "2026-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 }),
          t({ date: "2026-06-10", side: "sell", symbol: "AAA", qty: 10, price: 120 }),
        ],
        dividends: [
          { id: "d1", recordDate: "2026-08-15", symbol: "AAA", name: "AAA", type: "Final", shares: 10, perShare: 12 },
        ],
      }),
      {},
      { asOf: "2026-09-01" },
    );
    // asOf 2026-09-01 → FY 2026-27 holds both the sale and the dividend.
    expect(s.bookedCurrentFY).toBeCloseTo(200 + 120, 4);
    expect(s.dividendsTotal).toBe(120);
    expect(s.realized).toHaveLength(1);
    expect(s.grid.at(-1)!.netProfit).toBeCloseTo(320, 4);
  });

  it("builds a daily grid where netProfit = realized + unrealized", () => {
    const s = buildSummary(data({ trades }), { AAA: aaa, BBB: bbb }, { asOf: "2024-04-30" });
    for (const p of s.grid) {
      expect(p.netProfit).toBeCloseTo(p.realized + p.unrealized, 6);
      expect(p.unrealized).toBeCloseTo(p.value - p.invested, 6);
    }
    // dailyUnrealized is the day-over-day delta.
    const last = s.grid.at(-1)!;
    expect(last.dailyUnrealized).toBeCloseTo(last.unrealized - s.grid.at(-2)!.unrealized, 6);
  });

  it("survives an empty portfolio", () => {
    const s = buildSummary(data({}), {}, { asOf: "2026-09-01" });
    expect(s.holdings).toHaveLength(0);
    expect(s.currentValue).toBe(0);
    expect(s.dateFrom).toBeNull();
  });
});

/* ── analytics helpers ─────────────────────────────────────────────────────── */

describe("trailingReturns", () => {
  it("computes absolute gain over the window", () => {
    const trades = [t({ date: "2024-04-01", side: "buy", symbol: "AAA", qty: 10, price: 100 })];
    const pts = series("2024-04-01", 366, (i) => 100 + i / 36.6); // ~110 after a year
    const s = buildSummary(data({ trades }), { AAA: pts }, { asOf: "2025-04-01" });
    const r = trailingReturns(s.holdings[0], trades, { AAA: pts }, "2025-04-01", "1Y");
    expect(r).not.toBeNull();
    expect(r!.gain).toBeCloseTo(100, 0);
    expect(r!.absolutePct).toBeCloseTo(10, 0);
  });
});

describe("returnsByFY", () => {
  it("buckets realized gain and dividends by financial year", () => {
    const rows = returnsByFY(
      data({
        trades: [
          t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 }),
          t({ date: "2024-11-12", side: "sell", symbol: "AAA", qty: 10, price: 130 }),
        ],
        dividends: [{ id: "d1", recordDate: "2025-01-09", symbol: "AAA", name: "AAA", type: "Final", shares: 10, perShare: 5 }],
      }),
      {},
      { asOf: "2026-04-01", years: 3 },
    );
    const fy2425 = rows.find((r) => r.fy === "FY 2024-25")!;
    expect(fy2425.gain).toBeCloseTo(300 + 50, 4);
    expect(fy2425.absolutePct).toBeCloseTo(35, 4); // 350 / 1000 deployed
    // Every requested year appears — inactive ones with a zero gain.
    expect(fy2526(rows)).toBeDefined();
    expect(fy2526(rows)!.gain).toBe(0);
  });
});

describe("allocationBy / dailyMovers / median / bestWorstDay", () => {
  const s = buildSummary(
    data({
      trades: [
        t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100, kind: "stock", industry: "IT" }),
        t({ date: "2024-04-10", side: "buy", symbol: "BBB", qty: 5, price: 200, kind: "etf" }),
        t({ date: "2024-04-10", side: "buy", symbol: "CCC", qty: 1, price: 800, kind: "bond" }),
      ],
    }),
    {
      AAA: series("2024-04-10", 21, (i) => 100 + i),
      BBB: series("2024-04-10", 21, () => 200),
      CCC: series("2024-04-10", 21, () => 800),
    },
    { asOf: "2024-04-30" },
  );

  it("allocates by kind and industry with weights summing to 1", () => {
    const byKind = allocationBy(s.holdings, "kind");
    expect(byKind.map((a) => a.key).sort()).toEqual(["bond", "etf", "stock"]);
    expect(byKind.reduce((a, b) => a + b.weight, 0)).toBeCloseTo(1, 6);
    const byIndustry = allocationBy(s.holdings, "industry");
    // Unknown-industry holdings group under "" (shown as "Other").
    expect(byIndustry.map((a) => a.key).sort()).toEqual(["", "IT"]);
    expect(byIndustry.find((a) => a.key === "IT")!.weight).toBeCloseTo(1200 / 3000, 6);
  });

  it("splits movers by today's change", () => {
    const { gainers, losers } = dailyMovers(s.holdings);
    expect(gainers).toHaveLength(1);
    expect(gainers[0].symbol).toBe("AAA"); // only one that moved
    expect(losers).toHaveLength(0);
  });

  it("median of an odd list picks the middle", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2])).toBe(1.5);
    expect(median([])).toBeNull();
  });

  it("finds best and worst days on the grid", () => {
    const { best, worst } = bestWorstDay(s.grid);
    expect(best).not.toBeNull();
    expect(best!.dailyUnrealized).toBeGreaterThan(0);
    expect(worst!.dailyUnrealized).toBeLessThanOrEqual(best!.dailyUnrealized);
  });
});

describe("windowReturn", () => {
  it("is zero on a flat value with no flows", () => {
    const grid = ["2024-04-10", "2024-04-11", "2024-04-12"].map((date) => ({
      date, value: 1000, invested: 1000, realized: 0, unrealized: 0, charges: 0, netProfit: 0, dailyUnrealized: 0, cash: 0, equity: 1000,
    }));
    expect(windowReturn(grid, [], "2024-04-10", "2024-04-12")).toBeCloseTo(0, 8);
  });

  it("neutralises a mid-window buy (only price movement counts)", () => {
    // Day 1: 1000. Day 2: buy 1000 (value 2000, flat price). Day 3: value 2100 (+5%).
    const grid = ["2024-04-10", "2024-04-11", "2024-04-12"].map((date, i) => ({
      date, value: [1000, 2000, 2100][i], invested: 0, realized: 0, unrealized: 0, charges: 0, netProfit: 0, dailyUnrealized: 0, cash: 0, equity: [1000, 2000, 2100][i],
    }));
    const trades: Trade[] = [
      t({ date: "2024-04-11", side: "buy", symbol: "AAA", qty: 10, price: 100 }),
    ];
    expect(windowReturn(grid, trades, "2024-04-10", "2024-04-12")).toBeCloseTo(0.05, 6);
  });

  it("neutralises a mid-window sale", () => {
    // Day 1: 1000. Day 2: sell everything for 1100 (value 0 + cash ignored → grid value 0).
    const grid = ["2024-04-10", "2024-04-11"].map((date, i) => ({
      date, value: [1000, 0][i], invested: 0, realized: 0, unrealized: 0, charges: 0, netProfit: 0, dailyUnrealized: 0, cash: [0, 1100][i], equity: [1000, 1100][i],
    }));
    const trades: Trade[] = [
      t({ date: "2024-04-11", side: "sell", symbol: "AAA", qty: 10, price: 110 }),
    ];
    // (0 − (−1100)) / 1000 = 1.1 → the 10% gain before the sale still counts.
    expect(windowReturn(grid, trades, "2024-04-10", "2024-04-11")).toBeCloseTo(0.1, 6);
  });
});

/* ── cash balance / equity / risk ──────────────────────────────────────────── */

describe("cash & equity", () => {
  const price95 = series("2024-04-10", 21, () => 95);

  it("replays deposits, buys and dividends into cash and equity", () => {
    const s = buildSummary(
      data({
        cashflows: [{ date: "2024-04-09", amount: 1000, note: "Initial deposit" }],
        trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 90, charges: 10 })],
      }),
      { AAA: price95 },
      { asOf: "2024-04-30" },
    );
    // History starts at the deposit, before the first trade.
    expect(s.dateFrom).toBe("2024-04-09");
    expect(s.netDeposits).toBe(1000);
    expect(s.cash).toBe(1000 - 910); // deposit − (price + charges)
    expect(s.currentValue).toBe(950);
    expect(s.equity).toBe(950 + 90);
    // Invariant: equity = netDeposits + totalPnl + dividends.
    expect(s.equity).toBeCloseTo(s.netDeposits + s.totalPnl + s.dividendsTotal, 6);
    // Cash is 0 up to the deposit day, then carries.
    expect(s.grid[0].cash).toBe(1000);
    expect(s.grid[0].equity).toBe(1000);
  });

  it("keeps the invariant across a sale and a dividend", () => {
    const s = buildSummary(
      data({
        cashflows: [{ date: "2024-04-09", amount: 1000 }],
        trades: [
          t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 90, charges: 10 }),
          t({ date: "2024-04-16", side: "sell", symbol: "AAA", qty: 10, price: 120, charges: 5 }),
        ],
        dividends: [{ id: "d1", recordDate: "2024-04-15", symbol: "AAA", name: "AAA", type: "Final", shares: 10, perShare: 2 }],
      }),
      { AAA: price95 },
      { asOf: "2024-04-30" },
    );
    // 1000 − 910 + 20 div + 1195 sale proceeds.
    expect(s.cash).toBe(1000 - 910 + 20 + 1195);
    expect(s.currentValue).toBe(0); // fully sold
    expect(s.totalPnl).toBeCloseTo(1200 - 910 - 5, 6); // 285
    expect(s.equity).toBeCloseTo(s.netDeposits + s.totalPnl + s.dividendsTotal, 6);
    expect(s.equity).toBe(s.cash);
  });

  it("stays flat at zero cash with no flows recorded", () => {
    const s = buildSummary(data({ trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 90 })] }), { AAA: price95 }, { asOf: "2024-04-30" });
    expect(s.cash).toBe(0);
    expect(s.netDeposits).toBe(0);
    expect(s.equity).toBe(s.currentValue);
    for (const p of s.grid) expect(p.cash).toBe(0);
  });

  it("starts cash at the first recorded flow — a late deposit never retroactively overdraws", () => {
    // Trades through 2024, first deposit recorded in 2026: the pre-recording
    // buys must not consume cash that wasn't being tracked yet.
    const s = buildSummary(
      data({
        cashflows: [{ date: "2026-12-20", amount: 50000 }],
        trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 })],
      }),
      { AAA: series("2024-04-10", 600, () => 100) },
      { asOf: "2026-12-20" },
    );
    expect(s.cash).toBe(50000); // only the deposit, not −1 000 of old buys
    expect(s.equity).toBe(1000 + 50000);
    expect(s.todayChange).toBe(0); // a deposit is not today's market gain
    // Risk stays market-driven: the deposit day is flow-neutralised.
    expect(s.bestAllTime).toBeCloseTo(0, 6);
    expect(s.maxDrawdown).toBeCloseTo(0, 6);
  });

  it("survives deposits with no trades at all", () => {
    const s = buildSummary(data({ cashflows: [{ date: "2024-04-09", amount: 500 }, { date: "2024-04-20", amount: -200 }] }), {}, { asOf: "2024-04-30" });
    expect(s.cash).toBe(300);
    expect(s.netDeposits).toBe(300);
    expect(s.dateFrom).toBe("2024-04-09");
    // Cash-only history: the grid tracks the balance, holdings stay at zero.
    expect(s.grid.at(-1)!.cash).toBe(300);
    expect(s.grid.at(-1)!.equity).toBe(300);
    expect(s.bestAllTime).toBeCloseTo(0, 6); // the withdrawal was neutralised
  });
});

describe("riskMetrics", () => {
  // Deposit → buy → rise → fall → partial recovery (equity: 10k,10k,11k,9.9k,10.5k).
  const riskBook = () =>
    buildSummary(
      data({
        cashflows: [{ date: "2024-04-09", amount: 10000 }],
        trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 100, price: 100 })],
      }),
      { AAA: series("2024-04-10", 5, (i) => [100, 110, 99, 105, 105][i]) },
      { asOf: "2024-04-14" },
    );

  it("computes max drawdown, best all-time and Sharpe off the equity index", () => {
    const s = riskBook();
    // Peak 11 000 (4/11) → trough 9 900 (4/12) = 10% drawdown.
    expect(s.maxDrawdown).toBeCloseTo(10, 6);
    expect(s.maxDrawdownFrom).toBe("2024-04-11");
    expect(s.maxDrawdownTo).toBe("2024-04-12");
    // Peak cumulative = +10%.
    expect(s.bestAllTime).toBeCloseTo(10, 6);
    expect(s.sharpe).not.toBeNull();
    expect(Number.isFinite(s.sharpe!)).toBe(true);
  });

  it("neutralises a mid-history deposit (a transfer is not a gain)", () => {
    const s = buildSummary(
      data({
        cashflows: [
          { date: "2024-04-09", amount: 10000 },
          { date: "2024-04-12", amount: 5000 },
        ],
        trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 100, price: 100 })],
      }),
      { AAA: series("2024-04-10", 5, () => 100) },
      { asOf: "2024-04-14" },
    );
    expect(s.bestAllTime).toBeCloseTo(0, 6);
    expect(s.maxDrawdown).toBeCloseTo(0, 6);
  });

  it("returns empty metrics for a one-point grid", () => {
    const s = buildSummary(data({ cashflows: [{ date: "2024-04-09", amount: 100 }] }), {}, { asOf: "2024-04-09" });
    expect(s.sharpe).toBeNull();
    expect(s.bestAllTime).toBeNull();
  });
});

describe("periodStats", () => {
  it("summarises a window: equity change, TWR and per-holding contributions", () => {
    const s = buildSummary(
      data({
        cashflows: [{ date: "2024-04-09", amount: 10000 }],
        trades: [
          t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 }),
          t({ date: "2024-04-10", side: "buy", symbol: "BBB", qty: 10, price: 100 }),
        ],
      }),
      {
        AAA: series("2024-04-10", 11, (i) => 100 + 2 * i), // 100 → 120
        BBB: series("2024-04-10", 11, (i) => 100 - 0.5 * i), // 100 → 95
      },
      { asOf: "2024-04-20" },
    );
    const p = periodStats(s, data({}), "2024-04-10", "2024-04-20");
    expect(p.equityFrom).toBe(10000); // 2 000 holdings + 8 000 cash
    expect(p.equityTo).toBe(1200 + 950 + 8000);
    expect(p.changeAbs).toBeCloseTo(150, 6); // +200 AAA − 50 BBB
    expect(p.flowsInPeriod).toBe(0);
    expect(p.movers).toHaveLength(2);
    expect(p.movers[0].symbol).toBe("AAA");
    expect(p.movers[0].contribution).toBeCloseTo(200, 6);
    expect(p.movers[1].symbol).toBe("BBB");
    expect(p.movers[1].contribution).toBeCloseTo(-50, 6);
    // Contributions sum to the window's price-driven change.
    expect(p.movers.reduce((a, m) => a + m.contribution, 0)).toBeCloseTo(p.changeAbs - p.flowsInPeriod, 6);
    expect(p.movers[0].share).toBeCloseTo(200 / 250, 6);
    expect(p.pct).not.toBeNull();
  });

  it("exposes per-holding daily series", () => {
    const s = buildSummary(
      data({ trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 })] }),
      { AAA: series("2024-04-10", 5, (i) => 100 + i) },
      { asOf: "2024-04-14" },
    );
    expect(s.holdingSeries.AAA).toHaveLength(5);
    expect(s.holdingSeries.AAA[0]).toEqual({ date: "2024-04-10", value: 1000 });
    expect(s.holdingSeries.AAA[4].value).toBe(1040);
  });
});

/* ── cross-currency display ────────────────────────────────────────────────── */

describe("cross-currency (mixed IN/US book)", () => {
  it("converts a USD trade and a converted price series to the same unit", async () => {
    // One real-shaped frankfurter row: 1 USD = 83 INR on the buy date.
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => [{ date: "2024-04-10", base: "USD", quote: "INR", rate: 83 }] })));
    await loadFx();
    setDisplayCurrency("INR");

    // The trade is recorded in USD; usePrices would deliver the price series
    // already converted (180 USD × 83). Both paths must land in ₹.
    const s = buildSummary(
      data({ trades: [t({ date: "2024-04-10", side: "buy", symbol: "AMZN", qty: 1, price: 180, currency: "USD" })] }),
      { AMZN: series("2024-04-10", 5, () => 180 * 83) },
      { asOf: "2024-04-14" },
    );
    expect(s.invested).toBeCloseTo(180 * 83, 4); // cost basis converted at entry
    expect(s.currentValue).toBeCloseTo(180 * 83, 4); // price series already ₹
    expect(s.totalPnl).toBeCloseTo(0, 6);
    expect(s.equity).toBeCloseTo(s.currentValue, 6); // cash tracking off → equity = holdings
    setDisplayCurrency("INR");
    vi.unstubAllGlobals();
  });
});

describe("allocationSlices", () => {
  it("adds a cash slice that keeps weights summing to 1", () => {
    const s = buildSummary(
      data({
        cashflows: [{ date: "2024-04-09", amount: 2000 }],
        trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 })],
      }),
      { AAA: series("2024-04-10", 10, () => 100) },
      { asOf: "2024-04-18" },
    );
    // 1 000 invested at par, 1 000 cash → equity 2 000.
    expect(s.cash).toBe(1000);
    const slices = allocationSlices(s, "kind");
    const cash = slices.find((x) => x.key === "__cash")!;
    expect(cash).toBeDefined();
    expect(cash.weight).toBeCloseTo(0.5, 6);
    expect(slices.reduce((a, x) => a + x.weight, 0)).toBeCloseTo(1, 6);
  });

  it("leaves weights untouched when no cash is tracked", () => {
    const s = buildSummary(
      data({ trades: [t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100 })] }),
      { AAA: series("2024-04-10", 10, () => 100) },
      { asOf: "2024-04-18" },
    );
    const slices = allocationSlices(s, "kind");
    expect(slices.find((x) => x.key === "__cash")).toBeUndefined();
    expect(slices.reduce((a, x) => a + x.weight, 0)).toBeCloseTo(1, 6);
  });
});

// helper to keep returnsByFY test readable
function fy2526(rows: { fy: string; gain: number; absolutePct: number }[]) {
  return rows.find((r) => r.fy === "FY 2025-26");
}

/* ── the facts sheet the manager chat reads instead of the raw payload ────── */

describe("buildFacts", () => {
  const trades: Trade[] = [
    t({ date: "2024-04-10", side: "buy", symbol: "AAA", qty: 10, price: 100, kind: "stock", industry: "IT" }),
    t({ date: "2024-04-12", side: "buy", symbol: "BBB", qty: 5, price: 200, kind: "mutual_fund" }),
  ];

  it("flattens the summary into one compact page", () => {
    const d = data({
      trades,
      dividends: [{ id: "d1", recordDate: "2024-04-15", symbol: "AAA", name: "AAA", type: "Final", shares: 10, perShare: 2 }],
    });
    const s = buildSummary(d, { AAA: series("2024-04-10", 21, (i) => 100 + i), BBB: series("2024-04-10", 21, () => 200) }, { asOf: "2024-04-30" });
    const f = buildFacts(d, s);

    expect(f.ccy).toBe("INR");
    expect(f.holdings).toHaveLength(2);
    expect(f.holdings.find((h) => h.sym === "AAA")).toMatchObject({ qty: 10, avg: 100, value: 1200, pnl: 200 });
    expect(f.totals.value).toBe(s.currentValue);
    expect(f.totals.pnl).toBe(s.totalPnl);
    // Allocation (cash included) still reads as a whole.
    expect(f.allocKind.reduce((a, x) => a + x.pct, 0)).toBeCloseTo(100, 0);
    // The series is context, not a chart: capped, and always ends today.
    expect(f.series.length).toBeLessThanOrEqual(121);
    expect(f.series.at(-1)?.d).toBe(s.dateTo);
    // Newest first on both lists.
    expect(f.lastTrades[0]).toMatchObject({ sym: "BBB", side: "buy" });
    expect(f.lastDividends[0]).toMatchObject({ sym: "AAA", per: 2 });
    // What the chat avoids sending every turn: the raw payload.
    const json = JSON.stringify(f);
    expect(json).not.toContain("navSeries");
    expect(json.length).toBeLessThan(6000);
  });
});
