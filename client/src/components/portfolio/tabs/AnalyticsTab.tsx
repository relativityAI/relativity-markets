/**
 * Analytics tab — the measurement deck: Trailing returns (XIRR / TWRR /
 * absolute / gain for 1Y and since start), Returns by year (FY rows with
 * absolute bars), Asset allocation, Equity by market cap (real market caps
 * from /stocks/:symbol/overview), and the six chart cards (value, net
 * profit, unrealised, daily unrealised, charges) behind chart-type / layout
 * / timeframe controls. Every number derives from the grid or real feeds.
 */

import { useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { LayoutGrid, Rows3 } from "lucide-react";
import DataTable, { SortTh } from "../DataTable";
import { Chips, EmptyState, InfoTip, Loading, Section } from "../ui";
import { cssVar } from "@/lib/portfolio/theme";
import { availableTimeframes, windowFrom } from "../tabs";
import Echart from "@/components/shared/Echart";
import ScrollEdge from "@/components/ScrollEdge";
import { API_BASE } from "@/db";
import { allocationSlices, bestWorstDay, displayTrades, windowReturn, xirr } from "@/lib/portfolio/math";
import type { ECOption } from "@/lib/echarts";
import type { DailyPoint, PortfolioData, PortfolioSummary } from "@/lib/portfolio/types";
import { fmtPct } from "@/lib/analysisFormat";
import { currentFYLabel, fmtDate, fmtINR, fmtINRCompact, fmtMonth, fmtSignedINR, fmtWeight } from "@/lib/portfolio/format";

/* ── window helpers ───────────────────────────────────────────────────────── */

const tradeFlows = (trades: PortfolioData["trades"], from: string, to: string) =>
  trades
    .filter((t) => t.date >= from && t.date <= to)
    .reduce(
      (a, t) => a + (t.side === "buy" ? t.qty * t.price + (t.charges ?? 0) : -(t.qty * t.price - (t.charges ?? 0))),
      0,
    );

/**
 * Absolute gain over a window: Δvalue − net capital added + realised booked
 * in it (a sale's value drop is its cost basis, the gain is already realised).
 */
function windowGain(grid: DailyPoint[], trades: PortfolioData["trades"], from: string, to: string): number | null {
  const pts = grid.filter((d) => d.date >= from && d.date <= to);
  if (pts.length < 2) return null;
  const realisedDelta =
    (grid.find((d) => d.date >= to)?.realized ?? 0) - (pts[0].realized - (grid.find((d) => d.date < from)?.realized ?? 0));
  return pts[pts.length - 1].value - pts[0].value - tradeFlows(trades, from, to) + realisedDelta;
}

/* ── chart option builders ────────────────────────────────────────────────── */

const palette = () => ({
  c: cssVar("--c", "#3A5BD0"),
  ink: cssVar("--ink-secondary", "#5B5B57"),
  dim: cssVar("--ink-tertiary", "#75756F"),
  line: cssVar("--grid-line", "#C7C7C2"),
  panel: cssVar("--surface-panel", "#FFFFFF"),
  pos: cssVar("--signal-positive", "#4C8B6B"),
  neg: cssVar("--signal-negative", "#B85C5C"),
  inverse: cssVar("--surface-inverse", "#101215"),
  inverseInk: cssVar("--ink-inverse-primary", "#EDEDEC"),
});

function timeAxis(dim: string, line: string) {
  return {
    type: "time" as const,
    axisLine: { lineStyle: { color: line } },
    axisLabel: { color: dim, fontSize: 10, formatter: (v: number) => fmtMonth(new Date(v).toISOString().slice(0, 10)) },
    splitLine: { show: false },
  };
}

function valueAxis(line: string, dim: string, suffix = "") {
  return {
    type: "value" as const,
    axisLabel: { color: dim, fontSize: 10, formatter: (v: number) => `${v}${suffix}` },
    splitLine: { lineStyle: { color: line } },
  };
}

function tipColors(p: ReturnType<typeof palette>) {
  return {
    trigger: "axis" as const,
    backgroundColor: p.inverse,
    borderColor: "transparent",
    textStyle: { color: p.inverseInk, fontSize: 11 },
  };
}

/* ── card shell ───────────────────────────────────────────────────────────── */

function ChartCard({
  title,
  sub,
  stat,
  statLabel,
  option,
  height = 240,
  ariaLabel,
  note,
}: {
  title: string;
  sub: string;
  stat?: React.ReactNode;
  statLabel?: string;
  option: ECOption;
  height?: number;
  ariaLabel: string;
  note?: React.ReactNode;
}) {
  return (
    <div className="pf-panel pf-panel-pad">
      <div className="pf-viz">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "space-between", alignItems: "baseline" }}>
          <div>
            <h3 className="pf-viz-title">{title}</h3>
            <p className="pf-viz-sub">{sub}</p>
          </div>
          {stat ? (
            <div style={{ textAlign: "right" }}>
              {statLabel ? <div className="pf-kicker" style={{ fontSize: "0.58rem" }}>{statLabel}</div> : null}
              <div className="pf-nums" style={{ fontSize: "1.25rem" }}>{stat}</div>
            </div>
          ) : null}
        </div>
        <div style={{ marginTop: 8 }}>
          <Echart option={option} height={height} ariaLabel={ariaLabel} />
        </div>
        {note ? <div className="pf-viz-foot">{note}</div> : null}
      </div>
    </div>
  );
}

