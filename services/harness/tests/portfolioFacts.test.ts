/**
 * The chat's context contract: the facts sheet is what the model re-reads
 * every turn (so it must be compact markdown, never the raw payload), and a
 * question only skips the toolbox when the sheet alone can answer it.
 */
import { describe, it, expect } from "vitest";
import { portfolioFactsFor, isFastQuestion } from "../portfolio.js";
import type { PortfolioRow } from "../../shared/rows.js";

const row = (data: Record<string, unknown>): PortfolioRow => ({
  id: "p1",
  user_id: "u1",
  name: "My Portfolio",
  data,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-22T00:00:00Z",
});

const facts = {
  as_of: "2026-12-22T09:00:00.000Z",
  ccy: "INR",
  totals: {
    value: 120000, invested: 100000, pnl: 20000, pnlPct: 20, cash: 5000, equity: 125000,
    netDeposits: 105000, today: 1200, todayPct: 1, dividends: 1500, bookedFY: 4000,
  },
  risk: { maxDrawdown: 8.4, ddFrom: "2026-06-01", ddTo: "2026-06-20", sharpe: 1.2, best: 25, from: "2024-04-01", to: "2026-12-22" },
  holdings: [
    { sym: "RELIANCE", name: "Reliance Industries", kind: "stock", qty: 10, avg: 2800, price: 3100, value: 31000, w: 25.8, pnl: 3000, pnlPct: 10.7 },
  ],
  allocKind: [{ label: "Stock", pct: 95.8 }, { label: "Cash", pct: 4.2 }],
  allocIndustry: [{ label: "IT", pct: 40 }],
  series: [
    { d: "2026-12-20", v: 118000 },
    { d: "2026-12-21", v: 119000 },
    { d: "2026-12-22", v: 120000 },
  ],
  lastTrades: [{ d: "2026-11-02", side: "buy", sym: "RELIANCE", qty: 10, price: 2800 }],
  lastDividends: [{ d: "2026-10-15", sym: "RELIANCE", shares: 10, per: 8 }],
};

describe("facts sheet", () => {
  it("renders one page of markdown — totals, holdings table, series, trades", () => {
    const md = portfolioFactsFor(row({ facts, benchmarks: [{ symbol: "^NSEI", label: "Nifty 50" }] }));

    expect(md).toContain('Facts sheet for portfolio "My Portfolio" (INR)');
    expect(md).toContain("**Totals**");
    expect(md).toContain("| RELIANCE | Reliance Industries |");
    expect(md).toContain("Stock 95.8%");
    expect(md).toContain("2026-12-22=120000"); // the series the model plots/reads
    expect(md).toContain("Nifty 50 (^NSEI)");
    expect(md).toContain("2026-11-02 buy RELIANCE");
    // The whole point: never the raw payload.
    expect(md).not.toContain("navSeries");
    expect(md).not.toContain('"qty":');
    expect(md.length).toBeLessThan(6000);
  });

  it("is empty for a row saved before the sheet existed", () => {
    // The caller falls back to the raw dump for these — old portfolios keep working.
    expect(portfolioFactsFor(row({ trades: [] }))).toBe("");
  });
});

describe("fast path", () => {
  it("takes the questions the sheet alone answers", () => {
    expect(isFastQuestion("what did I buy in April")).toBe(true);
    expect(isFastQuestion("list my holdings")).toBe(true);
    expect(isFastQuestion("how much cash do I have")).toBe(true);
    expect(isFastQuestion("what's my allocation by industry")).toBe(true);
  });

  it("sends anything market-facing or advisory to the full agent loop", () => {
    expect(isFastQuestion("should I buy more Reliance")).toBe(false);
    expect(isFastQuestion("what's the price of TCS")).toBe(false);
    expect(isFastQuestion("why is my portfolio down this month")).toBe(false);
    expect(isFastQuestion("compare my returns against the Nifty")).toBe(false);
  });

  it("defaults to the agent for anything it doesn't recognise", () => {
    expect(isFastQuestion("hello")).toBe(false);
    expect(isFastQuestion("")).toBe(false);
  });
});
