/**
 * Portfolio domain math — FIFO lots, XIRR, TWRR, allocation, FY bucketing,
 * the daily valuation grid. Pure functions over `PortfolioData` + price
 * series; no I/O, no React. Every table, KPI and chart in the portfolio UI
 * reads its numbers from here.
 *
 * Research note (search-first): no maintained, well-starred npm package
 * covers this surface — XIRR candidates are either stale CJS-only
 * (`financejs`), lack XIRR entirely (`financial` = numpy-financial port),
 * or have 4 stars (`xirr`); FIFO/STCG-LTCG/TWRR packages don’t exist.
 * So the money math is built here and pinned by unit tests in
 * `test/portfolioMath.test.ts`.
 *
 * Conventions: INR, FIFO lots, equity held >12 months = LTCG, same-day
 * round trip = intraday, Apr–Mar financial years, 365-day year fractions.
 */

import type {
  AssetKind,
  Cashflow,
  DailyPoint,
  Dividend,
  Holding,
  HoldingPoint,
  NavPoint,
  PortfolioData,
  PortfolioSummary,
  RealizedRecord,
  Trade,
} from "./types";
import { fmtKind, fyBounds, fyLabelForDate, fyLabelsBack, getDisplayCurrency, type DisplayCurrency } from "./format";
import { convert as fxConvert } from "./fx";

const MS_PER_DAY = 86_400_000;
const MS_PER_YEAR = 365 * MS_PER_DAY;

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).getTime();
const todayISO = () => new Date().toISOString().slice(0, 10);

/* ── FIFO lots ─────────────────────────────────────────────────────────────── */

export interface OpenLot {
  symbol: string;
  buyDate: string;
  qty: number;
  remaining: number;
  price: number;
  charges: number;
  /** Cost per unit including allocated buy charges. */
  avgCost: number;
}

/**
 * Equity term: same calendar day = intraday, >12 months = long, else short.
 * (Indian equity STCG/LTCG boundary — 365+ days.)
 */
export function classifyTerm(buyDate: string, sellDate: string): "long" | "short" | "intraday" {
  if (buyDate === sellDate) return "intraday";
  return day(sellDate) - day(buyDate) > 365 * MS_PER_DAY ? "long" : "short";
}

/** Chronological, buys before same-day sells (FIFO needs that order). */
function sortTrades(trades: Trade[]): Trade[] {
  return [...trades].sort((a, b) => (a.date === b.date ? (a.side === b.side ? 0 : a.side === "buy" ? -1 : 1) : a.date < b.date ? -1 : 1));
}

function newLot(tr: Trade): OpenLot {
  const charges = tr.charges ?? 0;
  return {
    symbol: tr.symbol,
    buyDate: tr.date,
    qty: tr.qty,
    remaining: tr.qty,
    price: tr.price,
    charges,
    avgCost: (tr.qty * tr.price + charges) / tr.qty,
  };
}

/**
 * Replay trades through FIFO queues: sells consume the oldest lots first,
 * producing one `RealizedRecord` per sale (split per term bucket when a sale
 * straddles the STCG/LTCG boundary) and the open lots that remain.
 */
export function buildLots(trades: Trade[]): { lots: OpenLot[]; realized: RealizedRecord[] } {
  const queues = new Map<string, OpenLot[]>();
  const realized: RealizedRecord[] = [];

  for (const tr of sortTrades(trades)) {
    if (tr.qty <= 0) continue;
    if (tr.side === "buy") {
      const q = queues.get(tr.symbol) ?? [];
      q.push(newLot(tr));
      queues.set(tr.symbol, q);
      continue;
    }
    // Sell: consume FIFO, bucket consumed qty by term of each lot.
    const q = queues.get(tr.symbol) ?? [];
    let need = tr.qty;
    const buckets = new Map<"long" | "short" | "intraday", { qty: number; bought: number; charges: number; buyDates: string[] }>();
    while (need > 0 && q.length) {
      const lot = q[0];
      const take = Math.min(need, lot.remaining);
      const term = classifyTerm(lot.buyDate, tr.date);
      const b = buckets.get(term) ?? { qty: 0, bought: 0, charges: 0, buyDates: [] };
      b.qty += take;
      b.bought += take * lot.avgCost;
      b.charges += take * (lot.avgCost - lot.price); // buy-charge share of avgCost
      b.buyDates.push(lot.buyDate);
      buckets.set(term, b);
      lot.remaining -= take;
      need -= take;
      if (lot.remaining <= 0.0000001) q.shift();
    }
    const filled = tr.qty - need; // clamped when the sale exceeds holdings
    if (filled <= 0) continue;
    const sellCharges = tr.charges ?? 0;
    for (const [term, b] of buckets) {
      const share = b.qty / filled;
      const sold = filled * tr.price * share;
      const charges = b.charges + sellCharges * share;
      realized.push({
        id: `${tr.id}:${term}`,
        symbol: tr.symbol,
        name: tr.name,
        kind: tr.kind,
        sellDate: tr.date,
        buyDate: b.buyDates.sort()[0],
        qty: b.qty,
        bought: b.bought,
        sold,
        gain: sold - b.bought - sellCharges * share,
        charges,
        stcg: term === "short" ? sold - b.bought - sellCharges * share : 0,
        ltcg: term === "long" ? sold - b.bought - sellCharges * share : 0,
        intraday: term === "intraday" ? sold - b.bought - sellCharges * share : 0,
        term,
      });
    }
    queues.set(tr.symbol, q);
  }

  return { lots: [...queues.values()].flat(), realized };
}

