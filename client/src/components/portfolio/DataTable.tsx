/**
 * DataTable — the shared sortable/expandable table behind Holdings, Trades,
 * Fundamentals, Dividends and the realised-P&L table, built on TanStack
 * Table v9 (41M weekly downloads) instead of five hand-rolled sort states.
 *
 * Markup follows the Almanac table rules: no vertical rules and no zebra,
 * one header rule and no per-row rules (padding and the hover fill do the
 * separating), uppercase micro headers, `aria-sort` on every sortable
 * `<th>`, right-aligned tabular numbers, `<th scope="row">` anchors.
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
import { EmptyState } from "./ui";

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
      <button type="button" className="pf-sort" onClick={column.getToggleSortingHandler()}>
        {children}
        <span aria-hidden="true">{sorted === "asc" ? "↑" : sorted === "desc" ? "↓" : "↕"}</span>
      </button>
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
    <div className="pf-tablewrap">
      <table className={`pf-table${dense ? " dense" : ""}`} aria-label={ariaLabel} style={minWidth ? { minWidth } : undefined}>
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
              <tr>
                {row.getVisibleCells().map((cell) => (
                  <Fragment key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</Fragment>
                ))}
              </tr>
              {row.getIsExpanded() && renderExpanded ? (
                <tr>
                  <td
                    colSpan={row.getVisibleCells().length}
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
    </div>
  );
}
