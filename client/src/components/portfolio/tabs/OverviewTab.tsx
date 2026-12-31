/**
 * Overview tab — three cards: Today's movers (gainers/losers with an asset
 * toggle), Allocation (kind/industry donut with cash + breakdown table), and
 * Portfolio Performance: flow-neutralised window return against up to four
 * removable benchmarks, asset/sector chart filters, % or money units, 1D/7D
 * intraday views, and a drag-selected period strip (TWR vs benchmarks,
 * equity move, biggest movers).
 */

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { X } from "lucide-react";
import { Chips, EmptyState, InfoTip, Loading } from "../ui";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cssVar } from "@/lib/portfolio/theme";
import { ASSET_PILLS, assetMatches, availableTimeframes, windowFrom } from "../tabs";
import Echart from "@/components/shared/Echart";
import type { EchartsInstance } from "@/lib/echarts";
import { Pie } from "@nivo/pie";
import {
  allocationSlices,
  dailyMovers,
  displayTrades,
  periodStats,
  twrSeries,
  windowReturn,
  type SeriesMap,
} from "@/lib/portfolio/math";
import type { Benchmark, PortfolioData, PortfolioSummary } from "@/lib/portfolio/types";
import { fmtPct } from "@/lib/analysisFormat";
import {
  ccySymbol,
  fmtDate,
  fmtINR,
  fmtMonth,
  fmtSignedINR,
  fmtWeight,
  getDisplayCurrency,
} from "@/lib/portfolio/format";
import { convert, fxReady, loadFx } from "@/lib/portfolio/fx";
import { TickerLogo } from "@/lib/sourceLogos";
import { API_BASE } from "@/db";

const MOVER_KINDS = [
  { value: "stock", label: "Stocks" },
  { value: "mutual_fund", label: "Mutual funds" },
];

/** Preset benchmarks the compare menu offers — symbols are Yahoo tickers. */
const PRESETS: Benchmark[] = [
  { symbol: "^NSEI", label: "Nifty 50" },
  { symbol: "^BSESN", label: "Sensex" },
  { symbol: "^GSPC", label: "S&P 500" },
  { symbol: "^IXIC", label: "Nasdaq Composite" },
  { symbol: "^DJI", label: "Dow Jones" },
  { symbol: "GC=F", label: "Gold" },
];

/** One ink + dash pattern per benchmark slot, cycled past four lines. */
const BENCH_TOKENS = [
  { token: "--ink-secondary", dash: "dashed" },
  { token: "--ink-tertiary", dash: "dotted" },
  { token: "--signal-caution", dash: "dashed" },
  { token: "--signal-negative", dash: "dotted" },
] as const;
const benchColor = (i: number): string => cssVar(BENCH_TOKENS[i % BENCH_TOKENS.length].token, "#5B5B57");
const benchDash = (i: number): string => BENCH_TOKENS[i % BENCH_TOKENS.length].dash;

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** A drag shorter than this is a stray click, not a period. */
const MIN_SELECT_DAYS = 1;
const dayMs = 86_400_000;

/**
 * The `source` hint for /market/chart — mirrors usePrices' srcFor: an
 * INR-native symbol rides NSE (the server suffixes .NS), a USD one stays
 * bare, and Yahoo specials (^indexes, =futures, suffixed tickers) never take
 * an exchange suffix at all.
 */
const srcParam = (sym: string, ccy: Record<string, "INR" | "USD">, portCcy: "INR" | "USD"): string => {
  if (sym.startsWith("^") || sym.includes("=") || sym.includes(".")) return "";
  const native = ccy[sym];
  if (native) return native === "INR" ? "&source=nse" : "";
  return portCcy === "USD" ? "" : "&source=nse";
};

/* ── intraday (/market/chart) fetch — module-cached 60s like usePrices ────── */

interface IntraResp {
  symbol: string;
  closes: number[];
  /** Unix seconds. */
  timestamps: number[];
  previous_close?: number | null;
}

const intraCache = new Map<string, { at: number; data: IntraResp | null }>();
const INTRA_TTL_MS = 60_000;

/** One intraday series; failures cache too, so a dead feed is not re-hit. */
async function fetchIntra(url: string): Promise<IntraResp | null> {
  const hit = intraCache.get(url);
  if (hit && Date.now() - hit.at < INTRA_TTL_MS) return hit.data;
  let data: IntraResp | null = null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    const json = (await res.json()) as IntraResp;
    if (!Array.isArray(json?.timestamps) || !Array.isArray(json?.closes) || !json.closes.length) throw new Error("empty");
    data = json;
  } catch {
    data = null;
  }
  intraCache.set(url, { at: Date.now(), data });
  return data;
}

