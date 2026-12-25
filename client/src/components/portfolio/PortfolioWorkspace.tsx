/**
 * PortfolioWorkspace — the /portfolios shell: the portfolio title, date
 * range, Reports / +Add controls with the flat Portfolio Manager row
 * top right, the KPI row, the nine-tab rail (?tab= query state) and the
 * active tab's panel.
 *
 * It is a TEMPLATE: every surface it needs comes through `config` (title,
 * which tabs exist, whether the manager row and the page actions render),
 * so an agent-managed fund can mount the same view over its own book with
 * `<PortfolioWorkspace config={{ … }} />` and no fork of this file.
 *
 * All numbers come from one `buildSummary` pass over the active payload and
 * the fetched price series; tabs receive the summary, the raw payload and a
 * `save` that full-payload-replaces the row (optimistic, in usePortfolios).
 */

import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Tooltip } from "radix-ui";
import { Check, Calendar, ChevronDown, Download, FileText, History, Pencil, Plus, Upload, Wallet } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toaster } from "@/compat/ui";
import { usePortfolios } from "@/lib/portfolio/usePortfolios";
import { usePriceSeries } from "@/lib/portfolio/usePrices";
import { buildSummary } from "@/lib/portfolio/math";
import { buildFacts } from "@/lib/portfolio/facts";
import { downloadRows } from "@/lib/portfolio/importer";
import { fmtDate, fmtSpan, setDisplayCurrency, type DisplayCurrency } from "@/lib/portfolio/format";
import { fxReady, loadFx } from "@/lib/portfolio/fx";
import { useMarketRegion } from "@/lib/marketRegion";
import { useOptionPrices, type OptionTerms } from "@/lib/portfolio/options";
import type { PortfolioRow } from "@/lib/portfolio/types";
import KpiBar from "./KpiBar";
import PortfolioManager from "./PortfolioManager";
import PortfolioAvatar from "@/components/shared/PortfolioAvatar";
import { Loading } from "./ui";
import { TABS, normalizeTab } from "./tabs";
import "@/portfolio.css";

const OverviewTab = lazy(() => import("./tabs/OverviewTab"));
const HoldingsTab = lazy(() => import("./tabs/HoldingsTab"));
const AnalyticsTab = lazy(() => import("./tabs/AnalyticsTab"));
const FundamentalsTab = lazy(() => import("./tabs/FundamentalsTab"));
const TechnicalTab = lazy(() => import("./tabs/TechnicalTab"));
const ManagerRunsTab = lazy(() => import("./tabs/ManagerRunsTab"));
const PnlTab = lazy(() => import("./tabs/PnlTab"));
const DividendsTab = lazy(() => import("./tabs/DividendsTab"));
const TradesTab = lazy(() => import("./tabs/TradesTab"));

/**
 * What a host overrides to make this view its own. Everything has a working
 * default — a fund passes only what differs from the personal portfolio.
 */
export interface PortfolioTemplateConfig {
  /** The kicker above the portfolio title. */
  kicker: string;
  /** Tabs offered in the rail, by id (unknown ids are ignored). */
  tabs: string[];
  /** The manager row: off for a book nobody assists, renamed per desk. */
  manager: boolean;
  managerLabel: string;
  /** Page actions — a read-only fund surface hides Add. */
  reports: boolean;
  add: boolean;
}

export const defaultPortfolioConfig: PortfolioTemplateConfig = {
  kicker: "Portfolio",
  tabs: TABS.map((t) => t.id),
  manager: true,
  managerLabel: "Portfolio assistant",
  reports: true,
  add: true,
};