/* ── XIRR ──────────────────────────────────────────────────────────────────── */

/** Year fraction from `anchor` using a 365-day year (XIRR convention). */
function yearFraction(anchor: number, t: number): number {
  return (t - anchor) / MS_PER_YEAR;
}

/**
 * Money-weighted return over irregular cashflows (bisection on NPV —
 * monotone for the sign pattern this feature produces, so it always
 * converges where Newton would need a guess). null = not computable
 * (all flows one sign, or a single flow).
 */
export function xirr(flows: Cashflow[]): number | null {
  if (flows.length < 2) return null;
  const hasNeg = flows.some((f) => f.amount < 0);
  const hasPos = flows.some((f) => f.amount > 0);
  if (!hasNeg || !hasPos) return null;
  const anchor = Math.min(...flows.map((f) => day(f.date)));
  const npv = (r: number) =>
    flows.reduce((acc, f) => acc + f.amount / Math.pow(1 + r, yearFraction(anchor, day(f.date))), 0);

  let lo = -0.999999;
  let hi = 100;
  let fLo = npv(lo);
  if (!Number.isFinite(fLo)) fLo = 1;
  if (fLo < 0) return null; // no sign change in range
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (!Number.isFinite(fMid)) break;
    if (fMid > 0) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-10) break;
  }
  const r = (lo + hi) / 2;
  return Number.isFinite(r) ? r : null;
}

/* ── price series helpers ──────────────────────────────────────────────────── */

export type SeriesMap = Record<string, NavPoint[]>;

function sortedPoints(points: NavPoint[]): NavPoint[] {
  return [...points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Last price on or before `date`; null when the series starts later. */
function priceAt(points: NavPoint[] | undefined, date: string): number | null {
  if (!points?.length) return null;
  let lo = 0;
  let hi = points.length - 1;
  let best: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].date <= date) {
      best = points[mid].price;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** The two most recent closes on or before `date`: [last, previous]. */
function lastTwoCloses(points: NavPoint[] | undefined, date: string): [number, number] | null {
  if (!points?.length) return null;
  let idx = -1;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].date <= date) {
      idx = i;
      break;
    }
  }
  if (idx < 1) return null;
  return [points[idx].price, points[idx - 1].price];
}

/* ── summary ───────────────────────────────────────────────────────────────── */

interface SummaryOptions {
  asOf?: string;
}

/**
 * The book's money in the display currency, converted once at the door:
 * a US trade inside an INR portfolio (and the INR/USD toggle) both resolve
 * here, so every figure downstream — lots, cash, XIRR, charts — shares one
 * unit. No-op (returns the same objects) when nothing needs converting.
 */
function inDisplay(data: PortfolioData): { trades: Trade[]; dividends: Dividend[]; cashflows: Cashflow[] } {  const disp = getDisplayCurrency();
  const port = data.currency ?? "INR";
  const conv = (v: number, from: DisplayCurrency, date: string) => (from === disp ? v : fxConvert(v, from, disp, date));
  const needsConv = port !== disp || data.trades.some((t) => t.currency && t.currency !== disp);
  const trades = !needsConv
    ? sortTrades(data.trades)
    : sortTrades(data.trades).map((t) => {
        const from = t.currency ?? port;
        if (from === disp) return t;
        return {
          ...t,
          price: conv(t.price, from, t.date),
          charges: t.charges != null ? conv(t.charges, from, t.date) : undefined,
          strike: t.strike != null ? conv(t.strike, from, t.expiry ?? t.date) : undefined,
        };
      });
  const dividends =
    port === disp ? data.dividends ?? [] : (data.dividends ?? []).map((d) => ({ ...d, perShare: conv(d.perShare, port, d.recordDate) }));
  const cashflows =
    port === disp ? data.cashflows ?? [] : (data.cashflows ?? []).map((c) => ({ ...c, amount: conv(c.amount, port, c.date) }));
  return { trades, dividends, cashflows };
}

/** Trades in the display currency — for flow math outside `buildSummary`
 *  (window returns, FY buckets, charge sums). Same objects when unconverted. */
export function displayTrades(data: PortfolioData): Trade[] {
  return inDisplay(data).trades;
}

/**
 * The whole computed view of a portfolio: open holdings, realized records,
 * the daily valuation grid and every KPI on the summary bar.
 *
 * `series` carries live price history per symbol (already in the display
 * currency — usePrices converts at the boundary); symbols without one fall
 * back to `data.navSeries` (embedded NAV for MFs/bonds/other), then to the
 * last traded price.
 */
