import { useEffect, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, Star } from "lucide-react";
import { SectorsIcon } from "@/components/icons/sectors";
import { StocksIcon } from "@/components/icons/stocks";
import { PortfolioIcon } from "@/components/icons/portfolio";
import { motion, useReducedMotion } from "motion/react";
import { ClockIcon } from "@/components/icons/clock";
import { UsersIcon } from "@/components/icons/users";
import { FilterIcon } from "@/components/icons/filter";
import { PlayIcon } from "@/components/icons/play";
import { useIconHover } from "@/components/icons/useIconHover";
import ScheduleDialog from "@/pages/console/ScheduleDialog";
import { AnalysisService, AgentService, PluginService, WatchlistService, scheduleLabel, type AgentCardSummary, type CronJobRow, type PluginSummary, type WatchlistRow } from "@/db";
import { LastRunLine, WhenChip } from "@/components/schedule/scheduleRow";
import { lastRunFor } from "@/lib/scheduleFormat";
import { useMarketRegion } from "@/lib/marketRegion";
import WatchlistPanel, { ListAvatar } from "@/components/WatchlistPanel";
import ComingSoonBadge from "@/components/ComingSoonBadge";
import { IndicesBoard, MoversBoard, TickerTape } from "@/components/home/MarketBoard";

import AgentIcon from "@/components/shared/AgentIcon";
import { TickerLogo } from "@/lib/sourceLogos";
import { sectorArtMatch } from "@/lib/sectorImages";

/** Shared card shell: the inbox and every watchlist on home. DESIGN.md's
 *  full card edge in light; dark keeps its top rule only (see .card-shadow). */
const CARD_CLS = "rounded-[8px] card-shadow bg-[var(--surface-floating)]";

/** The right column stacks four panels with no rule between them. */
const PANEL = "rounded-[8px] card-edge bg-[var(--surface-floating)]";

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
    /** The schedule popup — the same form the Schedule tab opens, opened
     *  here so the CTA never leaves the page. */
    const [scheduleOpen, setScheduleOpen] = useState(false);
    /** Both glyphs of the empty-state pill play on hovering the pill. */
    const clockHover = useIconHover();
    const usersHover = useIconHover();

    return (
        <section aria-label="Scheduled agents" data-testid="scheduled-agents" className={`${CARD_CLS} p-3`}>
            {/* Header shares the rows' 8px inset (p-3 + px-2 = 20px), so the
                title, the groups and the arrow read on one edge. The arrow
                *is* the manage affordance — one glyph on the title's own
                line, no button label competing with the heading. */}
            <div className="flex items-start justify-between gap-2 px-2 pb-2.5">
                <div className="min-w-0">
                    <h2 className="font-app-body text-title leading-[1.3] font-normal text-[var(--ink-primary)]">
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
                                    className={`min-w-0 flex-1 truncate font-app-body text-body font-normal text-[var(--ink-primary)] transition-opacity hover:opacity-75 ${focusCls}`}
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
                <>
                <button
                    type="button"
                    onClick={() => setScheduleOpen(true)}
                    onMouseEnter={() => { clockHover.onMouseEnter(); usersHover.onMouseEnter(); }}
                    onMouseLeave={() => { clockHover.onMouseLeave(); usersHover.onMouseLeave(); }}
                    className="mt-3 flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-[8px] border-0 bg-[var(--surface-raised)] font-app-body text-body-sm font-normal text-[var(--ink-secondary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    <ClockIcon ref={clockHover.ref} size={16} aria-hidden="true" />
                    <UsersIcon ref={usersHover.ref} size={16} aria-hidden="true" />
                    Schedule your first agent
                </button>
                {scheduleOpen && <ScheduleDialog open onOpenChange={setScheduleOpen} />}
                </>
            )}
        </section>
    );
}

/** The agents the Browse pill previews: the most-run agents first (each run
 *  carries its agent id), topped up to four from the built-ins — with no
 *  run history at all, the built-ins are the few defaults shown. */
function featuredAgents(agents: AgentCardSummary[], runs: any[]): AgentCardSummary[] {
    const counts = new Map<string, number>();
    for (const r of runs) {
        const id = r?.agent_id;
        if (id) counts.set(id, (counts.get(id) || 0) + 1);
    }
    const used = agents
        .filter((a) => (counts.get(a.id) || 0) > 0)
        .sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0));
    const rest = agents.filter((a) => !(counts.get(a.id) || 0));
    const defaults = [...rest.filter((a) => a.built_in), ...rest.filter((a) => !a.built_in)];
    return [...used, ...defaults].slice(0, 4);
}

/** The sectors the two finder pills preview — the Browse-agents stack's
 *  logic with sector art: runs the user actually pointed at a sector
 *  (share_name resolves through the registry's names/aliases) come first,
 *  most-run order, topped up to four from the broad defaults. Runs on
 *  single stocks resolve nothing (a company name isn't a sector name) and
 *  are simply skipped. */
