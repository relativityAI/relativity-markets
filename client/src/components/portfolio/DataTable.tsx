/**
 * DataTable — the shared sortable/expandable table behind Holdings, Trades,
 * Fundamentals, Dividends and the realised-P&L table, built on TanStack
 * Table v9 (41M weekly downloads) instead of five hand-rolled sort states.
 *
 * The chrome is the app's shared `.dt` system (index.css § Data tables),
 * run flat: `dt-flat` drops the header rule and every row rule, so the
 * portfolio's tables separate on space and value like everything else on
 * the page — and `dt-plain`-style type (sentence case, regular weight)
 * comes from portfolio.css. `aria-sort` on every sortable `<th>`,
 * right-aligned tabular numbers, `<th scope="row">` anchors. This file
 * owns only what is unique to an expandable table: the scroll frame, the
 * sort button and the row anchor that leads with its own expander.
 */

import { Fragment, useState, type ReactNode } from "react";
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type SortingState,
} from "@tanstack/react-table";
import ScrollEdge from "@/components/ScrollEdge";
import { TickerLogo } from "@/lib/sourceLogos";
import { EmptyState } from "./ui";

/** A ticker, not a key: only these get a mark (see sourceLogos' own rule). */
const TICKERISH = /^[A-Za-z0-9.^=-]{1,15}$/;

/** Anything with v8's sorting affordances — `Column` from `header: ({ column })`. */
interface SortableColumn {
  getIsSorted: () => false | "asc" | "desc";
  getToggleSortingHandler: () => undefined | ((event: unknown) => void);
}

/** Sortable header cell — click toggles asc → desc → none, arrow + aria-sort follow. */
export function SortTh({ column, num = false, children }: { column: SortableColumn; num?: boolean; children: ReactNode }) {
  const sorted = column.getIsSorted();
  return (
    <th
      className={num ? "num" : undefined}
      scope="col"
      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"}
    >
      <button type="button" className="dt-sort" onClick={column.getToggleSortingHandler()}>
        {children}
        <span className="dt-caret" aria-hidden="true">
          {sorted === "asc" ? "↑" : sorted === "desc" ? "↓" : "↕"}
        </span>
      </button>
    </th>
  );
}

/** The row shape an anchor needs — TanStack's row, narrowed for JSX. */
export interface ExpandableRow {
  getIsExpanded: () => boolean;
  getToggleExpandedHandler: () => (event: unknown) => void;
}

/**
 * Row anchor: the expander that opens this row, then the ticker's mark and
 * the name over its ticker. The chevron lives *inside* the anchor rather
 * than in a column of its own — it belongs to the name it opens, and a
 * narrow leading column of nothing but chevrons is a column of clutter.
 */
export function RowHead({
  row,
  name,
  sub,
  expandable = false,
  logo = true,
}: {
  row: ExpandableRow;
  name: string;
  sub?: string;
  expandable?: boolean;
  /** The ticker's mark beside the name — off for rows with no ticker. */
  logo?: boolean;
}) {
  const open = row.getIsExpanded();
  // The sub line is "TICKER" or "TICKER · terms" — the mark wants the ticker.
  const ticker = (sub ?? "").trim().split(/\s+/)[0];
  return (
    <th scope="row">
      <span className="dt-rowhead">
        {expandable ? (
          <button
            type="button"
            className="pf-expander"
            aria-label={`${open ? "Collapse" : "Expand"} ${name}`}
            aria-expanded={open}
            onClick={row.getToggleExpandedHandler()}
          >
            {open ? "▾" : "›"}
          </button>
        ) : null}
        {logo && TICKERISH.test(ticker) ? <TickerLogo symbol={ticker} size={20} /> : null}
        <span className="dt-rowhead-text">
          <span className="dt-rowhead-name">{name}</span>
          {sub ? <span className="dt-sub dt-rowhead-sub">{sub}</span> : null}
        </span>
      </span>
    </th>
  );
}

export interface DataTableProps<T> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TanStack's column-value generic; cells narrow with getValue<T>()
  columns: ColumnDef<T, any>[];
  data: T[];
  getRowId: (row: T) => string;
  /** Extra content rendered under an expanded row. */
  renderExpanded?: (row: T) => ReactNode;
  ariaLabel: string;
  empty?: ReactNode;
  dense?: boolean;
  minWidth?: number;
  /** Initial sort — e.g. `[{ id: "date", desc: true }]` for newest-first logs. */
  defaultSorting?: SortingState;
}

export default function DataTable<T>({
  columns,
  data,
  getRowId,
  renderExpanded,
  ariaLabel,
  empty,
  dense = false,
  minWidth,
  defaultSorting = [],
}: DataTableProps<T>) {
  const [sorting, setSorting] = useState<SortingState>(defaultSorting);
  const [expanded, setExpanded] = useState<ExpandedState>({});

  const table = useReactTable({
    data,
    columns,
    state: { sorting, expanded },
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    getRowId,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getRowCanExpand: () => Boolean(renderExpanded),
  });

  if (!data.length) return <>{empty ?? <EmptyState>No rows.</EmptyState>}</>;

  return (
    // The frame carries the surface; the track scrolls. ScrollEdge measures
    // both edges and only promises a fade and a chevron the pane can make —
    // the cue a wide table needs when columns run past the card.
    <ScrollEdge label={ariaLabel.toLowerCase()} rootClassName="dt-frame" className="dt-scroll">
      <table
        className={`dt dt-flat${dense ? " dense" : ""}`}
        aria-label={ariaLabel}
        style={minWidth ? { minWidth } : undefined}
      >
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h) => (
                <Fragment key={h.id}>{h.isPlaceholder ? null : flexRender(h.column.columnDef.header, h.getContext())}</Fragment>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <Fragment key={row.id}>
              <tr className={row.getIsExpanded() ? "dt-open" : undefined}>
                {row.getVisibleCells().map((cell) => (
                  <Fragment key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</Fragment>
                ))}
              </tr>
              {row.getIsExpanded() && renderExpanded ? (
                <tr>
                  <td
                    colSpan={row.getVisibleCells().length}
                    className="dt-detail"
                    style={{
                      background: "var(--surface-recessed)",
                      padding: "14px 14px 16px",
                    }}
                  >
                    {renderExpanded(row.original)}
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </ScrollEdge>
  );
}
