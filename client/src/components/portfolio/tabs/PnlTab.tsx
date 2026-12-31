/**
 * P&L tab — FY/term/outcome scoped realised view: the Net Profit breakdown
 * (STCG / LTCG / intra-day / realised / charges), Trade Insights donut with
 * the top-trade callout, a statistics panel, and the realised table with
 * per-record XIRR and annualised TWRR (computed on the closed cashflows).
 */

import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import DataTable, { RowHead, SortTh } from "../DataTable";
import { Chips, EmptyState, FySelect, InfoTip, TermBadge } from "../ui";
import { cssVar } from "@/lib/portfolio/theme";
import Echart from "@/components/shared/Echart";
import { displayTrades, xirr } from "@/lib/portfolio/math";
import type { PortfolioData, PortfolioSummary, RealizedRecord } from "@/lib/portfolio/types";
import { fmtPct } from "@/lib/analysisFormat";
import { currentFYLabel, fmtDate, fmtINR, fmtQty, fmtSignedINR, fyBounds, fyLabelsBack } from "@/lib/portfolio/format";

const TERMS = [
  { value: "all", label: "All" },
  { value: "short", label: "Short" },
  { value: "long", label: "Long" },
  { value: "intraday", label: "Intraday" },
];
const OUTCOMES = [
  { value: "all", label: "All" },
  { value: "profit", label: "Profit" },
  { value: "loss", label: "Loss" },
];

const dayMs = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / dayMs);

/** Money-weighted return on the closed cashflow (buy out, sell in). */
const recordXirr = (r: RealizedRecord): number | null =>
  xirr([
    { date: r.buyDate, amount: -r.bought },
    { date: r.sellDate, amount: r.sold },
  ]);

/** Annualised time-weighted return for the closed lot: (sold/bought)^(365/d)−1. */
const recordTwrr = (r: RealizedRecord): number | null => {
  const d = daysBetween(r.buyDate, r.sellDate);
  if (d <= 0 || r.bought <= 0) return null;
  return Math.pow(r.sold / r.bought, 365 / d) - 1;
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>
        {label}
      </div>
      <div className="pf-nums" style={{ marginTop: 4, fontSize: "1.05rem" }}>
        {value}
      </div>
    </div>
  );
}

function Line({ label, value, tone }: { label: React.ReactNode; value: string; tone?: "pos" | "neg" }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "9px 0" }}>
      <span style={{ fontSize: "0.85rem", color: "var(--ink-secondary)" }}>{label}</span>
      <span className={`pf-nums ${tone ?? ""}`} style={{ fontSize: "0.85rem" }}>
        {value}
      </span>
    </div>
  );
}

