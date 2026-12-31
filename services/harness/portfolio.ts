/**
 * The portfolio chat's server side — three small things, no retrieval layer:
 *
 *   1. portfolioFactsFor  renders the facts sheet the client writes on save
 *                          (client/src/lib/portfolio/facts.ts) as markdown,
 *                          replacing the raw payload the model used to parse.
 *   2. isFastQuestion      routes pure portfolio questions to a one-round
 *                          answer with no toolbox at all.
 *   3. portfolioTools      the two things the sheet cannot hold: the full
 *                          trade log and a live quote.
 *
 * One portfolio is one JSON row — there is nothing to embed, index or
 * retrieve, so this stays deliberately vector-free.
 */
import { z } from "zod";
import { tool, type StructuredTool } from "langchain";
import { getPriceHistory } from "./marketdata.js";
import type { PortfolioRow } from "../shared/rows.js";
import type { PortfolioStore } from "./ports.js";

/*
 * Local mirrors of the shapes the client writes into `portfolios.data`.
 * ponytail: duplicated on purpose — client/ and services/ are separate TS
 * projects with their own rootDir, so the types can't be shared without a
 * third package. Hoist them when a fourth shape needs mirroring.
 */
interface Facts {
  as_of: string;
  ccy: string;
  totals: Record<
    "value" | "invested" | "pnl" | "pnlPct" | "cash" | "equity" | "netDeposits" | "today" | "todayPct" | "dividends" | "bookedFY",
    number
  >;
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
    w: number;
    pnl: number;
    pnlPct: number;
  }[];
  allocKind: { label: string; pct: number }[];
  allocIndustry: { label: string; pct: number }[];
  series: { d: string; v: number }[];
  lastTrades: { d: string; side: string; sym: string; qty: number; price: number }[];
  lastDividends: { d: string; sym: string; shares: number; per: number }[];
}
type Trade = { date: string; side: "buy" | "sell"; symbol: string; name: string; qty: number; price: number; charges?: number };
type Dividend = { recordDate: string; symbol: string; shares: number; perShare: number };
type Benchmark = { symbol: string; label: string };

/** The row's `data` is `Record<string, unknown>` server-side: one cast
 *  point for the three collections this module reads. */
const collections = (row: PortfolioRow): { trades: Trade[]; dividends: Dividend[]; benchmarks: Benchmark[] } => {
  const d = row.data as Record<string, unknown>;
  return {
    trades: (d.trades as Trade[] | undefined) ?? [],
    dividends: (d.dividends as Dividend[] | undefined) ?? [],
    benchmarks: (d.benchmarks as Benchmark[] | undefined) ?? [],
  };
};

const factsOf = (row: PortfolioRow): Facts | undefined =>
  (row.data as Record<string, unknown>).facts as Facts | undefined;

/* ── the facts sheet ──────────────────────────────────────────────────────── */

const nf = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const num = (v: number | null | undefined): string => (v == null || Number.isNaN(v) ? "—" : nf.format(Math.round(v)));
const signed = (v: number): string => `${v > 0 ? "+" : ""}${num(v)}`;
/** A table cell is text: pipes and newlines would break the row. */
const cell = (v: unknown): string => String(v ?? "—").replace(/\|/g, "/").replace(/\s+/g, " ").trim();

/** The sheet as markdown. Empty string when the row predates it — the
 *  caller falls back to the raw dump so old portfolios keep working. */
export function portfolioFactsFor(row: PortfolioRow): string {
  const f = factsOf(row);
  if (!f) return "";
  const t = f.totals;
  const r = f.risk;
  const { benchmarks } = collections(row);
  const out: string[] = [];

  out.push(
    `Facts sheet for portfolio "${row.name}" (${f.ccy}) — computed at save on ${f.as_of}. ` +
      `Holdings/prices below are that save's: call portfolio_prices for a live quote and ` +
      `portfolio_trades for the full trade log.`,
  );
  out.push(
    `**Totals** — value ${num(t.value)} · invested ${num(t.invested)} · P&L ${signed(t.pnl)} (${signed(t.pnlPct)}%) · ` +
      `cash ${num(t.cash)} · equity ${num(t.equity)} · net deposits ${num(t.netDeposits)} · ` +
      `today ${signed(t.today)} (${signed(t.todayPct)}%) · dividends ${num(t.dividends)} · booked this FY ${num(t.bookedFY)}`,
  );
  out.push(
    `**Risk** (${r.from ?? "—"} → ${r.to ?? "—"}) — max drawdown ${r.maxDrawdown}% ` +
      `(${r.ddFrom ?? "?"} → ${r.ddTo ?? "?"}) · Sharpe ${r.sharpe ?? "—"} · best ${r.best == null ? "—" : `${r.best}%`}`,
  );

  out.push(
    `**Holdings** (${f.holdings.length})\n` +
      `| symbol | name | kind | qty | avg | price | value | weight % | P&L | P&L % |\n` +
      `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n` +
      f.holdings
        .map(
          (h) =>
            `| ${cell(h.sym)} | ${cell(h.name)} | ${cell(h.kind)} | ${num(h.qty)} | ${num(h.avg)} | ` +
            `${h.price == null ? "—" : num(h.price)} | ${num(h.value)} | ${h.w} | ${signed(h.pnl)} | ${signed(h.pnlPct)} |`,
        )
        .join("\n"),
  );

  const fmt = (rows: { label: string; pct: number }[]): string =>
    rows.map((s) => `${s.label} ${s.pct}%`).join(" · ") || "—";
  out.push(`**Allocation by kind** — ${fmt(f.allocKind)}`);
  out.push(`**Allocation by industry** — ${fmt(f.allocIndustry)}`);

  if (f.series.length) {
    out.push(`**Portfolio value** (${f.series.length} daily points, ${f.ccy}) — ` + f.series.map((p) => `${p.d}=${p.v}`).join(" "));
  }
  if (benchmarks.length) out.push(`**Benchmarks** — ${benchmarks.map((b) => `${b.label} (${b.symbol})`).join(" · ")}`);
  if (f.lastTrades.length) {
    out.push(
      `**Recent trades** (newest first)\n` +
        f.lastTrades.map((t2) => `${t2.d} ${t2.side} ${t2.sym} × ${t2.qty} @ ${t2.price}`).join("\n"),
    );
  }
  if (f.lastDividends.length) {
    out.push(
      `**Recent dividends**\n` + f.lastDividends.map((d) => `${d.d} ${d.sym} ${d.shares} sh × ${d.per}`).join("\n"),
    );
  }
  return "\n\n" + out.join("\n\n");
}

