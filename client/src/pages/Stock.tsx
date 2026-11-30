import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowUpRight, CalendarClock, Loader2, Play, RotateCw } from "lucide-react";
import { Tooltip } from "radix-ui";
import { AnalysisService } from "@/db";
import { toaster } from "@/compat/ui";
import { badgeFill, badgeIcons, verdictInk } from "@/lib/analysisFormat";
import { ModelLogo } from "@/lib/modelLogos";
import PluginAvatar from "@/components/shared/PluginAvatar";
import { SkillLinks, skillLabel, runSkillIds, useSkillIndex } from "@/lib/skillLinks";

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

/** The new-run page's card shell (same const in Analysis.tsx / HomePage.tsx). */
const CARD_CLS =
    "rounded-[8px] border-[0.5px] border-[color-mix(in_srgb,var(--hairline)_55%,transparent)] bg-[var(--surface-floating)]";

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
 *  every hover:bg utility. Same colour the new-run page's cards use. */
const HOVER_FILL = "hover:[background-color:color-mix(in_srgb,var(--ink-primary)_4%,transparent)]";
const ICON_BTN =
    "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]";

import TvWidget, { EMBED } from "@/components/shared/TvWidget";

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
        const name = skillLabel(ids, skillIdx, r.agent_name || r.agent || "Plugin");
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
    // page's own color).
    const canvas = getComputedStyle(document.documentElement).getPropertyValue("--surface-canvas").trim();

    const q = encodeURIComponent(symbol);
    const srcQ = encodeURIComponent(source);
    const newRunTo = `/new-run?symbol=${q}&source=${srcQ}`;
    const newScheduleTo = `/new-run?mode=alert&symbol=${q}&source=${srcQ}`;
    const allRunsTo = `/runs?q=${q}`;

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-16 text-[var(--ink-primary)]">
            <section className="pt-10">
                <h1 className="sr-only">{symbol}</h1>
                <div className="flex flex-col gap-10 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-12">
                    <div className="flex min-w-0 flex-col gap-3">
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
                            className="h-[420px]"
                        />
                        <TvWidget
                            src={EMBED("financials")}
                            config={{ symbol: detailSym }}
                            className="h-[440px]"
                        />
                        <TvWidget
                            src={EMBED("symbol-profile")}
                            config={{ symbol: detailSym }}
                            className="h-[340px]"
                        />
                    </div>

                    {/* Right: only real runs from the analysis DB, stacked. */}
                    <aside className="order-first w-full min-w-0 lg:order-none">
                        {/* One provider for every icon popup on this rail
                            (header actions + each card's "Run again"). */}
                        <Tooltip.Provider delayDuration={0}>
                        {/* Header card — the new-run page's totals card: count
                            in a chip, the three actions as icon buttons with
                            instant hover popups. */}
                        <div className={`${CARD_CLS} flex items-center justify-between gap-3 px-4 py-3`}>
                            <h2 className="flex min-w-0 items-center gap-2 font-[family-name:var(--font-body)] text-[15px] font-normal text-[var(--ink-primary)]">
                                Agent runs
                                <span
                                    aria-hidden="true"
                                    className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--gh-blue)_14%,transparent)] font-[family-name:var(--font-body)] text-[10px] font-light tabular-nums text-[var(--gh-blue)]"
                                >
                                    {visibleRuns.length}
                                </span>
                                <span className="sr-only">{visibleRuns.length} runs</span>
                            </h2>
                            <span className="flex shrink-0 items-center gap-1">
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

                        <div className="mt-4 flex flex-col gap-3">
                            {visibleRuns.length === 0 ? (
                                <p className="font-[family-name:var(--font-body)] text-[13px] font-light text-[var(--ink-tertiary)]">
                                    {runs == null ? "" : `No runs for ${symbol} yet.`}
                                </p>
                            ) : visibleRuns.map((r) => {
                                const ids = runSkillIds(r);
                                const agent = skillLabel(ids, skillIdx, r.agent_name || r.agent || "Plugin");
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
                                        className={`flex items-center gap-3 rounded-[8px] transition-colors ${HOVER_FILL} focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]`}
                                    >
                                        <PluginAvatar plugin={r.plugin_ids?.[0] || agent} size={64} />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate font-[family-name:var(--font-display)] text-[24px] leading-tight font-normal text-[var(--ink-primary)]">
                                                <SkillLinks ids={ids} fallback={agent} />
                                            </span>
                                            <span className="mt-1 block font-[family-name:var(--font-body)] text-[12px] font-normal text-[var(--ink-tertiary)]">{timeAgo(r.created_at)}</span>
                                        </span>
                                        {/* Verdict: the badge's glyph count —
                                            double thumbs for the extremes,
                                            neutral face otherwise. */}
                                        <span className="flex shrink-0 items-center gap-1.5">
                                            <span
                                                role="img"
                                                aria-label={`Verdict: ${verdict}`}
                                                className="flex items-center"
                                                style={{ color: badgeFill(verdict) }}
                                            >
                                                {glyphs.map((Glyph, i) => <Glyph key={i} size={15} aria-hidden />)}
                                            </span>
                                            <span
                                                className="font-[family-name:var(--font-body)] text-[13px] font-normal"
                                                style={{ color: verdictInk(verdict) ?? "var(--ink-tertiary)" }}
                                            >
                                                {verdict}
                                            </span>
                                        </span>
                                        {r.model && (
                                            <span className="shrink-0" title={r.model}>
                                                <ModelLogo model={r.model} size={16} />
                                            </span>
                                        )}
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
                        </Tooltip.Provider>
                    </aside>
                </div>
            </section>
        </div>
    );
}
