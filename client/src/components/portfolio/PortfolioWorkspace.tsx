/**
 * PortfolioWorkspace — the /portfolios shell: portfolio switcher, date-range
 * pill, Reports / Ask AI / +Add controls, the KPI ledger, the nine-tab rail
 * (?tab= query state) and the active tab's panel.
 *
 * All numbers come from one `buildSummary` pass over the active payload and
 * the fetched price series; tabs receive the summary, the raw payload and a
 * `save` that full-payload-replaces the row (optimistic, in usePortfolios).
 */

import { Suspense, lazy, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Tooltip } from "radix-ui";
import { Check, ChevronDown, Download, FileText, Plus, Sparkles } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toaster } from "@/compat/ui";
import { usePortfolios } from "@/lib/portfolio/usePortfolios";
import { usePriceSeries } from "@/lib/portfolio/usePrices";
import { buildSummary } from "@/lib/portfolio/math";
import { fmtDate } from "@/lib/portfolio/format";
import KpiBar from "./KpiBar";
import { TABS, normalizeTab } from "./tabs";
import { InfoTip, Loading } from "./ui";
import "@/portfolio.css";

const OverviewTab = lazy(() => import("./tabs/OverviewTab"));
const HoldingsTab = lazy(() => import("./tabs/HoldingsTab"));
const AnalyticsTab = lazy(() => import("./tabs/AnalyticsTab"));
const FundamentalsTab = lazy(() => import("./tabs/FundamentalsTab"));
const TechnicalTab = lazy(() => import("./tabs/TechnicalTab"));
const InterviewsTab = lazy(() => import("./tabs/InterviewsTab"));
const PnlTab = lazy(() => import("./tabs/PnlTab"));
const DividendsTab = lazy(() => import("./tabs/DividendsTab"));
const TradesTab = lazy(() => import("./tabs/TradesTab"));

