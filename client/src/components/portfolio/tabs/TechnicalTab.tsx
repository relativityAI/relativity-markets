/**
 * Technical tab — per-holding candlestick chart (lightweight-charts via the
 * builder's MarketChart), with chart style, indicator (SMA/EMA, active-count
 * badge), timeframe and layout controls. OHLCV comes from the real
 * /stocks/:symbol/candles feed; indicators are computed here from closes.
 */

import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, Loading } from "../ui";
import { cssVar } from "@/lib/portfolio/theme";
import { MarketChart } from "@/components/builder/MarketChart";
import { API_BASE } from "@/db";
import type { PortfolioSummary } from "@/lib/portfolio/types";
import { fmtPct } from "@/lib/portfolio/format";

interface OhlcRow {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const RANGES: Record<string, string> = { "1M": "1mo", "3M": "3mo", "6M": "6mo", "1Y": "1y", "2Y": "2y" };
const INDICATORS = [
  { id: "sma20", label: "SMA 20" },
  { id: "sma50", label: "SMA 50" },
  { id: "ema20", label: "EMA 20" },
] as const;
type IndicatorId = (typeof INDICATORS)[number]["id"];

const cache = new Map<string, OhlcRow[]>();

async function fetchCandles(symbol: string, range: string): Promise<OhlcRow[]> {
  const key = `${symbol}:${range}`;
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    const res = await fetch(`${API_BASE}/stocks/${encodeURIComponent(symbol)}/candles?range=${range}&source=nse`);
    if (!res.ok) return [];
    const json = (await res.json()) as { candles?: OhlcRow[] };
    const rows = json.candles ?? [];
    cache.set(key, rows);
    return rows;
  } catch {
    return [];
  }
}

/** Simple moving average over closes (null until warm). */
const sma = (closes: number[], period: number): (number | null)[] =>
  closes.map((_, i) => {
    if (i < period - 1) return null;
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    return Math.round((sum / period) * 100) / 100;
  });

/** Exponential moving average (α = 2/(period+1), seeded with the SMA). */
const ema = (closes: number[], period: number): (number | null)[] => {
  const k = 2 / (period + 1);
  const out: (number | null)[] = [];
  let prev: number | null = null;
  closes.forEach((c, i) => {
    if (i < period - 1) {
      out.push(null);
      return;
    }
    if (prev == null) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += closes[j];
      prev = sum / period;
    } else prev = c * k + prev * (1 - k);
    out.push(Math.round(prev * 100) / 100);
  });
  return out;
};

