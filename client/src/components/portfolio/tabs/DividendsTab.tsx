/**
 * Dividends tab — FY payout summary (count filter, calculation disclaimer,
 * total) and the sortable payouts table. Amounts are the seeded
 * shares × per-share inputs; everything aggregated here is computed.
 */

import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import DataTable, { SortTh } from "../DataTable";
import { EmptyState, FySelect, InfoTip } from "../ui";
import type { Dividend, PortfolioData, PortfolioSummary } from "@/lib/portfolio/types";
import { fmtDate, fmtINR, fmtQty, fyLabelsBack } from "@/lib/portfolio/format";

export default function DividendsTab({
  summary,
  data,
  onAdd,
}: {
  summary: PortfolioSummary;
  data: PortfolioData;
  onAdd: () => void;
}) {
  const [query, setQuery] = useState("");
  const [fy, setFy] = useState(() => {
    const latest = data.dividends.map((d) => d.recordDate).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
    const d = new Date(`${latest}T00:00:00`);
    const y = d.getFullYear();
    const start = d.getMonth() >= 3 ? y : y - 1;
    return `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  });

  const fyOptions = useMemo(() => {
    const latest = data.dividends.map((d) => d.recordDate).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
    return ["all", ...fyLabelsBack(6, latest)];
  }, [data.dividends]);

  const fyOf = (iso: string) => {
    const d = new Date(`${iso}T00:00:00`);
    const y = d.getFullYear();
    const start = d.getMonth() >= 3 ? y : y - 1;
    return `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  };

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.dividends
      .filter((d) => (fy === "all" || fyOf(d.recordDate) === fy) && (!q || d.name.toLowerCase().includes(q) || d.symbol.toLowerCase().includes(q)))
      .sort((a, b) => (a.recordDate === b.recordDate ? 0 : a.recordDate < b.recordDate ? 1 : -1));
  }, [data.dividends, query, fy]);

  const total = rows.reduce((a, d) => a + d.shares * d.perShare, 0);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TanStack's column-value generic; cells narrow with getValue<T>()
  const columns = useMemo<ColumnDef<Dividend, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: () => <th scope="col">Holding</th>,
        cell: ({ row }) => (
          <th scope="row">
            {row.original.name}
            <div style={{ fontSize: "0.72rem", color: "var(--ink-tertiary)", fontWeight: 400 }}>{row.original.symbol}</div>
          </th>
        ),
      },
      {
        accessorKey: "recordDate",
        header: ({ column }) => <SortTh column={column}>Record date</SortTh>,
        cell: (c) => <td className="pf-nums">{fmtDate(c.getValue())}</td>,
      },
      {
        accessorKey: "type",
        header: () => <th scope="col">Type</th>,
        cell: (c) => (
          <td>
            <span className="pf-badge">{c.getValue()}</span>
          </td>
        ),
      },
      { accessorKey: "shares", header: ({ column }) => <SortTh column={column} num>Shares</SortTh>, cell: (c) => <td className="num pf-nums">{fmtQty(c.getValue())}</td> },
      {
        accessorKey: "perShare",
        header: ({ column }) => <SortTh column={column} num>Per share</SortTh>,
        cell: (c) => <td className="num pf-nums">₹{Number(c.getValue()).toFixed(2)}</td>,
      },
      {
        id: "amount",
        accessorFn: (d) => d.shares * d.perShare,
        header: ({ column }) => <SortTh column={column} num>Amount</SortTh>,
        cell: (c) => <td className="num pf-nums">{fmtINR(c.getValue())}</td>,
      },
    ],
    [],
  );

  void summary;

  return (
    <div className="pf-sec">
      <div className="pf-toolbar">
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input
            className="pf-search"
            type="search"
            placeholder="Search holdings"
            aria-label="Search holdings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <FySelect ariaLabel="Financial year" value={fy} onChange={setFy} options={fyOptions} />
        </div>
        <button type="button" className="pf-btn primary" onClick={onAdd}>
          + Add dividend
        </button>
      </div>

      <div className="pf-panel pf-panel-pad" style={{ marginBottom: 14 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 14, justifyContent: "space-between", alignItems: "baseline" }}>
          <span className="pf-kicker" aria-live="polite">
            Showing {rows.length} of {data.dividends.length} payouts
            <InfoTip label="About the estimate">
              Estimated from dividend per share × shares held on the record date, before tax deducted at source.
            </InfoTip>
          </span>
          <span className="pf-nums" style={{ fontSize: "1.35rem" }}>
            Total {fmtINR(total)}
          </span>
        </div>
        <p className="pf-sec-sub" style={{ marginTop: 8 }}>
          Estimated from dividend per share × shares held on the record date, before tax deducted at source.
        </p>
      </div>

      <DataTable
        ariaLabel="Dividends"
        columns={columns}
        data={rows}
        getRowId={(d) => d.id}
        minWidth={760}
        defaultSorting={[{ id: "recordDate", desc: true }]}
        empty={<EmptyState>{data.dividends.length ? "No payouts match." : "No dividends yet."}</EmptyState>}
      />
    </div>
  );
}