export default function PortfolioWorkspace({ config }: { config?: Partial<PortfolioTemplateConfig> } = {}) {
  const cfg: PortfolioTemplateConfig = { ...defaultPortfolioConfig, ...config };
  const { portfolios, active, loading, error, select, create, rename, remove, save: persist } = usePortfolios();
  const [sp, setSp] = useSearchParams();
  const tab = normalizeTab(sp.get("tab"));
  const [addTradeOpen, setAddTradeOpen] = useState(false);
  const [addDividendOpen, setAddDividendOpen] = useState(false);
  const [addCashflowOpen, setAddCashflowOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [uploadsOpen, setUploadsOpen] = useState(false);
  /** Inline rename: null = not editing, otherwise the draft title. */
  const [nameDraft, setNameDraft] = useState<string | null>(null);

  const startRename = () => setNameDraft(active?.name ?? "");
  const commitRename = async () => {
    const name = (nameDraft ?? "").trim();
    setNameDraft(null);
    if (!active || !name || name === active.name) return;
    await guard(() => rename(active.id, name), "Portfolio renamed");
  };

  // One currency switch for the whole app: the navbar's market decides what
  // this page shows (India → INR, US → USD). The book's own currency keeps
  // driving the price feed — only the display follows the region. The write
  // is module-level because one page shows one portfolio.
  const [region] = useMarketRegion();
  const portCcy: DisplayCurrency = active?.data.currency ?? "INR";
  const disp: DisplayCurrency = region === "in" ? "INR" : "USD";
  setDisplayCurrency(disp);

  // Each symbol's native currency: its trades' explicit currency, else the
  // portfolio's. Special price feeds (mf/gold/accrual) price in INR.
  const nativeCcy = useMemo(() => {
    const m: Record<string, "INR" | "USD"> = {};
    if (!active) return m;
    for (const t of active.data.trades) m[t.symbol] = t.currency ?? portCcy;
    for (const s of Object.keys(active.data.priceSources ?? {})) m[s] = "INR";
    return m;
  }, [active, portCcy]);

  // Rates are needed before any converted number may render: a cross-currency
  // trade, or the region pointing away from the portfolio's own currency.
  const fxNeeded = !!active && (disp !== portCcy || active.data.trades.some((t) => t.currency && t.currency !== disp));
  // Start the series fetch the moment the shell mounts rather than after the
  // portfolio payload lands — the request takes seconds on a cold CDN, and
  // the gate below would otherwise pay for portfolio-load and rates in
  // series. loadFx dedupes, so this and the effect below share one request.
  useEffect(() => {
    void Promise.resolve()
      .then(() => loadFx())
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (fxNeeded) loadFx().catch(() => undefined);
  }, [fxNeeded]);

  const symbols = useMemo(() => {
    if (!active) return [];
    const bench = active.data.benchmarks.map((b) => b.symbol);
    return [...new Set([...active.data.trades.map((t) => t.symbol), ...bench])];
  }, [active]);
  // US listings must not get the `.NS` suffix an INR portfolio needs.
  const priceSource = portCcy === "USD" ? "" : "nse";
  const conv = useMemo(() => ({ ccy: nativeCcy, display: disp }), [nativeCcy, disp]);
  const { series, loading: pricesLoading } = usePriceSeries(symbols, active?.data.priceSources, "5y", priceSource, conv);

  // Option positions price from their real chain mid (options.ts) — contract
  // symbols have no candle feed, so these two points are their whole series.
  const optionTerms = useMemo(() => {
    if (!active) return [];
    const bySym = new Map<string, OptionTerms>();
    for (const t of active.data.trades) {
      if (t.kind !== "option") continue;
      bySym.set(t.symbol, {
        symbol: t.symbol,
        underlying: t.underlying,
        strike: t.strike,
        expiry: t.expiry,
        optionSide: t.optionSide,
        currency: t.currency ?? portCcy,
      });
    }
    return [...bySym.values()];
  }, [active, portCcy]);
  const optSeries = useOptionPrices(optionTerms);
  const mergedSeries = useMemo(() => ({ ...series, ...optSeries }), [series, optSeries]);
  const summary = useMemo(() => (active ? buildSummary(active.data, mergedSeries) : null), [active, mergedSeries, disp]);

  /**
   * Full-payload save that also writes the facts sheet the manager chat
   * reads (every child already takes `save`, so the sheet lands on any edit
   * — rename, trade, manager pick — with no call-site changes).
   * ponytail: a symbol priced moments after this save lands in the sheet
   * only on the next save, once usePriceSeries has refetched it.
   */
  const save = (data: PortfolioRow["data"]) =>
    persist({ ...data, facts: buildFacts(data, buildSummary(data, mergedSeries)) });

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
    downloadRows("holdings.csv", [
      ["Holding", "Symbol", "Kind", "Currency", "Qty", "Avg cost", "Invested", "Price", "Value", "P&L", "P&L %", "Weight %", "Term"],
      ...summary.holdings.map((h) => [h.name, h.symbol, h.kind, h.currency ?? portCcy, h.qty, h.avgCost, h.invested, h.price ?? "", h.value, h.pnl, h.pnlPct, h.weight * 100, h.term]),
    ]);
  };

  const exportTrades = () => {
    if (!active) return;
    downloadRows("trades.csv", [
      ["Date", "Side", "Holding", "Symbol", "Kind", "Currency", "Qty", "Price", "Value", "Source", "Charges"],
      ...active.data.trades.map((t) => [t.date, t.side, t.name, t.symbol, t.kind, t.currency ?? portCcy, t.qty, t.price, t.qty * t.price, t.source, t.charges ?? 0]),
    ]);
  };

  if (loading) {
    return (
      <div className="pf" aria-busy="true">
        <div className="pf-head">
          <Loading label="Loading portfolio…" />
        </div>
        <div className="pf-kpis">
          <div className="pf-kpi-lead">
            <div className="pf-skel" style={{ width: 90 }} />
            <div className="pf-skel" style={{ width: 150, height: 38, marginTop: 10 }} />
          </div>
          <div className="pf-kpi-stats">
            {[0, 1, 2].map((i) => (
              <div className="pf-kpi-stat" key={i}>
                <div className="pf-skel" style={{ width: 70 }} />
                <div className="pf-skel" style={{ width: 92, height: 22, marginTop: 8 }} />
              </div>
            ))}
          </div>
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

  // Cross-currency render waiting on rates — never show a number in the
  // wrong unit while frankfurter is still loading.
  if (active && fxNeeded && !fxReady()) {
    return (
      <div className="pf" aria-busy="true">
        <div className="pf-head">
          <Loading label="Loading exchange rates…" />
        </div>
      </div>
    );
  }

  if (!active || !summary) {
    return (
      <div className="pf">
        <header className="pf-head">
          <div>
            <span className="pf-kicker">{cfg.kicker}</span>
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

  // The range in full for the tooltip, and as a span ("2y 9m 7d") on the
  // pill itself — the reader wants how long, not two dates they can read
  // off the chart.
  const rangeFull =
    summary.dateFrom && summary.dateTo ? `${fmtDate(summary.dateFrom)} to ${fmtDate(summary.dateTo)}` : "";
  const rangeShort = rangeFull ? fmtSpan(summary.dateFrom!, summary.dateTo!) : "No trades yet";

  return (
    <Tooltip.Provider delayDuration={250}>
    <div className="pf">
      <header className="pf-head">
        <div className="pf-head-id">
          <h1 className="sr-only">Portfolios</h1>
          <div className="flex min-w-0 items-center gap-1">
            {/* The portfolio's mark — the same one the chat panel wears,
                sized to the title it sits beside. */}
            <PortfolioAvatar seed={active.id} size={34} />
            {nameDraft !== null ? (
              <input
                className="pf-rename-input"
                autoFocus
                aria-label="Portfolio name"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={() => void commitRename()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void commitRename();
                  if (e.key === "Escape") setNameDraft(null);
                }}
              />
            ) : (
              <>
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
                    <DropdownMenuItem onSelect={startRename}>
                      <Pencil size={14} aria-hidden="true" /> Rename…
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
                {/* The name itself is the affordance: click the pencil (or the
                    title's twin below) to retitle — renames ripple through the
                    app, including the past-research table's portfolio rows. */}
                <button type="button" className="pf-rename-btn" aria-label="Rename portfolio" onClick={startRename}>
                  <Pencil size={13} aria-hidden="true" />
                </button>
              </>
            )}
          </div>
          {/* How long the book has run — the full dates live in the tip. */}
          {rangeFull ? (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <span className="pf-date" tabIndex={0} aria-label={`${rangeShort} — ${rangeFull}`}>
                  <Calendar size={13} aria-hidden="true" />
                  {rangeShort}
                </span>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content side="bottom" sideOffset={6} className="pf-tip">
                  {rangeFull}
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          ) : (
            <span className="pf-date">
              <Calendar size={13} aria-hidden="true" />
              {rangeShort}
            </span>
          )}
        </div>

        <div className="pf-head-actions">
          {/* One line — the page actions. Currency follows the navbar's
              market, and the FX source itself is a listing in that panel's
              About-data list, not a button on this page. */}
          <div className="pf-controls">
            {cfg.reports ? (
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
            ) : null}

            {cfg.add ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="pf-btn primary" aria-label="Add">
                  <Plus size={14} aria-hidden="true" /> Add <ChevronDown size={13} aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="pf-add-menu">
                <DropdownMenuItem className="pf-menu-two" onSelect={() => setImportOpen(true)}>
                  <Upload size={15} aria-hidden="true" />
                  <span>
                    <b>Upload tradebook or drop files</b>
                    <small>Broker export or our template</small>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem className="pf-menu-two" onSelect={() => setAddTradeOpen(true)}>
                  <Plus size={15} aria-hidden="true" />
                  <span>
                    <b>Add a trade or asset</b>
                    <small>Stocks, ETFs, funds and options</small>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem className="pf-menu-two" onSelect={() => setAddDividendOpen(true)}>
                  <Download size={15} aria-hidden="true" />
                  <span>
                    <b>Add dividend</b>
                    <small>Record date, shares and amount per share</small>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem className="pf-menu-two" onSelect={() => setAddCashflowOpen(true)}>
                  <Wallet size={15} aria-hidden="true" />
                  <span>
                    <b>Add deposit or withdrawal</b>
                    <small>Keeps cash and buying power accurate</small>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem className="pf-menu-two" onSelect={() => setUploadsOpen(true)}>
                  <History size={15} aria-hidden="true" />
                  <span>
                    <b>Previous uploads</b>
                    <small>See your files, remove one with its trades</small>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setHelpOpen(true)}>How to export from your broker</DropdownMenuItem>
                <DropdownMenuItem onSelect={downloadTemplate}>Download template</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            ) : null}
          </div>
        </div>
      </header>

      <KpiBar
        summary={summary}
        right={cfg.manager ? <PortfolioManager active={active} save={save} label={cfg.managerLabel} /> : undefined}
      />

      <nav className="pf-rail" role="tablist" aria-label="Portfolio sections">
        {TABS.filter((t) => cfg.tabs.includes(t.id)).map((t) => (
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
          {tab === "overview" && <OverviewTab summary={summary} data={active.data} series={series} loading={pricesLoading} save={save} ccy={nativeCcy} />}
          {tab === "holdings" && <HoldingsTab summary={summary} />}
          {tab === "analytics" && <AnalyticsTab summary={summary} data={active.data} loading={pricesLoading} />}
          {tab === "fundamentals" && (
            <FundamentalsTab summary={summary} symbols={symbols} source={priceSource} ccy={nativeCcy} />
          )}
          {tab === "technical" && <TechnicalTab summary={summary} />}
          {tab === "manager" && <ManagerRunsTab active={active} />}
          {tab === "pnl" && <PnlTab summary={summary} data={active.data} />}
          {tab === "dividends" && <DividendsTab summary={summary} data={active.data} onAdd={() => setAddDividendOpen(true)} />}
          {tab === "trades" && <TradesTab summary={summary} data={active.data} save={save} onAdd={() => setAddTradeOpen(true)} />}
        </Suspense>
      </div>

      {/* Add dialogs mount here so the +Add menu works from any tab. */}
      <AddTradeDialog open={addTradeOpen} onOpenChange={setAddTradeOpen} data={active.data} save={save} />
      <AddDividendDialog open={addDividendOpen} onOpenChange={setAddDividendOpen} data={active.data} save={save} />
      <AddCashflowDialog open={addCashflowOpen} onOpenChange={setAddCashflowOpen} data={active.data} save={save} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} data={active.data} save={save} />
      <BrokerHelpDialog open={helpOpen} onOpenChange={setHelpOpen} onUpload={() => setImportOpen(true)} />
      <UploadsDialog open={uploadsOpen} onOpenChange={setUploadsOpen} data={active.data} save={save} />
    </div>
    </Tooltip.Provider>
  );
}

// Imported late to keep the shell's first paint small.
import AddTradeDialog from "./AddTradeDialog";
import AddDividendDialog from "./AddDividendDialog";
import AddCashflowDialog from "./AddCashflowDialog";
import ImportDialog, { BrokerHelpDialog, UploadsDialog, downloadTemplate } from "./ImportDialog";

/** The same view under its template name — what an agent-managed fund mounts. */
export { PortfolioWorkspace as PortfolioTemplate };
