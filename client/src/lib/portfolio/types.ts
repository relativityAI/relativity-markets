/**
 * Portfolio domain model — trades are the record of truth; holdings, P&L,
 * allocations and every chart series are *computed* from them (see math.ts).
 *
 * Persisted as one JSON payload per portfolio (`portfolios.data`), the same
 * shape the Watchlist keeps its `items` in. Indian-market conventions:
 * INR amounts, Apr–Mar financial years, FIFO lots, equity >12 months = LTCG.
 */

/**
 * The asset kinds the allocation donut counts (incl. option contracts).
 * Only the classes Yahoo can quote are offered in the Add-trade dialog —
 * see `lib/portfolio/yfSymbols.ts`. `bond` and `other` remain in the union
 * so payloads saved before that cut (and broker imports) still typecheck.
 */
export type AssetKind = "stock" | "mutual_fund" | "etf" | "bond" | "other" | "option";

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
  /** The import this row came from (`uploads[].id`) — removes the file's
   *  trades as a group. Absent for hand-entered rows. */
  upload?: string;
  /** Instrument currency when it differs from the portfolio's — a US stock
   *  in an INR portfolio is priced in USD and converted at display time.
   *  Absent = the portfolio currency. */
  currency?: "INR" | "USD";
  /** Option contract terms (kind === "option"). */
  strike?: number;
  /** YYYY-MM-DD expiry. */
  expiry?: string;
  optionSide?: "call" | "put";
  /** Contract multiplier (US = 100, Indian lot sizes vary). Default 1. */
  multiplier?: number;
  /** The traded underlying (AAPL for an AAPL call) — chain lookups. */
  underlying?: string;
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

/** One file imported into this portfolio — powers "Previous uploads". */
export interface UploadRef {
  id: string;
  /** The file as the user named it. */
  file: string;
  /** Broker label from detection ("Zerodha", "Robinhood", …). */
  broker: string;
  /** ISO timestamp. */
  at: string;
  /** Trades committed with this upload. */
  rows: number;
}

export interface PortfolioData {
  trades: Trade[];
  dividends: Dividend[];
  benchmarks: Benchmark[];
  interviews: Interview[];
  /** Display + price-feed currency. Absent = INR (the model's default). */
  currency?: "INR" | "USD";
  /** Account deposits (+) and withdrawals (−) — the cash side of the book.
   *  Absent = no flows recorded yet (cash reads 0 until the first entry). */
  cashflows?: Cashflow[];
  /** Imports applied to this portfolio, newest first. */
  uploads?: UploadRef[];
  /** The agent card (type `portfolio-manager`) that manages this portfolio —
   *  the portfolio page's manager section runs and schedules it. Absent =
   *  the first listed Portfolio Manager card. */
  managerAgentId?: string;
  /** The LLM this portfolio's manager runs and chats on — the id from
   *  GET /models. Absent/"" = the server's default model. The manager row
   *  and the chat composer both read and write it, so the two stay in step. */
  managerModel?: string;
  /** The health check's own knobs — model rounds and the yfinance toolbox.
   *  Absent = server defaults (default rounds, toolbox on). */
  managerConfig?: { maxSteps?: number; yahoo?: boolean };
  /**
   * Hand-entered price series for assets with no feed (manual valuations).
   * The seed does not use this — seeded holdings price from real feeds.
   */
  navSeries: Record<string, NavPoint[]>;
  /** Per-symbol real-feed routing for non-listed assets. */
  priceSources?: Record<string, PriceSource>;
  /** The facts sheet — computed on every save (facts.ts) and read by the
   *  manager chat instead of this whole payload. Absent on rows saved
   *  before the feature; the server falls back to the raw dump for those. */
  facts?: PortfolioFacts;
}

/**
 * One page of portfolio numbers, written on save. Deliberately flat and
 * short: this is what the model re-reads every chat turn, so it carries
 * derived figures only — never the raw trades, never a chart payload.
 */
export interface PortfolioFacts {
  /** ISO time of the save that produced it — the model's staleness cue. */
  as_of: string;
  /** Display currency of every figure below. */
  ccy: string;
  totals: {
    value: number;
    invested: number;
    pnl: number;
    pnlPct: number;
    cash: number;
    equity: number;
    netDeposits: number;
    today: number;
    todayPct: number;
    dividends: number;
    bookedFY: number;
  };
  risk: {
    maxDrawdown: number;
    ddFrom: string | null;
    ddTo: string | null;
    sharpe: number | null;
    best: number | null;
    from: string | null;
    to: string | null;
  };
  holdings: {
    sym: string;
    name: string;
    kind: string;
    qty: number;
    avg: number;
    price: number | null;
    value: number;
    /** Weight in % of total value. */
    w: number;
    pnl: number;
    pnlPct: number;
  }[];
  allocKind: { label: string; pct: number }[];
  allocIndustry: { label: string; pct: number }[];
  /** Daily portfolio value, downsampled to ≤120 points. */
  series: { d: string; v: number }[];
  benchmarks: { sym: string; label: string }[];
  /** Newest first, ≤10. */
  lastTrades: { d: string; side: string; sym: string; qty: number; price: number }[];
  /** Newest first, ≤5. */
  lastDividends: { d: string; sym: string; shares: number; per: number }[];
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
  /** Instrument's native currency (price feed currency). */
  currency?: "INR" | "USD";
  /** Option terms when kind === "option". */
  strike?: number;
  expiry?: string;
  optionSide?: "call" | "put";
  multiplier?: number;
  underlying?: string;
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
  /** Memo for account flows ("Initial deposit", "Withdrawal"). */
  note?: string;
}

/** One point of the portfolio's daily valuation grid. */
export interface DailyPoint {
  date: string;
  /** Market value of holdings at that day's close, INR. */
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
  /** Free cash balance at close: deposits − buys + sells + dividends. */
  cash: number;
  /** value + cash — what the whole account is worth at close. */
  equity: number;
}

/** One holding's daily market value (for chart filters and period movers). */
export interface HoldingPoint {
  date: string;
  value: number;
}

export interface PortfolioSummary {
  holdings: Holding[];
  realized: RealizedRecord[];
  /** Daily grid from first flow to as-of date. */
  grid: DailyPoint[];
  invested: number;
  currentValue: number;
  /** Free cash balance (deposits − buys + sells + dividends). */
  cash: number;
  /** currentValue + cash — the whole account. */
  equity: number;
  /** Sum of recorded deposits minus withdrawals. */
  netDeposits: number;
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
  /** Worst peak-to-trough fall of the flow-adjusted index, percent (≥ 0). */
  maxDrawdown: number;
  maxDrawdownFrom: string | null;
  maxDrawdownTo: string | null;
  /** Highest cumulative return ever reached, percent. */
  bestAllTime: number | null;
  /** Annualised Sharpe of daily flow-adjusted returns (rf = 0), null if underdetermined. */
  sharpe: number | null;
  /** Per-holding daily value series — chart filters and period movers. */
  holdingSeries: Record<string, HoldingPoint[]>;
  /** First flow date, null when empty. */
  dateFrom: string | null;
  /** Last grid date, null when empty. */
  dateTo: string | null;
}