export function buildSummary(data: PortfolioData, series: SeriesMap, opts: SummaryOptions = {}): PortfolioSummary {
  const asOf = opts.asOf ?? todayISO();
  const { trades, dividends, cashflows } = inDisplay(data);
  const { lots, realized } = buildLots(trades);

  const resolveSeries = (symbol: string): NavPoint[] | undefined => {
    const live = series[symbol];
    if (live?.length) return sortedPoints(live.filter((p) => p.date <= asOf));
    const nav = data.navSeries?.[symbol];
    if (nav?.length) {
      const pts = nav.filter((p) => p.date <= asOf);
      // Manual valuations are recorded in the portfolio currency — convert
      // them with everything else when the display currency differs.
      const port = data.currency ?? "INR";
      const disp = getDisplayCurrency();
      return sortedPoints(port === disp ? pts : pts.map((p) => ({ date: p.date, price: fxConvert(p.price, port, disp, p.date) })));
    }
    return undefined;
  };

  const lastTradePrice = new Map<string, number>();
  for (const tr of trades) if (tr.side === "buy") lastTradePrice.set(tr.symbol, tr.price);

  // Latest meta per symbol comes from its most recent trade.
  const meta = new Map<string, Trade>();
  for (const tr of trades) meta.set(tr.symbol, tr);

  // ── open holdings from remaining lots
  const bySymbol = new Map<string, OpenLot[]>();
  for (const lot of lots) {
    const arr = bySymbol.get(lot.symbol) ?? [];
    arr.push(lot);
    bySymbol.set(lot.symbol, arr);
  }

  const holdings: Holding[] = [];
  for (const [symbol, symLots] of bySymbol) {
    const qty = symLots.reduce((a, l) => a + l.remaining, 0);
    if (qty <= 0) continue;
    const invested = symLots.reduce((a, l) => a + l.remaining * l.avgCost, 0);
    const pts = resolveSeries(symbol);
    const closes = lastTwoCloses(pts, asOf);
    const price = closes?.[0] ?? priceAt(pts, asOf) ?? lastTradePrice.get(symbol) ?? null;
    const value = price != null ? qty * price : invested;
    const m = meta.get(symbol);
    const firstBuyDate = trades.filter((t2) => t2.symbol === symbol && t2.side === "buy").map((t2) => t2.date).sort()[0];
    const sellDates = trades.filter((t2) => t2.symbol === symbol && t2.side === "sell").map((t2) => t2.date).sort();
    const lastTradeDate = trades.filter((t2) => t2.symbol === symbol).map((t2) => t2.date).sort().at(-1)!;

    // XIRR: buys out, sales in, current value in — anchored at the as-of date.
    const flows: Cashflow[] = trades
      .filter((t2) => t2.symbol === symbol)
      .map((t2) =>
        t2.side === "buy"
          ? { date: t2.date, amount: -(t2.qty * t2.price + (t2.charges ?? 0)) }
          : { date: t2.date, amount: t2.qty * t2.price - (t2.charges ?? 0) },
      );
    if (value > 0) flows.push({ date: asOf, amount: value });
    const xirrVal = xirr(flows);
    const twrrVal = twrrForHolding(trades.filter((t2) => t2.symbol === symbol), pts, asOf);

    const pnl = value - invested;
    const today = closes ? qty * (closes[0] - closes[1]) : null;
    const todayPct = closes && closes[1] !== 0 ? ((closes[0] - closes[1]) / closes[1]) * 100 : null;
    const heldDays = firstBuyDate ? (day(asOf) - day(firstBuyDate)) / MS_PER_DAY : 0;

    holdings.push({
      symbol,
      name: m?.name ?? symbol,
      kind: m?.kind ?? "stock",
      industry: m?.industry,
      currency: m?.currency,
      strike: m?.strike,
      expiry: m?.expiry,
      optionSide: m?.optionSide,
      multiplier: m?.multiplier,
      underlying: m?.underlying,
      qty,
      avgCost: invested / qty,
      invested,
      price,
      value,
      todayPct,
      today,
      pnl,
      pnlPct: invested > 0 ? (pnl / invested) * 100 : 0,
      xirr: xirrVal,
      twrr: twrrVal,
      weight: 0,
      term: heldDays > 365 ? "long" : "short",
      firstBuyDate,
      lastTradeDate,
      lastSellDate: sellDates.at(-1) ?? null,
    });
  }

  const invested = holdings.reduce((a, h) => a + h.invested, 0);
  const currentValue = holdings.reduce((a, h) => a + h.value, 0);
  for (const h of holdings) h.weight = currentValue > 0 ? h.value / currentValue : 0;

  const realizedGain = realized.reduce((a, r) => a + r.gain, 0);
  const unrealized = currentValue - invested;
  const chargesTotal = trades.reduce((a, t2) => a + (t2.charges ?? 0), 0);
  const openCharges = lots.reduce((a, l) => a + (l.charges * l.remaining) / l.qty, 0);
  const dividendsTotal = dividends.reduce((a, d) => a + d.shares * d.perShare, 0);
  const netDeposits = cashflows.reduce((a, c) => a + c.amount, 0);
  // Cash tracking arms only once the user records a deposit/withdrawal —
  // until then legacy books keep their exact pre-cash numbers (cash 0).
  // Replay starts at the FIRST recorded flow: trades before it predate cash
  // recording and must not retroactively overdraw the balance (a deposit
  // added today to a two-year-old book reads as +cash, not −years of buys).
  const cashTracking = cashflows.length > 0;
  const firstFlowDate = cashflows.map((c) => c.date).sort()[0] ?? null;
  const cashStart = firstFlowDate ?? "";

  const fyNow = fyBounds(fyLabelForDate(asOf))!;
  const inCurrentFY = (iso: string) => iso >= fyNow.from && iso <= fyNow.to;
  const bookedCurrentFY =
    realized.filter((r) => inCurrentFY(r.sellDate)).reduce((a, r) => a + r.gain, 0) +
    dividends.filter((d) => inCurrentFY(d.recordDate)).reduce((a, d) => a + d.shares * d.perShare, 0);

  // ── prior-day value (for the daily change KPI): the MARKET's move on the
  // holdings — a deposit is not a gain, so flows never enter this line.
  let priorValue = 0;
  let priorKnown = false;
  for (const h of holdings) {
    const closes = lastTwoCloses(resolveSeries(h.symbol), asOf);
    if (closes) {
      priorValue += h.qty * closes[1];
      priorKnown = true;
    }
  }
  const todayChange = priorKnown ? currentValue - priorValue : 0;

  // ── daily grid: replay trades day by day over the union of all dates
  const dateSet = new Set<string>();
  for (const sym of bySymbol.keys()) for (const p of resolveSeries(sym) ?? []) dateSet.add(p.date);
  for (const tr of trades) dateSet.add(tr.date);
  for (const d of dividends) dateSet.add(d.recordDate);
  for (const c of cashflows) dateSet.add(c.date);
  // History starts at the first flow — a deposit made before the first buy
  // still shapes the cash balance from day one.
  const firstTradeDate = trades[0]?.date ?? null;
  const dateFrom = [firstTradeDate, firstFlowDate].filter((d): d is string => !!d).sort()[0] ?? null;
  const riskEmpty: RiskMetrics = { maxDrawdown: 0, maxDrawdownFrom: null, maxDrawdownTo: null, bestAllTime: null, sharpe: null };
  if (dateFrom) {
    dateSet.add(asOf);
    const dates = [...dateSet].filter((d) => d >= dateFrom && d <= asOf).sort();
    const grid: DailyPoint[] = [];
    const working = new Map<string, OpenLot[]>();
    const holdingSeries: Record<string, HoldingPoint[]> = {};
    let realizedCum = 0;
    let divCum = 0;
    let chargesCum = 0;
    let cash = 0;
    let prevUnrealized = 0;
    const realizedByDate = new Map<string, number>();
    for (const r of realized) realizedByDate.set(r.sellDate, (realizedByDate.get(r.sellDate) ?? 0) + r.gain);
    const divByDate = new Map<string, number>();
    for (const d of dividends) divByDate.set(d.recordDate, (divByDate.get(d.recordDate) ?? 0) + d.shares * d.perShare);
    const chargesByDate = new Map<string, number>();
    for (const tr of trades) chargesByDate.set(tr.date, (chargesByDate.get(tr.date) ?? 0) + (tr.charges ?? 0));
    const depositByDate = new Map<string, number>();
    for (const c of cashflows) depositByDate.set(c.date, (depositByDate.get(c.date) ?? 0) + c.amount);

    for (const d of dates) {
      const dayTrades = trades.filter((t2) => t2.date === d);
      for (const tr of dayTrades) {
        const q = working.get(tr.symbol) ?? [];
        if (tr.side === "buy") q.push(newLot(tr));
        else {
          let need = tr.qty;
          while (need > 0 && q.length) {
            const take = Math.min(need, q[0].remaining);
            q[0].remaining -= take;
            need -= take;
            if (q[0].remaining <= 0.0000001) q.shift();
          }
        }
        working.set(tr.symbol, q);
        // Cash side of the trade: buys pay price + charges, sells net them.
        // Only from the first recorded flow onward — earlier trades predate
        // cash recording and must not retroactively overdraw the balance.
        if (cashTracking && d >= cashStart)
          cash += tr.side === "buy" ? -(tr.qty * tr.price + (tr.charges ?? 0)) : tr.qty * tr.price - (tr.charges ?? 0);
      }
      realizedCum += realizedByDate.get(d) ?? 0;
      divCum += divByDate.get(d) ?? 0;
      chargesCum += chargesByDate.get(d) ?? 0;
      if (cashTracking && d >= cashStart) cash += (depositByDate.get(d) ?? 0) + (divByDate.get(d) ?? 0);

      let value = 0;
      let openInvested = 0;
      for (const [sym, symLots] of working) {
        const qty = symLots.reduce((a, l) => a + l.remaining, 0);
        const symInvested = symLots.reduce((a, l) => a + l.remaining * l.avgCost, 0);
        if (qty <= 0) {
          // Fully sold — the series tracks it to zero so a window that ends
          // after the exit still prices the holding at 0.
          (holdingSeries[sym] ??= []).push({ date: d, value: 0 });
          continue;
        }
        openInvested += symInvested;
        const pts = resolveSeries(sym);
        const p = priceAt(pts, d) ?? lastTradePrice.get(sym) ?? null;
        const symValue = qty * (p ?? symInvested / qty);
        value += symValue;
        (holdingSeries[sym] ??= []).push({ date: d, value: symValue });
      }
      const unrealizedNow = value - openInvested;
      grid.push({
        date: d,
        value,
        invested: openInvested,
        realized: realizedCum,
        unrealized: unrealizedNow,
        charges: chargesCum,
        netProfit: realizedCum + unrealizedNow + divCum,
        dailyUnrealized: unrealizedNow - prevUnrealized,
        cash,
        equity: value + cash,
      });
      prevUnrealized = unrealizedNow;
    }

    const risk = riskMetrics(grid, cashflows, trades, cashStart);
    const finalCash = grid.at(-1)?.cash ?? netDeposits;
    // Percent against prior holdings value — the market's move, flows excluded.
    const todayChangePct = priorKnown && priorValue > 0 ? (todayChange / priorValue) * 100 : 0;
    return {
      holdings,
      realized,
      grid,
      invested,
      currentValue,
      cash: finalCash,
      equity: currentValue + finalCash,
      netDeposits,
      totalPnl: realizedGain + unrealized,
      totalPnlPct: invested > 0 ? ((realizedGain + unrealized) / invested) * 100 : 0,
      unrealized,
      unrealizedBeforeCharges: unrealized + openCharges,
      todayChange,
      todayChangePct,
      chargesTotal,
      dividendsTotal,
      bookedCurrentFY,
      maxDrawdown: risk.maxDrawdown,
      maxDrawdownFrom: risk.maxDrawdownFrom,
      maxDrawdownTo: risk.maxDrawdownTo,
      bestAllTime: risk.bestAllTime,
      sharpe: risk.sharpe,
      holdingSeries,
      dateFrom,
      dateTo: grid.at(-1)?.date ?? null,
    };
  }

  return {
    holdings,
    realized,
    grid: [],
    invested,
    currentValue,
    cash: netDeposits,
    equity: currentValue + netDeposits,
    netDeposits,
    totalPnl: realizedGain + unrealized,
    totalPnlPct: invested > 0 ? ((realizedGain + unrealized) / invested) * 100 : 0,
    unrealized,
    unrealizedBeforeCharges: unrealized + openCharges,
    todayChange,
    todayChangePct: priorKnown && priorValue > 0 ? (todayChange / priorValue) * 100 : 0,
    chargesTotal,
    dividendsTotal,
    bookedCurrentFY,
    ...riskEmpty,
    holdingSeries: {},
    dateFrom: null,
    dateTo: null,
  };
}

