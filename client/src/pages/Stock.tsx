/**
 * Stock — /stock/:symbol — the ticker's page.
 *
 * Two columns: the agent runs for this stock on the left (one review card per
 * agent — its mark, name, rating stars and a re-fire button, the rail the
 * reference calls Agent's Consensus, as reviews or a radar behind one toggle), the TradingView
 * block on the right (symbol overview over fundamental data). Under both,
 * the Peers card — the group this stock sits in, toggled across taxonomy
 * levels, every constituent one single-ticker tile.
 */
import { useEffect, useMemo, useState, useCallback, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowUpRight, CalendarClock, Cloud, Loader2, Play, RotateCw, X } from "lucide-react";
import { Tooltip } from "radix-ui";
import { API_BASE, AnalysisService, AgentService, type AgentCardSummary } from "@/db";
import { toaster } from "@/compat/ui";
import { useColorMode } from "@/components/ui/color-mode";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { verdictInk } from "@/lib/analysisFormat";
import VerdictStars from "@/components/VerdictStars";
import { skillLabel, runSkillIds, useSkillIndex } from "@/lib/skillLinks";
import AgentIcon from "@/components/shared/AgentIcon";
import PluginAvatar from "@/components/shared/PluginAvatar";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";
import { MarketChart, type MarketRow } from "@/components/builder/MarketChart";
import PeersCard from "@/components/PeersCard";
import { NewRunPanel } from "@/pages/Analysis";
import { fetchFeed } from "@/lib/feed";
// The watchlist's own radar + format switch, reused: same verdict bands,
// same axes, one control that picks between them.
import { RadarCell, ViewToggle } from "@/components/WatchlistPanel";

/** A run the server still owns — no verdict yet, just progress. */
const LIVE_STATUS = new Set(["PENDING", "RUNNING"]);

function timeAgo(dateStr?: string): string {
    if (!dateStr) return "";
    const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(dateStr).toLocaleDateString();
}

/** Icon-only control: its name on an instant hover popup — the home rail's
 *  radix Tooltip (delayDuration 0) pattern. */
function IconTip({ label, trigger }: { label: string; trigger: ReactNode }) {
    return (
        <Tooltip.Root>
            <Tooltip.Trigger asChild>{trigger}</Tooltip.Trigger>
            <Tooltip.Portal>
                <Tooltip.Content
                    sideOffset={6}
                    style={{
                        background: "var(--surface-inverse)",
                        color: "var(--ink-inverse-primary)",
                        fontSize: "var(--text-caption)",
                        padding: "5px 8px",
                        borderRadius: 4,
                        zIndex: 60,
                    }}
                >
                    {label}
                </Tooltip.Content>
            </Tooltip.Portal>
        </Tooltip.Root>
    );
}

/** Hover fill via arbitrary property, not hover:bg-* — index.css has a global
 *  `[class*="hover:bg"] { background: transparent !important }` that kills
 *  every hover:bg utility. */
const ICON_BTN =
    "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]";