export default function PnlTab({ summary, data }: { summary: PortfolioSummary; data: PortfolioData }) {
  const [term, setTerm] = useState("all");
  const [outcome, setOutcome] = useState("all");

  const fyOptions = useMemo(() => ["all", ...fyLabelsBack(6, summary.dateTo ?? undefined)], [summary.dateTo]);

  // Default to the year holding the most closed trades, the way Trades does,
  // so the tab opens on real rows instead of an empty table.
  const [fy, setFy] = useState(() => {
    const counts = new Map<string, number>();
    for (const r of summary.realized) {
      const d = new Date(`${r.sellDate}T00:00:00`);
      if (Number.isNaN(d.getTime())) continue;
      const y = d.getFullYear();
      const start = d.getMonth() >= 3 ? y : y - 1;
      const label = `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const busiest = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return busiest && fyOptions.includes(busiest) ? busiest : currentFYLabel(summary.dateTo ?? undefined);
  });
  const bounds = fy === "all" ? null : fyBounds(fy);

  // Deposits and cash are all-time account facts, not scope-filtered — show
  // them only once something has actually been recorded.
  const cashKnown = summary.netDeposits !== 0 || summary.cash !== 0;

  const rows = useMemo(
    () =>
      summary.realized.filter(
        (r) =>
          (!bounds || (r.sellDate >= bounds.from && r.sellDate <= bounds.to)) &&
          (term === "all" || r.term === term) &&
          (outcome === "all" || (outcome === "profit" ? r.gain > 0 : r.gain < 0)),
      ),
    [summary.realized, bounds, term, outcome],
  );

  const scoped = useMemo(() => {
    const inRange = (iso: string) => !bounds || (iso >= bounds.from && iso <= bounds.to);
    const stcg = rows.reduce((a, r) => a + r.stcg, 0);
    const ltcg = rows.reduce((a, r) => a + r.ltcg, 0);
    const intraday = rows.reduce((a, r) => a + r.intraday, 0);
    const realised = rows.reduce((a, r) => a + r.gain, 0);
    const dividends = data.dividends.filter((d) => inRange(d.recordDate)).reduce((a, d) => a + d.shares * d.perShare, 0);
    const charges = displayTrades(data).filter((t) => inRange(t.date)).reduce((a, t) => a + (t.charges ?? 0), 0);
    return { stcg, ltcg, intraday, realised, dividends, charges, net: realised + dividends };
  }, [rows, data, bounds]);

  const stats = useMemo(() => {
    const won = rows.filter((r) => r.gain > 0);
    const lost = rows.filter((r) => r.gain < 0);
    const total = rows.length;
    const returns = rows.filter((r) => r.bought > 0).map((r) => (r.gain / r.bought) * 100).sort((a, b) => a - b);
    const mid = (arr: number[]) => (arr.length ? (arr.length % 2 ? arr[(arr.length - 1) / 2] : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2) : null);
    const sumWin = won.reduce((a, r) => a + r.gain, 0);
    const sumLoss = lost.reduce((a, r) => a + Math.abs(r.gain), 0);
    const holds = rows.map((r) => daysBetween(r.buyDate, r.sellDate)).sort((a, b) => a - b);
    return {
      total,
      won: won.length,
      lost: lost.length,
      winRate: total ? (won.length / total) * 100 : null,
      avgWin: won.length ? sumWin / won.length : null,
      avgLoss: lost.length ? sumLoss / lost.length : null,
      medianReturn: mid(returns),
      profitFactor: lost.length ? sumWin / sumLoss : won.length ? Infinity : null,
      medianHold: mid(holds),
      top: rows.length ? rows.reduce((a, b) => (Math.abs(b.gain) > Math.abs(a.gain) ? b : a)) : null,
    };
  }, [rows]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TanStack's column-value generic; cells narrow with getValue<T>()
  const columns = useMemo<ColumnDef<RealizedRecord, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: () => <th scope="col">Holding</th>,
        cell: ({ row }) => <RowHead row={row} name={row.original.name} sub={row.original.symbol} expandable />,
      },
      {
        accessorKey: "buyDate",
        header: ({ column }) => <SortTh column={column}>First buy</SortTh>,
        cell: (c) => <td className="pf-nums">{fmtDate(c.getValue())}</td>,
      },
      {
        accessorKey: "sellDate",
        header: ({ column }) => <SortTh column={column}>Last sell</SortTh>,
        cell: (c) => <td className="pf-nums">{fmtDate(c.getValue())}</td>,
      },
      { accessorKey: "qty", header: ({ column }) => <SortTh column={column} num>Qty</SortTh>, cell: (c) => <td className="num pf-nums">{fmtQty(c.getValue())}</td> },
      { accessorKey: "bought", header: ({ column }) => <SortTh column={column} num>Bought</SortTh>, cell: (c) => <td className="num pf-nums">{fmtINR(c.getValue())}</td> },
      { accessorKey: "sold", header: ({ column }) => <SortTh column={column} num>Sold</SortTh>, cell: (c) => <td className="num pf-nums">{fmtINR(c.getValue())}</td> },
      {
        id: "dividends",
        enableSorting: false,
        header: () => <th scope="col" className="num">Dividends</th>,
        cell: ({ row }) => {
          const r = row.original;
          const amt = data.dividends
            .filter((d) => d.symbol === r.symbol && d.recordDate >= r.buyDate && d.recordDate <= r.sellDate)
            .reduce((a, d) => a + d.shares * d.perShare, 0);
          return <td className="num pf-nums">{amt ? fmtINR(amt) : "—"}</td>;
        },
      },
      {
        accessorKey: "gain",
        header: ({ column }) => <SortTh column={column} num>P&amp;L</SortTh>,
        cell: (c) => {
          const v = c.getValue<number>();
          return <td className={`num pf-nums ${v === 0 ? "" : v > 0 ? "pos" : "neg"}`}>{fmtSignedINR(v)}</td>;
        },
      },
      {
        id: "gainPct",
        accessorFn: (r) => (r.bought > 0 ? (r.gain / r.bought) * 100 : 0),
        header: ({ column }) => <SortTh column={column} num>P&amp;L %</SortTh>,
        cell: (c) => {
          const v = c.getValue<number>();
          return <td className={`num pf-nums ${v === 0 ? "" : v > 0 ? "pos" : "neg"}`}>{fmtPct(v)}</td>;
        },
      },
      {
        id: "xirr",
        accessorFn: (r) => recordXirr(r),
        header: ({ column }) => <SortTh column={column} num>XIRR</SortTh>,
        cell: (c) => <td className="num pf-nums">{c.getValue() == null ? "—" : fmtPct(c.getValue() * 100)}</td>,
      },
      {
        id: "twrr",
        accessorFn: (r) => recordTwrr(r),
        header: ({ column }) => <SortTh column={column} num>TWRR</SortTh>,
        cell: (c) => <td className="num pf-nums">{c.getValue() == null ? "—" : fmtPct(c.getValue() * 100)}</td>,
      },
      {
        accessorKey: "term",
        header: () => <th scope="col">Term</th>,
        cell: (c) => (
          <td>
            <TermBadge term={c.getValue()} />
          </td>
        ),
      },
    ],
    [data.dividends],
  );

  const donut =
    stats.total > 0
      ? {
          series: [
            {
              type: "pie",
              radius: ["58%", "78%"],
              data: [
                { name: "Won", value: stats.won, itemStyle: { color: cssVar("--signal-positive", "#4C8B6B") } },
                { name: "Lost", value: stats.lost, itemStyle: { color: cssVar("--signal-negative", "#B85C5C") } },
              ].filter((d) => d.value > 0),
              label: { show: true, position: "outside", formatter: "{b}: {c}", fontSize: 11, color: cssVar("--ink-secondary", "#5B5B57") },
              labelLine: { lineStyle: { color: cssVar("--grid-line", "#C7C7C2") } },
              itemStyle: { borderColor: cssVar("--surface-panel", "#FFFFFF"), borderWidth: 2 },
            },
          ],
        }
      : null;

  const scopeNote = fy === "all" ? "all years" : fy;

  return (
    <div className="pf-sec">
      <div className="pf-toolbar">
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <Chips ariaLabel="Holding term" value={term} onChange={setTerm} options={TERMS} />
          <Chips ariaLabel="Trade outcome" value={outcome} onChange={setOutcome} options={OUTCOMES} />
          <FySelect ariaLabel="Financial year" value={fy} onChange={setFy} options={fyOptions} />
        </div>
        <span className="pf-sec-sub" aria-live="polite">
          {rows.length} {rows.length === 1 ? "trade" : "trades"} · {scopeNote}
        </span>
      </div>

      <div className="pf-grid two">
        <div className="pf-panel pf-panel-pad">
          <span className="pf-kicker">
            Net profit
            <InfoTip label="About net profit">
              Realised gains for the selected scope, plus dividends received in it. Charges are already netted out of each
              realised record.
            </InfoTip>
          </span>
          <div className={`pf-kpi-num ${scoped.net === 0 ? "" : scoped.net > 0 ? "pos" : "neg"}`} style={{ marginTop: 8 }}>
            {fmtSignedINR(scoped.net)}
          </div>
          <div style={{ marginTop: 12 }}>
            <Line label="Short term (STCG)" value={fmtSignedINR(scoped.stcg)} tone={scoped.stcg > 0 ? "pos" : scoped.stcg < 0 ? "neg" : undefined} />
            <Line label="Long term (LTCG)" value={fmtSignedINR(scoped.ltcg)} tone={scoped.ltcg > 0 ? "pos" : scoped.ltcg < 0 ? "neg" : undefined} />
            <Line label="Intraday" value={fmtSignedINR(scoped.intraday)} tone={scoped.intraday > 0 ? "pos" : scoped.intraday < 0 ? "neg" : undefined} />
            <Line label="Realised profit" value={fmtSignedINR(scoped.realised)} tone={scoped.realised > 0 ? "pos" : scoped.realised < 0 ? "neg" : undefined} />
            <Line label="Dividends" value={fmtSignedINR(scoped.dividends)} />
            <Line label="Charges &amp; interest" value={fmtINR(scoped.charges)} />
            {cashKnown ? (
              <>
                <Line
                  label={
                    <>
                      Net deposits
                      <InfoTip label="About net deposits">
                        Deposits minus withdrawals, all time — this line and the cash balance below sit outside the year
                        and term filters.
                      </InfoTip>
                    </>
                  }
                  value={fmtSignedINR(summary.netDeposits)}
                />
                <Line
                  label={
                    <>
                      Cash balance
                      <InfoTip label="About cash balance">
                        Money not invested: deposits minus purchases, plus sale proceeds and dividends — all time.
                      </InfoTip>
                    </>
                  }
                  value={fmtINR(summary.cash)}
                />
              </>
            ) : (
              <div style={{ padding: "9px 0", fontSize: "0.85rem", color: "var(--ink-tertiary)" }}>
                No deposits recorded yet
              </div>
            )}
          </div>
        </div>

        <div className="pf-panel pf-panel-pad">
          <span className="pf-kicker">
            Trade insights
            <InfoTip label="About trade insights">Won versus lost closed trades in the selected scope, and the largest one.</InfoTip>
          </span>
          {donut ? (
            <>
              <div style={{ display: "flex", gap: 14, alignItems: "center", marginTop: 8 }}>
                <Echart option={donut} height={150} ariaLabel={`Trade outcomes: ${stats.won} won, ${stats.lost} lost`} style={{ width: 170, flex: "0 0 auto" }} />
                <div style={{ minWidth: 0 }}>
                  <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>
                    {stats.total === 1 ? "Only trade" : "Top trade"}
                  </div>
                  {stats.top ? (
                    <>
                      <div style={{ font: "400 1.15rem/1.3 var(--font-num)", marginTop: 4 }}>
                        {stats.top.symbol}{" "}
                        <span className={stats.top.gain > 0 ? "pos" : "neg"}>{fmtSignedINR(stats.top.gain)}</span>
                      </div>
                      <div className="pf-nums" style={{ fontSize: "0.8rem", color: "var(--ink-tertiary)" }}>
                        {fmtPct(stats.top.bought > 0 ? (stats.top.gain / stats.top.bought) * 100 : 0)} · {fmtDate(stats.top.sellDate)}
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            </>
          ) : (
            <EmptyState>No closed trades in this scope.</EmptyState>
          )}
        </div>
      </div>

      <div className="pf-panel pf-panel-pad" style={{ marginTop: 18 }}>
        <span className="pf-kicker">Trade statistics</span>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
            gap: "14px 22px",
            marginTop: 12,
          }}
        >
          <Stat label="Win rate" value={stats.winRate == null ? "—" : `${Math.round(stats.winRate)}%`} />
          <Stat label="Won" value={String(stats.won)} />
          <Stat label="Lost" value={String(stats.lost)} />
          <Stat label="Avg win" value={stats.avgWin == null ? "—" : fmtINR(stats.avgWin)} />
          <Stat label="Avg loss" value={stats.avgLoss == null ? "—" : fmtINR(stats.avgLoss)} />
          <Stat label="Median return" value={stats.medianReturn == null ? "—" : fmtPct(stats.medianReturn)} />
          <Stat
            label="Profit factor"
            value={stats.profitFactor == null ? "—" : Number.isFinite(stats.profitFactor) ? stats.profitFactor.toFixed(2) : "∞"}
          />
          <Stat label="Median hold" value={stats.medianHold == null ? "—" : Math.round(stats.medianHold) + " d"} />
          <Stat label="Trades" value={String(stats.total)} />
        </div>
      </div>

      <div style={{ marginTop: 22 }}>
        <DataTable
          ariaLabel="Realised P&L"
          columns={columns}
          data={rows}
          getRowId={(r) => r.id}
          minWidth={1180}
          defaultSorting={[{ id: "sellDate", desc: true }]}
          empty={<EmptyState>{summary.realized.length ? "No realised trades match." : "No closed trades yet. Sell a holding to realise profit."}</EmptyState>}
          renderExpanded={(r) => (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px 20px" }}>
              <Stat label="Buy date" value={fmtDate(r.buyDate)} />
              <Stat label="Sell date" value={fmtDate(r.sellDate)} />
              <Stat label="Hold" value={`${daysBetween(r.buyDate, r.sellDate)} d`} />
              <Stat label="Charges" value={fmtINR(r.charges)} />
              <Stat label="Gross (sold − bought)" value={fmtSignedINR(r.sold - r.bought)} />
              <Stat label="Net of charges" value={fmtSignedINR(r.gain)} />
            </div>
          )}
        />
      </div>
    </div>
  );
}