/* ── per-holding performance ───────────────────────────────────────────────── */

/**
 * Time-weighted return: chain daily returns where each day's external flow
 * is neutralized — r = (end value − flow) / begin value — per the Portfolio
 * Performance manual's TTWROR definition. null = no priced day to chain.
 *
 * `from` restricts the chain to a window (trailing returns); defaults to the
 * first trade.
 */
export function twrrForHolding(
  trades: Trade[],
  points: NavPoint[] | undefined,
  asOf: string,
  from?: string,
): number | null {
  if (!points?.length || !trades.length) return null;
  const pts = sortedPoints(points.filter((p) => p.date <= asOf));
  if (!pts.length) return null;
  const start = from ?? sortTrades(trades)[0].date;

  const tradeDates = new Set(trades.filter((t) => t.date >= start && t.date <= asOf).map((t) => t.date));
  const dates = [...new Set([...pts.filter((p) => p.date >= start).map((p) => p.date), ...tradeDates])].sort();

  let qty = 0;
  let chain = 1;
  let chained = false;

  for (const d of dates) {
    const dayTrades = trades.filter((t) => t.date === d);
    let flow = 0;
    let delta = 0;
    for (const t of dayTrades) {
      if (t.side === "buy") {
        delta += t.qty;
        flow += t.qty * t.price + (t.charges ?? 0);
      } else {
        delta -= t.qty;
        flow -= t.qty * t.price - (t.charges ?? 0);
      }
    }
    // Previous close is the last point strictly BEFORE this day (gaps carry);
    // the current close is the last point on or before it.
    const prev = priceAt(pts, new Date(day(d) - MS_PER_DAY).toISOString().slice(0, 10));
    const cur = priceAt(pts, d);
    if (prev != null && cur != null && qty > 0) {
      const beginValue = qty * prev;
      const endValue = (qty + delta) * cur;
      const growth = (endValue - flow) / beginValue; // already the factor, not the return
      if (Number.isFinite(growth) && growth > 0) {
        chain *= growth;
        chained = true;
      }
    }
    qty += delta;
  }
  return chained ? chain - 1 : null;
}

