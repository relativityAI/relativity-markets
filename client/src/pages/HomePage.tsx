import { useEffect, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, Bot } from "lucide-react";
import { SectorsIcon } from "@/components/icons/sectors";
import { StocksIcon } from "@/components/icons/stocks";
import { PortfolioIcon } from "@/components/icons/portfolio";
import { motion, useReducedMotion } from "motion/react";
import { ClockIcon } from "@/components/icons/clock";
import { PlayIcon } from "@/components/icons/play";
import { useIconHover } from "@/components/icons/useIconHover";
import { AnalysisService, AgentService, PluginService, scheduleLabel, type AgentCardSummary, type CronJobRow, type PluginSummary } from "@/db";
import { LastRunLine, WhenChip } from "@/components/schedule/scheduleRow";
import { lastRunFor } from "@/lib/scheduleFormat";
import { useMarketRegion } from "@/lib/marketRegion";
import WatchlistPanel from "@/components/WatchlistPanel";
import ComingSoonBadge from "@/components/ComingSoonBadge";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";

import AgentIcon from "@/components/shared/AgentIcon";
import { TickerLogo } from "@/lib/sourceLogos";

/** Shared card shell: the inbox, the opportunities bar, the market
 *  overview and every watchlist on home. Top rule only — the panel reads
 *  as a ruled section, not a boxed card. */
const CARD_CLS = "rounded-[8px] border-t border-[var(--hairline)] bg-[var(--surface-floating)]";

/** Big borderless pill shown under an empty section. */
function BigGhost({ to, icon: Icon, children }: { to: string; icon: ComponentType<{ size?: number }>; children: ReactNode }) {
    return (
        <Link
            to={to}
            className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-[8px] border-0 bg-[var(--surface-raised)] font-app-body text-body-sm font-normal text-[var(--ink-secondary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)]"
        >
            <Icon size={16} />
            {children}
        </Link>
    );
}