/* ── fast path ────────────────────────────────────────────────────────────── */

/** Questions the sheet alone can answer — no toolbox, one model round. */
const FACTS =
  /\b(holding|holdings|position|positions|portfolio|bought|buy|buying|sold|sell|selling|purchased|dividend|dividends|cash|allocation|allocated|weight|pnl|p&l|profit|loss|invested|investment|value|deposit|deposits|withdraw|trade|trades|net worth|worth)\b/i;
/** Anything market-facing or advisory — always the full agent loop. */
const MARKET =
  /\b(news|outlook|target|price|quote|why|should|would|forecast|predict|analysis|analyse|analyze|research|suggest|recommend|sentiment|earnings|valuation|compare|comparison|versus|performance|future|next|risky|risk|advice|opinion|thesis|beat|better)\b/i;

/**
 * ponytail: keyword heuristic, not a classifier — a question holding BOTH
 * kinds of word ("should I buy more HDFC") falls through to the agent, and
 * so does anything with neither, so the failure mode is a slow right answer.
 * Upgrade path: a real intent model only if users report slow simple asks.
 */
export function isFastQuestion(question: string): boolean {
  const q = question.trim();
  return q.length > 0 && FACTS.test(q) && !MARKET.test(q);
}

/* ── the two tools the sheet can't hold ───────────────────────────────────── */

/** Live quotes + the full trade log, for the portfolio this chat is about. */
export function portfolioTools(userId: string, portfolioId: string, source: string, store: PortfolioStore): StructuredTool[] {
  const load = async (): Promise<PortfolioRow> => {
    const row = await store.getPortfolioRow(userId, portfolioId);
    if (!row) throw new Error(`portfolio ${portfolioId} no longer exists`);
    return row;
  };

  const trades = tool(
    async ({ symbol, side, from, to, limit }) => {
      const row = await load();
      const want = symbol?.trim().toUpperCase();
      const { trades: all } = collections(row);
      const rows = all
        .filter((t) => (want ? t.symbol.toUpperCase() === want : true))
        .filter((t) => (side ? t.side === side : true))
        .filter((t) => (from ? t.date >= from : true))
        .filter((t) => (to ? t.date <= to : true))
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, Math.min(Math.max(Number(limit) || 50, 1), 200));
      return {
        matched: rows.length,
        trades: rows.map((t) => ({
          date: t.date,
          side: t.side,
          symbol: t.symbol,
          name: t.name,
          qty: t.qty,
          price: t.price,
          charges: t.charges ?? 0,
        })),
      };
    },
    {
      name: "portfolio_trades",
      description:
        "The portfolio's full trade log, newest first — for anything the facts sheet's 'Recent trades' does not cover " +
        "(a symbol's whole history, a date range, sells only). Read-only; facts and totals stay in the facts sheet.",
      schema: z.object({
        symbol: z.string().optional().describe("Exact symbol filter, case-insensitive"),
        side: z.enum(["buy", "sell"]).optional(),
        from: z.string().optional().describe("YYYY-MM-DD lower bound, inclusive"),
        to: z.string().optional().describe("YYYY-MM-DD upper bound, inclusive"),
        limit: z.number().optional().describe("Rows to return, 1-200 (default 50)"),
      }),
    },
  );

  const prices = tool(
    async ({ symbols }) => {
      const row = await load();
      const distinct = [...new Set(collections(row).trades.map((t) => t.symbol))];
      const want = (symbols?.length ? symbols : distinct).slice(0, 20);
      const quotes = await Promise.all(
        want.map(async (symbol) => {
          try {
            const h = await getPriceHistory(symbol, "5d", source);
            const last = h?.candles[h.candles.length - 1];
            if (!last) return { symbol, error: "no price feed for this symbol" };
            return { symbol, price: last.close, as_of: last.date };
          } catch (e) {
            return { symbol, error: e instanceof Error ? e.message : "price lookup failed" };
          }
        }),
      );
      return { quotes };
    },
    {
      name: "portfolio_prices",
      description:
        "Latest close for held symbols (defaults to every symbol in the portfolio, max 20). " +
        "Use to refresh the facts sheet's save-time prices before quoting a current value. " +
        "Funds and other non-listed holdings have no feed and come back as an error — keep the sheet's figure for those.",
      schema: z.object({
        symbols: z.array(z.string()).optional().describe("Symbols to quote; omitted = every held symbol"),
      }),
    },
  );

  return [trades, prices];
}