export interface TrailingReturns {
  /** Absolute INR gain over the window. */
  gain: number;
  /** Percent over capital deployed in the window (or over opening value). */
  absolutePct: number | null;
  xirr: number | null;
  twrr: number | null;
}

/**
 * Trailing returns over "1Y" or "start": the position is valued as if
 * acquired at the window start — opening value counts as an inflow, so a
 * position held through the whole window earns on appreciation only.
 */
export function trailingReturns(
  holding: Holding,
  trades: Trade[],
  series: SeriesMap,
  asOf: string,
  window: "1Y" | "start",
): TrailingReturns {
  const pts = sortedPoints((series[holding.symbol] ?? []).filter((p) => p.date <= asOf));
  const windowStart =
    window === "start"
      ? holding.firstBuyDate
      : [holding.firstBuyDate, new Date(day(asOf) - 365 * MS_PER_DAY).toISOString().slice(0, 10)].sort().at(-1)!;

  const symTrades = trades.filter((t) => t.symbol === holding.symbol);
  const qtyBefore = symTrades
    .filter((t) => t.date < windowStart)
    .reduce((a, t) => a + (t.side === "buy" ? t.qty : -t.qty), 0);
  const priceBefore = qtyBefore > 0 ? priceAt(pts, new Date(day(windowStart) - MS_PER_DAY).toISOString().slice(0, 10)) : null;
  const valueBefore = qtyBefore > 0 && priceBefore != null ? qtyBefore * priceBefore : 0;

  const windowFlows: Cashflow[] = symTrades
    .filter((t) => t.date >= windowStart && t.date <= asOf)
    .map((t) =>
      t.side === "buy"
        ? { date: t.date, amount: -(t.qty * t.price + (t.charges ?? 0)) }
        : { date: t.date, amount: t.qty * t.price - (t.charges ?? 0) },
    );
  if (valueBefore > 0) windowFlows.push({ date: windowStart, amount: valueBefore });

  // Capital actually deployed in the window (opening value is not "deployed").
  const netFlows = symTrades
    .filter((t) => t.date >= windowStart && t.date <= asOf)
    .reduce(
      (a, t) => a + (t.side === "buy" ? t.qty * t.price + (t.charges ?? 0) : -(t.qty * t.price - (t.charges ?? 0))),
      0,
    );
  const gain = holding.value - valueBefore - netFlows;
  const absolutePct =
    netFlows > 0 ? (gain / netFlows) * 100 : valueBefore > 0 ? (gain / valueBefore) * 100 : null;

  const flows: Cashflow[] = [...windowFlows];
  if (holding.value > 0) flows.push({ date: asOf, amount: holding.value });

  return {
    gain,
    absolutePct,
    xirr: xirr(flows),
    twrr: twrrForHolding(symTrades, pts, asOf, windowStart),
  };
}

