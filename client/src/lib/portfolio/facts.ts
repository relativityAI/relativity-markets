/**
 * buildFacts — the portfolio's numbers, flattened to one page on save.
 *
 * The chat used to receive this whole payload (trades, dividends, navSeries)
 * and derive allocation/P&L from it, which cost tens of thousands of tokens a
 * turn and let the model do arithmetic it can get wrong. The page already
 * computes every figure here for the KPI bar — so it is written down once,
 * at save time, and the server renders it verbatim.
 *
 * Nothing price-dependent is recomputed elsewhere: series math (Sharpe,
 * drawdown) lives in this summary and rides along as scalars.
 */
import { allocationSlices } from "./math";
import type { PortfolioData, PortfolioFacts, PortfolioSummary } from "./types";

/** The series is context, not a chart: 120 points carries the shape. */
const SERIES_POINTS = 120;
const RECENT_TRADES = 10;
const RECENT_DIVIDENDS = 5;

/** Trim noise the model has no use for — money to whole units, ratios to 1dp. */
const r2 = (n: number): number => Math.round(n * 100) / 100;
const r1 = (n: number): number => Math.round(n * 10) / 10;

export function buildFacts(data: PortfolioData, summary: PortfolioSummary): PortfolioFacts {
  const grid = summary.grid;
  const step = Math.max(1, Math.ceil(grid.length / SERIES_POINTS));
  const series = grid.filter((_, i) => i % step === 0).map((p) => ({ d: p.date, v: r2(p.value) }));
  // Keep the newest point whatever the stride — the answer must end at today.
  const last = grid[grid.length - 1];
  if (last && series[series.length - 1]?.d !== last.date) series.push({ d: last.date, v: r2(last.value) });

  const byDateDesc = <T,>(rows: T[], date: (row: T) => string): T[] =>
    [...rows].sort((a, b) => date(b).localeCompare(date(a)));

  return {
    as_of: new Date().toISOString(),
    ccy: data.currency ?? "INR",
    totals: {
      value: r2(summary.currentValue),
      invested: r2(summary.invested),
      pnl: r2(summary.totalPnl),
      pnlPct: r1(summary.totalPnlPct),
      cash: r2(summary.cash),
      equity: r2(summary.equity),
      netDeposits: r2(summary.netDeposits),
      today: r2(summary.todayChange),
      todayPct: r1(summary.todayChangePct),
      dividends: r2(summary.dividendsTotal),
      bookedFY: r2(summary.bookedCurrentFY),
    },
    risk: {
      maxDrawdown: r1(summary.maxDrawdown),
      ddFrom: summary.maxDrawdownFrom,
      ddTo: summary.maxDrawdownTo,
      sharpe: summary.sharpe == null ? null : r2(summary.sharpe),
      best: summary.bestAllTime == null ? null : r1(summary.bestAllTime),
      from: summary.dateFrom,
      to: summary.dateTo,
    },
    holdings: summary.holdings.map((h) => ({
      sym: h.symbol,
      name: h.name,
      kind: h.kind,
      qty: h.qty,
      avg: r2(h.avgCost),
      price: h.price == null ? null : r2(h.price),
      value: r2(h.value),
      w: r1(h.weight * 100),
      pnl: r2(h.pnl),
      pnlPct: r1(h.pnlPct),
    })),
    allocKind: allocationSlices(summary, "kind").map((s) => ({ label: s.label, pct: r1(s.weight * 100) })),
    allocIndustry: allocationSlices(summary, "industry").map((s) => ({ label: s.label, pct: r1(s.weight * 100) })),
    series,
    benchmarks: data.benchmarks.map((b) => ({ sym: b.symbol, label: b.label })),
    lastTrades: byDateDesc(data.trades, (t) => t.date)
      .slice(0, RECENT_TRADES)
      .map((t) => ({ d: t.date, side: t.side, sym: t.symbol, qty: t.qty, price: r2(t.price) })),
    lastDividends: byDateDesc(data.dividends ?? [], (d) => d.recordDate)
      .slice(0, RECENT_DIVIDENDS)
      .map((d) => ({ d: d.recordDate, sym: d.symbol, shares: d.shares, per: r2(d.perShare) })),
  };
}
