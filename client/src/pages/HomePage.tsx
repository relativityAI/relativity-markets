import { useEffect, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { ClockIcon } from "@/components/icons/clock";
import { PlayIcon } from "@/components/icons/play";
import { useIconHover } from "@/components/icons/useIconHover";
import { AnalysisService, AgentService, PluginService, type AgentCardSummary, type CronJobRow, type PluginSummary } from "@/db";
import { useMarketRegion } from "@/lib/marketRegion";
import WatchlistPanel from "@/components/WatchlistPanel";
import ComingSoonBadge from "@/components/ComingSoonBadge";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";

import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import { TickerLogo } from "@/lib/sourceLogos";
import { badgeAge, verdictTone } from "@/lib/analysisFormat";

/** Shared card shell: the inbox, the opportunities bar, the market
 *  overview and every watchlist on home. Top rule only — the panel reads
 *  as a ruled section, not a boxed card. */
const CARD_CLS = "rounded-[8px] border-t border-[var(--hairline)] bg-[var(--surface-floating)]";

/** Big borderless pill shown under an empty section. */
function BigGhost({ to, icon: Icon, children }: { to: string; icon: ComponentType<{ size?: number }>; children: ReactNode }) {
    return (
        <Link
            to={to}
            className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-[8px] border-0 bg-[var(--surface-raised)] font-app-body text-[13.5px] font-normal text-[var(--ink-secondary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)]"
        >
            <Icon size={16} />
            {children}
        </Link>
    );
}

/** Compact label for a wall-clock ms: "in 2h" when it points forward,
 *  "2h ago" back, "now"/"just now" inside the first minute. A next-run
 *  whose moment has already passed says "now" — counting it up as if it
 *  were still ahead is how a due job reads as hours away. */
function fmtWhen(ms: number, future: boolean): string {
    const delta = ms - Date.now();
    if (future && delta <= 0) return "now";
    const mins = Math.floor(Math.abs(delta) / 60_000);
    if (mins < 1) return future ? "now" : "just now";
    let out: string;
    if (mins < 60) out = `${mins}m`;
    else if (mins < 60 * 24) out = `${Math.floor(mins / 60)}h`;
    else out = `${Math.floor(mins / (60 * 24))}d`;
    return future ? `in ${out}` : `${out} ago`;
}

/** Verdict band → the badge's own wash and ink, the same tinted-chip theme
 *  the rest of the app uses, so "Good" reads green and "Poor" red here too. */
const VERDICT_CHIP: Record<string, { bg: string; color: string }> = {
    good: { bg: "color-mix(in srgb, var(--signal-positive) 14%, transparent)", color: "var(--signal-positive-text)" },
    caution: { bg: "color-mix(in srgb, var(--signal-caution) 16%, transparent)", color: "var(--signal-caution-text)" },
    bad: { bg: "color-mix(in srgb, var(--signal-negative) 14%, transparent)", color: "var(--signal-negative-text)" },
    neutral: { bg: "var(--surface-recessed)", color: "var(--ink-secondary)" },
};

/** A run's age as plain words — "3d ago", "just now". Never a badge: the
 *  verdict beside it already carries the colour. */
function agoLabel(iso?: string | null): string {
    const age = badgeAge(iso);
    if (!age) return "";
    return age === "now" ? "just now" : `${age} ago`;
}

/** Scheduled agents — grouped by agent (stageshow-inspired): one entry per agent,
 *  with scheduled symbols listed compactly underneath (logos visible, less crowded). */
function ScheduledAgentsCard({ jobs, agents, runs }: {
    jobs: CronJobRow[];
    agents: AgentCardSummary[];
    runs: any[];
}) {
    const sorted = [...jobs].sort((a, b) => {
        const rank = (j: CronJobRow) => (j.state?.runningAtMs != null ? 0 : j.enabled ? 1 : 2);
        const next = (j: CronJobRow) => j.state?.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
        return rank(a) - rank(b) || next(a) - next(b);
    });

    type Item = {
        job: CronJobRow;
        symbol: string | null;
        runHref: string;
        when: string;
        whenTone: { bg: string; color: string };
        verdictWord: string;
        chip: { bg: string; color: string };
        ago: string;
    };

    const groups: Array<{
        key: string;
        agentId: string | null;
        agentName: string;
        card?: AgentCardSummary;
        agentHref: string;
        items: Item[];
    }> = [];

    const groupIndex = new Map<string, number>();
    for (const job of sorted) {
        const running = job.state?.runningAtMs != null;
        const symbol = job.payload.kind === "agentTurn" ? job.payload.symbol : null;
        const payloadId = job.payload.kind === "agentTurn" ? job.payload.agent_id : null;
        const runId = job.state?.lastRunId || null;
        const run = runId ? runs.find((r) => (r.id || r.analysis_id) === runId) : undefined;

        const agentId =
            (payloadId && agents.find((a) => a.id === payloadId)?.id) ||
            (run?.agent_id && agents.find((a) => a.id === run.agent_id)?.id) ||
            run?.agent_id ||
            payloadId ||
            null;
        const card = agentId ? agents.find((a) => a.id === agentId) : undefined;
        const agentName =
            run?.agent_name ||
            (card && card.name !== "Default" ? card.name : "") ||
            agentId ||
            "Scheduled agent";
        const agentHref = agentId
            ? `/workspace/agents/${encodeURIComponent(agentId)}`
            : "/workspace/agents?tab=schedule";
        const runHref = runId ? `/runs/${encodeURIComponent(runId)}` : agentHref;
        const verdictWord = run?.verdict || (running ? "Running" : "");
        const chip = VERDICT_CHIP[verdictTone(verdictWord)] ?? VERDICT_CHIP.neutral;
        const ago = agoLabel(
            run?.created_at ||
                (job.state?.lastRunAtMs ? new Date(job.state.lastRunAtMs).toISOString() : null),
        );
        const when = running
            ? "Running"
            : !job.enabled
                ? "Paused"
                : job.state?.nextRunAtMs != null
                    ? `Next ${fmtWhen(job.state.nextRunAtMs, true)}`
                    : job.state?.lastRunAtMs != null
                        ? fmtWhen(job.state.lastRunAtMs, false)
                        : "—";
        const whenTone = !job.enabled
            ? { bg: "var(--surface-recessed)", color: "var(--ink-secondary)" }
            : running
                ? { bg: "color-mix(in srgb, var(--signal-live) 14%, transparent)", color: "var(--signal-live)" }
                : { bg: "color-mix(in srgb, var(--accent-primary) 12%, transparent)", color: "var(--accent-primary)" };

        const key = agentId || agentName;
        const item: Item = { job, symbol, runHref, when, whenTone, verdictWord, chip, ago };
        const idx = groupIndex.get(key);
        if (idx === undefined) {
            groupIndex.set(key, groups.length);
            groups.push({ key, agentId, agentName, card, agentHref, items: [item] });
        } else {
            groups[idx].items.push(item);
        }
    }

    const focusCls = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40";

    return (
        <section aria-label="Scheduled agents" data-testid="scheduled-agents" className={`${CARD_CLS} p-3`}>
            {/* Header shares the rows' 8px inset (p-3 + px-2 = 20px), so
                the title, the list and the Manage link read on one edge. */}
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-2 pb-2">
                <div className="min-w-0">
                    <h2 className="font-app-body text-[14px] font-medium leading-[1.3] text-[var(--ink-primary)]">
                        Scheduled agents
                    </h2>
                    <p className="mt-0.5 font-app-body text-[11.5px] font-normal leading-[1.3] text-[var(--ink-tertiary)]">
                        {groups.length ? `${groups.length} agent${groups.length === 1 ? "" : "s"}` : "No schedules yet"}
                    </p>
                </div>
                <Link
                    to="/workspace/agents?tab=schedule"
                    className="ml-auto flex shrink-0 cursor-pointer items-center gap-0.5 rounded-[6px] px-2 py-1 font-app-body text-[12px] font-normal text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                >
                    Manage
                    <ChevronRight size={13} aria-hidden="true" />
                </Link>
            </div>

            {groups.length > 0 ? (
                <ul className="flex flex-col gap-2">
                    {groups.map((g) => (
                        <li
                            key={g.key}
                            className="rounded-[10px] border border-[var(--hairline)] px-2 py-2 transition-colors hover:border-[var(--grid-line)]"
                        >
                            <div className="flex items-center gap-2.5">
                                <Link to={g.agentHref} aria-label={`${g.agentName} — manage`} className={`shrink-0 rounded-full ${focusCls}`}>
                                    <AgentIcon name={g.agentName} icon={g.card?.icon} size={28} />
                                </Link>
                                <Link
                                    to={g.agentHref}
                                    className={`min-w-0 flex-1 truncate font-app-body text-[13px] font-medium text-[var(--ink-primary)] hover:opacity-80 ${focusCls}`}
                                >
                                    {g.agentName}
                                </Link>
                                {g.items.length > 1 && (
                                    <span className="shrink-0 rounded-[6px] border border-[var(--hairline)] px-1.5 py-0.5 font-app-body text-[11px] text-[var(--ink-tertiary)]">
                                        {g.items.length} symbols
                                    </span>
                                )}
                            </div>
                            <ul className="mt-2 flex flex-col gap-2 pl-[34px]">
                                {g.items.map((it) => (
                                    <li key={it.job.id} className="flex items-start gap-3" title={it.job.state?.lastError || undefined}>
                                        {it.symbol ? (
                                            <Link
                                                to={it.runHref}
                                                aria-label={`${it.symbol} — open run`}
                                                className={`flex shrink-0 items-center gap-1.5 rounded-[6px] px-1 py-0.5 hover:[background-color:var(--surface-raised)] ${focusCls}`}
                                            >
                                                <TickerLogo symbol={it.symbol} size={16} />
                                                <span className="font-app-body text-[12px] font-normal text-[var(--ink-secondary)]">{it.symbol}</span>
                                            </Link>
                                        ) : (
                                            <span className="shrink-0 font-app-body text-[11px] text-[var(--ink-tertiary)]">No symbol</span>
                                        )}
                                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                            <span
                                                className="w-fit rounded-[6px] px-2 py-0.5 font-app-body text-[11px] font-medium tabular-nums"
                                                style={{ background: it.whenTone.bg, color: it.whenTone.color }}
                                            >
                                                {it.when}
                                            </span>
                                            {/* The running state is already the
                                                chip above — never a second
                                                "Running" under it. */}
                                            {it.verdictWord && it.verdictWord !== "Running" ? (
                                                <span className="flex flex-wrap items-center gap-x-1 font-app-body text-[11px] text-[var(--ink-tertiary)]">
                                                    <VerdictStars label={it.verdictWord} size={9} />
                                                    <Link to={it.runHref} className={`hover:text-[var(--ink-secondary)] ${focusCls}`} style={{ color: it.chip.color }}>
                                                        {it.verdictWord}
                                                    </Link>
                                                    {it.ago ? <span aria-hidden="true"> · </span> : null}
                                                    {it.ago ? (
                                                        <Link to={it.runHref} className={`hover:text-[var(--ink-secondary)] ${focusCls}`}>
                                                            {it.ago}
                                                        </Link>
                                                    ) : null}
                                                </span>
                                            ) : null}
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </li>
                    ))}
                </ul>
            ) : (
                <BigGhost to="/workspace/agents?tab=schedule" icon={ClockIcon}>
                    Schedule your first agent
                </BigGhost>
            )}
        </section>
    );
}

/** Opportunities — the news feed that hasn't launched, as plain text at
 *  the row's right edge: no card, no fill, just the word and its badge,
 *  underlined the moment the pointer is on it. */
function OpportunitiesLink() {
    return (
        <Link
            to="/opportunities"
            data-testid="opportunities"
            aria-label="Opportunities — coming soon"
            className="group ml-auto flex shrink-0 cursor-pointer items-center gap-2 font-app-body text-[13px] font-normal text-[var(--ink-secondary)] underline-offset-4 transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
        >
            {/* The rule is on the word alone — the badge never picks it up. */}
            <span className="group-hover:underline">Opportunities</span>
            <ComingSoonBadge />
        </Link>
    );
}

/** Indices per region — the same two markets the run sources cover, in
 *  TradingView's own symbols: one mini-chart embed per index, stacked.
 *  The market itself is the navbar's switch — there is no second one. */
const REGIONS: Record<"us" | "in", { indices: { symbol: string; name: string }[] }> = {
    us: {
        indices: [
            { symbol: "FOREXCOM:SPXUSD", name: "S&P 500" },
            { symbol: "FOREXCOM:NSXUSD", name: "Nasdaq 100" },
            { symbol: "FOREXCOM:DJI", name: "Dow Jones" },
        ],
    },
    in: {
        indices: [{ symbol: "BSE:SENSEX", name: "Sensex" }],
    },
};

/** The market overview — the index mini-charts straight on the page, with
 *  no card, no heading and no switch of their own. Each embed paints its
 *  own surface from `colorTheme`, so it reads light or dark with the app;
 *  `TvWidget` re-injects on theme change. */
function MarketOverview({ region }: { region: "us" | "in" }) {
    return (
        <div data-testid="market-overview" className="flex flex-col gap-4">
            {REGIONS[region].indices.map((idx) => (
                <div key={idx.symbol} role="img" aria-label={idx.name} className={`${CARD_CLS} h-[132px] overflow-hidden`}>
                    <TvWidget
                        src={EMBED("mini-symbol-overview")}
                        config={{
                            symbol: idx.symbol,
                            largeChartUrl: "",
                            chartOnly: false,
                            noTimeScale: true,
                        }}
                        className="h-full w-full"
                    />
                </div>
            ))}
        </div>
    );
}

/** One TradingView embed in a card shell — the heatmap. Same shell as the
 *  mini-charts above: no border, the card's own radius, and the embed paints
 *  its surface from `colorTheme` so it follows the app's theme. The height
 *  lives on the wrapper because the embed overwrites its own container with
 *  height:100%. */
/** One TradingView embed in the same panel shell as the mini-charts —
 *  hairline edge, flush fill, the card's own radius. The embed paints
 *  its surface from `colorTheme` so it follows the app's theme. The
 *  height lives on the wrapper because the embed overwrites its own
 *  container with height:100%. */
function WidgetCard({ name, config, testId }: { name: string; config: Record<string, unknown>; testId: string }) {
    return (
        <div className={`${CARD_CLS} h-[360px] overflow-hidden`} data-testid={testId}>
            <TvWidget
                src={EMBED(name)}
                config={config}
                className="h-full w-full"
            />
        </div>
    );
}

const HEATMAP_CONFIG = {
    exchanges: [],
    dataSource: "SPX500",
    grouping: "sector",
    blockSize: "market_cap_basic",
    blockColor: "change",
    symbolUrl: "",
    hasTopBar: false,
    isDataSetEnabled: false,
    isZoomEnabled: true,
    hasSymbolTooltip: true,
    isMonoSize: false,
};

export default function HomePage() {
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [runs, setRuns] = useState<any[]>([]);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    // One market switch for the whole app, read from the navbar's toggle:
    // the tape, the index mini-charts and the heatmap all follow it.
    const [region] = useMarketRegion();
    // The CTAs' icons are the animated kind — hovering the pill plays the
    // glyph (the clock winds, the play triangle nudges into its frame).
    const scheduleHover = useIconHover();
    const runHover = useIconHover();
    const navigate = useNavigate();

    // The CTAs' "N" / "S" hints have to be true: press N or S anywhere
    // outside a field. N runs a new run, S opens the schedule drawer.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const key = e.key.toLowerCase();
            if ((key !== "n" && key !== "s") || e.metaKey || e.ctrlKey || e.altKey) return;
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
            navigate(key === "n" ? "/new-run" : "/workspace/agents?tab=schedule");
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [navigate]);

    // The watchlist panel fetches its own lists; home feeds it the runs and
    // knowledge it reads verdicts and agent names from.
    useEffect(() => {
        Promise.allSettled([
            AnalysisService.listCronJobs(),
            AnalysisService.listAnalyses(),
            PluginService.list(),
            AgentService.list(),
        ]).then(([s, r, a, g]) => {
            if (s.status === "fulfilled" && Array.isArray(s.value)) setJobs(s.value);
            if (r.status === "fulfilled" && Array.isArray(r.value)) setRuns(r.value);
            if (a.status === "fulfilled" && Array.isArray(a.value)) setPlugins(a.value);
            if (g.status === "fulfilled" && Array.isArray(g.value)) setAgents(g.value);
        });
    }, []);

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
            {/* One gutter: the page's 24px side inset, kept between the
                navbar and the first row (navbar pad 12 + pt-3 12). */}
            <div className="pb-12">
                {/* Three columns over one row: the scheduled-agents inbox on
                    the left, the watchlist in the middle at 60% (1 : 3 : 1),
                    the market's own column on the right — tape, index
                    mini-charts, heatmap. `items-start` keeps each column at
                    its own height instead of stretching the short ones to the
                    tallest. One 16px gutter on both axes. */}
                <div className="grid gap-4 pt-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,3fr)_minmax(0,1fr)] lg:items-start">
                    {/* Run actions and the opportunities bar share one line.
                        Each pill wears the scheduled agents' time badge's own
                        treatment — a translucent wash of its hue, the hue as
                        ink, no elevation — so the row reads as objects
                        rather than one loud one. Hover via .cta-pill: the
                        global kill-switch strips every hover:bg utility. */}
                    <div className="flex flex-wrap items-center gap-2.5 lg:col-span-3">
                        <Link
                            to="/workspace/agents?tab=schedule"
                            onMouseEnter={scheduleHover.onMouseEnter}
                            onMouseLeave={scheduleHover.onMouseLeave}
                            className="cta-pill flex h-9 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-[13.5px] font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                            style={{ "--cta-hue": "var(--signal-positive)", "--cta-ink": "var(--signal-positive-text)" } as CSSProperties}
                        >
                            <ClockIcon ref={scheduleHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Create schedule
                            <kbd
                                aria-hidden="true"
                                className="ml-0.5 hidden rounded-[4px] px-1.5 py-0.5 font-app-body text-[10.5px] font-normal leading-none md:block"
                                style={{ background: "color-mix(in srgb, var(--signal-positive) 22%, transparent)" }}
                            >
                                S
                            </kbd>
                        </Link>
                        <Link
                            to="/new-run"
                            onMouseEnter={runHover.onMouseEnter}
                            onMouseLeave={runHover.onMouseLeave}
                            className="cta-pill flex h-9 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                            style={{ "--cta-hue": "var(--accent-primary)", "--cta-ink": "var(--accent-primary)" } as CSSProperties}
                        >
                            <PlayIcon ref={runHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Run agent
                            <kbd
                                aria-hidden="true"
                                className="ml-0.5 hidden rounded-[4px] px-1.5 py-0.5 font-app-body text-[10.5px] font-normal leading-none md:block"
                                style={{ background: "color-mix(in srgb, var(--accent-primary) 22%, transparent)" }}
                            >
                                N
                            </kbd>
                        </Link>
                        <OpportunitiesLink />
                    </div>

                    {/* Scheduled agents — the inbox, left of the watchlist */}
                    <div className="min-w-0 lg:col-start-1 lg:row-start-2">
                        <ScheduledAgentsCard jobs={jobs} agents={agents} runs={runs} />
                    </div>

                    {/* Watchlist — the centre column,60% of the row */}
                    <div className="min-w-0 lg:col-start-2 lg:row-start-2">
                        <div className={`${CARD_CLS} p-3 [&>section]:pb-0`}>
                            <WatchlistPanel runs={runs} plugins={plugins} />
                        </div>
                    </div>

                    {/* The market's column — index mini-charts above the heatmap. */}
                    <div className="flex min-w-0 flex-col gap-4 lg:col-start-3 lg:row-start-2">
                        <MarketOverview region={region} />
                        <WidgetCard
                            name="stock-heatmap"
                            testId="widget-heatmap"
                            config={{ ...HEATMAP_CONFIG, dataSource: region === "in" ? "SENSEX" : "SPX500" }}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}
