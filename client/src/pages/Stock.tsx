/**
 * Stock — /stock/:symbol — the ticker's page.
 *
 * Two columns: the agent runs for this stock on the left (one card per
 * skill, the rail the reference calls Agent's Consensus), the TradingView
 * block on the right (symbol overview over fundamental data). Under both,
 * the Peers card — the group this stock sits in, toggled across taxonomy
 * levels, every constituent one single-ticker tile.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowUpRight, CalendarClock, Loader2, Play, RotateCw } from "lucide-react";
import { Tooltip } from "radix-ui";
import { AnalysisService } from "@/db";
import { toaster } from "@/compat/ui";
import { useColorMode } from "@/components/ui/color-mode";
import { verdictInk, badgeIcons } from "@/lib/analysisFormat";
import { SkillLinks, skillLabel, runSkillIds, useSkillIndex } from "@/lib/skillLinks";
import PluginAvatar from "@/components/shared/PluginAvatar";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";
import PeersCard from "@/components/PeersCard";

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
                        fontSize: "11.5px",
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
const HOVER_FILL = "hover:[background-color:color-mix(in_srgb,var(--ink-primary)_4%,transparent)]";
const ICON_BTN =
    "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]";

export default function Stock() {
    const { symbol = "" } = useParams();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const source = params.get("source") || "";

    const [runs, setRuns] = useState<{ key: string; rows: any[] } | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    // Only saved runs in the analysis DB are shown here — nothing is seeded.
    useEffect(() => {
        let alive = true;
        const key = `${symbol}|${source}`;
        AnalysisService.listAnalyses()
            .then((rows) => { if (alive) setRuns({ key, rows: Array.isArray(rows) ? rows : [] }); })
            .catch(() => { if (alive) setRuns({ key, rows: [] }); });
        return () => { alive = false; };
    }, [symbol, source]);

    // Latest real run per agent for this ticker, newest first.
    const skillIdx = useSkillIndex();
    const agentRuns = (runs?.key === `${symbol}|${source}` ? runs.rows : [])
        .filter((r) => r.symbol === symbol
            && (!source || !r.source || String(r.source).toUpperCase() === source.toUpperCase()))
        .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
    const seenAgents = new Set<string>();
    const visibleRuns = agentRuns.filter((r) => {
        // One card per skill (fallback: the legacy agent label).
        const ids = runSkillIds(r);
        const name = skillLabel(ids, skillIdx, r.agent_name || r.agent || "Knowledge");
        if (seenAgents.has(name)) return false;
        seenAgents.add(name);
        return true;
    });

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
            navigate(`/runs/${res.id}`);
        } catch (e) {
            const err = e as { message?: string; response?: { data?: { error?: string } } };
            toaster.create({
                title: "Couldn't start the run",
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
    // ponytail: TradingView doesn't license NSE chart data to widgets (the
    // "only available on TradingView" ghost) — BSE mirrors the same companies.
    // Ceiling: NSE-only listings get no chart; flip to NSE if TV opens rights.
    const chartSym = src === "NSE" ? `BSE:${symbol}` : detailSym;
    // The chart paints its own card bg (a navy that shows against the dark
    // canvas); point it at our canvas token so it matches in both themes —
    // same trick the widget docs use (their dark default is #0f0f0f, their
    // page's own color). Re-read on a theme flip: the widget re-injects with
    // this config, so a stale value would leave the panel on the old ground.
    const { colorMode } = useColorMode();
    const canvas = useMemo(
        () => getComputedStyle(document.documentElement).getPropertyValue("--surface-canvas").trim(),
        [colorMode],
    );

    const q = encodeURIComponent(symbol);
    const srcQ = encodeURIComponent(source);
    const newRunTo = `/new-run?symbol=${q}&source=${srcQ}`;
    const newScheduleTo = `/workspace/agents?tab=schedule&symbol=${q}&source=${srcQ}`;
    const allRunsTo = `/runs?q=${q}`;

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-16 text-[var(--ink-primary)]">
            <section className="pt-8">
                <h1 className="sr-only">{symbol}</h1>
                <div className="grid gap-5 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
                    {/* TradingView block — the page's hero: chart over the
                        fundamentals table. First in the DOM, so a phone gets
                        the price before the runs; second column on desktop. */}
                    <div className="flex min-w-0 flex-col gap-5 lg:col-start-2 lg:row-start-1">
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
                                // themes (docs trick: their dark default is
                                // #0f0f0f, their page's own color). NOT
                                // isTransparent — that flag makes this widget
                                // render light-on-dark broken.
                                backgroundColor: canvas || undefined,
                                // Range buttons: 1D 1W 1M 3M 6M 1Y 5Y All.
                                // Daily pipes so EOD-only symbols (BSE) get
                                // the short ranges too — intraday intervals
                                // (docs' 1m|30) hide them on EOD data.
                                dateRanges: ["1d|1", "1w|1D", "1m|1D", "3m|1D", "6m|1D", "12m|1D", "60m|1W", "all|1M"],
                            }}
                            className="h-[400px]"
                        />
                        {/* Fundamentals: TV's Financials panel — valuation,
                            price history, the numbers behind the chart. */}
                        <TvWidget
                            src={EMBED("financials")}
                            config={{ symbol: detailSym, isTransparent: false, colorTheme: colorMode === "dark" ? "dark" : "light" }}
                            className="h-[480px]"
                        />
                    </div>

                    {/* Left: only real runs from the analysis DB, stacked. */}
                    <aside className="min-w-0 lg:col-start-1 lg:row-start-1">
                        {/* One provider for every icon popup on this rail
                            (header actions + each card's "Run again"). */}
                        <Tooltip.Provider delayDuration={0}>
                        {/* One panel for the whole rail, as tall as its
                            column: the header (count chip + the three
                            actions), the rows, and the room the runs have
                            not filled yet — no void beside the widgets. */}
                        <div className="card-shadow flex h-full flex-col rounded-[8px] bg-[var(--surface-floating)] p-3">
                        <div className="flex items-center justify-between gap-3 px-1">
                            <h2 className="flex min-w-0 items-center gap-2 font-app-body text-[14px] font-normal text-[var(--ink-primary)]">
                                Agent runs
                                <span
                                    aria-hidden="true"
                                    className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)] font-app-body text-[10px] font-light tabular-nums text-[var(--accent-primary)]"
                                >
                                    {visibleRuns.length}
                                </span>
                                <span className="sr-only">{visibleRuns.length} runs</span>
                            </h2>
                            <span className="flex shrink-0 items-center gap-0.5">
                                <IconTip
                                    label="New run"
                                    trigger={
                                        <Link to={newRunTo} aria-label="New run" className={ICON_BTN}>
                                            <Play size={16} aria-hidden />
                                        </Link>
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
                        </div>

                        <div className="mt-2 flex flex-col gap-1">
                            {visibleRuns.length === 0 ? (
                                <p className="px-1 font-app-body text-[13px] font-normal text-[var(--ink-tertiary)]">
                                    {runs == null ? "" : `No runs for ${symbol} yet.`}
                                </p>
                            ) : visibleRuns.map((r) => {
                                const ids = runSkillIds(r);
                                const agent = skillLabel(ids, skillIdx, r.agent_name || r.agent || "Knowledge");
                                const verdict = r.verdict || r.status || "Run";
                                const runId = r.id || r.analysis_id;
                                const glyphs = badgeIcons(verdict);
                                // What we can re-fire: the row's own plugins,
                                // plus the plugins that own its skills.
                                const pluginIds = [...new Set([
                                    ...(Array.isArray(r.plugin_ids) ? (r.plugin_ids as string[]) : []),
                                    ...ids.map((id) => skillIdx.get(id)?.pluginId).filter((x): x is string => !!x),
                                ])];
                                const busy = busyId === (runId || agent);
                                return (
                                    <Link
                                        key={runId || agent}
                                        to={runId ? `/runs/${runId}` : "/runs"}
                                        data-solid=""
                                        className={`flex items-center gap-3 rounded-[8px] px-2 py-2 transition-colors ${HOVER_FILL} focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]`}
                                    >
                                        <PluginAvatar plugin={r.plugin_ids?.[0] || agent} size={40} />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate font-[family-name:var(--font-display)] text-[19px] leading-tight font-normal text-[var(--ink-primary)]">
                                                <SkillLinks ids={ids} fallback={agent} />
                                            </span>
                                            {/* Meta line: when it ran, then the
                                                verdict as a tinted word with
                                                the badge's glyphs — the runs
                                                table's treatment, one line. */}
                                            <span className="mt-1 flex min-w-0 items-center gap-1.5 font-[family-name:var(--font-body)] text-[12px] font-normal">
                                                <span className="shrink-0 text-[var(--ink-tertiary)]">{timeAgo(r.created_at)}</span>
                                                <span aria-hidden="true" className="text-[var(--ink-tertiary)]">·</span>
                                                <span
                                                    role="img"
                                                    aria-label={`Verdict: ${verdict}`}
                                                    className="flex min-w-0 items-center gap-1"
                                                    style={{ color: verdictInk(verdict) ?? "var(--ink-tertiary)" }}
                                                >
                                                    {glyphs.map((Glyph, i) => <Glyph key={i} size={12} aria-hidden className="shrink-0" />)}
                                                    <span className="truncate">{verdict}</span>
                                                </span>
                                            </span>
                                        </span>
                                        {/* Nested button: the card is the link
                                            (cancel its navigation), same trick
                                            SkillLinks uses for its anchors. */}
                                        {pluginIds.length > 0 && (
                                            <IconTip
                                                label="Run again"
                                                trigger={
                                                    <button
                                                        type="button"
                                                        aria-label={`Run ${agent} again`}
                                                        disabled={busy}
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            void runAgain(r, ids, pluginIds, agent);
                                                        }}
                                                        className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                                                    >
                                                        {busy
                                                            ? <Loader2 size={15} className="animate-spin" aria-hidden />
                                                            : <RotateCw size={15} aria-hidden />}
                                                    </button>
                                                }
                                            />
                                        )}
                                    </Link>
                                );
                            })}
                        </div>
                        </div>
                        </Tooltip.Provider>
                    </aside>
                </div>

                {/* Peers — the taxonomy card under both columns. */}
                <PeersCard symbol={symbol} source={source} />
            </section>
        </div>
    );
}