const DEFAULT_SECTORS = ["Technology", "Financials", "Healthcare", "Energy"];
function featuredSectors(runs: any[]): { name: string; image: string }[] {
    const counts = new Map<string, { name: string; image: string; n: number }>();
    for (const r of runs) {
        const image = sectorArtMatch(String(r?.share_name || ""));
        if (!image) continue;
        const name = String(r.share_name);
        const prev = counts.get(image);
        if (prev) prev.n += 1;
        else counts.set(image, { name, image, n: 1 });
    }
    const picked = [...counts.values()].sort((a, b) => b.n - a.n);
    for (const name of DEFAULT_SECTORS) {
        if (picked.length >= 4) break;
        const image = sectorArtMatch(name)!;
        if (!picked.some((p) => p.image === image)) picked.push({ name, image, n: 0 });
    }
    return picked.slice(0, 4);
}

/** The four finders — a row of content-hugging pills straight on the page
 *  (no card, no rule). Three land on their own card in Research → New
 *  research; Browse agents goes straight to the agent library, which is
 *  what its name promises. Same translucent-hue pill as the run actions, at
 *  button size, each wearing the animated glyph set so the hover plays. The
 *  agent pill carries the live count of agent cards, so it says how many
 *  there are. */
function FinderActions({ agents, runs }: { agents: AgentCardSummary[]; runs: any[] }) {
    const agentsHover = useIconHover();
    const sectorsHover = useIconHover();
    const stocksHover = useIconHover();
    const screenHover = useIconHover();
    const featured = featuredAgents(agents, runs);
    const sectorStack = featuredSectors(runs);

    // The user's own lists — the "My watchlists" pill stacks their marks.
    const [lists, setLists] = useState<WatchlistRow[]>([]);
    useEffect(() => {
        WatchlistService.list()
            .then((rows) => setLists(Array.isArray(rows) ? rows : []))
            .catch(() => { /* no lists → the pill carries no stack */ });
    }, []);

    const PILL =
        "cta-pill group/pill flex h-9 w-fit cursor-pointer items-center gap-2.5 rounded-[10px] px-5 font-app-body text-base font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";
    /* DESIGN.md button types on the two stock finders: "Find awesome stocks"
       is the heavy (solid blue, white ink), "Screen awesome stocks" the med
       (tinted fill, blue ink, thin edge in dark). The classes live in
       index.css beside .cta-pill — hover fills can't be utilities here. */
    const HEAVY = PILL.replace("cta-pill", "btn-heavy");
    const MED = PILL.replace("cta-pill", "btn-med");
    const COUNT =
        "inline-flex shrink-0 items-center rounded-[5px] px-1.5 py-0.5 font-app-body text-caption leading-none tabular-nums";
    /* The overlapping preview: each chip punches out of the last with a ring
       in the canvas colour. Hovering the pill un-overlaps the stack a step;
       hovering a chip pops it above its neighbours. */
    const AVATAR =
        "relative -ml-2 flex shrink-0 rounded-full ring-2 ring-[var(--surface-canvas)] transition-[margin,transform] duration-200 ease-out first:ml-0 first:group-hover/pill:ml-0 group-hover/pill:ml-1 hover:z-10 hover:scale-[1.35]";

    return (
        <nav aria-label="Research shortcuts" data-testid="finder-actions" className="flex flex-wrap gap-2.5">
            <Link
                to="/workspace/agents"
                onMouseEnter={agentsHover.onMouseEnter}
                onMouseLeave={agentsHover.onMouseLeave}
                className={PILL}
                style={{ "--cta-hue": "var(--signal-caution)", "--cta-ink": "var(--signal-caution-text)" } as CSSProperties}
            >
                <UsersIcon ref={agentsHover.ref} size={20} className="shrink-0" aria-hidden="true" />
                Browse agents
                {featured.length > 0 ? (
                    <span
                        role="img"
                        aria-label={`${agents.length} agents`}
                        className="flex shrink-0 items-center"
                    >
                        {featured.map((a) => (
                            <span key={a.id} className={AVATAR}>
                                <AgentIcon name={a.name} icon={a.icon} size={22} />
                            </span>
                        ))}
                    </span>
                ) : (
                    <span
                        data-testid="agent-count"
                        className={COUNT}
                        style={{
                            background: "color-mix(in srgb, var(--signal-caution) 24%, transparent)",
                            color: "var(--signal-caution-text)",
                        }}
                    >
                        {agents.length}
                    </span>
                )}
            </Link>
            <Link
                to="/research?tab=new-run&card=sectors&fresh=1"
                data-testid="opportunities"
                onMouseEnter={sectorsHover.onMouseEnter}
                onMouseLeave={sectorsHover.onMouseLeave}
                className={PILL}
                style={{ "--cta-hue": "var(--signal-positive)", "--cta-ink": "var(--signal-positive-text)" } as CSSProperties}
            >
                <SectorsIcon ref={sectorsHover.ref} size={20} className="shrink-0" aria-hidden="true" />
                Find awesome sectors
                {/* The same preview stack the Browse pill wears, in sector
                    art: the sectors this user actually ran on, then the
                    broad defaults. Chips are the images themselves — the
                    AVATAR classes sit directly on each img so the overlap
                    and hover-pop read identically. */}
                <span
                    role="img"
                    aria-label={`${sectorStack.length} sectors`}
                    className="flex shrink-0 items-center"
                >
                    {sectorStack.map((s) => (
                        <img
                            key={s.image}
                            src={s.image}
                            alt=""
                            className={`${AVATAR} size-[22px] object-cover`}
                        />
                    ))}
                </span>
            </Link>
            <Link
                to="/research?tab=new-run&card=stocks&fresh=1"
                onMouseEnter={stocksHover.onMouseEnter}
                onMouseLeave={stocksHover.onMouseLeave}
                className={HEAVY}
            >
                <StocksIcon ref={stocksHover.ref} size={20} className="shrink-0" aria-hidden="true" />
                Find awesome stocks
            </Link>
            <Link
                to="/research?tab=new-run&card=screen&fresh=1"
                onMouseEnter={screenHover.onMouseEnter}
                onMouseLeave={screenHover.onMouseLeave}
                className={MED}
            >
                <FilterIcon ref={screenHover.ref} size={20} className="shrink-0" aria-hidden="true" />
                Screen awesome stocks
                {/* The sector preview stack again — a screen is aimed at a
                    universe, and the tiles say which ones. */}
                <span
                    role="img"
                    aria-label={`${sectorStack.length} sectors`}
                    className="flex shrink-0 items-center"
                >
                    {sectorStack.map((s) => (
                        <img
                            key={s.image}
                            src={s.image}
                            alt=""
                            className={`${AVATAR} size-[22px] object-cover`}
                        />
                    ))}
                </span>
            </Link>
            {/* My watchlists — the personal shortcut pill, accent tint, wearing
                the same overlapping avatar stack: one disco mark per list,
                seeded by its id (up to three, same as the agent preview). */}
            <Link
                to="/watchlists"
                data-testid="my-watchlists"
                className={PILL}
            >
                <Star size={20} className="shrink-0" aria-hidden="true" />
                My watchlists
                {lists.length > 0 && (
                    <span
                        role="img"
                        aria-label={`${lists.length} watchlists`}
                        className="flex shrink-0 items-center"
                    >
                        {lists.slice(0, 3).map((l) => (
                            <span key={l.id} className={AVATAR}>
                                <ListAvatar seed={l.id} size={22} />
                            </span>
                        ))}
                    </span>
                )}
            </Link>
        </nav>
    );
}