/* ── risk stat (kicker + info tooltip over a tabular number) ──────────────── */

function RiskStat({
  label,
  tipLabel,
  tip,
  value,
  tone = "",
}: {
  label: string;
  tipLabel: string;
  tip: React.ReactNode;
  value: string;
  tone?: string;
}) {
  return (
    <div>
      <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>
        {label}
        <InfoTip label={tipLabel}>{tip}</InfoTip>
      </div>
      <div className={`pf-nums ${tone}`.trim()} style={{ marginTop: 4, fontSize: "1.05rem" }}>
        {value}
      </div>
    </div>
  );
}

/* ── market-cap hook (real caps from the overview endpoint) ───────────────── */

const capCache = new Map<string, number | null>();

function useMarketCaps(symbols: string[]) {
  const [caps, setCaps] = useState<Record<string, number | null>>({});
  const key = symbols.join(",");
  useEffect(() => {
    const uniq = [...new Set(key.split(",").filter(Boolean))];
    if (!uniq.length) return;
    let cancelled = false;
    Promise.all(
      uniq.map(async (s) => {
        if (capCache.has(s)) return [s, capCache.get(s) ?? null] as const;
        try {
          const res = await fetch(`${API_BASE}/stocks/${encodeURIComponent(s)}/overview`);
          const json = res.ok ? await res.json() : {};
          const cap = typeof json.market_cap === "number" ? json.market_cap : null;
          capCache.set(s, cap);
          return [s, cap] as const;
        } catch {
          capCache.set(s, null);
          return [s, null] as const;
        }
      }),
    ).then((entries) => {
      if (!cancelled) setCaps(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return caps;
}

/** Indian cap buckets: ≥₹20,000cr large, ≥₹5,000cr mid, else small. */
const capBucket = (cap: number | null): string =>
  cap == null ? "Unknown" : cap >= 2e11 ? "Large cap" : cap >= 5e10 ? "Mid cap" : "Small cap";

/* ── tab ──────────────────────────────────────────────────────────────────── */

type ChartFilter = "all" | "value" | "pnl";

export default function AnalyticsTab({
  summary,
  data,
  loading = false,
}: {
  summary: PortfolioSummary;
  data: PortfolioData;
  loading?: boolean;
}) {
  const [tf, setTf] = useState("6M");
  const [custom, setCustom] = useState<{ from?: string; to?: string }>({});
  const [chartFilter, setChartFilter] = useState<ChartFilter>("all");
  const [layout, setLayout] = useState<"single" | "grid">("grid");

  const asOf = summary.dateTo ?? new Date().toISOString().slice(0, 10);
  const gridStart = summary.dateFrom ?? asOf;
  // Only windows the earliest trade can fill — a young book gets no 5Y pill.
  const timeframes = useMemo(() => availableTimeframes(asOf, gridStart), [asOf, gridStart]);
  const activeTf = timeframes.includes(tf) ? tf : "Max";
  const win = useMemo(() => windowFrom(activeTf, asOf, gridStart, custom), [activeTf, asOf, gridStart, custom]);
  const gridWin = useMemo(() => summary.grid.filter((d) => d.date >= win.from && d.date <= win.to), [summary.grid, win]);

  const equitySymbols = useMemo(
    () => summary.holdings.filter((h) => h.kind === "stock").map((h) => h.symbol),
    [summary.holdings],
  );
  const caps = useMarketCaps(equitySymbols);

  /* ── trades in the display currency — every flow/charge sum below ── */
  const trades = useMemo(() => displayTrades(data), [data]);

  /* ── trailing returns (portfolio-level, per period) ── */
  const trailing = useMemo(() => {
    const build = (from: string, to: string) => {
      const pts = summary.grid.filter((d) => d.date >= from && d.date <= to);
      if (pts.length < 2) return null;
      const startBefore = [...summary.grid].reverse().find((d) => d.date < from);
      const valueBefore = startBefore?.value ?? 0;
      const netFlows = tradeFlows(trades, from, to);
      const endValue = pts[pts.length - 1].value;
      const gain = endValue - valueBefore - netFlows + (pts[pts.length - 1].realized - (startBefore?.realized ?? 0));
      const base = valueBefore > 0 ? valueBefore : Math.abs(netFlows) || 1;
      const flows = trades
        .filter((t) => t.date >= from && t.date <= to)
        .map((t) =>
          t.side === "buy"
            ? { date: t.date, amount: -(t.qty * t.price + (t.charges ?? 0)) }
            : { date: t.date, amount: t.qty * t.price - (t.charges ?? 0) },
        );
      if (valueBefore > 0) flows.push({ date: from, amount: valueBefore });
      if (endValue > 0) flows.push({ date: to, amount: endValue });
      return {
        gain,
        absolutePct: (gain / base) * 100,
        xirr: xirr(flows),
        twrr: windowReturn(summary.grid, trades, from, to),
      };
    };
    return {
      oneYear: build(asOf.slice(0, 4) === gridStart.slice(0, 4) ? gridStart : `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}`, asOf),
      sinceStart: build(gridStart, asOf),
    };
  }, [summary.grid, trades, gridStart, asOf]);

  /* ── returns by year ── */
  const fyRows = useMemo(() => {
    const rows: { fy: string; gain: number; absolutePct: number }[] = [];
    const fyOf = (iso: string) => {
      const d = new Date(`${iso}T00:00:00`);
      const y = d.getFullYear();
      const start = d.getMonth() >= 3 ? y : y - 1;
      return `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`;
    };
    const years = new Set<string>();
    for (const r of summary.realized) years.add(fyOf(r.sellDate));
    for (const d of data.dividends) years.add(fyOf(d.recordDate));
    for (const t of trades) years.add(fyOf(t.date));
    const list = [...years].sort().reverse().slice(0, 5);
    for (const fy of list) {
      const inFy = (iso: string) => fyOf(iso) === fy;
      const gain =
        summary.realized.filter((r) => inFy(r.sellDate)).reduce((a, r) => a + r.gain, 0) +
        data.dividends.filter((d) => inFy(d.recordDate)).reduce((a, d) => a + d.shares * d.perShare, 0);
      const deployed = trades.filter((t) => t.side === "buy" && inFy(t.date)).reduce((a, t) => a + t.qty * t.price, 0);
      rows.push({ fy, gain, absolutePct: deployed > 0 ? (gain / deployed) * 100 : 0 });
    }
    return rows;
  }, [summary.realized, data.dividends, trades]);

  /* ── market cap group ── */
  const capSlices = useMemo(() => {
    const groups = new Map<string, { value: number; count: number }>();
    let total = 0;
    for (const h of summary.holdings) {
      if (h.kind !== "stock") continue;
      const key = capBucket(caps[h.symbol] ?? null);
      const g = groups.get(key) ?? { value: 0, count: 0 };
      g.value += h.value;
      g.count += 1;
      groups.set(key, g);
      total += h.value;
    }
    return [...groups.entries()]
      .map(([key, g]) => ({ key, value: g.value, count: g.count, weight: total > 0 ? g.value / total : 0 }))
      .sort((a, b) => b.value - a.value);
  }, [summary.holdings, caps]);

  const allocSlices = useMemo(() => allocationSlices(summary, "kind"), [summary]);

  /* ── chart series over the window ── */
  const p = useMemo(() => palette(), []);
  const valueSeries = useMemo(
    () => gridWin.map((d) => [d.date, Math.round(d.value)] as [string, number]),
    [gridWin],
  );
  const investedSeries = useMemo(
    () => gridWin.map((d) => [d.date, Math.round(d.invested)] as [string, number]),
    [gridWin],
  );
  const equitySeries = useMemo(() => gridWin.map((d) => [d.date, Math.round(d.equity)] as [string, number]), [gridWin]);
  const netSeries = useMemo(() => gridWin.map((d) => [d.date, Math.round(d.netProfit)] as [string, number]), [gridWin]);
  const netBeforeCharges = useMemo(
    () => gridWin.map((d) => [d.date, Math.round(d.netProfit + d.charges)] as [string, number]),
    [gridWin],
  );
  const unrealSeries = useMemo(() => gridWin.map((d) => [d.date, Math.round(d.unrealized)] as [string, number]), [gridWin]);
  const dailyBars = useMemo(
    () =>
      gridWin.map((d) => ({
        value: [d.date, Math.round(d.dailyUnrealized)] as [string, number],
        itemStyle: { color: d.dailyUnrealized >= 0 ? p.pos : p.neg },
      })),
    [gridWin, p],
  );
  const chargeSeries = useMemo(() => gridWin.map((d) => [d.date, Math.round(d.charges)] as [string, number]), [gridWin]);

  const periodGain = useMemo(() => windowGain(summary.grid, trades, win.from, win.to), [summary.grid, trades, win]);
  const { best, worst } = useMemo(() => bestWorstDay(gridWin), [gridWin]);
  const chargeDelta = useMemo(() => {
    const pts = gridWin;
    if (pts.length < 2) return 0;
    return pts[pts.length - 1].charges - pts[0].charges;
  }, [gridWin]);
  const endInvested = gridWin.length ? gridWin[gridWin.length - 1].invested : 0;

  const lineCard = (name: string, data1: [string, number][], color: string, fill = false, dash = false) => ({
    name,
    type: "line",
    data: data1,
    showSymbol: false,
    lineStyle: { width: 2, color, ...(dash ? { type: "dashed" as const } : {}) },
    itemStyle: { color },
    areaStyle: fill ? { color, opacity: 0.1 } : undefined,
    endLabel: { show: true, formatter: name, color, fontSize: 11, distance: 6 },
  });

  const baseOption = (seriesList: unknown[]): ECOption => ({
    animation: false,
    grid: { left: 8, right: 80, top: 14, bottom: 26, containLabel: true },
    xAxis: timeAxis(p.dim, p.line),
    yAxis: valueAxis(p.line, p.dim),
    tooltip: { ...tipColors(p), valueFormatter: (v: number | null) => (v == null ? "—" : fmtINR(v)) },
    series: seriesList,
  });

  const barOption = (bars: { value: [string, number]; itemStyle: { color: string } }[]): ECOption => ({
    animation: false,
    grid: { left: 8, right: 16, top: 14, bottom: 26, containLabel: true },
    xAxis: timeAxis(p.dim, p.line),
    yAxis: valueAxis(p.line, p.dim),
    tooltip: { ...tipColors(p), valueFormatter: (v: number | null) => (v == null ? "—" : fmtINR(v)) },
    series: [{ type: "bar", data: bars, barMaxWidth: 14 }],
  });

  const sliceInk = (i: number) => [p.c, cssVar("--signal-caution", "#B8935A"), p.pos, p.neg, p.ink][i % 5];

  /* Outside labels are off: each donut now carries its own legend table
     beside it, so the ring stays clean and the numbers live in one place. */
  const donutOption = (
    slices: { key: string; label?: string; weight: number; value: number }[],
    centerWord: string,
  ): ECOption => ({
    animation: false,
    series: [
      {
        type: "pie",
        radius: ["60%", "80%"],
        data: slices.map((s, i) => ({
          name: s.label ?? s.key,
          value: Math.round(s.value),
          itemStyle: { color: sliceInk(i), borderColor: p.panel, borderWidth: 2 },
        })),
        label: { show: false },
        labelLine: { show: false },
      },
      {
        type: "pie",
        radius: ["0%", "46%"],
        silent: true,
        label: { show: true, position: "center", formatter: centerWord, fontSize: 13, color: cssVar("--ink-primary", "#191918") },
        data: [{ value: 1 }],
      },
    ],
  });

  /* ── which cards show under the chart-type filter ── */
  const showValue = chartFilter === "all" || chartFilter === "value";
  const showPnl = chartFilter === "all" || chartFilter === "pnl";
  const gridClass = layout === "grid" ? "pf-grid two" : "pf-grid";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TanStack's column-value generic; cells narrow with getValue<T>()
  const trailingTable: ColumnDef<{ period: string; xirr: number | null; twrr: number | null; absolutePct: number; gain: number }, any>[] = [
    { accessorKey: "period", header: () => <th scope="col">Period</th>, cell: (c) => <th scope="row">{c.getValue()}</th> },
    {
      accessorKey: "xirr",
      header: ({ column }) => <SortTh column={column} num>XIRR</SortTh>,
      cell: (c) => <td className="num pf-nums">{c.getValue() == null ? "—" : fmtPct(c.getValue() * 100)}</td>,
    },
    {
      accessorKey: "twrr",
      header: ({ column }) => <SortTh column={column} num>TWRR</SortTh>,
      cell: (c) => <td className="num pf-nums">{c.getValue() == null ? "—" : fmtPct(c.getValue() * 100)}</td>,
    },
    {
      accessorKey: "absolutePct",
      header: ({ column }) => <SortTh column={column} num>Absolute</SortTh>,
      cell: (c) => {
        const v = c.getValue<number>();
        return <td className={`num pf-nums ${v === 0 ? "" : v > 0 ? "pos" : "neg"}`}>{fmtPct(v)}</td>;
      },
    },
    {
      accessorKey: "gain",
      header: ({ column }) => <SortTh column={column} num>Gain</SortTh>,
      cell: (c) => {
        const v = c.getValue<number>();
        return <td className={`num pf-nums ${v === 0 ? "" : v > 0 ? "pos" : "neg"}`}>{fmtINR(v)}</td>;
      },
    },
  ];

  const trailingRows = [
    ...(trailing.oneYear ? [{ period: "1Y", ...trailing.oneYear }] : []),
    ...(trailing.sinceStart ? [{ period: "Since start", ...trailing.sinceStart }] : []),
  ];

  const tfChips = <Chips ariaLabel="Timeframe" value={activeTf} onChange={setTf} options={timeframes.map((t) => ({ value: t, label: t }))} />;

  return (
    <div>
      {/* First row: trailing returns and returns by year, side by side. */}
      <div className="pf-grid two">
      {/* ── trailing returns ── */}
      <section className="pf-sec" aria-label="Trailing returns">
        <div className="pf-panel pf-panel-pad">
          <div className="pf-card-head">
            <h2 className="pf-sec-title" style={{ display: "flex", gap: 7, alignItems: "center" }}>
              Trailing Returns
              <InfoTip label="About trailing returns">
                Money-weighted and time-weighted, net of capital added. XIRR weights each rupee by when it was invested;
                TWRR neutralises deposits and withdrawals; absolute and gain are plain value change over the window.
              </InfoTip>
            </h2>
          </div>
          <DataTable
            ariaLabel="Trailing returns"
            columns={trailingTable}
            data={trailingRows}
            getRowId={(r) => r.period}
            empty={loading ? <Loading label="Loading prices…" /> : <EmptyState>Not enough history yet.</EmptyState>}
          />
          {/* The risk pair and the year's booked profit sit under the table:
              what the ride cost, and what the year realised. */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
              gap: "14px 22px",
              marginTop: 16,
              paddingTop: 14,
              borderTop: "1px solid var(--hairline)",
            }}
          >
            <RiskStat
              label="Max drawdown"
              tipLabel="About max drawdown"
              tip={
                summary.maxDrawdownFrom && summary.maxDrawdownTo
                  ? `Worst peak-to-trough fall of the account: ${fmtDate(summary.maxDrawdownFrom)} → ${fmtDate(summary.maxDrawdownTo)}. Deposits and withdrawals are excluded.`
                  : "Worst peak-to-trough fall of the account. Deposits and withdrawals are excluded."
              }
              value={summary.dateTo && summary.grid.length > 1 ? `${summary.maxDrawdown.toFixed(2)}%` : "—"}
              tone={summary.maxDrawdown > 0 ? "neg" : ""}
            />
            <RiskStat
              label="Best all-time"
              tipLabel="About best all-time"
              tip="Highest cumulative return the account ever reached — the peak of the flow-adjusted performance index."
              value={summary.dateTo && summary.bestAllTime != null ? fmtPct(summary.bestAllTime) : "—"}
              tone={summary.bestAllTime == null || summary.bestAllTime === 0 ? "" : summary.bestAllTime > 0 ? "pos" : "neg"}
            />
            <RiskStat
              label="Sharpe"
              tipLabel="About Sharpe"
              tip="Annualised return per unit of volatility, risk-free rate 0. Above 1 is good; below 0 means cash would have done better."
              value={summary.dateTo && summary.sharpe != null ? summary.sharpe.toFixed(2) : "—"}
              tone={summary.sharpe == null || summary.sharpe === 0 ? "" : summary.sharpe > 0 ? "pos" : "neg"}
            />
            <RiskStat
              label={`Booked ${currentFYLabel(summary.dateTo ?? undefined)}`}
              tipLabel="About booked profit"
              tip="Realised gains and dividends whose record or sale date falls in this financial year."
              value={fmtSignedINR(summary.bookedCurrentFY)}
              tone={summary.bookedCurrentFY > 0 ? "pos" : summary.bookedCurrentFY < 0 ? "neg" : ""}
            />
          </div>
        </div>
      </section>

      {/* ── returns by year ── */}
        <section className="pf-sec" aria-label="Returns by year">
          <div className="pf-panel pf-panel-pad">
            <div className="pf-card-head">
              <h2 className="pf-sec-title" style={{ display: "flex", gap: 7, alignItems: "center" }}>
                Returns by Year
                <InfoTip label="About returns by year">
                  Realised gains + dividends against capital deployed that year. Absolute is the year's gain as a percent
                  of the capital deployed in it; gain is the rupee amount.
                </InfoTip>
              </h2>
            </div>
        <ScrollEdge label="returns by year" rootClassName="pf-panel" className="dt-scroll">
          <table className="dt" aria-label="Returns by financial year">
            <thead>
              <tr>
                <th scope="col">Financial year</th>
                <th scope="col">Absolute</th>
                <th scope="col" className="num">Gain</th>
              </tr>
            </thead>
            <tbody>
              {fyRows.length ? (
                fyRows.map((r) => (
                  <tr key={r.fy}>
                    <th scope="row">{r.fy}</th>
                    <td style={{ minWidth: 180 }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        {/* A fixed trough, not a bar that grows with the
                            cell: every value then starts at the same
                            offset and the eye reads one column of numbers
                            instead of a ragged diagonal. */}
                        <span
                          aria-hidden="true"
                          style={{
                            position: "relative",
                            flex: "0 0 auto",
                            width: 96,
                            height: 8,
                            background: "var(--surface-recessed)",
                          }}
                        >
                          <span
                            style={{
                              position: "absolute",
                              insetInlineStart: 0,
                              top: 0,
                              bottom: 0,
                              width: `${Math.min(100, Math.abs(r.absolutePct) * 4)}%`,
                              background: r.absolutePct >= 0 ? p.pos : p.neg,
                            }}
                          />
                        </span>
                        <span className={`pf-nums ${r.absolutePct === 0 ? "" : r.absolutePct > 0 ? "pos" : "neg"}`}>
                          {fmtPct(r.absolutePct)}
                        </span>
                      </div>
                    </td>
                    <td className={`num pf-nums ${r.gain === 0 ? "" : r.gain > 0 ? "pos" : "neg"}`}>{fmtINR(r.gain)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3}>
                    <EmptyState>No realised activity yet.</EmptyState>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ScrollEdge>
        </div>
      </section>
      </div>

      {/* ── allocation + market cap ── */}
      {/* Second row: allocation and market cap, side by side. */}
      <div className="pf-grid two">
        <section className="pf-sec" aria-label="Asset allocation">
          <div className="pf-panel pf-panel-pad">
            <div className="pf-card-head">
              <h2 className="pf-sec-title">Asset allocation</h2>
            </div>
            {allocSlices.length ? (
              <div className="pf-alloc">
                <div className="pf-alloc-donut">
                  <Echart option={donutOption(allocSlices, `${allocSlices.length} kinds`)} height={220} ariaLabel="Allocation by asset kind" />
                </div>
                <div className="pf-alloc-table">
                  <table className="dt dense" aria-label="Allocation by asset kind">
                    <thead>
                      <tr>
                        <th scope="col">Kind</th>
                        <th scope="col" className="num">Weight</th>
                        <th scope="col" className="num">Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allocSlices.map((s, i) => (
                        <tr key={s.key || i}>
                          <th scope="row">
                            <span className="pf-dot" style={{ background: sliceInk(i) }} aria-hidden="true" />
                            {s.label ?? s.key}
                          </th>
                          <td className="num pf-nums">{fmtWeight(s.weight)}</td>
                          <td className="num pf-nums">{fmtINR(s.value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <EmptyState>Nothing allocated yet.</EmptyState>
            )}
          </div>
        </section>

        <section className="pf-sec" aria-label="Equity by market cap">
          <div className="pf-panel pf-panel-pad">
            <div className="pf-card-head">
              <h2 className="pf-sec-title">Equity by market cap</h2>
            </div>
            {capSlices.length ? (
              <div className="pf-alloc">
                <div className="pf-alloc-donut">
                  <Echart
                    option={donutOption(capSlices, `${capSlices.length} ${capSlices.length === 1 ? "group" : "groups"}`)}
                    height={220}
                    ariaLabel="Equity by market capitalisation"
                  />
                </div>
                <div className="pf-alloc-table">
                  <table className="dt dense" aria-label="Equity by market cap">
                    <thead>
                      <tr>
                        <th scope="col">Cap size</th>
                        <th scope="col" className="num">Weight</th>
                        <th scope="col" className="num">Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {capSlices.map((s, i) => (
                        <tr key={s.key || i}>
                          <th scope="row">
                            <span className="pf-dot" style={{ background: sliceInk(i) }} aria-hidden="true" />
                            {s.key}
                          </th>
                          <td className="num pf-nums">{fmtWeight(s.weight)}</td>
                          <td className="num pf-nums">{fmtINR(s.value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <EmptyState>No equity holdings to bucket.</EmptyState>
            )}
          </div>
        </section>
      </div>

      {/* ── charts ── */}
      <Section
        title={
          <span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
            Charts
            <select className="pf-select" aria-label="Chart type" value={chartFilter} onChange={(e) => setChartFilter(e.target.value as ChartFilter)}>
              <option value="all">All</option>
              <option value="value">Value</option>
              <option value="pnl">P&amp;L</option>
            </select>
          </span>
        }
        sub={`${fmtDate(win.from)} - ${fmtDate(win.to)}`}
        right={
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div className="pf-chips" role="group" aria-label="Layout">
              <button type="button" className="pf-chip" aria-pressed={layout === "single"} aria-label="Single column" onClick={() => setLayout("single")}>
                <Rows3 size={13} aria-hidden="true" />
              </button>
              <button type="button" className="pf-chip" aria-pressed={layout === "grid"} aria-label="Grid layout" onClick={() => setLayout("grid")}>
                <LayoutGrid size={13} aria-hidden="true" />
              </button>
            </div>
            {tfChips}
          </div>
        }
      >
        {activeTf === "Custom" ? (
          <div style={{ display: "flex", gap: 10, margin: "0 0 14px", flexWrap: "wrap" }}>
            <label style={{ display: "grid", gap: 4 }}>
              <span className="pf-kicker" style={{ fontSize: "0.6rem" }}>From</span>
              <input type="date" className="pf-select" value={custom.from ?? gridStart} min={gridStart} max={asOf} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            </label>
            <label style={{ display: "grid", gap: 4 }}>
              <span className="pf-kicker" style={{ fontSize: "0.6rem" }}>To</span>
              <input type="date" className="pf-select" value={custom.to ?? asOf} min={gridStart} max={asOf} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
            </label>
          </div>
        ) : null}

        {gridWin.length < 2 ? (
          loading ? <Loading label="Loading prices…" /> : <EmptyState>Not enough history for this window yet.</EmptyState>
        ) : (
          <div className={gridClass}>
            {showValue ? (
              <ChartCard
                title="Portfolio value"
                sub="Market value against capital deployed"
                statLabel={`Over ${activeTf === "Custom" ? "custom window" : tf}`}
                stat={<span className={periodGain == null || periodGain === 0 ? "" : periodGain > 0 ? "pos" : "neg"}>{periodGain == null ? "—" : fmtINR(periodGain)}</span>}
                option={baseOption([
                  lineCard("Value", valueSeries, p.c, true),
                  lineCard("Invested", investedSeries, p.ink),
                  lineCard("Equity", equitySeries, p.ink, false, true),
                ])}
                ariaLabel="Portfolio value versus invested over the selected window"
                note={
                  <>
                    <span>
                      <b>How to read it:</b> value above invested is unrealised profit; equity adds the cash balance —
                      holdings plus cash.
                    </span>
                    <span className="pf-nums">On {fmtINRCompact(endInvested)} invested</span>
                  </>
                }
              />
            ) : null}

            {showPnl ? (
              <>
                <ChartCard
                  title="Net profit"
                  sub="Cumulative realised + unrealised, and before charges"
                  statLabel="Net profit"
                  stat={<span className={summary.totalPnl >= 0 ? "pos" : "neg"}>{fmtINR(summary.totalPnl)}</span>}
                  option={baseOption([lineCard("Net P&L", netSeries, p.c, true), lineCard("Before charges", netBeforeCharges, p.ink)])}
                  ariaLabel="Cumulative net profit versus profit before charges"
                  note={
                    <span>
                      <b>Before charges:</b> {fmtINR(summary.totalPnl + summary.chargesTotal)} with {fmtINR(summary.chargesTotal)} charges added back
                    </span>
                  }
                />
                <ChartCard
                  title="Unrealised P&L"
                  sub="Value minus cost of open positions"
                  statLabel="Unrealised"
                  stat={<span className={summary.unrealized >= 0 ? "pos" : "neg"}>{fmtINR(summary.unrealized)}</span>}
                  option={baseOption([lineCard("Unrealised", unrealSeries, p.c, true)])}
                  ariaLabel="Unrealised profit and loss over the selected window"
                  note={<span className="pf-nums">On {fmtINRCompact(endInvested)} invested</span>}
                />
                <ChartCard
                  title="Daily unrealised P&L"
                  sub="Day-over-day change in unrealised profit"
                  statLabel="Best / worst day"
                  stat={
                    <span className="pf-nums" style={{ fontSize: "0.95rem" }}>
                      <span className="pos">{best ? fmtINR(best.dailyUnrealized) : "—"}</span>
                      {" / "}
                      <span className="neg">{worst ? fmtINR(worst.dailyUnrealized) : "—"}</span>
                    </span>
                  }
                  option={barOption(dailyBars)}
                  ariaLabel="Daily change in unrealised profit and loss"
                  note={
                    <>
                      {best ? <span>Best · {fmtDate(best.date)}</span> : null}
                      {worst ? <span>Worst · {fmtDate(worst.date)}</span> : null}
                    </>
                  }
                />
                <ChartCard
                  title="Charges & interest"
                  sub="Cumulative brokerage, taxes and interest paid"
                  statLabel={`In ${activeTf === "Custom" ? "window" : tf}`}
                  stat={<span className="pf-nums">{fmtINR(chargeDelta)}</span>}
                  option={baseOption([lineCard("Charges", chargeSeries, p.ink)])}
                  ariaLabel="Cumulative charges and interest over the selected window"
                  note={<span>Total all-time · {fmtINR(summary.chargesTotal)}</span>}
                />
              </>
            ) : null}
          </div>
        )}
      </Section>
    </div>
  );
}
