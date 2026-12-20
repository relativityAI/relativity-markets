/**
 * Trades tab — the trade log: search, asset/side/source pills, FY selector,
 * count label, +Add, and a sortable table with per-row edit/delete (manual
 * entries carry the ₹ marker). Every write full-payload-replaces via `save`.
 */

import { useCallback, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Pencil, Trash2 } from "lucide-react";
import DataTable, { RowHead, SortTh } from "../DataTable";
import { Chips, EmptyState, FySelect } from "../ui";
import AddTradeDialog from "../AddTradeDialog";
import { ASSET_PILLS, assetMatches } from "../tabs";
import type { PortfolioData, PortfolioSummary, Trade } from "@/lib/portfolio/types";
import { fmtDate, fmtINR, fmtQty, fyLabelsBack } from "@/lib/portfolio/format";
import { contractLabel } from "@/lib/portfolio/options";

const SIDES = [
  { value: "all", label: "All" },
  { value: "buy", label: "Buy" },
  { value: "sell", label: "Sell" },
];
const SOURCES = [
  { value: "all", label: "All" },
  { value: "tradebook", label: "Tradebook" },
  { value: "manual", label: "Manual" },
];

export default function TradesTab({
  data,
  save,
  onAdd,
}: {
  summary: PortfolioSummary;
  data: PortfolioData;
  save: (d: PortfolioData) => Promise<void>;
  onAdd: () => void;
}) {
  const [query, setQuery] = useState("");
  const [asset, setAsset] = useState("all");
  const [side, setSide] = useState("all");
  const [source, setSource] = useState("all");
  const [editing, setEditing] = useState<Trade | null>(null);

  // Default FY = the one holding the most trades (seed data lands on FY 2024-25).
  const fyOptions = useMemo(() => {
    const latest = data.trades.map((t) => t.date).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
    return ["all", ...fyLabelsBack(6, latest)];
  }, [data.trades]);
  const fyOf = (iso: string) => {
    const d = new Date(`${iso}T00:00:00`);
    const y = d.getFullYear();
    const start = d.getMonth() >= 3 ? y : y - 1;
    return `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  };
  const [fy, setFy] = useState(() => {
    const counts = new Map<string, number>();
    for (const t of data.trades) counts.set(fyOf(t.date), (counts.get(fyOf(t.date)) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "all";
  });

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.trades
      .filter(
        (t) =>
          assetMatches(t.kind, asset) &&
          (side === "all" || t.side === side) &&
          (source === "all" || t.source === source) &&
          (fy === "all" || fyOf(t.date) === fy) &&
          (!q || t.name.toLowerCase().includes(q) || t.symbol.toLowerCase().includes(q)),
      )
      .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
  }, [data.trades, query, asset, side, source, fy]);

  const remove = useCallback(
    async (t: Trade) => {
      if (!window.confirm(`Delete the ${t.side} of ${t.qty} ${t.symbol} on ${t.date}?`)) return;
      try {
        await save({ ...data, trades: data.trades.filter((x) => x.id !== t.id) });
      } catch {
        /* save() already surfaced the failure */
      }
    },
    [data, save],
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TanStack's column-value generic; cells narrow with getValue<T>()
  const columns = useMemo<ColumnDef<Trade, any>[]>(
    () => [
      {
        accessorKey: "date",
        header: ({ column }) => <SortTh column={column}>Date</SortTh>,
        cell: (c) => <td className="pf-nums">{fmtDate(c.getValue())}</td>,
      },
      {
        accessorKey: "name",
        header: () => <th scope="col">Holding</th>,
        cell: ({ row }) => {
          const t = row.original;
          const terms = t.kind === "option" ? contractLabel(t) : null;
          return <RowHead row={row} name={t.name} sub={terms ? `${t.symbol} · ${terms}` : t.symbol} expandable />;
        },
      },
      {
        accessorKey: "side",
        header: () => <th scope="col">Type</th>,
        cell: (c) => (
          <td>
            <span className="pf-badge">{c.getValue() === "buy" ? "Buy" : "Sell"}</span>
          </td>
        ),
      },
      { accessorKey: "qty", header: ({ column }) => <SortTh column={column} num>Qty</SortTh>, cell: (c) => <td className="num pf-nums">{fmtQty(c.getValue())}</td> },
      {
        accessorKey: "price",
        header: ({ column }) => <SortTh column={column} num>Price</SortTh>,
        // Raw trade money carries the instrument currency + trade date (mixed books).
        cell: ({ row }) => {
          const t = row.original;
          return <td className="num pf-nums">{fmtINR(t.price, t.currency ?? data.currency ?? "INR", t.date)}</td>;
        },
      },
      {
        id: "value",
        accessorFn: (t) => t.qty * t.price,
        header: ({ column }) => <SortTh column={column} num>Value</SortTh>,
        cell: ({ row }) => {
          const t = row.original;
          return <td className="num pf-nums">{fmtINR(t.qty * t.price, t.currency ?? data.currency ?? "INR", t.date)}</td>;
        },
      },
      {
        accessorKey: "source",
        header: () => <th scope="col">Source</th>,
        cell: (c) => (
          <td>
            <span className="pf-badge">{c.getValue() === "manual" ? "Manual" : "Tradebook"}</span>
          </td>
        ),
      },
      {
        id: "actions",
        enableSorting: false,
        header: () => <th scope="col"><span className="sr-only">Actions</span></th>,
        cell: ({ row }) => (
          <td>
            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", alignItems: "center" }}>
              {row.original.source === "manual" ? (
                <span aria-label="Manual entry" title="Manual entry" style={{ color: "var(--ink-tertiary)", fontSize: "0.8rem" }}>
                  ₹
                </span>
              ) : null}
              <button
                type="button"
                className="pf-expander"
                aria-label={`Edit trade ${row.original.symbol} ${row.original.date}`}
                onClick={() => setEditing(row.original)}
              >
                <Pencil size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="pf-expander"
                aria-label={`Delete trade ${row.original.symbol} ${row.original.date}`}
                onClick={() => remove(row.original)}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          </td>
        ),
      },
    ],
    [remove, data],
  );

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
          <Chips ariaLabel="Asset class" value={asset} onChange={setAsset} options={ASSET_PILLS} />
          <Chips ariaLabel="Side" value={side} onChange={setSide} options={SIDES} />
          <Chips ariaLabel="Source" value={source} onChange={setSource} options={SOURCES} />
          <FySelect ariaLabel="Financial year" value={fy} onChange={setFy} options={fyOptions} />
        </div>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span className="pf-sec-sub" aria-live="polite">
            {rows.length} {rows.length === 1 ? "trade" : "trades"}
          </span>
          <button type="button" className="pf-btn primary" onClick={onAdd}>
            + Add trade
          </button>
        </div>
      </div>

      <DataTable
        ariaLabel="Trades"
        columns={columns}
        data={rows}
        getRowId={(t) => t.id}
        minWidth={940}
        defaultSorting={[{ id: "date", desc: true }]}
        empty={<EmptyState>{data.trades.length ? "No trades match." : "No trades yet. Add your first trade."}</EmptyState>}
        renderExpanded={(t) => (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px 20px" }}>
            <div>
              <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>Symbol</div>
              <div className="pf-nums" style={{ marginTop: 3, fontSize: "0.85rem" }}>{t.symbol}</div>
            </div>
            <div>
              <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>Kind</div>
              <div className="pf-nums" style={{ marginTop: 3, fontSize: "0.85rem" }}>{t.kind.replace("_", " ")}</div>
            </div>
            <div>
              <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>Charges</div>
              <div className="pf-nums" style={{ marginTop: 3, fontSize: "0.85rem" }}>{fmtINR(t.charges ?? 0, t.currency ?? data.currency ?? "INR", t.date)}</div>
            </div>
            {t.kind === "option" ? (
              <div>
                <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>Contract</div>
                <div className="pf-nums" style={{ marginTop: 3, fontSize: "0.85rem" }}>{contractLabel(t) ?? "—"}</div>
              </div>
            ) : null}
            <div>
              <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>Industry</div>
              <div className="pf-nums" style={{ marginTop: 3, fontSize: "0.85rem" }}>{t.industry ?? "—"}</div>
            </div>
            <div>
              <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>Trade id</div>
              <div className="pf-nums" style={{ marginTop: 3, fontSize: "0.85rem" }}>{t.id}</div>
            </div>
          </div>
        )}
      />

      <AddTradeDialog open={editing != null} onOpenChange={(v) => !v && setEditing(null)} data={data} save={save} editing={editing} />
    </div>
  );
}