export default function TechnicalTab({ summary }: { summary: PortfolioSummary }) {
  const stocks = useMemo(() => summary.holdings.filter((h) => h.kind === "stock"), [summary.holdings]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [range, setRange] = useState("6M");
  const [style, setStyle] = useState<"candle" | "line">("candle");
  const [layout, setLayout] = useState<"full" | "compact">("full");
  const [active, setActive] = useState<Record<IndicatorId, boolean>>({ sma20: true, sma50: false, ema20: false });
  // Tagged with its symbol+range so a switch never renders the old chart's
  // rows while the new fetch is in flight (and no setState-in-effect reset).
  const [fetched, setFetched] = useState<{ symbol: string; range: string; rows: OhlcRow[] } | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return stocks.filter((h) => !q || h.name.toLowerCase().includes(q) || h.symbol.toLowerCase().includes(q));
  }, [stocks, query]);

  const current = selected ?? visible[0]?.symbol ?? stocks[0]?.symbol ?? null;
  const rows = useMemo(
    () => (fetched && fetched.symbol === current && fetched.range === range ? fetched.rows : []),
    [fetched, current, range],
  );

  useEffect(() => {
    let cancelled = false;
    if (!current) return;
    fetchCandles(current, range).then((r) => {
      if (!cancelled) setFetched({ symbol: current, range, rows: r });
    });
    return () => {
      cancelled = true;
    };
  }, [current, range]);

  const chartData = useMemo(() => {
    if (!rows.length) return [];
    const closes = rows.map((r) => r.close);
    const withIndicators = rows.map((r, i) => {
      const row: Record<string, string | number> = { ...r };
      if (active.sma20) row.sma20 = sma(closes, 20)[i] ?? 0;
      if (active.sma50) row.sma50 = sma(closes, 50)[i] ?? 0;
      if (active.ema20) row.ema20 = ema(closes, 20)[i] ?? 0;
      return row;
    });
    // Drop warm-up nulls rendered as 0 — MarketChart skips non-finite values.
    return withIndicators.filter((r) => {
      if (active.sma20 && !r.sma20) return false;
      if (active.sma50 && !r.sma50) return false;
      if (active.ema20 && !r.ema20) return false;
      return true;
    });
  }, [rows, active]);

  const periodReturn = useMemo(() => {
    if (chartData.length < 2) return null;
    const first = Number(chartData[0].close);
    const last = Number(chartData[chartData.length - 1].close);
    if (!first) return null;
    return ((last - first) / first) * 100;
  }, [chartData]);

  const activeCount = Object.values(active).filter(Boolean).length;
  const holding = stocks.find((s) => s.symbol === current);
  const height = layout === "full" ? 420 : 280;

  return (
    <div className="pf-sec">
      <div className="pf-toolbar">
        <input
          className="pf-search"
          type="search"
          placeholder="Search holdings"
          aria-label="Search holdings"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select className="pf-select" aria-label="Chart style" value={style} onChange={(e) => setStyle(e.target.value as "candle" | "line")}>
            <option value="candle">Candles</option>
            <option value="line">Line</option>
          </select>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="pf-btn" aria-label={`Indicators (${activeCount} active)`}>
                Indicators
                {activeCount > 0 ? <span className="pf-badge">{activeCount}</span> : null}
                <ChevronDown size={13} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {INDICATORS.map((ind) => (
                <DropdownMenuCheckboxItem
                  key={ind.id}
                  checked={active[ind.id]}
                  onCheckedChange={(v) => setActive((a) => ({ ...a, [ind.id]: Boolean(v) }))}
                >
                  {ind.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <select className="pf-select" aria-label="Timeframe" value={range} onChange={(e) => setRange(e.target.value)}>
            {Object.keys(RANGES).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          <select className="pf-select" aria-label="Layout" value={layout} onChange={(e) => setLayout(e.target.value as "full" | "compact")}>
            <option value="full">Full height</option>
            <option value="compact">Compact</option>
          </select>
        </div>
      </div>

      {stocks.length === 0 ? (
        <EmptyState>No stock holdings to chart yet.</EmptyState>
      ) : (
        <>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            {visible.map((s) => (
              <button
                key={s.symbol}
                type="button"
                className="pf-chip"
                aria-pressed={current === s.symbol}
                onClick={() => setSelected(s.symbol)}
              >
                {s.symbol}
              </button>
            ))}
          </div>

          <div className="pf-panel pf-panel-pad">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "space-between", alignItems: "baseline" }}>
              <div>
                <h3 className="pf-viz-title">
                  {holding?.name ?? current}
                  {holding ? <span className="pf-viz-sym"> {holding.symbol}</span> : null}
                </h3>
                <p className="pf-viz-sub">
                  {rows.length} daily candles over {range}
                </p>
              </div>
              {periodReturn != null ? (
                <span className={`pf-badge ${periodReturn >= 0 ? "pos" : "neg"}`} style={{ color: periodReturn >= 0 ? "var(--signal-positive-text)" : "var(--signal-negative-text)" }}>
                  {fmtPct(periodReturn)} over {range}
                </span>
              ) : null}
            </div>

            {chartData.length ? (
              <div style={{ marginTop: 10 }}>
                <MarketChart data={chartData} variant={style} height={height} title={`${current} ${style === "candle" ? "candlestick" : "line"} chart`} />
              </div>
            ) : fetched?.symbol === current && fetched.range === range ? (
              <EmptyState>No price data for this range.</EmptyState>
            ) : (
              <Loading label="Loading price history…" />
            )}
            <div className="pf-viz-foot">
              <span style={{ color: cssVar("--ink-tertiary", "#75756F") }}>
                Source: Yahoo Finance daily OHLCV
                {activeCount ? `, ${INDICATORS.filter((i) => active[i.id]).map((i) => i.label).join(", ")}` : ""}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
