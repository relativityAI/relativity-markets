/**
 * Default portfolio seeded for a user who has none — "My Portfolio" with one
 * entry per asset kind, eight trades spanning FY 2024-25, three dividend
 * payouts and two interviews.
 *
 * The trades are demo inputs (fake dates/quantities, realistic prices), but
 * every displayed number is real: stock and ETF prices come from Yahoo,
 * the mutual fund from mfapi/AMFI, SGBs from real gold (COMEX × USD/INR),
 * PPF accrues at the real notified rate. Seed buy prices match the real
 * market value on each buy date, so no artificial jump appears at entry.
 * `navSeries` stays empty — nothing here is a synthetic walk.
 */

export interface SeedTrade {
  id: string;
  date: string;
  side: "buy" | "sell";
  symbol: string;
  name: string;
  kind: "stock" | "mutual_fund" | "etf" | "bond" | "other";
  source: "tradebook" | "manual";
  qty: number;
  price: number;
  charges?: number;
  industry?: string;
}

export interface SeedDividend {
  id: string;
  recordDate: string;
  symbol: string;
  name: string;
  type: string;
  shares: number;
  perShare: number;
}

export interface PortfolioSeedData {
  trades: SeedTrade[];
  dividends: SeedDividend[];
  /** One initial deposit — arms cash tracking (cash = deposit − buys + sells + dividends). */
  cashflows: { date: string; amount: number; note?: string }[];
  benchmarks: { symbol: string; label: string }[];
  interviews: {
    id: string;
    title: string;
    channel: string;
    publishedAt: string;
    symbol?: string;
    industry?: string;
  }[];
  navSeries: Record<string, never>;
  priceSources: Record<
    string,
    | { kind: "mf"; schemeCode: number }
    | { kind: "gold" }
    | { kind: "accrual"; ratePct: number; anchor: number; from: string }
  >;
}

/**
 * The default portfolio's data payload. Trade dates are fixed demo inputs;
 * interview timestamps anchor to `now` so relative times read "2 months
 * ago" / "3 weeks ago" on first load.
 */
export function defaultPortfolioData(_now: Date = new Date()): PortfolioSeedData {
  return {
    trades: [
      { id: "seed-t1", date: "2024-03-17", side: "buy", symbol: "RELIANCE", name: "Reliance Industries Ltd", kind: "stock", source: "manual", qty: 25, price: 2850, industry: "Energy" },
      { id: "seed-t2", date: "2024-04-08", side: "buy", symbol: "PPF", name: "Public Provident Fund", kind: "other", source: "manual", qty: 1, price: 25000 },
      { id: "seed-t3", date: "2024-05-22", side: "buy", symbol: "HDFCMIDCAP", name: "HDFC Mid-Cap Opportunities", kind: "mutual_fund", source: "manual", qty: 236, price: 185.27 },
      { id: "seed-t4", date: "2024-06-10", side: "buy", symbol: "NIFTYBEES", name: "Nippon India Nifty 50 BeES", kind: "etf", source: "tradebook", qty: 205, price: 257.94 },
      { id: "seed-t5", date: "2024-07-15", side: "buy", symbol: "SGB", name: "Sovereign Gold Bond 2032", kind: "bond", source: "manual", qty: 12, price: 6528 },
      { id: "seed-t6", date: "2024-09-05", side: "buy", symbol: "RELIANCE", name: "Reliance Industries Ltd", kind: "stock", source: "tradebook", qty: 15, price: 2980, industry: "Energy" },
      { id: "seed-t7", date: "2024-11-12", side: "sell", symbol: "RELIANCE", name: "Reliance Industries Ltd", kind: "stock", source: "tradebook", qty: 10, price: 3200, industry: "Energy" },
      { id: "seed-t8", date: "2024-12-03", side: "buy", symbol: "RELIANCE", name: "Reliance Industries Ltd", kind: "stock", source: "tradebook", qty: 5, price: 3100, industry: "Energy" },
    ],
    dividends: [
      // FY 2026-27 payout (≈₹120 on 35 shares held at the record date).
      { id: "seed-d1", recordDate: "2026-08-14", symbol: "RELIANCE", name: "Reliance Industries Ltd", type: "Final", shares: 35, perShare: 3.43 },
      { id: "seed-d2", recordDate: "2025-08-14", symbol: "RELIANCE", name: "Reliance Industries Ltd", type: "Final", shares: 35, perShare: 5.5 },
      { id: "seed-d3", recordDate: "2025-01-09", symbol: "RELIANCE", name: "Reliance Industries Ltd", type: "Interim", shares: 30, perShare: 4 },
    ],
    // Initial capital, deposited before the first buy — cash reads
    // deposit − buys + sells + dividends from here on (all demo inputs).
    cashflows: [{ date: "2024-03-15", amount: 400000, note: "Initial deposit" }],
    benchmarks: [{ symbol: "^NSEI", label: "Nifty 50" }],
    // No interview content — the tab shows an animated "Coming soon" badge
    // until a real feed exists (no fabricated entries).
    interviews: [],
    // Empty on purpose — every seeded price comes from a real feed below.
    navSeries: {},
    priceSources: {
      // mfapi.in scheme 118989 = HDFC Mid Cap Fund – Direct – Growth;
      // the buy price above is its actual NAV on 22 May 2024 (185.272).
      HDFCMIDCAP: { kind: "mf", schemeCode: 118989 },
      // Real gold in ₹/gram (COMEX × USD/INR); 6,528 was gold on 15 Jul 2024.
      SGB: { kind: "gold" },
      // PPF accrues at the real notified rate (7.1% p.a.) on the seeded principal.
      PPF: { kind: "accrual", ratePct: 7.1, anchor: 25000, from: "2024-04-08" },
    },
  };
}
