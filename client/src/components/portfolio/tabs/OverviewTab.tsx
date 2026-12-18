/**
 * Overview tab — three cards: Today's movers (gainers/losers with an asset
 * toggle), Allocation (kind/industry donut + breakdown table), and Portfolio
 * Performance (flow-neutralised window return vs a removable benchmark,
 * timeframe selector incl. Custom dates).
 */

import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { Chips, EmptyState, InfoTip, Loading, Section } from "../ui";
import { cssVar } from "@/lib/portfolio/theme";
import { TIMEFRAMES, windowFrom } from "../tabs";
import Echart from "@/components/shared/Echart";
import { allocationBy, dailyMovers, windowReturn, type SeriesMap } from "@/lib/portfolio/math";
import type { PortfolioData, PortfolioSummary } from "@/lib/portfolio/types";
import { fmtDate, fmtINR, fmtINRCompact, fmtMonth, fmtPct, fmtWeight } from "@/lib/portfolio/format";

const MOVER_KINDS = [
  { value: "stock", label: "Stocks" },
  { value: "mutual_fund", label: "Mutual funds" },
];

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export default function OverviewTab({ summary, data, series, loading = false }: { summary: PortfolioSummary; data: PortfolioData; series: SeriesMap; loading?: boolean }) {
  const [moverKind, setMoverKind] = useState("stock");
  const [allocBy, setAllocBy] = useState<"kind" | "industry">("kind");
  const [tf, setTf] = useState("Max");
  const [custom, setCustom] = useState<{ from?: string; to?: string }>({});
  const [benchOn, setBenchOn] = useState(true);

  const asOf = summary.dateTo ?? new Date().toISOString().slice(0, 10);
  const gridStart = summary.dateFrom ?? asOf;

  const movers = useMemo(() => {
    const pool = summary.holdings.filter((h) => h.kind === moverKind);
    return dailyMovers(pool);
  }, [summary.holdings, moverKind]);

  const slices = useMemo(() => allocationBy(summary.holdings, allocBy), [summary.holdings, allocBy]);

  const win = useMemo(() => windowFrom(tf, asOf, gridStart, custom), [tf, asOf, gridStart, custom]);
  const perf = useMemo(() => windowReturn(summary.grid, data.trades, win.from, win.to), [summary.grid, data.trades, win]);
  const gridWin = useMemo(() => summary.grid.filter((d) => d.date >= win.from && d.date <= win.to), [summary.grid, win]);

  // Benchmark: closes sliced to the window, rebased to 0% at the window start.
  const benchmark = data.benchmarks[0];
  const benchPts = useMemo(() => {
    if (!benchOn || !benchmark) return null;
    const pts = (series[benchmark.symbol] ?? []).filter((p) => p.date >= win.from && p.date <= win.to);
    if (pts.length < 2) return null;
    const base = pts[0].price;
    return pts.map((p) => ({ date: p.date, pct: ((p.price - base) / base) * 100 }));
  }, [benchOn, benchmark, win, series]);

  const perfSeries = useMemo(() => {
    const base = gridWin[0]?.value ?? 0;
    if (!base) return [];
    return gridWin.map((d) => ({ date: d.date, pct: ((d.value - base) / base) * 100 }));
  }, [gridWin]);

  const chartOption = useMemo(() => {
    const ink = cssVar("--ink-secondary", "#5B5B57");
    const c = cssVar("--c", "#3A5BD0");
    const line = cssVar("--grid-line", "#C7C7C2");
    const axis = cssVar("--ink-tertiary", "#75756F");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- echarts series literals vary per chart and are checked at the Echart boundary
    const series: any[] = [
      {
        name: "Portfolio",
        type: "line",
        data: perfSeries.map((p) => [p.date, Number(p.pct.toFixed(4))]),
        showSymbol: false,
        smooth: false,
        lineStyle: { width: 2, color: c },
        itemStyle: { color: c },
        endLabel: { show: true, formatter: "Portfolio", color: c, fontSize: 11, distance: 6 },
      },
    ];
    if (benchPts) {
      series.push({
        name: benchmark!.label,
        type: "line",
        data: benchPts.map((p) => [p.date, Number(p.pct.toFixed(4))]),
        showSymbol: false,
        lineStyle: { width: 1.5, color: ink, type: "dashed" },
        itemStyle: { color: ink },
        endLabel: { show: true, formatter: benchmark!.label, color: ink, fontSize: 11, distance: 6 },
      });
    }
    return {
      animation: false,
      grid: { left: 8, right: 74, top: 14, bottom: 26, containLabel: true },
      xAxis: {
        type: "time",
        axisLine: { lineStyle: { color: line } },
        axisLabel: { color: axis, fontSize: 10, formatter: (v: number) => fmtMonth(iso(v)) },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        axisLabel: { color: axis, fontSize: 10, formatter: (v: number) => `${v}%` },
        splitLine: { lineStyle: { color: line } },
      },
      tooltip: {
        trigger: "axis",
        valueFormatter: (v: number | null) => (v == null ? "—" : fmtPct(v)),
        backgroundColor: cssVar("--surface-inverse", "#101215"),
        borderColor: "transparent",
        textStyle: { color: cssVar("--ink-inverse-primary", "#EDEDEC"), fontSize: 11 },
      },
      series,
    };
  }, [perfSeries, benchPts, benchmark]);

  const donutOption = useMemo(() => {
    const c = cssVar("--c", "#3A5BD0");
    const muted = cssVar("--ink-tertiary", "#75756F");
    const panel = cssVar("--surface-panel", "#FFFFFF");
    const inks = [c, cssVar("--signal-caution", "#B8935A"), cssVar("--signal-positive", "#4C8B6B"), cssVar("--signal-negative", "#B85C5C"), muted];
    return {
      animation: false,
      series: [
        {
          type: "pie",
          radius: ["60%", "80%"],
          data: slices.map((s, i) => ({
            name: s.label,
            value: Number(s.value.toFixed(0)),
            itemStyle: { color: inks[i % inks.length], borderColor: panel, borderWidth: 2 },
          })),
          label: {
            show: true,
            position: "outside",
            formatter: (p: { name: string; value: number }) => `${p.name} ${fmtWeight(p.value / Math.max(1, summary.currentValue))}`,
            fontSize: 10,
            color: cssVar("--ink-secondary", "#5B5B57"),
          },
          labelLine: { lineStyle: { color: cssVar("--grid-line", "#C7C7C2") } },
          labelLayout: { hideOverlap: true },
        },
        {
          type: "pie",
          radius: ["0%", "46%"],
          silent: true,
          label: {
            show: true,
            position: "center",
            formatter: `${slices.length} ${allocBy === "kind" ? "kinds" : "groups"}`,
            fontSize: 13,
            fontFamily: "Inter, system-ui, sans-serif",
            color: cssVar("--ink-primary", "#191918"),
          },
          data: [{ value: 1 }],
        },
      ],
    };
  }, [slices, allocBy, summary.currentValue]);

  const moverRow = (h: (typeof movers.gainers)[number]) => (
    <div className="pf-mover" key={h.symbol}>
      <span className="m-name">{h.name}</span>
      <span className="m-meta">{fmtWeight(h.weight)}</span>
      <span className={`m-val ${((h.todayPct ?? 0) > 0 ? "pos" : "neg")}`}>{fmtPct(h.todayPct)}</span>
      <span className={`m-val ${(h.today ?? 0) > 0 ? "pos" : "neg"}`} style={{ minWidth: 74, textAlign: "right" }}>
        {h.today == null ? "—" : `${h.today > 0 ? "+" : "−"}₹${Math.abs(Math.round(h.today)).toLocaleString("en-IN")}`}
      </span>
    </div>
  );

  return (
    <div>
      <Section title="Today's movers" sub={`As of ${fmtDate(asOf)}`}>
        <div className="pf-grid two">
          <div className="pf-panel pf-panel-pad">
            <div className="pf-toolbar" style={{ marginBottom: 6 }}>
              <span className="pf-kicker">Top gainers</span>
              <Chips ariaLabel="Mover asset class" value={moverKind} onChange={setMoverKind} options={MOVER_KINDS} />
            </div>
            {movers.gainers.length ? (
              <div>{movers.gainers.map(moverRow)}</div>
            ) : loading ? (
              <Loading label="Loading prices…" />
            ) : (
              <EmptyState>Nothing up today.</EmptyState>
            )}
          </div>
          <div className="pf-panel pf-panel-pad">
            <span className="pf-kicker" style={{ marginBottom: 6, display: "inline-flex" }}>
              Top losers
            </span>
            {movers.losers.length ? (
              <div>{movers.losers.map(moverRow)}</div>
            ) : loading ? (
              <Loading label="Loading prices…" />
            ) : (
              <EmptyState>Nothing down today</EmptyState>
            )}
          </div>
        </div>
      </Section>

      <Section
        title="Allocation"
        sub={`${summary.holdings.length} holdings · ${fmtINRCompact(summary.currentValue)}`}
        right={<Chips ariaLabel="Allocation view" value={allocBy} onChange={(v) => setAllocBy(v as "kind" | "industry")} options={[{ value: "kind", label: "By kind" }, { value: "industry", label: "By industry" }]} />}
      >
        <div className="pf-grid two">
          <div className="pf-panel pf-panel-pad">
            {slices.length ? (
              <Echart option={donutOption} height={230} ariaLabel={`Allocation by ${allocBy}`} />
            ) : (
              <EmptyState>Nothing allocated yet.</EmptyState>
            )}
          </div>
          <div className="pf-panel" style={{ overflow: "hidden" }}>
            <table className="pf-table dense" aria-label={`Allocation by ${allocBy}`}>
              <thead>
                <tr>
                  <th scope="col">{allocBy === "kind" ? "Kind" : "Industry"}</th>
                  <th scope="col" className="num">Weight</th>
                  <th scope="col" className="num">Value</th>
                </tr>
              </thead>
              <tbody>
                {slices.map((s) => (
                  <tr key={s.key || "other"}>
                    <th scope="row">{s.label}</th>
                    <td className="num pf-nums">{fmtWeight(s.weight)}</td>
                    <td className="num pf-nums">{fmtINR(s.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section
        title="Portfolio performance"
        sub={`${fmtDate(win.from)} - ${fmtDate(win.to)} · % change over the window`}
        right={
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {benchOn && benchmark ? (
              <span className="pf-series-x">
                <span className="dot" style={{ width: 8, height: 8, borderRadius: 999, background: cssVar("--ink-secondary", "#5B5B57"), display: "inline-block" }} />
                {benchmark.label}
                <button
                  type="button"
                  className="ml-1 inline-flex size-6 cursor-pointer items-center justify-center"
                  aria-label={`Remove ${benchmark.label} benchmark`}
                  onClick={() => setBenchOn(false)}
                >
                  <X size={12} />
                </button>
              </span>
            ) : (
              <button type="button" className="pf-btn ghost" onClick={() => setBenchOn(true)}>
                + Compare benchmark
              </button>
            )}
            <Chips ariaLabel="Timeframe" value={tf} onChange={setTf} options={TIMEFRAMES.map((t) => ({ value: t, label: t }))} />
          </div>
        }
      >
        <div className="pf-panel pf-panel-pad">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 18, alignItems: "baseline", marginBottom: 6 }}>
            <div>
              <span className="pf-kicker">
                Overall
                <InfoTip label="About overall performance">
                  Daily time-weighted return over the window. Buys and sales are neutralised, so only market movement
                  counts.
                </InfoTip>
              </span>
              <div className={`pf-kpi-num ${perf == null || Math.abs(perf) < 0.00005 ? "" : perf > 0 ? "pos" : "neg"}`} style={{ fontSize: "1.9rem" }}>
                {perf == null ? "—" : fmtPct(perf * 100)}
              </div>
            </div>
            {benchPts && benchmark ? (
              <div>
                <span className="pf-kicker">{benchmark.label}</span>
                <div className="pf-kpi-num" style={{ fontSize: "1.9rem", color: "var(--ink-secondary)" }}>
                  {fmtPct(benchPts[benchPts.length - 1].pct)}
                </div>
              </div>
            ) : null}
          </div>

          {tf === "Custom" ? (
            <div style={{ display: "flex", gap: 10, margin: "4px 0 10px", flexWrap: "wrap" }}>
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

          {perfSeries.length > 1 ? (
            <Echart option={chartOption} height={300} ariaLabel="Portfolio versus benchmark, percent change over the selected window" />
          ) : loading ? (
            <Loading label="Loading prices…" />
          ) : (
            <EmptyState>Not enough history for this window yet.</EmptyState>
          )}
        </div>
      </Section>
    </div>
  );
}