/* ── financial-year analytics ──────────────────────────────────────────────── */

export interface FYRow {
  fy: string;
  /** Realized gain + dividends booked in the year, INR. */
  gain: number;
  /** gain ÷ capital deployed that year, percent (0 when nothing deployed). */
  absolutePct: number;
}

/**
 * Returns by financial year — every requested FY appears (newest first),
 * inactive ones with a zero gain, matching the spec's four-row card.
 */
export function returnsByFY(
  data: PortfolioData,
  _series: SeriesMap,
  opts: { asOf?: string; years?: number } = {},
): FYRow[] {
  const asOf = opts.asOf ?? todayISO();
  const { trades, dividends } = inDisplay(data);
  const { realized } = buildLots(trades);
  return fyLabelsBack(opts.years ?? 4, asOf).map((fy) => {
    const b = fyBounds(fy)!;
    const inRange = (iso: string) => iso >= b.from && iso <= b.to;
    const gain =
      realized.filter((r) => inRange(r.sellDate)).reduce((a, r) => a + r.gain, 0) +
      dividends.filter((d) => inRange(d.recordDate)).reduce((a, d) => a + d.shares * d.perShare, 0);
    const deployed = trades
      .filter((t) => t.side === "buy" && inRange(t.date))
      .reduce((a, t) => a + t.qty * t.price, 0);
    return { fy, gain, absolutePct: deployed > 0 ? (gain / deployed) * 100 : 0 };
  });
}

/* ── allocation / movers / stats ───────────────────────────────────────────── */

export interface AllocationSlice {
  key: string;
  label: string;
  weight: number;
  value: number;
  count: number;
}

/** Donut + breakdown table data, by asset kind or by industry. */
export function allocationBy(holdings: Holding[], by: "kind" | "industry"): AllocationSlice[] {
  const groups = new Map<string, { value: number; count: number }>();
  let total = 0;
  for (const h of holdings) {
    const key = by === "kind" ? h.kind : (h.industry ?? "");
    const g = groups.get(key) ?? { value: 0, count: 0 };
    g.value += h.value;
    g.count += 1;
    groups.set(key, g);
    total += h.value;
  }
  return [...groups.entries()]
    .map(([key, g]) => ({
      key,
      label: by === "kind" ? fmtKind(key) : key || "Other",
      weight: total > 0 ? g.value / total : 0,
      value: g.value,
      count: g.count,
    }))
    .sort((a, b) => b.value - a.value);
}

/** Today's movers: gainers first (desc), losers (asc); flat prices in neither. */
export function dailyMovers(holdings: Holding[]): { gainers: Holding[]; losers: Holding[] } {
  const gainers = holdings.filter((h) => (h.todayPct ?? 0) > 0).sort((a, b) => (b.todayPct ?? 0) - (a.todayPct ?? 0));
  const losers = holdings.filter((h) => (h.todayPct ?? 0) < 0).sort((a, b) => (a.todayPct ?? 0) - (b.todayPct ?? 0));
  return { gainers, losers };
}

/**
 * Allocation slices including cash as its own slice — weights renormalise
 * over equity so the donut still sums to 1 whenever cash is tracked.
 */