/** Scheduled agents — the overview. One entry per agent, each schedule it
 *  rides listed underneath in the Schedule tab's own row language (mark,
 *  symbol, outcome · cadence, the clock chip), so the two surfaces read as
 *  one component at two sizes. No controls here: the tab owns those, and
 *  the arrow in the header is the way to them. */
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
        const runHref = runId ? `/research/${encodeURIComponent(runId)}` : agentHref;

        const key = agentId || agentName;
        const item: Item = { job, symbol, runHref };
        const idx = groupIndex.get(key);
        if (idx === undefined) {
            groupIndex.set(key, groups.length);
            groups.push({ key, agentId, agentName, card, agentHref, items: [item] });
        } else {
            groups[idx].items.push(item);
        }
    }

    const focusCls = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";
    const reduced = useReducedMotion();

    return (
        <section aria-label="Scheduled agents" data-testid="scheduled-agents" className={`${CARD_CLS} p-3`}>
            {/* Header shares the rows' 8px inset (p-3 + px-2 = 20px), so the
                title, the groups and the arrow read on one edge. The arrow
                *is* the manage affordance — one glyph on the title's own
                line, no button label competing with the heading. */}
            <div className="flex items-start justify-between gap-2 px-2 pb-2.5">
                <div className="min-w-0">
                    <h2 className="font-app-body text-title leading-[1.3] font-medium text-[var(--ink-primary)]">
                        Scheduled agents
                    </h2>
                    <p className="mt-0.5 font-app-body text-label font-normal leading-[1.4] text-[var(--ink-tertiary)]">
                        {groups.length
                            ? `${groups.length} agent${groups.length === 1 ? "" : "s"} · ${jobs.length} schedule${jobs.length === 1 ? "" : "s"}`
                            : "No schedules yet"}
                    </p>
                </div>
                <Link
                    to="/workspace/agents?tab=schedule"
                    aria-label="Manage schedules"
                    title="Manage schedules"
                    className="-mt-0.5 flex shrink-0 cursor-pointer items-center justify-center rounded-[6px] p-1 text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    <ArrowUpRight size={16} aria-hidden="true" />
                </Link>
            </div>

            {groups.length > 0 ? (
                <ul className="flex flex-col gap-3">
                    {groups.map((g, gi) => (
                        <motion.li
                            key={g.key}
                            /* The card's first paint is the infrequent moment
                               worth staging: groups arrive a beat apart, and
                               reduced motion keeps the fade, drops the travel. */
                            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.3, delay: gi * 0.1, ease: [0.2, 0, 0, 1] }}
                            className="rounded-[8px] p-2"
                        >
                            <div className="flex items-center gap-2">
                                <Link to={g.agentHref} aria-label={`${g.agentName} — open agent`} className={`shrink-0 rounded-full ${focusCls}`}>
                                    <AgentIcon name={g.agentName} icon={g.card?.icon} size={24} />
                                </Link>
                                <Link
                                    to={g.agentHref}
                                    className={`min-w-0 flex-1 truncate font-app-body text-body font-medium text-[var(--ink-primary)] transition-opacity hover:opacity-75 ${focusCls}`}
                                >
                                    {g.agentName}
                                </Link>
                                {g.items.length > 1 && (
                                    <span
                                        className="shrink-0 rounded-[5px] bg-[var(--surface-recessed)] px-1.5 py-0.5 font-app-body text-label font-normal leading-[1.4] tabular-nums text-[var(--ink-tertiary)]"
                                        title={`${g.items.length} schedules`}
                                    >
                                        {g.items.length}
                                    </span>
                                )}
                            </div>
                            {/* Each schedule in the tab's row language: the
                                clock and the last run ride the ticker's own
                                line, the last run taking whatever room is
                                left and truncating before it crowds the chip. */}
                            <ul className="mt-2 flex flex-col gap-1.5">
                                {g.items.map((it) => (
                                    <li key={it.job.id} className="flex items-center gap-2" title={it.job.state?.lastError || undefined}>
                                        {it.symbol ? (
                                            <Link
                                                to={it.runHref}
                                                aria-label={`${it.symbol} — open run`}
                                                className={`flex min-w-0 shrink-0 items-center gap-1.5 rounded-[6px] px-1 py-0.5 transition-colors hover:[background-color:var(--surface-raised)] ${focusCls}`}
                                            >
                                                <TickerLogo symbol={it.symbol} size={16} />
                                                <span className="truncate font-app-body text-label font-normal text-[var(--ink-secondary)]">{it.symbol}</span>
                                            </Link>
                                        ) : (
                                            <span className="shrink-0 font-app-body text-label font-normal text-[var(--ink-tertiary)]">No symbol</span>
                                        )}
                                        <LastRunLine
                                            job={it.job}
                                            className="min-w-0 flex-1"
                                            title={`${lastRunFor(it.job)} · ${scheduleLabel(it.job.schedule)}`}
                                        />
                                        <WhenChip job={it.job} />
                                    </li>
                                ))}
                            </ul>
                        </motion.li>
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

/** Indices per region — the same two markets the run sources cover, in
 *  TradingView's own symbols: one mini-chart embed per index, stacked.
 *  The market itself is the navbar's switch — there is no second one. */
const REGIONS: Record<"us" | "in", { indices: { symbol: string; name: string }[] }> = {
    us: {
        indices: [
            { symbol: "FOREXCOM:SPXUSD", name: "S&P 500" },
            { symbol: "FOREXCOM:NSXUSD", name: "Nasdaq 100" },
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

export default function HomePage() {
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [runs, setRuns] = useState<any[]>([]);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    // One market switch for the whole app, read from the navbar's toggle:
    // the tape and the index mini-charts all follow it.
    const [region] = useMarketRegion();
    // The CTAs' icons are the animated kind — hovering the pill plays the
    // glyph (the clock winds, the play triangle nudges into its frame).
    const scheduleHover = useIconHover();
    const runHover = useIconHover();
    const sectorsHover = useIconHover();
    const stocksHover = useIconHover();
    const portfolioHover = useIconHover();
    const agentsHover = useIconHover();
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

    // The watchlist's radar fires runs of its own: the list above is read
    // once at mount, so the page re-reads it whenever the panel asks.
    useEffect(() => {
        const reload = () => {
            AnalysisService.listAnalyses()
                .then((r) => { if (Array.isArray(r)) setRuns(r); })
                .catch(() => {});
        };
        window.addEventListener("runs-changed", reload);
        return () => window.removeEventListener("runs-changed", reload);
    }, []);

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
        <div className="min-h-full flex flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)] lg:h-full lg:overflow-hidden">
            <h1 className="sr-only">Relativity</h1>
            {/* One gutter: the page's 24px side inset, kept between the
                navbar and the first row (navbar pad 12 + pt-3 12). */}
            <div className="pb-12 lg:min-h-0 lg:flex-1">
                {/* Two columns over one row: the left column stacks the
                    index mini-charts above the scheduled-agents inbox, the
                    watchlist takes the whole right side. `items-start`
                    keeps each column at its own height instead of
                    stretching the short ones to the tallest. One 16px
                    gutter on both axes. */}
                <div className="grid gap-4 pt-3 lg:h-full lg:grid-cols-[minmax(260px,1fr)_minmax(0,3fr)] lg:grid-rows-[auto_minmax(0,1fr)]">
                    {/* Run actions and the opportunities bar share one line.
                        Each pill wears the scheduled agents' time badge's own
                        treatment — a translucent wash of its hue, the hue as
                        ink, no elevation — so the row reads as objects
                        rather than one loud one. Hover via .cta-pill: the
                        global kill-switch strips every hover:bg utility. */}
                    <div className="flex flex-wrap items-center gap-2.5 lg:col-span-2">
                        <Link
                            to="/workspace/agents?tab=schedule"
                            onMouseEnter={scheduleHover.onMouseEnter}
                            onMouseLeave={scheduleHover.onMouseLeave}
                            className="cta-pill flex h-7 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-body-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            style={{ "--cta-hue": "var(--signal-positive)", "--cta-ink": "var(--signal-positive-text)" } as CSSProperties}
                        >
                            <ClockIcon ref={scheduleHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Create schedule
                            <kbd
                                aria-hidden="true"
                                className="ml-0.5 hidden rounded-[4px] px-1.5 py-0.5 font-app-body text-micro font-normal leading-none md:block"
                                style={{ background: "color-mix(in srgb, var(--signal-positive) 22%, transparent)" }}
                            >
                                S
                            </kbd>
                        </Link>
                        <Link
                            to="/new-run"
                            onMouseEnter={runHover.onMouseEnter}
                            onMouseLeave={runHover.onMouseLeave}
                            className="cta-pill flex h-7 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-body-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            style={{ "--cta-hue": "var(--accent-primary)", "--cta-ink": "var(--accent-primary)" } as CSSProperties}
                        >
                            <PlayIcon ref={runHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Run agent
                            <kbd
                                aria-hidden="true"
                                className="ml-0.5 hidden rounded-[4px] px-1.5 py-0.5 font-app-body text-micro font-normal leading-none md:block"
                                style={{ background: "color-mix(in srgb, var(--accent-primary) 22%, transparent)" }}
                            >
                                N
                            </kbd>
                        </Link>
                        {/* The agent library, beside the run actions it
                            feeds: same pill, its own hue. */}
                        <Link
                            to="/workspace/agents"
                            onMouseEnter={agentsHover.onMouseEnter}
                            onMouseLeave={agentsHover.onMouseLeave}
                            className="cta-pill flex h-7 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-body-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            style={{ "--cta-hue": "var(--signal-caution)", "--cta-ink": "var(--signal-caution-text)" } as CSSProperties}
                        >
                            <Bot ref={agentsHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Browse agents
                        </Link>
                        {/* The opportunity finders: two live drawers of the
                            opportunities feed, one still disabled. Same pill
                            treatment as the run actions — a wash of each
                            pill's own hue, hover playing the glyph. */}
                        <Link
                            to="/opportunities?tab=sectors"
                            data-testid="opportunities"
                            onMouseEnter={sectorsHover.onMouseEnter}
                            onMouseLeave={sectorsHover.onMouseLeave}
                            className="cta-pill flex h-7 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-body-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            style={{ "--cta-hue": "var(--signal-positive)", "--cta-ink": "var(--signal-positive-text)" } as CSSProperties}
                        >
                            <SectorsIcon ref={sectorsHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Find awesome sectors
                        </Link>
                        <Link
                            to="/opportunities?tab=stocks"
                            onMouseEnter={stocksHover.onMouseEnter}
                            onMouseLeave={stocksHover.onMouseLeave}
                            className="cta-pill flex h-7 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-body-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            style={{ "--cta-hue": "var(--accent-primary)", "--cta-ink": "var(--accent-primary)" } as CSSProperties}
                        >
                            <StocksIcon ref={stocksHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Find awesome stocks
                        </Link>
                        <span
                            aria-disabled="true"
                            onMouseEnter={portfolioHover.onMouseEnter}
                            onMouseLeave={portfolioHover.onMouseLeave}
                            className="cta-pill flex h-7 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-body-sm font-normal opacity-55 transition-colors"
                            style={{ "--cta-hue": "var(--ink-tertiary)", "--cta-ink": "var(--ink-tertiary)" } as CSSProperties}
                        >
                            <PortfolioIcon ref={portfolioHover.ref} size={18} className="shrink-0" aria-hidden="true" />
                            Generate an awesome AI portfolio
                            <ComingSoonBadge />
                        </span>
                    </div>

                    {/* The market's column — index mini-charts above the
                        scheduled agents' inbox */}
                    <div className="flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-start-2 lg:self-start">
                        <MarketOverview region={region} />
                        <ScheduledAgentsCard jobs={jobs} agents={agents} runs={runs} />
                    </div>

                    {/* Watchlist — the whole right side of the row */}
                    <div className="min-w-0 lg:col-start-2 lg:row-start-2 lg:min-h-0">
                        <div
                            className={`${CARD_CLS} p-3 lg:max-h-full lg:overflow-y-auto [&::-webkit-scrollbar]:hidden [scrollbar-width:none] [&>section]:pb-0`}
                        >
                            <WatchlistPanel runs={runs} plugins={plugins} />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