export default function Stock() {
    const { symbol: rawSymbol = "" } = useParams();
    // Yahoo's listing suffix (.NS/.BO) never leaves the Yahoo boundary — a
    // URL carrying one is a leak from an older feed. The source param holds
    // the exchange; this page re-suffixes per destination (Yahoo via the
    // API, TradingView via its own prefixes).
    const symbol = rawSymbol.replace(/\.(NS|BO)$/, "");
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const source = params.get("source") || "";

    const [runs, setRuns] = useState<{ key: string; rows: any[] } | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);
    /** Review cards or radar — the two formats the runs below render in.
     *  Radar first: the consensus read is the rail's own headline. */
    const [view, setView] = useState<"table" | "radar">("radar");
    /** The new-run dialog — the Runs page's own form, opened over this page. */
    const [newRunOpen, setNewRunOpen] = useState(false);

    // Agent cards — the row's icon + name ride on these; a run with no card
    // keeps its plugin chip and skill label instead.
    const [agentCards, setAgentCards] = useState<AgentCardSummary[]>([]);
    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => { if (alive) setAgentCards(Array.isArray(all) ? all : []); })
            .catch(() => { /* rows fall back to plugin/skill identity */ });
        return () => { alive = false; };
    }, []);

    /** The cloud feed's card for this ticker — the weekly run that named it
     *  an opportunity. Public anon-key read; no card → no note. */
    const [cloud, setCloud] = useState<{ runId: string; created_at: string } | null>(null);
    useEffect(() => {
        let alive = true;
        fetchFeed()
            .then(({ cards }) => {
                if (!alive) return;
                const hit = cards.find(
                    (c) => c.kind === "stock" && String(c.symbol || "").toUpperCase() === symbol.toUpperCase(),
                );
                setCloud(hit?.payload?.run_id ? { runId: String(hit.payload.run_id), created_at: hit.created_at } : null);
            })
            .catch(() => {
                if (alive) setCloud(null);
            });
        return () => {
            alive = false;
        };
    }, [symbol]);

    // Only saved runs in the analysis DB are shown here — nothing is seeded.
    const loadRuns = useCallback(() => {
        const key = `${symbol}|${source}`;
        AnalysisService.listAnalyses()
            .then((rows) => setRuns({ key, rows: Array.isArray(rows) ? rows : [] }))
            .catch(() => setRuns({ key, rows: [] }));
    }, [symbol, source]);
    useEffect(() => {
        loadRuns();
    }, [loadRuns]);

    // Latest real run per agent for this ticker, newest first.
    const skillIdx = useSkillIndex();
    /** The card a run rides: agent_id first, then the stored agent name. */
    const cardFor = (r: any): AgentCardSummary | undefined =>
        (r?.agent_id && agentCards.find((a) => a.id === r.agent_id)) ||
        (r?.agent_name && agentCards.find((a) => a.name === r.agent_name)) ||
        undefined;
    /** What the row calls it: the agent card's name, then the run's own
     *  agent label, else the skills — one identity per row, whatever the
     *  run carries. The skills are a fallback, never the name. */
    const nameFor = (r: any): string => {
        const ids = runSkillIds(r);
        return cardFor(r)?.name
            || r?.agent_name
            || r?.agent
            || skillLabel(ids, skillIdx, "Knowledge");
    };
    const agentRuns = (runs?.key === `${symbol}|${source}` ? runs.rows : [])
        .filter((r) => r.symbol === symbol
            && (!source || !r.source || String(r.source).toUpperCase() === source.toUpperCase()))
        .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
    const seenAgents = new Set<string>();
    const visibleRuns = agentRuns.filter((r) => {
        // One card per agent (fallback: the legacy agent label).
        const name = nameFor(r);
        if (seenAgents.has(name)) return false;
        seenAgents.add(name);
        return true;
    });

    // A run still in flight has no verdict — its row reads "Running" with a
    // spinner until the server settles it, so the list keeps refreshing
    // while any row here is live.
    const hasLiveRun = agentRuns.some((r) => LIVE_STATUS.has(String(r.status || "").toUpperCase()));
    /** Newest run per agent that actually finished — where the agent's own
     *  radar axis leads while a newer run is still in flight. */
    const doneRunIds = new Map<string, string>();
    for (const r of agentRuns) {
        if (LIVE_STATUS.has(String(r.status || "").toUpperCase())) continue;
        const n = nameFor(r);
        if (!doneRunIds.has(n)) doneRunIds.set(n, r.id || r.analysis_id || "");
    }
    useEffect(() => {
        if (!hasLiveRun) return;
        const t = setInterval(loadRuns, 4000);
        return () => clearInterval(t);
    }, [hasLiveRun, loadRuns]);

    /** The radar's axes: one per visible agent, its verdict the level. */
    const radarAgents = visibleRuns.map((r) => ({
        agent: nameFor(r),
        verdict: r.verdict || r.status || undefined,
        status: r.status ?? undefined,
        when: timeAgo(r.created_at),
        runId: r.id || r.analysis_id,
        // Newest run that actually FINISHED: the axis's own click leads
        // there while a newer run is still researching.
        doneRunId: doneRunIds.get(nameFor(r)) || undefined,
        pluginIds: Array.isArray(r.plugin_ids) ? (r.plugin_ids as string[]) : undefined,
        skills: runSkillIds(r),
    }));
    /** Each axis wears its agent's mark, same as the watchlist's radar. */
    const agentIcons = useMemo(
        () => Object.fromEntries(agentCards.map((a) => [a.name, a.icon || ""])),
        [agentCards],
    );

    /** Re-fire this run's own config (plugins + skills) on this symbol. */
    const runAgain = async (r: any, ids: string[], pluginIds: string[], label: string) => {
        if (busyId) return;
        setBusyId(r.id || r.analysis_id || label);
        try {
            const res = await AnalysisService.runAnalysis({
                symbol: r.symbol || symbol,
                source: String(r.source || source || "SEC").toUpperCase(),
                share_name: r.share_name || r.name || symbol,
                plugin_ids: pluginIds,
                ...(ids.length ? { skills: ids } : {}),
                ...(r.model ? { model: r.model } : {}),
            });
            toaster.create({ title: "Run started", description: `${r.symbol || symbol} · ${label}`, type: "success" });
            navigate(`/research/${res.id}`);
        } catch (e) {
            const err = e as { message?: string; response?: { data?: { error?: string } } };
            toaster.create({
                title: "Couldn’t start the run",
                description: err?.response?.data?.error || err?.message,
                type: "error",
            });
        } finally {
            setBusyId(null);
        }
    };

    // TradingView symbol. US sources stay bare (no US: prefix exists);
    // NSE/BSE get their exchange prefix.
    const src = source.toUpperCase();
    const detailSym = src === "NSE" || src === "BSE" ? `${src}:${symbol}` : symbol;
    // ponytail: TradingView doesn’t license NSE chart data to widgets (the
    // "only available on TradingView" ghost) — BSE mirrors the same companies.
    // Ceiling: NSE-only listings get no chart; flip to NSE if TV opens rights.
    const chartSym = src === "NSE" ? `BSE:${symbol}` : detailSym;
    // Both embeds paint their own panel; point it at our canvas token so it
    // matches in both themes (docs trick: their dark default is #0f0f0f, our
    // page's own color). Re-read on a theme flip — the widget re-injects with
    // this config, so a stale value would leave the panel on the old ground.
    const { colorMode } = useColorMode();
    const canvas = useMemo(
        () => getComputedStyle(document.documentElement).getPropertyValue("--surface-canvas").trim(),
        [colorMode],
    );

    // TradingView charts NSE on its own site only — an embed ghosts it — so an
    // NSE source reads its BSE twin. A few tickers have no BSE twin at all (BSE
    // Ltd: NSE:BSE exists, BSE:BSE does not) and the widget answers those with
    // "Invalid symbol". Ask the scanner which one it knows; when it has none,
    // draw our own price line instead of that panel. Bare symbols (US) are left
    // alone — TV resolves those without a prefix. The symbol rides along so a
    // stale verdict can never be read as this one's.
    const [tv, setTv] = useState<{ sym: string; ok: boolean }>({ sym: "", ok: true });
    const tvMissing = tv.sym === chartSym && !tv.ok;
    const [fallback, setFallback] = useState<MarketRow[] | "unavailable" | null>(null);
    useEffect(() => {
        let alive = true;
        setFallback(null);
        if (!chartSym.includes(":")) {
            setTv({ sym: chartSym, ok: true });
            return;
        }
        (async () => {
            try {
                const r = await fetch(
                    `https://scanner.tradingview.com/symbol?symbol=${encodeURIComponent(chartSym)}&fields=close&no_404=false`,
                );
                if (alive) setTv({ sym: chartSym, ok: r.ok });
            } catch {
                /* scanner unreachable — the widget is the better guess */
                if (alive) setTv({ sym: chartSym, ok: true });
            }
        })();
        return () => { alive = false; };
    }, [chartSym]);

    // The fallback's own price line — the same /market/chart the tab title
    // quotes, a year of daily closes.
    useEffect(() => {
        if (!tvMissing) return;
        let alive = true;
        (async () => {
            try {
                const res = await fetch(
                    `${API_BASE}/market/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d&source=${encodeURIComponent(source)}`,
                    { cache: "no-store" },
                );
                if (!res.ok) throw new Error("chart");
                const d = (await res.json()) as { closes?: number[]; timestamps?: number[] };
                const ts = d.timestamps || [];
                const closes = d.closes || [];
                const rows: MarketRow[] = [];
                for (let i = 0; i < ts.length; i++) {
                    const c = closes[i];
                    if (typeof c === "number") rows.push({ date: new Date(ts[i] * 1000).toISOString().slice(0, 10), close: c });
                }
                if (alive) setFallback(rows.length > 1 ? rows : "unavailable");
            } catch {
                if (alive) setFallback("unavailable");
            }
        })();
        return () => { alive = false; };
    }, [tvMissing, symbol, source]);

    // The tab quotes this ticker — "KEI -1.66% ₹3,641.60" — so a glance at a
    // backgrounded tab reads the price. Same 1d chart the watchlist's Last/Chg
    // columns use (server caches 60s); until it lands the tab carries the symbol.
    useEffect(() => {
        let alive = true;
        document.title = `${symbol} | Relativity`;
        (async () => {
            try {
                const res = await fetch(
                    `${API_BASE}/market/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m&source=${encodeURIComponent(source)}`,
                    { cache: "no-store" },
                );
                if (!res.ok) return;
                const d = (await res.json()) as { closes?: number[]; previous_close?: number | null };
                const closes = Array.isArray(d.closes) ? d.closes : [];
                const last = closes[closes.length - 1];
                const prev = typeof d.previous_close === "number" ? d.previous_close : null;
                if (!alive || !last) return;
                // NSE/BSE quote in ₹, everything else in $ — the instrument's
                // own currency, same rule as the watchlist.
                const inr = ["NSE", "BSE"].includes(source.toUpperCase());
                const price = `${inr ? "₹" : "$"}${last.toLocaleString(inr ? "en-IN" : "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                const change = prev ? ((last - prev) / prev) * 100 : null;
                const pct = change === null ? "" : ` ${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;
                document.title = `${symbol}${pct} ${price}`;
            } catch {
                /* no quote: the symbol-only title stands */
            }
        })();
        return () => { alive = false; };
    }, [symbol, source]);

    const q = encodeURIComponent(symbol);
    const srcQ = encodeURIComponent(source);
    const newScheduleTo = `/workspace/agents?tab=schedule&symbol=${q}&source=${srcQ}`;
    const allRunsTo = `/research?q=${q}`;

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-16 text-[var(--ink-primary)]">
            <section className="pt-8">
                <h1 className="sr-only">{symbol}</h1>
                <div className="grid gap-5 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
                    {/* TradingView block — the page's hero: chart over the
                        fundamentals table. First in the DOM, so a phone gets
                        the price before the runs; second column on desktop. */}
                    <div className="flex min-w-0 flex-col gap-5 lg:col-start-2 lg:row-start-1">
                        {/* No BSE twin on TradingView → the widget would only
                            say "Invalid symbol"; draw the price line we do
                            have instead. Same 400px slot, same left edge. */}
                        {tvMissing ? (
                            fallback === null ? (
                                <div className="flex h-[400px] items-center justify-center rounded-[8px] border border-[var(--hairline)] font-app-body text-label text-[var(--ink-tertiary)]">
                                    Loading chart…
                                </div>
                            ) : fallback === "unavailable" ? (
                                <div className="flex h-[400px] items-center justify-center rounded-[8px] border border-[var(--hairline)] font-app-body text-label text-[var(--ink-tertiary)]">
                                    No chart for {symbol}
                                </div>
                            ) : (
                                <MarketChart data={fallback} variant="line" height={400} title={`${symbol} — 1 year daily close`} />
                            )
                        ) : (
                            <TvWidget
                                src={EMBED("symbol-overview")}
                                config={{
                                    symbols: [[symbol, `${chartSym}|1D`]],
                                    chartOnly: false,
                                    autosize: true,
                                    // OHLC card follows the cursor — off ("0") by
                                    // default in this widget.
                                    valuesTracking: "1",
                                    // Widget panel = our canvas color in both
                                    // themes; TvWidget covers TV's own 1px frame
                                    // with the same color, so no card edge shows.
                                    backgroundColor: canvas || undefined,
                                    // Range buttons: 1D 1W 1M 3M 6M 1Y 5Y All.
                                    // Daily pipes so EOD-only symbols (BSE) get
                                    // the short ranges too — intraday intervals
                                    // (docs' 1m|30) hide them on EOD data.
                                    dateRanges: ["1d|1", "1w|1D", "1m|1D", "3m|1D", "6m|1D", "12m|1D", "60m|1W", "all|1M"],
                                }}
                                className="h-[400px]"
                            />
                        )}
                        {/* Fundamentals: TV's Financials panel — valuation,
                            price history, the numbers behind the chart. Panel
                            color matches the chart's (canvas token). */}
                        <TvWidget
                            src={EMBED("financials")}
                            config={{ symbol: detailSym, backgroundColor: canvas || undefined }}
                            className="h-[480px]"
                        />
                    </div>

                    {/* Left: only real runs from the analysis DB, stacked. */}
                    <aside className="min-w-0 lg:col-start-1 lg:row-start-1">
                        {/* One provider for every icon popup on this rail
                            (header actions + each card's "Start a new run"). */}
                        <Tooltip.Provider delayDuration={0}>
                        {/* One panel for the whole rail, as tall as its
                            column: the header (count chip + the three
                            actions), the review cards, and the room the runs
                            have not filled yet — no void beside the widgets. */}
                        <div className="card-shadow flex h-full flex-col rounded-[8px] bg-[var(--surface-floating)] p-3">
                        <div className="flex items-center justify-between gap-3 px-1">
                            <h2 className="flex min-w-0 items-center gap-2 font-app-body text-body font-normal text-[var(--ink-primary)]">
                                Agent runs
                                <span
                                    aria-hidden="true"
                                    className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)] font-app-body text-micro font-normal tabular-nums text-[var(--accent-primary)]"
                                >
                                    {visibleRuns.length}
                                </span>
                                <span className="sr-only">{visibleRuns.length} runs</span>
                            </h2>
                            <span className="flex shrink-0 items-center gap-1.5">
                                {/* The format switch — same pill bar the
                                    watchlist uses, so both lists read
                                    one control. */}
                                {visibleRuns.length > 0 && (
                                    <ViewToggle view={view} onView={setView} label="Agent runs view" />
                                )}
                                <span className="flex shrink-0 items-center gap-0.5">
                                    <IconTip
                                        label="New run"
                                        trigger={
                                            // Opens the Runs page's own form
                                            // over this ticker — no detour to
                                            // /new-run and back.
                                            <button
                                                type="button"
                                                aria-label="New run"
                                                onClick={() => setNewRunOpen(true)}
                                                className={ICON_BTN}
                                            >
                                                <Play size={16} aria-hidden />
                                            </button>
                                        }
                                    />
                                    <IconTip
                                        label="New scheduled run"
                                        trigger={
                                            <Link to={newScheduleTo} aria-label="New scheduled run" className={ICON_BTN}>
                                                <CalendarClock size={16} aria-hidden />
                                            </Link>
                                        }
                                    />
                                    <IconTip
                                        label="View all runs"
                                        trigger={
                                            <Link to={allRunsTo} aria-label="View all runs" className={ICON_BTN}>
                                                <ArrowUpRight size={16} aria-hidden />
                                            </Link>
                                        }
                                    />
                                </span>
                            </span>
                        </div>

                        <div className="mt-2 flex flex-col gap-1">
                            {visibleRuns.length === 0 ? (
                                <p className="px-1 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                                    {runs == null ? "" : `No runs for ${symbol} yet.`}
                                </p>
                            ) : view === "radar" ? (
                                /* One axis per agent — its verdict sets the
                                   level, the tint the consensus. */
                                <div className="px-1">
                                    <RadarCell agents={radarAgents} agentIcons={agentIcons} />
                                </div>
                            ) : (
                            <ul className="flex flex-col" aria-label="Agent runs">
                                {visibleRuns.map((r) => {
                                    const ids = runSkillIds(r);
                                    const card = cardFor(r);
                                    const agent = nameFor(r);
                                    const verdict = r.verdict || r.status || "Run";
                                    const runId = r.id || r.analysis_id;
                                    // What we can re-fire: the run's own plugins,
                                    // plus the plugins that own its skills.
                                    const pluginIds = [...new Set([
                                        ...(Array.isArray(r.plugin_ids) ? (r.plugin_ids as string[]) : []),
                                        ...ids.map((id) => skillIdx.get(id)?.pluginId).filter((x): x is string => !!x),
                                    ])];
                                    const busy = busyId === (runId || agent);
                                    const live = LIVE_STATUS.has(String(r.status || "").toUpperCase());
                                    const to = runId ? `/research/${runId}` : "/research";
                                    return (
                                        <li
                                            key={runId || agent}
                                            onClick={() => navigate(to)}
                                            className="group cursor-pointer border-b border-[var(--hairline)] px-1 py-3 last:border-b-0"
                                        >
                                            {/* The agent, by its mark at review
                                                size and its name — the name is
                                                the whole card's link into the run. */}
                                            <Link
                                                to={to}
                                                data-solid=""
                                                onClick={(e) => e.stopPropagation()}
                                                className="flex min-w-0 items-center gap-3 rounded-[8px] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                                            >
                                                {card ? (
                                                    <AgentIcon name={card.name} icon={card.icon} size={44} />
                                                ) : (
                                                    <PluginAvatar plugin={r.plugin_ids?.[0] || agent} size={44} />
                                                )}
                                                <span className="min-w-0 truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                    {agent}
                                                </span>
                                            </Link>
                                            {/* The rating — the run's own read,
                                                in the band's own ink. */}
                                            {live ? (
                                                /* Still in flight: no verdict yet, so the
                                                   card says Running over the spinner. */
                                                <span className="mt-2 flex items-center gap-1.5 font-app-body text-body font-normal text-[var(--ink-secondary)]">
                                                    <Loader2
                                                        size={15}
                                                        aria-hidden
                                                        className="shrink-0 animate-spin text-[var(--accent-primary)]"
                                                    />
                                                    Running
                                                </span>
                                            ) : (
                                            <span
                                                className="mt-2 flex flex-col items-start gap-1.5"
                                                style={{ color: verdictInk(verdict) ?? "var(--ink-tertiary)" }}
                                            >
                                                <span className="font-app-body text-[22px] leading-none font-normal">
                                                    {verdict}
                                                </span>
                                                <VerdictStars label={verdict} size={18} />
                                            </span>
                                            )}
                                            {/* Everything else the row carried:
                                                when it ran, and the re-fire as a
                                                real button (DESIGN.md med). */}
                                            <div className="mt-2.5 flex items-center justify-between gap-3">
                                                <span className="font-app-body text-label font-normal text-[var(--ink-tertiary)]">
                                                    {timeAgo(r.created_at)}
                                                </span>
                                                {pluginIds.length > 0 && (
                                                    <button
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            void runAgain(r, ids, pluginIds, agent);
                                                        }}
                                                        className="btn-med flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-3 font-app-body text-body-sm font-normal transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                    >
                                                        {busy ? (
                                                            <Loader2 size={14} aria-hidden className="animate-spin" />
                                                        ) : (
                                                            <RotateCw
                                                                size={14}
                                                                aria-hidden
                                                                className="transition-transform duration-150 ease-out group-hover:rotate-180"
                                                            />
                                                        )}
                                                        {busy ? "Running" : "Run again"}
                                                    </button>
                                                )}
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                            )}
                            {/* The cloud run that named this ticker an
                                opportunity — the note under the runs. */}
                            {cloud && (
                                <div className="mt-1 rounded-[8px] border border-[var(--hairline)] px-3 py-2.5">
                                    <p className="flex items-center gap-1.5 font-app-body text-label font-normal text-[var(--ink-secondary)]">
                                        <Cloud size={13} aria-hidden className="shrink-0 text-[var(--ink-tertiary)]" />
                                        Identified as an opportunity by the weekly cloud run · {timeAgo(cloud.created_at)}
                                    </p>
                                    <Link
                                        to={`/opportunities/run/${encodeURIComponent(cloud.runId)}`}
                                        className="mt-1.5 inline-flex items-center gap-1 font-app-body text-label font-normal text-[var(--accent-primary)] hover:underline"
                                    >
                                        Read more <ArrowUpRight size={13} aria-hidden />
                                    </Link>
                                </div>
                            )}
                        </div>
                        </div>
                        </Tooltip.Provider>
                    </aside>
                </div>

                {/* Peers — the taxonomy card under both columns. */}
                <PeersCard symbol={symbol} source={source} />
            </section>

            {/* New run over the ticker: the Runs page's own form, preselected
                with this symbol, started from here — the rail above keeps the
                run's Running row instead of sending the reader away. */}
            <Dialog open={newRunOpen} onOpenChange={setNewRunOpen}>
                <DialogContent showCloseButton={false} className="gap-0 bg-[var(--surface-floating)] p-0 sm:max-w-5xl">
                    <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] px-4 py-3">
                        <DialogTitle className="min-w-0 truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                            New run · {symbol}
                        </DialogTitle>
                        <DialogClose
                            aria-label="Close"
                            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                        >
                            <X size={16} aria-hidden />
                        </DialogClose>
                    </div>
                    <div className="max-h-[calc(100dvh-9rem)] overflow-y-auto p-3">
                        <NewRunPanel
                            preset={{ symbol, source }}
                            onStarted={() => {
                                setNewRunOpen(false);
                                toaster.create({ title: "Run started", description: symbol, type: "success" });
                                loadRuns();
                            }}
                        />
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