export function allocationSlices(summary: PortfolioSummary, by: "kind" | "industry"): AllocationSlice[] {
  const slices = allocationBy(summary.holdings, by);
  const equity = summary.currentValue + summary.cash;
  if (summary.cash > 0 && equity > 0) {
    for (const s of slices) s.weight = s.value / equity;
    slices.push({ key: "__cash", label: "Cash", weight: summary.cash / equity, value: summary.cash, count: 0 });
  }
  return slices;
}

/** Median of finite values; null for an empty list. */
export function median(values: (number | null | undefined)[]): number | null {
  const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = nums.length >> 1;
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/** Best/worst day by day-over-day unrealized change (null when none). */
export function bestWorstDay(grid: DailyPoint[]): { best: DailyPoint | null; worst: DailyPoint | null } {
  if (!grid.length) return { best: null, worst: null };
  const worst = grid.reduce((a, b) => (b.dailyUnrealized < a.dailyUnrealized ? b : a));
  const positives = grid.filter((p) => p.dailyUnrealized > 0);
  const best = positives.length ? positives.reduce((a, b) => (b.dailyUnrealized > a.dailyUnrealized ? b : a)) : null;
  return { best, worst };
}

/**
 * Cumulative time-weighted return per grid day — percent from the window
 * start (0% on the first point): a chain of daily returns with each day's
 * external flow neutralised — r = (value − flow) / previous value — so a
 * mid-window buy, sale or deposit never reads as gain or loss. This is what
 * the performance line plots, so chart and headline can't disagree.
 * Empty = window shorter than two grid points.
 */
export function twrSeries(grid: DailyPoint[], trades: Trade[], from: string, to: string): { date: string; pct: number }[] {
  const pts = grid.filter((d) => d.date >= from && d.date <= to);
  if (pts.length < 2) return [];
  const flowByDate = new Map<string, number>();
  for (const t of trades) {
    if (t.date < from || t.date > to) continue;
    const flow = t.side === "buy" ? t.qty * t.price + (t.charges ?? 0) : -(t.qty * t.price - (t.charges ?? 0));
    flowByDate.set(t.date, (flowByDate.get(t.date) ?? 0) + flow);
  }
  let chain = 1;
  return pts.map((d, i) => {
    if (i > 0) {
      const prev = pts[i - 1].value;
      if (prev > 0) {
        const flow = flowByDate.get(d.date) ?? 0;
        const growth = (d.value - flow) / prev;
        if (Number.isFinite(growth) && growth > 0) chain *= growth;
      }
    }
    return { date: d.date, pct: (chain - 1) * 100 };
  });
}

/**
 * Portfolio return over a window — the last point of `twrSeries`.
 * null = window shorter than two grid points.
 */
export function windowReturn(grid: DailyPoint[], trades: Trade[], from: string, to: string): number | null {
  const series = twrSeries(grid, trades, from, to);
  return series.length ? series[series.length - 1].pct / 100 : null;
}

/* ── risk metrics ──────────────────────────────────────────────────────────── */

export interface RiskMetrics {
  /** Worst peak-to-trough fall of the flow-adjusted index, percent (≥ 0). */
  maxDrawdown: number;
  maxDrawdownFrom: string | null;
  maxDrawdownTo: string | null;
  /** Highest cumulative return the index ever reached, percent. */
  bestAllTime: number | null;
  /** Annualised Sharpe of daily growth returns (rf = 0). null = underdetermined. */
  sharpe: number | null;
}

/**
 * Sharpe, max drawdown and best all-time return off one flow-adjusted growth
 * index. External flows are neutralised day by day — deposits on the equity
 * basis (a book that records flows), trade buys/sells on the holdings basis
 * (legacy books with no deposits) — so a transfer never reads as gain, then
 * the chained daily factors drive all three stats. rf = 0 (stated in the UI).
 */
export function riskMetrics(grid: DailyPoint[], cashflows: Cashflow[], trades: Trade[], cashStart = ""): RiskMetrics {
  const out: RiskMetrics = { maxDrawdown: 0, maxDrawdownFrom: null, maxDrawdownTo: null, bestAllTime: null, sharpe: null };
  if (grid.length < 2) return out;

  const equityBasis = cashflows.length > 0;
  // Two flow maps: days before cash recording neutralise trades (the book
  // behaved like a legacy book then); from the first recorded flow on,
  // deposits are the only external flow (trades move money inside equity).
  const cfFlow = new Map<string, number>();
  const tradeFlow = new Map<string, number>();
  for (const c of cashflows) cfFlow.set(c.date, (cfFlow.get(c.date) ?? 0) + c.amount);
  for (const t of trades) {
    const f = t.side === "buy" ? t.qty * t.price + (t.charges ?? 0) : -(t.qty * t.price - (t.charges ?? 0));
    tradeFlow.set(t.date, (tradeFlow.get(t.date) ?? 0) + f);
  }
  const flowAt = (date: string): number =>
    equityBasis && date >= cashStart ? cfFlow.get(date) ?? 0 : tradeFlow.get(date) ?? 0;

  const index: { date: string; v: number }[] = [{ date: grid[0].date, v: 1 }];
  const returns: number[] = [];
  let chain = 1;
  for (let i = 1; i < grid.length; i++) {
    const prev = equityBasis ? grid[i - 1].equity : grid[i - 1].value;
    const now = equityBasis ? grid[i].equity : grid[i].value;
    if (prev > 0) {
      const growth = (now - flowAt(grid[i].date)) / prev;
      if (Number.isFinite(growth) && growth > 0) {
        chain *= growth;
        returns.push(growth - 1);
      }
    }
    index.push({ date: grid[i].date, v: chain });
  }

  // Peak-to-trough on the chained index (always > 0: starts at 1, × positive).
  let peak = index[0].v;
  let peakDate = index[0].date;
  let maxI = index[0].v;
  for (const p of index) {
    if (p.v > peak) {
      peak = p.v;
      peakDate = p.date;
    }
    const dd = (peak - p.v) / peak;
    if (dd > out.maxDrawdown) {
      out.maxDrawdown = dd * 100;
      out.maxDrawdownFrom = peakDate;
      out.maxDrawdownTo = p.date;
    }
    if (p.v > maxI) maxI = p.v;
  }
  out.bestAllTime = (maxI - 1) * 100;

  // Sharpe: mean(daily) / stdev(daily) × √252, rf = 0.
  if (returns.length >= 2) {
    const mean = returns.reduce((a, r) => a + r, 0) / returns.length;
    const variance = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1);
    const sd = Math.sqrt(variance);
    if (sd > 1e-12) out.sharpe = (mean / sd) * Math.sqrt(252);
  }
  return out;
}

