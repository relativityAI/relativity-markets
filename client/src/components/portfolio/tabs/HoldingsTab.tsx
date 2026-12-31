/**
 * Holdings tab — search + asset-class pills over the computed holdings, one
 * sortable table (TanStack) with expandable detail rows and term badges.
 */

import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import DataTable, { RowHead, SortTh } from "../DataTable";
import { Chips, EmptyState, InfoTip, Loading, TermBadge } from "../ui";
import type { Holding, PortfolioSummary } from "@/lib/portfolio/types";
import { fmtPct } from "@/lib/analysisFormat";
import { fmtDate, fmtINR, fmtQty, fmtWeight } from "@/lib/portfolio/format";
import { contractLabel, useContractGreeks } from "@/lib/portfolio/options";

const KIND_FILTERS: Record<string, (h: Holding) => boolean> = {
  all: () => true,
  stocks: (h) => h.kind === "stock",
  mutual_funds: (h) => h.kind === "mutual_fund",
  other_assets: (h) => h.kind === "etf" || h.kind === "bond" || h.kind === "other" || h.kind === "option",
};

const signedPct = (v: number | null) => (v == null ? "—" : fmtPct(v));

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>
        {label}
      </div>
      <div className="pf-nums" style={{ marginTop: 3, fontSize: "0.85rem" }}>
        {value}
      </div>
    </div>
  );
}

/** Greeks for an option holding — fetched only while its row is open. */
function OptionGreeksBlock({ h }: { h: Holding }) {
  const { status, data } = useContractGreeks(h);
  if (status === "loading") return <Loading label="Loading Greeks…" />;
  // Three significant figures, U+2212 for negatives — greeks span magnitudes.
  const num = (v: number | null) => (v == null ? "—" : String(Number(v.toPrecision(3))).replace("-", "−"));
  const note =
    status === "fail"
      ? "Greeks unavailable — the option chain could not be fetched."
      : `Theoretical (Black-Scholes, European) · ${data?.ivFrom === "mid" ? "IV implied from mid" : "IV from Yahoo"} · rf ${
          data ? `${(data.rate * 100).toFixed(2)}%${data.rateFrom === "fallback" ? " (fallback)" : ""}` : "—"
        }`;
  return (
    <div>
      <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>
        Greeks
        <InfoTip label="About Greeks">
          Black-Scholes (European) greeks from Yahoo's IV on the underlying's last close, with the ^TNX 10Y close as the
          risk-free rate (4.50% fallback when that feed fails). Theta is per calendar day. "—" means an input could not
          be fetched.
        </InfoTip>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px 20px", marginTop: 6 }}>
        <Fact label="Delta" value={num(data?.delta ?? null)} />
        <Fact label="Gamma" value={num(data?.gamma ?? null)} />
        <Fact label="Vega" value={num(data?.vega ?? null)} />
        <Fact label="Theta / day" value={num(data?.thetaPerDay ?? null)} />
        <Fact label="IV" value={data?.iv == null ? "—" : `${(data.iv * 100).toFixed(1)}%`} />
        <Fact
          label="Open interest"
          value={data?.openInterest == null ? "—" : Math.round(data.openInterest).toLocaleString("en-IN")}
        />
        <Fact label="Theoretical" value={data?.theoretical == null ? "—" : fmtINR(data.theoretical)} />
      </div>
      <p className="pf-sec-sub" style={{ margin: "8px 0 0", fontSize: "0.72rem" }}>
        {note}
      </p>
    </div>
  );
}

