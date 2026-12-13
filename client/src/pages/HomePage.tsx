import { useEffect, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronRight, Newspaper } from "lucide-react";
import { ClockIcon } from "@/components/icons/clock";
import { PlayIcon } from "@/components/icons/play";
import { useIconHover } from "@/components/icons/useIconHover";
import { AnalysisService, AgentService, PluginService, type AgentCardSummary, type CronJobRow, type PluginSummary } from "@/db";
import { useMarketRegion } from "@/lib/marketRegion";
import WatchlistPanel from "@/components/WatchlistPanel";
import ComingSoonBadge from "@/components/ComingSoonBadge";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";
import { TickerTape } from "@/components/NavBar";
import AgentIcon from "@/components/shared/AgentIcon";
import { TickerLogo } from "@/lib/sourceLogos";
import { badgeAge, verdictTone } from "@/lib/analysisFormat";

/** Shared card shell: the inbox, the opportunities bar, the market
 *  overview and every watchlist on home. */
const CARD_CLS = "card-shadow rounded-[8px] bg-[var(--surface-floating)]";

/** Big borderless pill shown under an empty section. */
function BigGhost({ to, icon: Icon, children }: { to: string; icon: ComponentType<{ size?: number }>; children: ReactNode }) {
    return (
        <Link
            to={to}
            className="mt-3 flex h-12 w-full items-center justify-center gap-2.5 rounded-[10px] border-0 bg-[var(--surface-raised)] font-app-body text-[14px] font-normal text-[var(--ink-secondary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)]"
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

/** Scheduled agents — the inbox: a title with a count under it and one
 *  "Details" door, then one row per recurring run. A row reads left to
 *  right: the agent's mark over the stock's mark, the agent's name over
 *  its next-run badge, then the last run's verdict badge with its age in
 *  plain words. The agent's three marks open the agent; the stock's mark,
 *  the verdict and the age open the run. Rows sort live runs first, then
 *  by next run, paused last. */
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

    return (
        <section aria-label="Scheduled agents" data-testid="scheduled-agents" className={`${CARD_CLS} p-3`}>
            {/* The title keeps a floor so it wraps on word boundaries and
                the Details door drops to its own line instead of shearing
                the heading apart in a narrow column. */}
            <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1 px-1">
                <div className="min-w-[7.5rem] flex-1">
                    <h2 className="font-app-body text-[15px] leading-tight font-medium text-[var(--ink-primary)]">
                        Scheduled agents
                    </h2>
                    <p className="mt-0.5 font-app-body text-[12px] font-normal text-[var(--ink-tertiary)]">
                        {sorted.length ? `${sorted.length} scheduled` : "Nothing scheduled yet"}
                    </p>
                </div>
                <Link
                    to="/workspace/agents?tab=schedule"
                    className="ml-auto flex shrink-0 cursor-pointer items-center gap-0.5 rounded-[6px] bg-[var(--surface-raised)] px-2.5 py-1 font-app-body text-[12px] font-normal text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                >
                    Details
                    <ChevronRight size={13} aria-hidden="true" />
                </Link>
            </div>

            {sorted.length > 0 ? (
                <ul className="mt-2">
                    {sorted.map((job) => {
                        const running = job.state?.runningAtMs != null;
                        const symbol = job.payload.kind === "agentTurn" ? job.payload.symbol : null;
                        const payloadId = job.payload.kind === "agentTurn" ? job.payload.agent_id : null;
                        const runId = job.state?.lastRunId || null;
                        const run = runId ? runs.find((r) => (r.id || r.analysis_id) === runId) : undefined;

                        // A job's payload can still name an agent id that has
                        // since been renamed away, so the run's own agent wins:
                        // a card that exists, then the run's id, then the raw
                        // payload id — never a made-up "Relativity agent".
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
                            ? "now"
                            : !job.enabled
                                ? "Paused"
                                : job.state?.nextRunAtMs != null
                                    ? fmtWhen(job.state.nextRunAtMs, true)
                                    : job.state?.lastRunAtMs != null
                                        ? fmtWhen(job.state.lastRunAtMs, false)
                                        : "—";
                        const whenTone = !job.enabled
                            ? { bg: "var(--surface-recessed)", color: "var(--ink-secondary)" }
                            : running
                                ? { bg: "color-mix(in srgb, var(--signal-live) 14%, transparent)", color: "var(--signal-live)" }
                                : { bg: "color-mix(in srgb, var(--accent-primary) 12%, transparent)", color: "var(--accent-primary)" };
                        const rowCls =
                            "relative flex items-center gap-2.5 rounded-[8px] px-1.5 py-2 transition-colors hover:[background-color:var(--surface-raised-hover)]";
                        const focusCls =
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40";

                        return (
                            <li key={job.id} className={rowCls} title={job.state?.lastError || undefined}>
                                {/* The agent's mark — the manage page. */}
                                <Link to={agentHref} aria-label={`${agentName} — manage`} className={`shrink-0 rounded-full ${focusCls}`}>
                                    <AgentIcon name={agentName} icon={card?.icon} size={30} />
                                </Link>
                                {/* The stock it runs on — the run. */}
                                {symbol && (
                                    <Link
                                        to={runHref}
                                        aria-label={`${symbol} — open run`}
                                        className={`shrink-0 rounded-full ${focusCls}`}
                                    >
                                        <TickerLogo symbol={symbol} size={22} />
                                    </Link>
                                )}

                                <span className="flex min-w-0 flex-1 flex-col gap-1">
                                    <Link
                                        to={agentHref}
                                        className={`truncate font-app-body text-[13px] font-normal text-[var(--ink-primary)] hover:opacity-80 ${focusCls}`}
                                    >
                                        {agentName}
                                    </Link>
                                    {/* Next run, as its own badge under the name. */}
                                    <Link
                                        to={agentHref}
                                        className={`w-fit max-w-full shrink-0 truncate rounded-[6px] px-1.5 py-0.5 font-app-body text-[11px] font-normal tabular-nums ${focusCls}`}
                                        style={{ background: whenTone.bg, color: whenTone.color }}
                                    >
                                        {when}
                                    </Link>
                                </span>

                                {/* Last run: the verdict badge, then its age
                                    in plain words — the age never wears a
                                    badge, or the two would compete. */}
                                <span className="flex shrink-0 flex-col items-end gap-1">
                                    <span className="flex items-center gap-1.5">
                                        {verdictWord ? (
                                            <Link
                                                to={runHref}
                                                className={`max-w-[8.5rem] truncate rounded-[6px] px-1.5 py-0.5 font-app-body text-[11px] font-normal ${focusCls}`}
                                                style={{ background: chip.bg, color: chip.color }}
                                            >
                                                {verdictWord}
                                            </Link>
                                        ) : (
                                            <span className="rounded-[6px] px-1.5 py-0.5 font-app-body text-[11px] font-normal text-[var(--ink-tertiary)]">
                                                —
                                            </span>
                                        )}
                                        {ago && (
                                            <Link
                                                to={runHref}
                                                className={`whitespace-nowrap font-app-body text-[11.5px] font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] ${focusCls}`}
                                            >
                                                {ago}
                                            </Link>
                                        )}
                                    </span>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <BigGhost to="/workspace/agents?tab=schedule" icon={ClockIcon}>
                    Schedule your first agent
                </BigGhost>
            )}
        </section>
    );
}

/** Opportunities — the news feed that hasn't launched, flattened to a bar
 *  that sits inline with the run actions. Same card shell, one line of
 *  copy and the app's one "Coming soon" mark. */
function OpportunitiesBar() {
    return (
        <Link
            to="/opportunities"
            data-testid="opportunities"
            aria-label="Opportunities — coming soon"
            className={`${CARD_CLS} flex h-9 min-w-0 flex-1 items-center gap-2 px-3.5 transition-colors hover:[background-color:var(--surface-raised-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40`}
        >
            <Newspaper size={14} className="shrink-0 text-[var(--ink-tertiary)]" aria-hidden="true" />
            <span className="shrink-0 font-app-body text-[13px] font-normal text-[var(--ink-secondary)]">
                Opportunities
            </span>
            <span className="min-w-0 flex-1 truncate font-app-body text-[12.5px] font-normal text-[var(--ink-tertiary)]">
                Market opportunities, surfaced daily by your agents.
            </span>
            <span className="ml-auto shrink-0">
                <ComingSoonBadge />
            </span>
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
        <div data-testid="market-overview" className="flex flex-col gap-2.5">
            {REGIONS[region].indices.map((idx) => (
                <div key={idx.symbol} role="img" aria-label={idx.name} className="h-[132px]">
                    <TvWidget
                        src={EMBED("mini-symbol-overview")}
                        config={{
                            symbol: idx.symbol,
                            largeChartUrl: "",
                            chartOnly: false,
                            noTimeScale: true,
                        }}
                        className="h-full w-full rounded-[8px]"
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
function WidgetCard({ name, config, testId }: { name: string; config: Record<string, unknown>; testId: string }) {
    return (
        <div className={`${CARD_CLS} h-[360px] overflow-hidden p-1.5`} data-testid={testId}>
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

    // The CTA's "N" hint has to be true: press N anywhere outside a field.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
            navigate("/new-run");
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
            <div className="pb-12 pt-2">
                {/* Three columns over one row: the scheduled-agents inbox on
                    the left, the watchlist in the middle at 60% (1 : 3 : 1),
                    the market's own column on the right — tape, index
                    mini-charts, heatmap. `items-start` keeps each column at
                    its own height instead of stretching the short ones to the
                    tallest. */}
                <div className="grid gap-y-4 gap-x-5 pb-2 pt-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,3fr)_minmax(0,1fr)] lg:items-start lg:gap-y-5">
                    {/* Run actions and the opportunities bar share one line.
                        Each pill wears the scheduled agents' time badge's own
                        treatment — a translucent wash of its hue, the hue as
                        ink, the cards' shadow — so the row reads as objects
                        rather than one loud one. Hover via .cta-pill: the
                        global kill-switch strips every hover:bg utility. */}
                    <div className="flex flex-wrap items-center gap-2.5 lg:col-span-3">
                        <Link
                            to="/workspace/agents?tab=schedule"
                            onMouseEnter={scheduleHover.onMouseEnter}
                            onMouseLeave={scheduleHover.onMouseLeave}
                            className="cta-pill card-shadow flex h-9 cursor-pointer items-center gap-2.5 rounded-full px-4 font-app-body text-[13.5px] font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                            style={{ "--cta-hue": "var(--signal-positive)", "--cta-ink": "var(--signal-positive-text)" } as CSSProperties}
                        >
                            <ClockIcon ref={scheduleHover.ref} size={24} className="shrink-0" aria-hidden="true" />
                            Schedule agent
                        </Link>
                        <Link
                            to="/new-run"
                            onMouseEnter={runHover.onMouseEnter}
                            onMouseLeave={runHover.onMouseLeave}
                            className="cta-pill card-shadow flex h-9 cursor-pointer items-center gap-2.5 rounded-full px-4 font-app-body text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                            style={{ "--cta-hue": "var(--accent-primary)", "--cta-ink": "var(--accent-primary)" } as CSSProperties}
                        >
                            <PlayIcon ref={runHover.ref} size={24} className="shrink-0" aria-hidden="true" />
                            Run agent
                            <kbd
                                aria-hidden="true"
                                className="ml-0.5 hidden rounded-[4px] px-1.5 py-0.5 font-app-body text-[10.5px] font-normal leading-none md:block"
                                style={{ background: "color-mix(in srgb, var(--accent-primary) 22%, transparent)" }}
                            >
                                N
                            </kbd>
                        </Link>
                        <OpportunitiesBar />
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

                    {/* The market's column — the tape on top of the index
                        mini-charts, the heatmap under them. */}
                    <div className="flex min-w-0 flex-col gap-4 lg:col-start-3 lg:row-start-2">
                        <TickerTape className="flex" />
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