/** CSV download — same Blob + anchor pattern as the Watchlist export. */
function downloadCSV(filename: string, rows: (string | number)[][]) {
  const csv = rows.map((r) => r.map((c) => (typeof c === "number" ? String(c) : `"${String(c).replace(/"/g, '""')}"`)).join(","));
  const url = URL.createObjectURL(new Blob([csv.join("\n")], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function PortfolioWorkspace() {
  const { portfolios, active, loading, error, select, create, rename, remove, save } = usePortfolios();
  const [sp, setSp] = useSearchParams();
  const tab = normalizeTab(sp.get("tab"));
  const [addTradeOpen, setAddTradeOpen] = useState(false);
  const [addDividendOpen, setAddDividendOpen] = useState(false);

  const symbols = useMemo(() => {
    if (!active) return [];
    const bench = active.data.benchmarks.map((b) => b.symbol);
    return [...new Set([...active.data.trades.map((t) => t.symbol), ...bench])];
  }, [active]);
  const { series, loading: pricesLoading } = usePriceSeries(symbols, active?.data.priceSources);
  const summary = useMemo(() => (active ? buildSummary(active.data, series) : null), [active, series]);

  const setTab = (id: string) => {
    const next = new URLSearchParams(sp);
    next.set("tab", id);
    setSp(next, { replace: true });
  };

  const guard = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toaster.create({ title: ok, type: "success" });
    } catch (e) {
      toaster.create({ title: "Could not save", description: e instanceof Error ? e.message : undefined, type: "error" });
    }
  };

  const exportHoldings = () => {
    if (!summary) return;
    downloadCSV("holdings.csv", [
      ["Holding", "Symbol", "Kind", "Qty", "Avg cost", "Invested", "Price", "Value", "P&L", "P&L %", "Weight %", "Term"],
      ...summary.holdings.map((h) => [h.name, h.symbol, h.kind, h.qty, h.avgCost, h.invested, h.price ?? "", h.value, h.pnl, h.pnlPct, h.weight * 100, h.term]),
    ]);
  };

  const exportTrades = () => {
    if (!active) return;
    downloadCSV("trades.csv", [
      ["Date", "Side", "Holding", "Symbol", "Kind", "Qty", "Price", "Value", "Source", "Charges"],
      ...active.data.trades.map((t) => [t.date, t.side, t.name, t.symbol, t.kind, t.qty, t.price, t.qty * t.price, t.source, t.charges ?? 0]),
    ]);
  };

  if (loading) {
    return (
      <div className="pf" aria-busy="true">
        <div className="pf-head">
          <Loading label="Loading portfolio…" />
        </div>
        <div className="pf-kpis">
          {[0, 1, 2, 3].map((i) => (
            <div className="pf-kpi" key={i}>
              <div className="pf-skel" style={{ width: 90 }} />
              <div className="pf-skel" style={{ width: 140, height: 34, marginTop: 10 }} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="pf">
        <p className="pf-empty" role="alert">
          {error}
        </p>
      </div>
    );
  }

  if (!active || !summary) {
    return (
      <div className="pf">
        <header className="pf-head">
          <div>
            <span className="pf-kicker">Portfolio</span>
            <h1 className="pf-sec-title" style={{ fontSize: "1.6rem", marginTop: 6 }}>
              No portfolio yet
            </h1>
          </div>
        </header>
        <p className="pf-empty">
          Create your first portfolio to track holdings, P&amp;L and dividends in one place.
        </p>
        <div style={{ marginTop: 14 }}>
          <button type="button" className="pf-btn primary" onClick={() => guard(() => create("My Portfolio"), "Portfolio created")}>
            <Plus size={14} aria-hidden="true" /> New portfolio
          </button>
        </div>
      </div>
    );
  }

  const datePill =
    summary.dateFrom && summary.dateTo ? `${fmtDate(summary.dateFrom)} - ${fmtDate(summary.dateTo)}` : "No trades yet";

  return (
    <Tooltip.Provider delayDuration={250}>
    <div className="pf">
      <header className="pf-head">
        <div>
          <h1 className="sr-only">Portfolios</h1>
          <span className="pf-kicker">Portfolio</span>
          <div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="pf-switch" aria-label={`Switch portfolio (currently ${active.name})`}>
                  {active.name}
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuLabel>Portfolios</DropdownMenuLabel>
                {portfolios.map((p) => (
                  <DropdownMenuItem key={p.id} onSelect={() => select(p.id)}>
                    {p.name}
                    {p.id === active.id && <Check size={14} aria-label="Active" style={{ marginLeft: "auto" }} />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => guard(() => create("New portfolio"), "Portfolio created")}>
                  <Plus size={14} aria-hidden="true" /> New portfolio
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    const name = window.prompt("Rename portfolio", active.name);
                    if (name && name.trim() && name.trim() !== active.name) {
                      guard(() => rename(active.id, name.trim()), "Portfolio renamed");
                    }
                  }}
                >
                  Rename…
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    if (portfolios.length <= 1) {
                      toaster.create({ title: "Keep at least one portfolio", type: "error" });
                      return;
                    }
                    if (window.confirm(`Delete “${active.name}”? This cannot be undone.`)) {
                      guard(() => remove(active.id), "Portfolio deleted");
                    }
                  }}
                >
                  Delete…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="pf-controls">
          <span className="pf-date">
            {datePill}
          </span>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="pf-btn" aria-label="Reports">
                <FileText size={14} aria-hidden="true" /> Reports <ChevronDown size={13} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={exportHoldings}>
                <Download size={14} aria-hidden="true" /> Export holdings CSV
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={exportTrades}>
                <Download size={14} aria-hidden="true" /> Export trades CSV
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled>
                <FileText size={14} aria-hidden="true" /> PDF report (soon)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <a className="pf-btn ghost" href="/workspace" aria-label="Ask AI">
            <Sparkles size={14} aria-hidden="true" /> Ask AI
          </a>
          <InfoTip label="About Ask AI">Opens the Workspace, where agents answer questions about your holdings.</InfoTip>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="pf-btn primary" aria-label="Add">
                <Plus size={14} aria-hidden="true" /> Add <ChevronDown size={13} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setAddTradeOpen(true)}>Add trade…</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAddDividendOpen(true)}>Add dividend…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <KpiBar summary={summary} />

      <nav className="pf-rail" role="tablist" aria-label="Portfolio sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            className="pf-tab"
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* Keyed on the tab so the panel's enter animation re-runs per switch. */}
      <div role="tabpanel" key={tab} id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={0}>
        <Suspense fallback={<Loading label="Loading tab…" />}>
          {tab === "overview" && <OverviewTab summary={summary} data={active.data} series={series} loading={pricesLoading} />}
          {tab === "holdings" && <HoldingsTab summary={summary} />}
          {tab === "analytics" && <AnalyticsTab summary={summary} data={active.data} loading={pricesLoading} />}
          {tab === "fundamentals" && <FundamentalsTab summary={summary} symbols={symbols} />}
          {tab === "technical" && <TechnicalTab summary={summary} />}
          {tab === "interviews" && <InterviewsTab data={active.data} />}
          {tab === "pnl" && <PnlTab summary={summary} data={active.data} />}
          {tab === "dividends" && <DividendsTab summary={summary} data={active.data} onAdd={() => setAddDividendOpen(true)} />}
          {tab === "trades" && <TradesTab summary={summary} data={active.data} save={save} onAdd={() => setAddTradeOpen(true)} />}
        </Suspense>
      </div>

      {/* Add dialogs mount here so the +Add menu works from any tab. */}
      <AddTradeDialog open={addTradeOpen} onOpenChange={setAddTradeOpen} data={active.data} save={save} />
      <AddDividendDialog open={addDividendOpen} onOpenChange={setAddDividendOpen} data={active.data} save={save} />
    </div>
    </Tooltip.Provider>
  );
}

// Imported late to keep the shell's first paint small.
import AddTradeDialog from "./AddTradeDialog";
import AddDividendDialog from "./AddDividendDialog";