/* ── period analysis (chart drag-select) ───────────────────────────────────── */

export interface PeriodMover {
  symbol: string;
  name: string;
  kind: AssetKind;
  /** What the holding earned in the window: Δvalue − net new capital, INR. */
  contribution: number;
  /** |contribution| ÷ Σ|contributions|, 0..1. */
  share: number;
}

export interface PeriodStats {
  from: string;
  to: string;
  /** Flow-neutralised holdings return over the window (chart % basis). */
  pct: number | null;
  equityFrom: number;
  equityTo: number;
  /** equityTo − equityFrom, INR. */
  changeAbs: number;
  /** Deposits minus withdrawals recorded inside the window, INR. */
  flowsInPeriod: number;
  /** Every holding that moved, biggest absolute contributor first. */
  movers: PeriodMover[];
}

/** Last grid point on or before `date` (first point when it precedes them all). */
function equityAt(grid: DailyPoint[], date: string): number {
  let lo = 0;
  let hi = grid.length - 1;
  let best = grid[0]?.equity ?? 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid].date <= date) {
      best = grid[mid].equity;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** Value of one holding's series on or before `date` (0 before it exists). */
function holdingValueAt(points: HoldingPoint[] | undefined, date: string): number {
  if (!points?.length) return 0;
  let lo = 0;
  let hi = points.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].date <= date) {
      best = points[mid].value;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/**
 * Everything the drag-select strip shows for a picked range: the window's
 * TWR, the equity before/after with the absolute change, deposits made in
 * the window, and per-holding contributions that sum to the period's
 * price-driven P&L.
 */
export function periodStats(summary: PortfolioSummary, data: PortfolioData, from: string, to: string): PeriodStats {
  const grid = summary.grid;
  const equityFrom = grid.length ? equityAt(grid, from) : 0;
  const equityTo = grid.length ? equityAt(grid, to) : 0;
  const { cashflows, trades: dTrades } = inDisplay(data);
  const flowsInPeriod = cashflows.filter((c) => c.date >= from && c.date <= to).reduce((a, c) => a + c.amount, 0);

  // Net capital moved by trades inside the window, per symbol.
  const netCap = new Map<string, number>();
  for (const t of dTrades) {
    if (t.date < from || t.date > to) continue;
    const flow = t.side === "buy" ? t.qty * t.price + (t.charges ?? 0) : -(t.qty * t.price - (t.charges ?? 0));
    netCap.set(t.symbol, (netCap.get(t.symbol) ?? 0) + flow);
  }

  const symbols = new Set<string>([...summary.holdings.map((h) => h.symbol), ...netCap.keys(), ...Object.keys(summary.holdingSeries)]);
  const movers: PeriodMover[] = [];
  for (const sym of symbols) {
    const delta = holdingValueAt(summary.holdingSeries[sym], to) - holdingValueAt(summary.holdingSeries[sym], from);
    const contribution = delta - (netCap.get(sym) ?? 0);
    if (Math.abs(contribution) < 0.5) continue;
    const h = summary.holdings.find((x) => x.symbol === sym);
    movers.push({
      symbol: sym,
      name: h?.name ?? dTrades.find((t) => t.symbol === sym)?.name ?? sym,
      kind: h?.kind ?? dTrades.find((t) => t.symbol === sym)?.kind ?? "stock",
      contribution,
      share: 0,
    });
  }
  movers.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  const absTotal = movers.reduce((a, m) => a + Math.abs(m.contribution), 0);
  for (const m of movers) m.share = absTotal > 0 ? Math.abs(m.contribution) / absTotal : 0;

  return {
    from,
    to,
    pct: windowReturn(summary.grid, dTrades, from, to),
    equityFrom,
    equityTo,
    changeAbs: equityTo - equityFrom,
    flowsInPeriod,
    movers,
  };
}