/** What one 1D/7D view plots: absolute equity points + benchmark % points. */
interface IntraData {
  tf: string;
  eq: { t: number; v: number }[];
  bench: { symbol: string; pts: { t: number; pct: number }[] }[];
  interval: string;
}

export default function OverviewTab({
  summary,
  data,
  series,
  loading = false,
  save,
  ccy,
}: {
  summary: PortfolioSummary;
  data: PortfolioData;
  series: SeriesMap;
  loading?: boolean;
  save: (d: PortfolioData) => Promise<void>;
  ccy: Record<string, "INR" | "USD">;
}) {
  const [moverKind, setMoverKind] = useState("stock");
  const [allocBy, setAllocBy] = useState<"kind" | "industry">("kind");
  const [tf, setTf] = useState("Max");
  /** Drag-selected period for the stats strip (null = no selection). */
  const [sel, setSel] = useState<{ from: string; to: string } | null>(null);
  /** "%" rebase vs absolute money on the y-axis. */
  const [unit, setUnit] = useState<"pct" | "money">("pct");
  const [asset, setAsset] = useState("all");
  const [sector, setSector] = useState("all");
  const [intraData, setIntraData] = useState<IntraData | null>(null);
  const chartRef = useRef<EchartsInstance | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  /** Live drag band over the chart, in wrapper pixels. */
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ a: number; b: number } | null>(null);

  const asOf = summary.dateTo ?? new Date().toISOString().slice(0, 10);
  const gridStart = summary.dateFrom ?? asOf;

  // Only windows the earliest trade can fill — a young book gets no 5Y pill.
  // No Custom pill: the plot itself is the date range (drag to select).
  // 1D/7D are intraday views this tab owns; they are always offered.
  const timeframes = useMemo(
    () => ["1D", "7D", ...availableTimeframes(asOf, gridStart).filter((t) => t !== "Custom")],
    [asOf, gridStart],
  );
  const activeTf = timeframes.includes(tf) ? tf : "Max";
  const isIntraday = activeTf === "1D" || activeTf === "7D";

  // The pill's own window — what a drag-selection zooms *into*.
  const pillWin = useMemo(() => {
    if (activeTf === "1D") return { from: asOf, to: asOf };
    if (activeTf === "7D") return { from: iso(Date.parse(`${asOf}T00:00:00Z`) - 7 * dayMs), to: asOf };
    return windowFrom(activeTf, asOf, gridStart);
  }, [activeTf, asOf, gridStart]);

  // A drag-selection overrides the pill until it's cleared (✕, double-click or
  // a new pill): the plot zooms to the period and the headline/axis follow.
  const win = useMemo(() => sel ?? pillWin, [sel, pillWin]);

  // The strip's stats belong to one pill window — drop them when it changes.
  useEffect(() => setSel(null), [pillWin.from, pillWin.to]);

  // Display-currency trades: flow math must never mix currencies.
  const dTrades = useMemo(() => displayTrades(data), [data]);
  const perf = useMemo(() => windowReturn(summary.grid, dTrades, win.from, win.to), [summary.grid, dTrades, win]);
  // Flow-neutralised chain, not raw value: deposits must not read as gains.
  const perfSeries = useMemo(() => twrSeries(summary.grid, dTrades, win.from, win.to), [summary.grid, dTrades, win]);

  const movers = useMemo(() => {
    const pool = summary.holdings.filter((h) => h.kind === moverKind);
    return dailyMovers(pool);
  }, [summary.holdings, moverKind]);

  // Cash rides along as its own slice (count 0) so weights still sum to 1.
  const slices = useMemo(() => allocationSlices(summary, allocBy), [summary, allocBy]);

  /* ── chart filters: asset pills + sector select ─────────────────────────── */

  const sectors = useMemo(
    () => [...new Set(summary.holdings.map((h) => h.industry).filter((i): i is string => !!i))].sort(),
    [summary.holdings],
  );
  // A sector that vanished with the holdings must not wedge the filter shut.
  const effSector = sector === "all" || sectors.includes(sector) ? sector : "all";
  const filterActive = asset !== "all" || effSector !== "all";
  const filtered = useMemo(
    () =>
      summary.holdings.filter(
        (h) => assetMatches(h.kind, asset) && (effSector === "all" || (h.industry ?? "") === effSector),
      ),
    [summary.holdings, asset, effSector],
  );

  // The filtered line: sum the selected holdings' daily values, rebased to 0%
  // at the first point inside the window. null = nothing plottable.
  const filterSeries = useMemo(() => {
    if (!filterActive) return null;
    const syms = new Set(filtered.map((h) => h.symbol));
    const byDate = new Map<string, number>();
    for (const sym of syms) {
      for (const p of summary.holdingSeries[sym] ?? []) {
        if (p.date < win.from || p.date > win.to) continue;
        byDate.set(p.date, (byDate.get(p.date) ?? 0) + p.value);
      }
    }
    const dates = [...byDate.keys()].sort();
    if (dates.length < 2) return null;
    const base = byDate.get(dates[0]) ?? 0;
    if (!(base > 0)) return null;
    return dates.map((d) => ({ date: d, pct: (((byDate.get(d) ?? 0) - base) / base) * 100 }));
  }, [filterActive, filtered, summary.holdingSeries, win]);

  /* ── benchmarks: all saved ones are chips, the chart draws the first four ─ */

  const visibleBench = useMemo(() => data.benchmarks.slice(0, 4), [data.benchmarks]);

  // Daily closes sliced to the window, rebased to 0% at the window start.
  const dailyBench = useMemo(() => {
    const m = new Map<string, { date: string; pct: number }[]>();
    if (unit !== "pct" || isIntraday) return m;
    for (const b of visibleBench) {
      const pts = (series[b.symbol] ?? []).filter((p) => p.date >= win.from && p.date <= win.to);
      if (pts.length < 2) continue;
      const base = pts[0].price;
      if (!(base > 0)) continue;
      m.set(b.symbol, pts.map((p) => ({ date: p.date, pct: ((p.price - base) / base) * 100 })));
    }
    return m;
  }, [unit, isIntraday, visibleBench, series, win]);

  /** Period return of a benchmark as the legend draws it (daily windows). */
  const benchReturn = (b: Benchmark): number | null => {
    if (unit !== "pct") return null;
    if (isIntraday) {
      const p = intra?.bench.find((x) => x.symbol === b.symbol);
      return p && p.pts.length ? p.pts[p.pts.length - 1].pct : null;
    }
    const pts = dailyBench.get(b.symbol);
    return pts && pts.length ? pts[pts.length - 1].pct : null;
  };

  /* ── 1D/7D intraday: real closes summed across the open holdings ────────── */

  const intra = intraData && intraData.tf === activeTf ? intraData : null;
  // No answer for this chip yet — the fetch effect runs right after this paint.
  const intraPending = isIntraday && (!intraData || intraData.tf !== activeTf);
  const intraOk = isIntraday && !!intra && intra.eq.length > 0;

  useEffect(() => {
    if (!isIntraday) {
      setIntraData(null);
      return;
    }
    let cancelled = false;
    const range = activeTf === "1D" ? "1d" : "1mo";
    const interval = activeTf === "1D" ? "5m" : "60m";
    const label = activeTf === "1D" ? "5m" : "1h";
    const cutoff = activeTf === "7D" ? Date.now() - 7 * dayMs : Number.NEGATIVE_INFINITY;
    const disp = getDisplayCurrency();
    const portCcy = data.currency ?? "INR";
    const cash = summary.cash;

    (async () => {
      // Rates must be in memory before a cross-currency close converts.
      const needsFx = filtered.some((h) => {
        const native = ccy[h.symbol] ?? h.currency;
        return !!native && native !== disp;
      });
      if (needsFx && !fxReady()) await loadFx().catch(() => undefined);

      // Equity = Σ holdings at matching timestamps + cash (constant).
      const eqByTs = new Map<number, number>();
      await Promise.all(
        filtered.map(async (h) => {
          const url = `${API_BASE}/market/chart/${encodeURIComponent(h.symbol)}?range=${range}&interval=${interval}${srcParam(h.symbol, ccy, portCcy)}`;
          const resp = await fetchIntra(url);
          if (!resp) return; // no intraday feed for this holding — skip, never invent
          const native = ccy[h.symbol] ?? h.currency;
          for (let i = 0; i < resp.timestamps.length; i++) {
            const t = resp.timestamps[i];
            if (t * 1000 < cutoff) continue;
            const price = resp.closes[i];
            if (!Number.isFinite(price)) continue;
            const isoDate = new Date(t * 1000).toISOString().slice(0, 10);
            const p = native && native !== disp ? convert(price, native, disp, isoDate) : price;
            eqByTs.set(t, (eqByTs.get(t) ?? 0) + h.qty * p);
          }
        }),
      );
      const eq = [...eqByTs.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([t, v]) => ({ t, v: v + cash }));

      // Benchmarks: percent only, no conversion needed.
      const bench: { symbol: string; pts: { t: number; pct: number }[] }[] = [];
      await Promise.all(
        visibleBench.map(async (b) => {
          const url = `${API_BASE}/market/chart/${encodeURIComponent(b.symbol)}?range=${range}&interval=${interval}${srcParam(b.symbol, ccy, portCcy)}`;
          const resp = await fetchIntra(url);
          if (!resp) return;
          const pts: { t: number; pct: number }[] = [];
          let base = 0;
          for (let i = 0; i < resp.timestamps.length; i++) {
            const t = resp.timestamps[i];
            if (t * 1000 < cutoff) continue;
            const price = resp.closes[i];
            if (!Number.isFinite(price)) continue;
            if (!base) base = price;
            if (base > 0) pts.push({ t, pct: ((price - base) / base) * 100 });
          }
          if (pts.length >= 2) bench.push({ symbol: b.symbol, pts });
        }),
      );

      if (cancelled) return;
      setIntraData({ tf: activeTf, eq, bench, interval: label });
    })();
    return () => {
      cancelled = true;
    };
  }, [isIntraday, activeTf, filtered, visibleBench, summary.cash, ccy, data.currency]);

  /* ── the portfolio line, resolved once per render path ──────────────────── */

  const line = useMemo<{ name: string; data: (number | string)[][] } | null>(() => {
    const money = unit === "money";
    if (intraOk && intra) {
      const name = filterActive ? "Selected holdings" : "Portfolio";
      if (money) return { name, data: intra.eq.map((p) => [p.t, Number(p.v.toFixed(2))]) };
      const base = intra.eq[0]?.v ?? 0;
      if (base <= 0 || intra.eq.length < 2) return null;
      return { name, data: intra.eq.map((p) => [p.t, Number((((p.v - base) / base) * 100).toFixed(4))]) };
    }
    if (money) {
      // Absolute equity over the window — no rebase, benchmarks step aside.
      const rows = summary.grid.filter((d) => d.date >= win.from && d.date <= win.to);
      if (rows.length < 2) return null;
      return { name: "Portfolio", data: rows.map((d) => [d.date, Number(d.equity.toFixed(2))]) };
    }
    if (filterActive) {
      if (!filtered.length || !filterSeries) return null;
      return { name: "Selected holdings", data: filterSeries.map((p) => [p.date, Number(p.pct.toFixed(4))]) };
    }
    if (perfSeries.length < 2) return null;
    return { name: "Portfolio", data: perfSeries.map((p) => [p.date, Number(p.pct.toFixed(4))]) };
  }, [unit, intraOk, intra, filterActive, filtered, filterSeries, summary.grid, win, perfSeries]);

  const chartOption = useMemo(() => {
    const c = cssVar("--c", "#3A5BD0");
    const gridLine = cssVar("--grid-line", "#C7C7C2");
    const axis = cssVar("--ink-tertiary", "#75756F");
    const money = unit === "money";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- echarts series literals vary per chart and are checked at the Echart boundary
    const list: any[] = [];
    if (line) {
      list.push({
        name: line.name,
        type: "line",
        data: line.data,
        showSymbol: false,
        smooth: false,
        lineStyle: { width: 2, color: c },
        itemStyle: { color: c },
        endLabel: { show: true, formatter: line.name, color: c, fontSize: 11, distance: 6 },
      });
    }
    if (!money) {
      // One line per visible benchmark; money mode hides them (see legend note).
      const rows: { i: number; label: string; data: (number | string)[][] }[] = [];
      if (intraOk && intra) {
        visibleBench.forEach((b, i) => {
          const p = intra.bench.find((x) => x.symbol === b.symbol);
          if (p?.pts.length) rows.push({ i, label: b.label, data: p.pts.map((x) => [x.t, Number(x.pct.toFixed(4))]) });
        });
      } else {
        visibleBench.forEach((b, i) => {
          const p = dailyBench.get(b.symbol);
          if (p?.length) rows.push({ i, label: b.label, data: p.map((x) => [x.date, Number(x.pct.toFixed(4))]) });
        });
      }
      for (const r of rows) {
        const color = benchColor(r.i);
        list.push({
          name: r.label,
          type: "line",
          data: r.data,
          showSymbol: false,
          lineStyle: { width: 1.5, color, type: benchDash(r.i) },
          itemStyle: { color },
          endLabel: { show: true, formatter: r.label, color, fontSize: 11, distance: 6 },
        });
      }
    }
    return {
      animation: false,
      grid: { left: 8, right: 74, top: 14, bottom: 26, containLabel: true },
      xAxis: {
        type: "time",
        axisLine: { lineStyle: { color: gridLine } },
        axisLabel: {
          color: axis,
          fontSize: 10,
          formatter: (v: number) =>
            isIntraday
              ? activeTf === "1D"
                ? new Date(v).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
                : new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
              : fmtMonth(iso(v)),
        },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        axisLabel: { color: axis, fontSize: 10, formatter: (v: number) => (money ? fmtINR(v) : `${v}%`) },
        splitLine: { lineStyle: { color: gridLine } },
      },
      tooltip: {
        trigger: "axis",
        valueFormatter: (v: number | null) => (v == null ? "—" : money ? fmtINR(v) : fmtPct(v)),
        backgroundColor: cssVar("--surface-inverse", "#101215"),
        borderColor: "transparent",
        textStyle: { color: cssVar("--ink-inverse-primary", "#EDEDEC"), fontSize: 11 },
      },
      series: list,
    };
  }, [line, unit, intraOk, intra, visibleBench, dailyBench, isIntraday, activeTf]);

  /* ── drag-to-select on the chart container → period stats ───────────────── */

  const xAt = (clientX: number): number => {
    const el = wrapRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.min(Math.max(clientX - r.left, 0), r.width);
  };

  const onMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !chartRef.current) return;
    e.preventDefault(); // no text selection while the band drags
    const x = xAt(e.clientX);
    dragRef.current = { a: x, b: x };
    setDrag({ a: x, b: x });
    setDragging(true);
  };

  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const next = { a: d.a, b: xAt(e.clientX) };
      dragRef.current = next;
      setDrag(next);
    };
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      setDrag(null);
      if (!d) return;
      // Pixel band → dates via the chart's own time axis, clamped to the window.
      const chart = chartRef.current;
      const el = wrapRef.current;
      if (!chart || !el) return;
      const left = Math.min(d.a, d.b);
      const right = Math.max(d.a, d.b);
      if (right - left < 3) return; // stray click
      const y = el.getBoundingClientRect().height / 2;
      // Both axes named → ECharts answers [x, y]; take the timestamp.
      const ms = (x: number) => {
        const v = chart.convertFromPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [x, y]);
        return Number(Array.isArray(v) ? v[0] : v);
      };
      const a = ms(left);
      const b = ms(right);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return;
      let from = iso(Math.min(a, b));
      let to = iso(Math.max(a, b));
      if (from < win.from) from = win.from;
      if (to > win.to) to = win.to;
      if (Date.parse(to) - Date.parse(from) < MIN_SELECT_DAYS * dayMs) return;
      setSel({ from, to });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [dragging, win.from, win.to]);

  const stats = useMemo(() => (sel ? periodStats(summary, data, sel.from, sel.to) : null), [sel, summary, data]);

  /** A benchmark's return over the selected strip range (same rebase as the legend). */
  const selReturn = (b: Benchmark): number | null => {
    if (!sel) return null;
    const pts = (series[b.symbol] ?? []).filter((p) => p.date >= sel.from && p.date <= sel.to);
    if (pts.length < 2) return null;
    const base = pts[0].price;
    if (!(base > 0)) return null;
    return ((pts[pts.length - 1].price - base) / base) * 100;
  };

  /* ── benchmark editor ───────────────────────────────────────────────────── */

  const removeBench = async (symbol: string) => {
    try {
      await save({ ...data, benchmarks: data.benchmarks.filter((b) => b.symbol !== symbol) });
    } catch {
      /* save() already surfaced the failure */
    }
  };

  const toggleBench = async (p: Benchmark) => {
    const has = data.benchmarks.some((b) => b.symbol === p.symbol);
    const next = has ? data.benchmarks.filter((b) => b.symbol !== p.symbol) : [...data.benchmarks, p];
    try {
      await save({ ...data, benchmarks: next });
    } catch {
      /* save() already surfaced the failure */
    }
  };

  /** Auto: pick the index (or indices) matching the book's currencies. */
  const autoBench = async () => {
    let inr = 0;
    let usd = 0;
    for (const h of summary.holdings) {
      const cur = h.currency ?? ccy[h.symbol] ?? data.currency ?? "INR";
      if (cur === "USD") usd += h.value;
      else inr += h.value;
    }
    const nifty = PRESETS[0];
    const sp500 = PRESETS[2];
    const next: Benchmark[] = !summary.holdings.length
      ? [nifty]
      : inr > 0 && usd > 0
        ? [nifty, sp500]
        : usd > 0
          ? [sp500]
          : [nifty];
    try {
      await save({ ...data, benchmarks: next });
    } catch {
      /* save() already surfaced the failure */
    }
  };

  /** One ink list for the nivo pie slices and the table's legend dots —
   *  same order, so a row's dot is its slice's colour. */
  const allocInks = () => [
    cssVar("--c", "#3A5BD0"),
    cssVar("--signal-caution", "#B8935A"),
    cssVar("--signal-positive", "#4C8B6B"),
    cssVar("--signal-negative", "#B85C5C"),
    cssVar("--ink-tertiary", "#75756F"),
  ];

  const reduceMotion =
    typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  const moverRow = (h: (typeof movers.gainers)[number]) => (
    <div className="pf-mover" key={h.symbol}>
      <div className="m-left">
        <TickerLogo symbol={h.symbol} size={22} />
        <span className="m-stack">
          <span className="m-name">{h.name}</span>
          <span className="m-meta">
            <span className="m-sym">{h.symbol}</span> · {fmtWeight(h.weight)} weight
          </span>
        </span>
      </div>
      <div className="m-right">
        <span className={`m-val ${((h.todayPct ?? 0) > 0 ? "pos" : "neg")}`}>{fmtPct(h.todayPct)}</span>
        <span className={`m-meta ${(h.today ?? 0) > 0 ? "pos" : "neg"}`}>
          {h.today == null ? "—" : `${h.today > 0 ? "+" : "−"}₹${Math.abs(Math.round(h.today)).toLocaleString("en-IN")}`}
        </span>
      </div>
    </div>
  );

  const c = cssVar("--c", "#3A5BD0");
  const perfTone = perf == null || Math.abs(perf) < 0.00005 ? "" : perf > 0 ? "pos" : "neg";

  return (
    <div>
      {/* Movers and allocation share the reference's first row. */}
      <div className="pf-grid two">
        {/* Today's movers — one card: toggle in its header, two columns inside. */}
        <section className="pf-sec" aria-label="Today's movers">
        <div className="pf-panel pf-panel-pad">
          <div className="pf-card-head">
            <h2 className="pf-sec-title">Today's movers</h2>
            <Chips ariaLabel="Mover asset class" value={moverKind} onChange={setMoverKind} options={MOVER_KINDS} />
          </div>
          <div className="pf-movers">
            <div className="pf-mover-col">
              <span className="pf-kicker pos">▲ Top gainers</span>
              {movers.gainers.length ? (
                <div>{movers.gainers.map(moverRow)}</div>
              ) : loading ? (
                <Loading label="Loading prices…" />
              ) : (
                <EmptyState>Nothing up today.</EmptyState>
              )}
            </div>
            <div className="pf-mover-col">
              <span className="pf-kicker neg">▼ Top losers</span>
              {movers.losers.length ? (
                <div>{movers.losers.map(moverRow)}</div>
              ) : loading ? (
                <Loading label="Loading prices…" />
              ) : (
                <EmptyState>Nothing down today</EmptyState>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Allocation — one card: nivo pie left, legend-table right (cash included). */}
      <section className="pf-sec" aria-label="Allocation">
        <div className="pf-panel pf-panel-pad">
          <div className="pf-card-head">
            <h2 className="pf-sec-title">Allocation</h2>
            <Chips
              ariaLabel="Allocation view"
              value={allocBy}
              onChange={(v) => setAllocBy(v as "kind" | "industry")}
              options={[
                { value: "kind", label: "By kind" },
                { value: "industry", label: "By industry" },
              ]}
            />
          </div>
          <div className="pf-alloc">
            <div className="pf-alloc-donut">
              {slices.length ? (
                <div className="pf-donut" role="img" aria-label={`Allocation by ${allocBy}`}>
                  <Pie
                    width={240}
                    height={250}
                    data={slices.map((s) => ({ id: s.label || "Other", value: Math.round(s.value) }))}
                    innerRadius={0.62}
                    padAngle={0.03}
                    enableArcLabels={false}
                    enableArcLinkLabels={false}
                    colors={allocInks()}
                    borderWidth={0}
                    animate={!reduceMotion}
                  />
                  <span className="pf-donut-center">
                    {slices.length} {allocBy === "kind" ? "kinds" : "groups"}
                  </span>
                </div>
              ) : (
                <EmptyState>Nothing allocated yet.</EmptyState>
              )}
            </div>
            <div className="pf-alloc-table">
              <table className="dt dt-flat dense" aria-label={`Allocation by ${allocBy}`}>
                <thead>
                  <tr>
                    <th scope="col">{allocBy === "kind" ? "Kind" : "Industry"}</th>
                    <th scope="col" className="num">Weight</th>
                    <th scope="col" className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {slices.map((s, i) => (
                    <tr key={s.key || "other"}>
                      <th scope="row">
                        <span className="pf-dot" style={{ background: allocInks()[i % allocInks().length] }} aria-hidden="true" />
                        {s.label}
                      </th>
                      <td className="num pf-nums">{fmtWeight(s.weight)}</td>
                      <td className="num pf-nums">{fmtINR(s.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
      </div>

      {/* Performance — one card: result inline in the title, ranges right. */}
      <section className="pf-sec" aria-label="Portfolio Performance">
        <div className="pf-panel pf-panel-pad">
          <div className="pf-card-head">
            <h2 className="pf-sec-title pf-title-bar">
              Portfolio Performance
              <span className={`pf-perf ${perfTone}`}>{perf == null ? "—" : fmtPct(perf * 100)}</span>
              <InfoTip label="About overall performance">
                Daily time-weighted return over the window. Buys and sales are neutralised, so only market movement
                counts.
              </InfoTip>
            </h2>
            <div className="pf-zoom-actions">
              <Chips
                ariaLabel="Chart units"
                value={unit}
                onChange={(v) => setUnit(v as "pct" | "money")}
                options={[
                  { value: "pct", label: "%" },
                  { value: "money", label: ccySymbol() },
                ]}
              />
              <Chips
                ariaLabel="Timeframe"
                value={activeTf}
                onChange={(v) => {
                  setTf(v);
                  setSel(null);
                }}
                options={timeframes.map((t) => ({ value: t, label: t }))}
              />
            </div>
          </div>

          {/* Filters + benchmark legend, above the chart. */}
          <div className="pf-perf-legend">
            <Chips ariaLabel="Filter by asset" value={asset} onChange={setAsset} options={ASSET_PILLS} />
            <select
              className="pf-select"
              aria-label="Filter by sector"
              value={effSector}
              onChange={(e) => setSector(e.target.value)}
            >
              <option value="all">All sectors</option>
              {sectors.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            {unit === "pct" ? (
              <>
                {visibleBench.map((b, i) => {
                  const r = benchReturn(b);
                  return (
                    <span className="pf-series-x" key={b.symbol}>
                      <span
                        className="dot"
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 999,
                          background: benchColor(i),
                          display: "inline-block",
                        }}
                      />
                      {b.label}
                      <span className={`pf-series-x-ret ${r != null && r > 0 ? "pos" : "neg"}`}>
                        {r == null ? "—" : fmtPct(r)}
                      </span>
                      <button
                        type="button"
                        className="ml-1 inline-flex size-6 cursor-pointer items-center justify-center"
                        aria-label={`Remove ${b.label} benchmark`}
                        onClick={() => void removeBench(b.symbol)}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  );
                })}
                {data.benchmarks.length > visibleBench.length ? (
                  <span className="pf-kicker">
                    Showing {visibleBench.length} of {data.benchmarks.length} benchmarks
                  </span>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className="pf-btn ghost">
                      + Compare
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuLabel>Benchmarks</DropdownMenuLabel>
                    {PRESETS.map((p) => (
                      <DropdownMenuCheckboxItem
                        key={p.symbol}
                        checked={data.benchmarks.some((b) => b.symbol === p.symbol)}
                        onCheckedChange={() => void toggleBench(p)}
                        onSelect={(e) => e.preventDefault()} // stay open for multi-toggle
                      >
                        {p.label}
                      </DropdownMenuCheckboxItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void autoBench()}>
                      Auto (pick for this portfolio)
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : (
              <span className="pf-kicker">Benchmarks show in % view</span>
            )}
          </div>

          {intraPending ? (
            <Loading label="Loading intraday prices…" />
          ) : line ? (
            <>
              <div
                ref={wrapRef}
                onMouseDown={onMouseDown}
                // Natively on the wrapper: zrender swallows synthetic dblclick,
                // and a real one always reaches React here.
                onDoubleClick={() => setSel(null)}
                style={{ position: "relative", cursor: "crosshair", userSelect: dragging ? "none" : undefined }}
              >
                <Echart
                  option={chartOption}
                  height={300}
                  ariaLabel="Portfolio versus benchmark over the selected window — drag on the plot to select a period for the stats strip"
                  onReady={(ch) => {
                    chartRef.current = ch;
                  }}
                />
                {drag ? (
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: Math.min(drag.a, drag.b),
                      width: Math.abs(drag.b - drag.a),
                      background: `${c}1A`,
                      borderLeft: `1px dashed ${c}`,
                      borderRight: `1px dashed ${c}`,
                      pointerEvents: "none",
                    }}
                  />
                ) : null}
              </div>
              {intraOk && intra ? <p className="pf-zoom-hint">Interval: {intra.interval}</p> : null}
              <p className="pf-zoom-hint">
                {isIntraday && !intraOk ? "Intraday feed unavailable — showing the daily window. " : ""}
                Drag to select a period · double-click to clear
              </p>
            </>
          ) : filterActive && unit === "pct" ? (
            <EmptyState>No holdings match this filter yet.</EmptyState>
          ) : loading ? (
            <Loading label="Loading prices…" />
          ) : isIntraday ? (
            <EmptyState>Intraday data unavailable for this window.</EmptyState>
          ) : (
            <EmptyState>Not enough history for this window yet.</EmptyState>
          )}

          {/* Drag-selected period: TWR vs benchmarks, equity move, movers. */}
          {sel && stats ? (
            <div className="pf-panel pf-panel-pad" style={{ marginTop: 12 }} aria-label="Selected period">
              <div className="pf-card-head" style={{ marginBottom: 12 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
                  <button
                    type="button"
                    className="pf-zoom"
                    onClick={() => setSel(null)}
                    aria-label={`Clear selected period ${fmtDate(sel.from)} to ${fmtDate(sel.to)}`}
                  >
                    {fmtDate(sel.from)} → {fmtDate(sel.to)}
                    <X size={11} aria-hidden="true" />
                  </button>
                  <span className="pf-kicker">
                    Period TWR
                    <span
                      className={`pf-perf ${stats.pct == null || Math.abs(stats.pct) < 0.00005 ? "" : stats.pct > 0 ? "pos" : "neg"}`}
                    >
                      {stats.pct == null ? "—" : fmtPct(stats.pct * 100)}
                    </span>
                  </span>
                  {unit === "pct"
                    ? visibleBench.map((b) => {
                        const r = selReturn(b);
                        return (
                          <span
                            key={b.symbol}
                            className="pf-kicker"
                            style={{ textTransform: "none", letterSpacing: "normal" }}
                          >
                            vs {b.label}
                            <span className={`pf-nums ${r == null ? "" : r > 0 ? "pos" : "neg"}`}>
                              {r == null ? "—" : fmtPct(r)}
                            </span>
                          </span>
                        );
                      })
                    : null}
                </div>
              </div>
              <div className="pf-grid two">
                <div>
                  <span className="pf-kicker">Equity</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "baseline", marginTop: 6 }}>
                    <span className="pf-nums" style={{ fontSize: "0.86rem" }}>
                      {fmtINR(stats.equityFrom)} → {fmtINR(stats.equityTo)}
                    </span>
                    <span
                      className={`pf-nums ${stats.changeAbs > 0 ? "pos" : stats.changeAbs < 0 ? "neg" : ""}`}
                      style={{ fontWeight: 600 }}
                    >
                      {fmtSignedINR(stats.changeAbs)}
                    </span>
                  </div>
                  {stats.flowsInPeriod !== 0 ? (
                    <p
                      className="pf-kicker"
                      style={{ textTransform: "none", letterSpacing: "normal", marginTop: 6, marginBottom: 0 }}
                    >
                      includes {fmtSignedINR(stats.flowsInPeriod)} net deposits in period
                    </p>
                  ) : null}
                </div>
                <div>
                  <span className="pf-kicker">Biggest movers</span>
                  {stats.movers.slice(0, 5).map((m) => (
                    <div key={m.symbol} style={{ marginTop: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: "0.8rem" }}>
                        <span style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
                          <TickerLogo symbol={m.symbol} size={16} />
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {m.name}
                          </span>
                        </span>
                        <span className={`pf-nums ${m.contribution > 0 ? "pos" : "neg"}`}>
                          {fmtSignedINR(m.contribution)}
                        </span>
                      </div>
                      <div style={{ height: 3, marginTop: 3, background: "var(--grid-line)", borderRadius: 999 }}>
                        <div
                          style={{
                            width: `${Math.max(1, m.share * 100)}%`,
                            height: 3,
                            background: "var(--c)",
                            borderRadius: 999,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                  {!stats.movers.length ? (
                    <p
                      className="pf-kicker"
                      style={{ textTransform: "none", letterSpacing: "normal", marginTop: 6, marginBottom: 0 }}
                    >
                      Nothing moved materially.
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