export default function HoldingsTab({ summary }: { summary: PortfolioSummary }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return summary.holdings.filter(
      (h) => KIND_FILTERS[kind](h) && (!q || h.name.toLowerCase().includes(q) || h.symbol.toLowerCase().includes(q)),
    );
  }, [summary.holdings, query, kind]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TanStack's column-value generic; cells narrow with getValue<T>()
  const columns = useMemo<ColumnDef<Holding, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortTh column={column}>Holding</SortTh>,
        cell: ({ row }) => {
          const h = row.original;
          const terms = h.kind === "option" ? contractLabel(h) : null;
          return <RowHead row={row} name={h.name} sub={terms ? `${h.symbol} · ${terms}` : h.symbol} expandable />;
        },
      },
      {
        id: "sector",
        accessorFn: (h) => h.industry ?? "",
        header: ({ column }) => <SortTh column={column}>Sector</SortTh>,
        cell: (c) => <td>{c.getValue() || "—"}</td>,
      },
      { accessorKey: "qty", header: ({ column }) => <SortTh column={column} num>Qty</SortTh>, cell: (c) => <td className="num pf-nums">{fmtQty(c.getValue())}</td> },
      { accessorKey: "avgCost", header: ({ column }) => <SortTh column={column} num>Avg cost</SortTh>, cell: (c) => <td className="num pf-nums">{fmtINR(c.getValue())}</td> },
      { accessorKey: "invested", header: ({ column }) => <SortTh column={column} num>Invested</SortTh>, cell: (c) => <td className="num pf-nums">{fmtINR(c.getValue())}</td> },
      {
        accessorKey: "price",
        header: ({ column }) => <SortTh column={column} num>Price</SortTh>,
        cell: (c) => <td className="num pf-nums">{c.getValue() == null ? "—" : fmtINR(c.getValue())}</td>,
      },
      { accessorKey: "value", header: ({ column }) => <SortTh column={column} num>Value</SortTh>, cell: (c) => <td className="num pf-nums">{fmtINR(c.getValue())}</td> },
      {
        accessorKey: "todayPct",
        header: ({ column }) => <SortTh column={column} num>Today %</SortTh>,
        cell: (c) => {
          const v = c.getValue<number | null>();
          return <td className={`num pf-nums ${v == null || v === 0 ? "" : v > 0 ? "pos" : "neg"}`}>{signedPct(v)}</td>;
        },
      },
      {
        accessorKey: "today",
        header: ({ column }) => <SortTh column={column} num>Today</SortTh>,
        cell: (c) => {
          const v = c.getValue<number | null>();
          const tone = v == null || Math.abs(v) < 0.5 ? "" : v > 0 ? "pos" : "neg";
          return <td className={`num pf-nums ${tone}`}>{v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}₹${Math.abs(Math.round(v)).toLocaleString("en-IN")}`}</td>;
        },
      },
      {
        accessorKey: "pnl",
        header: ({ column }) => <SortTh column={column} num>P&amp;L</SortTh>,
        cell: (c) => {
          const v = c.getValue<number>();
          return <td className={`num pf-nums ${v === 0 ? "" : v > 0 ? "pos" : "neg"}`}>{`${v > 0 ? "+" : v < 0 ? "−" : ""}₹${Math.abs(Math.round(v)).toLocaleString("en-IN")}`}</td>;
        },
      },
      {
        accessorKey: "pnlPct",
        header: ({ column }) => <SortTh column={column} num>P&amp;L %</SortTh>,
        cell: (c) => {
          const v = c.getValue<number>();
          return <td className={`num pf-nums ${v === 0 ? "" : v > 0 ? "pos" : "neg"}`}>{fmtPct(v)}</td>;
        },
      },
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
        accessorKey: "weight",
        header: ({ column }) => <SortTh column={column} num>Weight</SortTh>,
        cell: (c) => <td className="num pf-nums">{fmtWeight(c.getValue())}</td>,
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
    [],
  );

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
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span className="pf-sec-sub" aria-live="polite">
            {rows.length} {rows.length === 1 ? "holding" : "holdings"}
          </span>
          <Chips
            ariaLabel="Asset class"
            value={kind}
            onChange={setKind}
            options={[
              { value: "all", label: "All" },
              { value: "stocks", label: "Stocks" },
              { value: "mutual_funds", label: "Mutual funds" },
              { value: "other_assets", label: "Other assets" },
            ]}
          />
        </div>
      </div>

      <DataTable
        ariaLabel="Holdings"
        columns={columns}
        data={rows}
        getRowId={(h) => h.symbol}
        minWidth={1290}
        empty={
          <EmptyState>
            {summary.holdings.length ? "No holdings match." : "No holdings yet. Add your first trade from the +Add menu."}
          </EmptyState>
        }
        renderExpanded={(h) => (
          <div style={{ display: "grid", gap: 14 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px 20px" }}>
              <Fact label="First buy" value={fmtDate(h.firstBuyDate)} />
              <Fact label="Last trade" value={fmtDate(h.lastTradeDate)} />
              <Fact label="Last sell" value={h.lastSellDate ? fmtDate(h.lastSellDate) : "—"} />
              <Fact label="Industry" value={h.industry ?? "—"} />
              <Fact label="Quantity" value={fmtQty(h.qty)} />
              <Fact label="Avg cost" value={fmtINR(h.avgCost)} />
              <Fact label="Invested" value={fmtINR(h.invested)} />
              <Fact label="Weight" value={fmtWeight(h.weight)} />
            </div>
            {h.kind === "option" ? <OptionGreeksBlock h={h} /> : null}
          </div>
        )}
      />
    </div>
  );
}
