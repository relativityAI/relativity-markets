/**
 * Fundamentals tab — median strip across stock holdings plus the sortable
 * per-stock table (PE, sales growth TTM, PAT growth TTM, ROE from Yahoo's
 * quote + financialData; ROCE is not published by Yahoo and renders "—"
 * rather than a fabricated number).
 */

import { useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import DataTable, { SortTh } from "../DataTable";
import { EmptyState, InfoTip, Loading } from "../ui";
import { API_BASE } from "@/db";
import type { Holding, PortfolioSummary } from "@/lib/portfolio/types";
import { fmtPct, fmtWeight } from "@/lib/portfolio/format";

interface Fundamentals {
  pe: number | null;
  roe: number | null;
  revenueGrowth: number | null;
  earningsGrowth: number | null;
}

const capCache = new Map<string, Fundamentals>();

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function fetchFundamentals(symbol: string): Promise<Fundamentals> {
  const hit = capCache.get(symbol);
  if (hit) return hit;
  try {
    const res = await fetch(`${API_BASE}/stocks/${encodeURIComponent(symbol)}/overview`);
    const json = res.ok ? await res.json() : {};
    const out: Fundamentals = {
      pe: num(json.pe),
      roe: num(json.roe),
      revenueGrowth: num(json.revenue_growth_ttm),
      earningsGrowth: num(json.earnings_growth_ttm),
    };
    capCache.set(symbol, out);
    return out;
  } catch {
    const empty: Fundamentals = { pe: null, roe: null, revenueGrowth: null, earningsGrowth: null };
    capCache.set(symbol, empty);
    return empty;
  }
}

function useFundamentals(symbols: string[]) {
  const [map, setMap] = useState<Record<string, Fundamentals>>({});
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const key = symbols.join(",");
  useEffect(() => {
    const uniq = [...new Set(key.split(",").filter(Boolean))];
    if (!uniq.length) return;
    let cancelled = false;
    Promise.all(uniq.map(async (s) => [s, await fetchFundamentals(s)] as const)).then((entries) => {
      if (cancelled) return;
      setMap(Object.fromEntries(entries));
      setLoadedKey(key);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  // Loading = requested but not yet answered for this key (no setState-in-effect).
  return { map, loading: Boolean(key) && loadedKey !== key };
}

const medianOf = (vals: (number | null)[]): number | null => {
  const nums = vals.filter((v): v is number => v != null).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = nums.length >> 1;
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
};

const pctCell = (v: number | null) => (v == null ? "—" : fmtPct(v * 100, 1));

function MedianStat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ padding: "10px 0" }}>
      <div className="pf-kicker" style={{ fontSize: "0.6rem" }}>{label}</div>
      <div className="pf-nums" style={{ marginTop: 4, fontSize: "1.35rem" }}>{value}</div>
    </div>
  );
}

export default function FundamentalsTab({ summary, symbols }: { summary: PortfolioSummary; symbols: string[] }) {
  const [query, setQuery] = useState("");
  const stocks = useMemo(() => summary.holdings.filter((h) => h.kind === "stock"), [summary.holdings]);
  const { map: fund, loading: fundLoading } = useFundamentals(stocks.map((s) => s.symbol));

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return stocks.filter((h) => !q || h.name.toLowerCase().includes(q) || h.symbol.toLowerCase().includes(q));
  }, [stocks, query]);

  const medians = useMemo(
    () => ({
      pe: medianOf(stocks.map((s) => fund[s.symbol]?.pe ?? null)),
      sales: medianOf(stocks.map((s) => fund[s.symbol]?.revenueGrowth ?? null)),
      pat: medianOf(stocks.map((s) => fund[s.symbol]?.earningsGrowth ?? null)),
      roce: medianOf([]), // not published by Yahoo — stays null → "—"
      roe: medianOf(stocks.map((s) => fund[s.symbol]?.roe ?? null)),
    }),
    [stocks, fund],
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TanStack's column-value generic; cells narrow with getValue<T>()
  const columns = useMemo<ColumnDef<Holding, any>[]>(
    () => [
      {
        id: "index",
        enableSorting: false,
        header: () => <th scope="col">#</th>,
        cell: (c) => <td className="pf-nums" style={{ color: "var(--ink-tertiary)" }}>{c.row.index + 1}</td>,
      },
      {
        accessorKey: "name",
        header: ({ column }) => <SortTh column={column}>Stock</SortTh>,
        cell: ({ row }) => (
          <th scope="row">
            {row.original.name}
            <div style={{ fontSize: "0.72rem", color: "var(--ink-tertiary)", fontWeight: 400 }}>{row.original.symbol}</div>
          </th>
        ),
      },
      {
        id: "industry",
        accessorFn: (h) => h.industry ?? "",
        header: ({ column }) => <SortTh column={column}>Industry</SortTh>,
        cell: (c) => <td>{c.getValue() || "—"}</td>,
      },
      {
        accessorKey: "weight",
        header: ({ column }) => <SortTh column={column} num>Weight</SortTh>,
        cell: (c) => <td className="num pf-nums">{fmtWeight(c.getValue())}</td>,
      },
      {
        id: "pe",
        accessorFn: (h) => fund[h.symbol]?.pe ?? null,
        header: ({ column }) => <SortTh column={column} num>PE</SortTh>,
        cell: (c) => <td className="num pf-nums">{c.getValue() == null ? "—" : c.getValue().toFixed(1)}</td>,
      },
      {
        id: "sales",
        accessorFn: (h) => fund[h.symbol]?.revenueGrowth ?? null,
        header: ({ column }) => <SortTh column={column} num>Sales growth TTM</SortTh>,
        cell: (c) => <td className="num pf-nums">{pctCell(c.getValue())}</td>,
      },
      {
        id: "pat",
        accessorFn: (h) => fund[h.symbol]?.earningsGrowth ?? null,
        header: ({ column }) => <SortTh column={column} num>PAT growth TTM</SortTh>,
        cell: (c) => <td className="num pf-nums">{pctCell(c.getValue())}</td>,
      },
      {
        id: "roce",
        enableSorting: false,
        header: () => <th scope="col" className="num">ROCE</th>,
        cell: () => <td className="num pf-nums">—</td>,
      },
      {
        id: "roe",
        accessorFn: (h) => fund[h.symbol]?.roe ?? null,
        header: ({ column }) => <SortTh column={column} num>ROE</SortTh>,
        cell: (c) => <td className="num pf-nums">{pctCell(c.getValue())}</td>,
      },
    ],
    [fund],
  );

  void symbols;

  return (
    <div className="pf-sec">
      <div className="pf-panel pf-panel-pad" style={{ marginBottom: 14 }}>
        <span className="pf-kicker">
          Median across your stocks
          <InfoTip label="About medians">
            The middle value across every stock holding, robust to one outlier. ROCE is not published by Yahoo Finance,
            so it shows "—".
          </InfoTip>
        </span>
        {fundLoading && stocks.length ? (
          <div style={{ marginTop: 10 }}>
            <Loading label="Loading fundamentals…" />
          </div>
        ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
            gap: "6px 22px",
            marginTop: 8,
          }}
        >
          <MedianStat label="PE" value={medians.pe == null ? "—" : medians.pe.toFixed(1)} />
          <MedianStat label="Sales growth TTM" value={pctCell(medians.sales)} />
          <MedianStat label="PAT growth TTM" value={pctCell(medians.pat)} />
          <MedianStat label="ROCE" value="—" />
          <MedianStat label="ROE" value={pctCell(medians.roe)} />
        </div>
        )}
      </div>

      <div className="pf-toolbar">
        <input
          className="pf-search"
          type="search"
          placeholder="Search holdings"
          aria-label="Search holdings"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="pf-sec-sub" aria-live="polite">
          {rows.length} {rows.length === 1 ? "stock" : "stocks"}
        </span>
      </div>

      <DataTable
        ariaLabel="Fundamentals"
        columns={columns}
        data={rows}
        getRowId={(h) => h.symbol}
        minWidth={900}
        empty={<EmptyState>{stocks.length ? "No stocks match." : "No stock holdings yet."}</EmptyState>}
      />
    </div>
  );
}
