/**
 * Portfolio domain model — trades are the record of truth; holdings, P&L,
 * allocations and every chart series are *computed* from them (see math.ts).
 *
 * Persisted as one JSON payload per portfolio (`portfolios.data`), the same
 * shape the Watchlist keeps its `items` in. Indian-market conventions:
 * INR amounts, Apr–Mar financial years, FIFO lots, equity >12 months = LTCG.
 */

/** The five asset kinds the allocation donut counts (5 kinds in the spec). */
export type AssetKind = "stock" | "mutual_fund" | "etf" | "bond" | "other";

export type TradeSide = "buy" | "sell";
export type TradeSource = "tradebook" | "manual";

export interface Trade {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  side: TradeSide;
  symbol: string;
  /** Display name (company / scheme). Denormalized onto the trade row. */
  name: string;
  kind: AssetKind;
  source: TradeSource;
  qty: number;
  /** Per-unit price, INR. */
  price: number;
  /** Brokerage / taxes / interest paid on this trade, INR. */
  charges?: number;
  /** Industry for "By industry" allocation (stocks only). */
  industry?: string;
}

export interface Dividend {
  id: string;
  /** Record date, YYYY-MM-DD — the date shares held determine eligibility. */
  recordDate: string;
  symbol: string;
  name: string;
  /** Final | Interim | Special. */
  type: string;
  shares: number;
  perShare: number;
}

export interface Benchmark {
  symbol: string;
  label: string;
}

export interface Interview {
  id: string;
  title: string;
  channel: string;
  /** ISO timestamp of publication. */
  publishedAt: string;
  symbol?: string;
  industry?: string;
  url?: string;
}

export interface NavPoint {
  date: string;
  price: number;
}

/**
 * Where a symbol's price series really comes from when Yahoo has no listing:
 * an mfapi.in scheme code (Indian mutual funds), the real gold pair (SGBs),
 * or a fixed-rate accrual rule (PPF's notified rate). Absent = Yahoo.
 */
export type PriceSource =
  | { kind: "mf"; schemeCode: number }
  | { kind: "gold" }
  | { kind: "accrual"; ratePct: number; anchor: number; from: string };

export interface PortfolioData {
  trades: Trade[];
  dividends: Dividend[];
  benchmarks: Benchmark[];
  interviews: Interview[];
  /**
   * Hand-entered price series for assets with no feed (manual valuations).
   * The seed does not use this — seeded holdings price from real feeds.
   */
  navSeries: Record<string, NavPoint[]>;
  /** Per-symbol real-feed routing for non-listed assets. */
  priceSources?: Record<string, PriceSource>;
}

export interface PortfolioRow {
  id: string;
  user_id: string;
  name: string;
  data: PortfolioData;
  created_at: string;
  updated_at: string;
}

/** An open position, computed from FIFO lots. */
export interface Holding {
  symbol: string;
  name: string;
  kind: AssetKind;
  industry?: string;
  qty: number;
  /** Average cost per unit including allocated charges, INR. */
  avgCost: number;
  /** Total capital in the position (qty × avgCost), INR. */
  invested: number;
  /** Latest known price; null when nothing resolves. */
  price: number | null;
  value: number;
  /** Day's move in % of previous close; null when no previous close. */
  todayPct: number | null;
  /** Day's move in INR. */
  today: number | null;
  /** Unrealized P&L (value − invested). */
  pnl: number;
  pnlPct: number;
  xirr: number | null;
  twrr: number | null;
  /** Share of total portfolio value, 0..1. */
  weight: number;
  term: "long" | "short";
  firstBuyDate: string;
  lastTradeDate: string;
  lastSellDate: string | null;
}

/** One realized (closed) lot consumed by a sale. */
export interface RealizedRecord {
  id: string;
  symbol: string;
  name: string;
  kind: AssetKind;
  sellDate: string;
  buyDate: string;
  qty: number;
  /** Cost basis of the sold shares, INR. */
  bought: number;
  /** Sale proceeds, INR. */
  sold: number;
  /** Net gain after allocated charges, INR. */
  gain: number;
  charges: number;
  stcg: number;
  ltcg: number;
  intraday: number;
  term: "long" | "short" | "intraday";
}

export interface Cashflow {
  date: string;
  /** Positive = money in (sale, value), negative = money out (buy). */
  amount: number;
}

/** One point of the portfolio's daily valuation grid. */
export interface DailyPoint {
  date: string;
  /** Market value at that day's close, INR. */
  value: number;
  /** Cumulative capital deployed (cost basis of open + sold), INR. */
  invested: number;
  /** Cumulative realized gain, INR. */
  realized: number;
  /** value − invested, INR. */
  unrealized: number;
  /** Cumulative charges paid, INR. */
  charges: number;
  /** realized + unrealized, INR. */
  netProfit: number;
  /** Day-over-day change of unrealized, INR. */
  dailyUnrealized: number;
}

export interface PortfolioSummary {
  holdings: Holding[];
  realized: RealizedRecord[];
  /** Daily grid from first trade to as-of date. */
  grid: DailyPoint[];
  invested: number;
  currentValue: number;
  /** Realized + unrealized, INR. */
  totalPnl: number;
  totalPnlPct: number;
  /** value − invested. */
  unrealized: number;
  unrealizedBeforeCharges: number;
  todayChange: number;
  todayChangePct: number;
  chargesTotal: number;
  dividendsTotal: number;
  /** Realized + dividends booked in the current financial year, INR. */
  bookedCurrentFY: number;
  /** First trade date, null when empty. */
  dateFrom: string | null;
  /** Last grid date, null when empty. */
  dateTo: string | null;
}
