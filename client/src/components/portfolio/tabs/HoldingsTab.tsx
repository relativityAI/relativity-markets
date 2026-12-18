/**
 * Holdings tab — search + asset-class pills over the computed holdings, one
 * sortable table (TanStack) with expandable detail rows and term badges.
 */

import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import DataTable, { SortTh } from "../DataTable";
import { Chips, EmptyState, TermBadge } from "../ui";
import type { Holding, PortfolioSummary } from "@/lib/portfolio/types";
import { fmtDate, fmtINR, fmtPct, fmtQty, fmtWeight } from "@/lib/portfolio/format";

const KIND_FILTERS: Record<string, (h: Holding) => boolean> = {
  all: () => true,
  stocks: (h) => h.kind === "stock",
  mutual_funds: (h) => h.kind === "mutual_fund",
  other_assets: (h) => h.kind === "etf" || h.kind === "bond" || h.kind === "other",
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
        id: "expand",
        enableSorting: false,
        header: () => <th scope="col" aria-label="Expand" />,
        cell: ({ row }) => (
          <button
            type="button"
            className="pf-expander"
            aria-label={`${row.getIsExpanded() ? "Collapse" : "Expand"} ${row.original.name}`}
            aria-expanded={row.getIsExpanded()}
            onClick={row.getToggleExpandedHandler()}
          >
            {row.getIsExpanded() ? "▾" : "›"}
          </button>
        ),
      },
      {
        id: "index",
        enableSorting: false,
        header: () => <th scope="col">#</th>,
        cell: ({ row }) => <td className="pf-nums" style={{ color: "var(--ink-tertiary)" }}>{row.index + 1}</td>,
      },
      {
        accessorKey: "name",
        header: ({ column }) => <SortTh column={column}>Holding</SortTh>,
        cell: ({ row }) => (
          <th scope="row">
            {row.original.name}
            <div style={{ fontSize: "0.72rem", color: "var(--ink-tertiary)", fontWeight: 400 }}>{row.original.symbol}</div>
          </th>
        ),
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
        minWidth={1240}
        empty={
          <EmptyState>
            {summary.holdings.length ? "No holdings match." : "No holdings yet. Add your first trade from the +Add menu."}
          </EmptyState>
        }
        renderExpanded={(h) => (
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
        )}
      />
    </div>
  );
}