export default function HomePage() {
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [runs, setRuns] = useState<any[]>([]);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    // One market switch for the whole app, read from the navbar's toggle:
    // the tape and both boards all follow it.
    const [region] = useMarketRegion();
    // The CTAs' icons are the animated kind — hovering the pill plays the
    // glyph (the clock winds, the play triangle nudges into its frame).
    const scheduleHover = useIconHover();
    const runHover = useIconHover();
    const portfolioHover = useIconHover();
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
        <div className="min-h-full flex flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
            <h1 className="sr-only">Relativity</h1>
            {/* One gutter: the page's 24px side inset, kept between the
                navbar and the first row (navbar pad 12 + pt-3 12). */}
            <div className="pb-12">
                {/* The two run actions — small, quiet, out of the way of the
                    finders that now own the right column. */}
                <div className="flex flex-wrap items-center gap-2.5 pt-3">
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
                        className="cta-pill flex h-7 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 font-app-body text-body-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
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

                {/* Two columns, the original split: the narrow left runs the
                    tape over the inbox and stays put while the page scrolls;
                    the wide right stacks the finders (also pinned) over the
                    two market boards and the watchlist — only those three
                    move. */}
                <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(260px,1fr)_minmax(0,3fr)]">
                    <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-3 lg:max-h-[calc(100vh-1.5rem)] lg:self-start lg:overflow-y-auto lg:[&::-webkit-scrollbar]:hidden lg:[scrollbar-width:none]">
                        <TickerTape region={region} />
                        <ScheduledAgentsCard jobs={jobs} agents={agents} runs={runs} />
                    </div>

                    <div className="flex min-w-0 flex-col gap-4">
                        {/* Pinned above the boards: its own canvas wash and a
                            16px tail (`-mb-4` + `pb-4`) so the cards slide
                            under it instead of showing through the gap. */}
                        <div className="bg-[var(--surface-canvas)] lg:sticky lg:top-3 lg:z-20 lg:-mb-4 lg:pt-1 lg:pb-4">
                            <FinderActions agents={agents} runs={runs} />
                        </div>
                        <IndicesBoard region={region} />
                        <MoversBoard region={region} />
                        <div className={`${PANEL} p-3 lg:max-h-[60vh] lg:overflow-y-auto [&::-webkit-scrollbar]:hidden [scrollbar-width:none] [&>section]:pb-0`}>
                            <WatchlistPanel runs={runs} plugins={plugins} />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
