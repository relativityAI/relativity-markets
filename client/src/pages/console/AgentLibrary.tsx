import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronLeft, ChevronRight, Info, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Tooltip } from "radix-ui";
import {
    AgentService,
    AGENT_TYPE_IDS,
    agentTypeLabel,
    AnalysisService,
    listAgentTypes,
    type AgentAccuracy,
    type AgentCardSummary,
    type AgentHorizon,
    type AgentInsights,
    type AgentTypeId,
    type CronJobRow,
} from "@/db";
import AgentIcon from "@/components/shared/AgentIcon";
import { HORIZON_LABEL, accView } from "@/lib/accuracyView";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";
import { toaster } from "@/compat/ui";
import { FIELD_SEARCH } from "@/lib/fields";

/**
 * Manage — the agent library as a marketplace. One horizontal lane per agent
 * type, each a native scrolling carousel with arrow buttons. Cards show runs,
 * schedules and stocks analysed — read from the run and schedule lists the
 * page already loads, so there is no call per agent.
 *
 * Feel follows the fluid-interface rules: the card answers on pointer-down
 * (press), lifts on hover, and the lane's arrows report their own edges so a
 * control never offers a scroll that does not exist. Lane descriptions live
 * behind an info icon rather than sitting under every title.
 */

/** The search bar's chrome — the same raised pill every page wears. Focus
 *  keeps the app's global ring; it used to be switched off, which left the
 *  field with no visible focus at all. */
const SEARCH_CLS = `${FIELD_SEARCH} h-8 w-full font-app-body`;

/** The count that sits by each lane title — ink, not a signal colour: it is
 *  structure, not an alert. */
const COUNT_CLS = "shrink-0 font-app-body text-body-sm font-semibold text-[var(--ink-tertiary)]";

/** Fixed card width keeps the icon large and the lane scannable. */
const CARD_W = 176;

/** A snap container rests a few px in from zero — its own px-1 padding — so
 *  "at the start" is not literal zero. 8px sits above that resting offset and
 *  below the smallest real scroll, so a genuine move always re-opens an arrow. */
const EDGE_EPS = 8;

/** Lane display order — Investor Clones lead the library, and Sector
 *  Analysts sit directly under the Screener lane. Display only: the
 *  canonical AGENT_TYPES order (the /agent-types route and the form's type
 *  picker) is untouched. */
const LANE_ORDER: readonly AgentTypeId[] = [
    "investor-clone",
    "screener",
    "sector-analyst",
    "equity-analyst",
    "macro-analyst",
    "portfolio-manager",
];

/** Sort rank for the lane list; unlisted types sort after the named six and
 *  keep their canonical relative order (Array#sort is stable). */
function laneRank(id: string): number {
    const i = LANE_ORDER.indexOf(id as AgentTypeId);
    return i === -1 ? LANE_ORDER.length : i;
}

/** Which agents the strip is showing: every card, or only the ones you made. */
type Scope = "all" | "mine";

/** One run row as the library reads it — enough to count an agent's runs
 *  and the stocks it covered. */
type RunRow = {
    agent_id?: string | null;
    symbol?: string | null;
    source?: string | null;
    status?: string | null;
};

type RunStat = { runs: number; stocks: number; schedules: number };

/** Statuses a run counts as analysed — the same set the insights endpoint
 *  groups by, so a card's number and the detail page's number agree. */
const DONE = new Set(["complete", "completed", "success"]);

/** Fold the run list into one count per agent: every run it took, and the
 *  distinct source:symbol pairs among the runs that finished. */
function statIndex(rows: RunRow[]): Map<string, Omit<RunStat, "schedules">> {
    const tally = new Map<string, { runs: number; keys: Set<string> }>();
    for (const r of rows) {
        if (!r.agent_id) continue;
        const id = String(r.agent_id);
        const entry = tally.get(id) ?? { runs: 0, keys: new Set<string>() };
        entry.runs += 1;
        if (r.symbol && DONE.has(String(r.status || "").toLowerCase())) {
            entry.keys.add(`${String(r.source || "").toUpperCase()}:${r.symbol}`);
        }
        tally.set(id, entry);
    }
    return new Map([...tally].map(([id, e]) => [id, { runs: e.runs, stocks: e.keys.size }]));
}

/** The window a card's accuracy is read over: the biggest one that actually
 *  has a figure — 1M first, then 1W, then 3M. */
const ACC_ORDER: AgentHorizon[] = ["1m", "1w", "3m"];

/** The first window with something honest to say, or null while the
 *  insights call has not answered (or the agent has no verdicts yet). */
function pickAccuracy(
    ins?: AgentInsights,
): { horizon: AgentHorizon; acc: AgentAccuracy } | null {
    if (!ins) return null;
    for (const h of ACC_ORDER) {
        const a = ins.accuracy?.[h];
        if (a && (a.ic != null || a.hit_rate != null)) return { horizon: h, acc: a };
    }
    return null;
}

/** One marketplace card: the agent's mark, its name and what it does, then
 *  its rating accuracy and run / schedule / stock counts. An unearned count
 *  — zero, or a run list that never arrived — reads as an em dash rather
 *  than a zero it has not earned. Press and hover feedback lives in
 *  `.agent-card` (index.css): the global no-hover-fill rule strips hover
 *  utilities. */
function AgentCard({
    agent,
    stat,
    acc,
    onDelete,
}: {
    agent: AgentCardSummary;
    /** null until the run list answers. */
    stat: RunStat | null;
    /** null until the insights call answers, or if it has no score. */
    acc: { horizon: AgentHorizon; acc: AgentAccuracy } | null;
    onDelete: (a: AgentCardSummary) => void;
}) {
    const href = `/workspace/agents/${encodeURIComponent(agent.id)}`;
    /** One tile of the 2×2 ledger: label above, value below. Zero and
     *  unknown both read as an em dash — a zero here means "nothing
     *  happened", not a number worth printing. Values are tabular so the
     *  figure never jitters as a count changes. */
    const tile = (
        label: string,
        value: ReactNode,
        opts?: { title?: string; color?: string },
    ) => (
        <div key={label} className="min-w-0">
            <dt
                title={label}
                className="truncate font-app-body text-caption font-medium tracking-[0.01em] text-[var(--ink-tertiary)]"
            >
                {label}
            </dt>
            <dd
                title={opts?.title}
                className="truncate font-app-body text-title leading-[1.2] font-semibold tabular-nums"
                style={{ color: opts?.color ?? "var(--ink-primary)" }}
            >
                {value}
            </dd>
        </div>
    );
    /** Zero and unknown counts both read as an em dash. */
    const count = (n: number | undefined) =>
        n === undefined || n === 0 ? "—" : n;
    const view = acc ? accView(acc.acc) : null;
    return (
        <li
            data-testid={`agent-card-${agent.id}`}
            style={{ width: CARD_W }}
            className="agent-card flex shrink-0 snap-start flex-col overflow-hidden rounded-[10px] bg-[var(--surface-recessed)] dark:bg-[var(--surface-sunken)]"
        >
            <Link
                to={href}
                className="flex min-w-0 flex-1 flex-col px-3.5 pt-3.5 pb-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
            >
                {/* Identity — mark first, then the name it belongs to. The
                    raised plate behind it keeps a transparent logo from
                    showing the card through it. */}
                <span className="mx-auto block aspect-square w-full overflow-hidden rounded-full bg-[var(--surface-raised)]">
                    <AgentIcon
                        name={agent.name || "Agent"}
                        icon={agent.icon}
                        size={140}
                        className="!size-full !rounded-full object-cover"
                    />
                </span>
                <span
                    title={agent.name}
                    className="mt-2.5 line-clamp-2 w-full text-center font-app-body text-body leading-[1.3] font-medium tracking-[-0.005em] text-[var(--ink-primary)]"
                >
                    {agent.name}
                </span>
                {agent.description && (
                    <span
                        title={agent.description}
                        className="mt-1 line-clamp-2 w-full text-center font-app-body text-caption leading-[1.4] tracking-[0.01em] text-[var(--ink-tertiary)]"
                    >
                        {agent.description}
                    </span>
                )}
                {/* Ledger — pushed to the foot so cards of different
                    description lengths still line their numbers up. Four
                    tiles in a 2×2: the label sits above its value, and a
                    hairline cuts the block off from the description above
                    so it reads as one panel. */}
                <dl className="mt-auto grid w-full grid-cols-2 gap-x-3 gap-y-2.5 border-t border-[var(--hairline)] pt-2.5">
                    {tile(
                        acc ? `Accuracy · ${HORIZON_LABEL[acc.horizon]}` : "Accuracy",
                        view?.text ?? "—",
                        {
                            title:
                                view?.title ??
                                "Not enough verdicts yet to score this window",
                            color: view?.color ?? "var(--ink-tertiary)",
                        },
                    )}
                    {tile("Runs", count(stat?.runs))}
                    {tile("Schedules", count(stat?.schedules))}
                    {tile("Stocks analyzed", count(stat?.stocks))}
                </dl>
            </Link>
            {!agent.built_in && (
                <span className="flex items-center justify-end gap-0.5 px-2.5 pt-0.5 pb-1.5">
                    <Link
                        to={`${href}/edit`}
                        aria-label={`Edit ${agent.name}`}
                        title={`Edit ${agent.name}`}
                        className="flex size-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-floating)] hover:text-[var(--ink-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
                    >
                        <Pencil className="size-3.5" />
                    </Link>
                    <button
                        type="button"
                        aria-label={`Delete ${agent.name}`}
                        title={`Delete ${agent.name}`}
                        onClick={() => onDelete(agent)}
                        className="flex size-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-floating)] hover:text-[var(--signal-negative-text)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
                    >
                        <Trash2 className="size-3.5" />
                    </button>
                </span>
            )}
        </li>
    );
}

/** The lane's one-line description, kept out of the layout: an info glyph
 *  beside the title that reveals the sentence on hover — and on focus, so
 *  the same text reaches a keyboard and a screen reader. */
function LaneInfo({ title, description }: { title: string; description: string }) {
    return (
        <Tooltip.Root>
            <Tooltip.Trigger asChild>
                <button
                    type="button"
                    aria-label={`About ${title}`}
                    className="flex shrink-0 cursor-pointer items-center justify-center rounded-full p-1 text-[var(--ink-tertiary)] transition-colors hover:text-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
                >
                    <Info className="size-3.5" aria-hidden />
                </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
                <Tooltip.Content
                    sideOffset={6}
                    style={{
                        background: "var(--surface-inverse)",
                        color: "var(--ink-inverse-primary)",
                        fontSize: "var(--text-caption)",
                        lineHeight: 1.45,
                        padding: "6px 9px",
                        borderRadius: 6,
                        maxWidth: 260,
                        zIndex: 60,
                    }}
                >
                    {description}
                    <Tooltip.Arrow style={{ fill: "var(--surface-inverse)" }} />
                </Tooltip.Content>
            </Tooltip.Portal>
        </Tooltip.Root>
    );
}

/** One type's lane: title with its count and info glyph, and cards in a
 *  native horizontal scroller. The arrows sit in the title row so the track
 *  runs the lane's full width — the first card then lines up with the title
 *  above it. They dim at the edge they cannot move to, and a soft fade marks
 *  where cards continue past the panel instead of a hard cut. */
function AgentLane({
    title,
    description,
    agents,
    statOf,
    accOf,
    onDelete,
}: {
    title: string;
    description?: string;
    agents: AgentCardSummary[];
    statOf: (a: AgentCardSummary) => RunStat | null;
    accOf: (a: AgentCardSummary) => { horizon: AgentHorizon; acc: AgentAccuracy } | null;
    onDelete: (a: AgentCardSummary) => void;
}) {
    const track = useRef<HTMLUListElement>(null);
    // Edges as measured, not assumed: start closed so no arrow promises a
    // scroll that is not there, then open the ones the track can reach.
    const [edges, setEdges] = useState({ left: false, right: false });

    const measure = useCallback(() => {
        const el = track.current;
        if (!el) return;
        const max = el.scrollWidth - el.clientWidth;
        setEdges({
            left: el.scrollLeft > EDGE_EPS,
            right: el.scrollLeft < max - EDGE_EPS,
        });
    }, []);

    // Before paint, so the arrows never flash the wrong state; again on
    // resize and scroll, and once more post-commit in case the ref was not
    // attached on the first pass.
    useLayoutEffect(measure, [measure, agents.length]);
    useEffect(() => {
        measure();
        const raf = requestAnimationFrame(measure);
        window.addEventListener("resize", measure);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("resize", measure);
        };
    }, [measure, agents.length]);

    const scroll = (dir: 1 | -1) => {
        const el = track.current;
        if (!el) return;
        // Honoured here because JS smooth-scrolling ignores the stylesheet's
        // reduced-motion override.
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollBy({ left: dir * CARD_W * 2, behavior: reduce ? "auto" : "smooth" });
    };

    const edgeBtn =
        "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--ink-primary)] shadow-none transition-[transform,opacity,color] duration-150 ease-out hover:text-[var(--accent-primary)] active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none disabled:cursor-default disabled:opacity-25 disabled:hover:text-[var(--ink-primary)]";

    return (
        <section
            aria-label={title}
            data-testid={`agent-lane-${title.toLowerCase().replace(/\s+/g, "-")}`}
        >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pb-2.5">
                <div className="flex min-w-0 items-center gap-1.5">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        {/* Display type gets negative tracking as it grows —
                            size-specific, not one value for every size. */}
                        <h2 className="font-app-body text-[19px] leading-[1.15] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
                            {title}
                        </h2>
                        <span className={COUNT_CLS}>
                            {agents.length} agent{agents.length === 1 ? "" : "s"}
                        </span>
                    </div>
                    {description && <LaneInfo title={title} description={description} />}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                    <button
                        type="button"
                        aria-label={`Scroll ${title} left`}
                        onClick={() => scroll(-1)}
                        disabled={!edges.left}
                        className={edgeBtn}
                    >
                        <ChevronLeft className="size-5" />
                    </button>
                    <button
                        type="button"
                        aria-label={`Scroll ${title} right`}
                        onClick={() => scroll(1)}
                        disabled={!edges.right}
                        className={edgeBtn}
                    >
                        <ChevronRight className="size-5" />
                    </button>
                </div>
            </div>
            <div className="relative">
                {/* Scroll-edge fades: where cards continue past the panel's
                    edge, so the lane reads as continuing rather than clipped. */}
                {edges.left && (
                    <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0 left-0 z-10 w-7"
                        style={{
                            backgroundImage:
                                "linear-gradient(to right, var(--surface-floating), transparent)",
                        }}
                    />
                )}
                {edges.right && (
                    <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0 right-0 z-10 w-7"
                        style={{
                            backgroundImage:
                                "linear-gradient(to left, var(--surface-floating), transparent)",
                        }}
                    />
                )}
                <ul
                    ref={track}
                    onScroll={measure}
                    className="flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pt-1 pb-3 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                    {agents.map((a) => (
                        <AgentCard
                            key={a.id}
                            agent={a}
                            stat={statOf(a)}
                            acc={accOf(a)}
                            onDelete={onDelete}
                        />
                    ))}
                </ul>
            </div>
        </section>
    );
}

export default function AgentLibrary() {
    const navigate = useNavigate();
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    // null = the run list has not answered (or could not) — every card
    // shows em dashes until it does, rather than a zero it has not earned.
    const [runRows, setRunRows] = useState<RunRow[] | null>(null);
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState(false);
    const [query, setQuery] = useState("");
    // "mine" narrows the library to the cards you created — without it your
    // own agents sit invisibly among the built-ins.
    const [scope, setScope] = useState<Scope>("all");
    const [deleting, setDeleting] = useState<AgentCardSummary | null>(null);
    const [descriptions, setDescriptions] = useState<Record<string, string>>({});

    const loadAgents = useCallback(() => {
        setLoading(true);
        setFetchError(false);
        AgentService.list()
            .then(setAgents)
            .catch(() => {
                setAgents([]);
                setFetchError(true);
            })
            .finally(() => setLoading(false));
    }, []);

    useEffect(() => {
        loadAgents();
        // The cards' numbers come from the run list — one call for every
        // agent on the page, the same rows the Runs page reads.
        AnalysisService.listAnalyses()
            .then((rows) => setRunRows(Array.isArray(rows) ? rows : []))
            .catch(() => setRunRows(null));
        AnalysisService.listCronJobs()
            .then(setJobs)
            .catch(() => setJobs([]));
        listAgentTypes()
            .then((types) => setDescriptions(Object.fromEntries(types.map((t) => [t.id, t.description]))))
            .catch(() => {});
    }, [loadAgents]);

    const stats = useMemo(() => (runRows ? statIndex(runRows) : null), [runRows]);
    // One count per agent for the schedules that ride it.
    const schedules = useMemo(() => {
        const tally = new Map<string, number>();
        for (const job of jobs) {
            if (job.payload?.kind !== "agentTurn" || !job.payload.agent_id) continue;
            const id = job.payload.agent_id;
            tally.set(id, (tally.get(id) ?? 0) + 1);
        }
        return tally;
    }, [jobs]);
    // An agent absent from the index simply has no runs — the run list has
    // answered, so it earns a zero. Only a list that never arrived shows
    // the em dashes.
    const statOf = useCallback(
        (a: AgentCardSummary): RunStat | null =>
            stats
                ? { ...(stats.get(a.id) ?? { runs: 0, stocks: 0 }), schedules: schedules.get(a.id) ?? 0 }
                : null,
        [stats, schedules],
    );

    const mineCount = useMemo(() => agents.filter((a) => !a.built_in).length, [agents]);

    // Rating accuracy per agent — one insights call each, but only for the
    // agents that actually have runs to score; the rest would answer with
    // nothing. Late and silent: a failed call just leaves the figure as a
    // dash, the same as "not enough verdicts".
    const [insights, setInsights] = useState<Record<string, AgentInsights>>({});
    useEffect(() => {
        if (!stats) return;
        const ids = agents
            .filter((a) => (stats.get(a.id)?.runs ?? 0) > 0)
            .map((a) => a.id);
        let live = true;
        Promise.allSettled(ids.map((id) => AgentService.insights(id))).then((done) => {
            if (!live) return;
            const next: Record<string, AgentInsights> = {};
            ids.forEach((id, i) => {
                const r = done[i];
                if (r.status === "fulfilled") next[id] = r.value;
            });
            setInsights(next);
        });
        return () => {
            live = false;
        };
    }, [agents, stats]);

    const accOf = useCallback(
        (a: AgentCardSummary) => pickAccuracy(insights[a.id]),
        [insights],
    );

    const lower = query.trim().toLowerCase();
    const rows = useMemo(() => {
        const scoped = scope === "mine" ? agents.filter((a) => !a.built_in) : agents;
        return scoped.filter(
            (a) =>
                !lower || `${a.name} ${a.id} ${a.type} ${a.description ?? ""}`.toLowerCase().includes(lower),
        );
    }, [agents, scope, lower]);

    // One lane per known type; an unrecognised stored type gets its own
    // lane rather than disappearing from the library. Order is the display
    // order above, Investor Clones first.
    const lanes = useMemo(() => {
        const grouped = new Map<string, AgentCardSummary[]>();
        for (const a of rows) {
            const key = AGENT_TYPE_IDS.includes(a.type as AgentTypeId) ? a.type : "other";
            const bucket = grouped.get(key) ?? [];
            bucket.push(a);
            grouped.set(key, bucket);
        }
        const known = [...AGENT_TYPE_IDS]
            .sort((a, b) => laneRank(a) - laneRank(b))
            .map((id) => ({
                id,
                title: agentTypeLabel(id),
                description: descriptions[id] ?? "",
                agents: grouped.get(id) ?? [],
            }));
        const extra = grouped.has("other")
            ? [{ id: "other", title: "Other", description: "", agents: grouped.get("other") ?? [] }]
            : [];
        return [...known, ...extra].filter((lane) => lane.agents.length > 0);
    }, [rows, descriptions]);

    const removeAgent = async () => {
        if (!deleting) return;
        try {
            await AgentService.remove(deleting.id);
            toaster.create({ title: `Deleted ${deleting.name}`, type: "success" });
            loadAgents();
        } catch (e: any) {
            toaster.create({
                title: "Delete failed",
                description: e?.response?.data?.error || e?.message || "That agent could not be deleted.",
                type: "error",
            });
        } finally {
            setDeleting(null);
        }
    };

    /** One half of the scope switch: pressed state is carried by ink and a
     *  raised plate, never a border. */
    const scopeBtn = (key: Scope, label: string) => (
        <button
            key={key}
            type="button"
            aria-pressed={scope === key}
            onClick={() => setScope(key)}
            className={
                scope === key
                    ? "cursor-pointer rounded-[6px] bg-[var(--surface-floating)] px-2.5 py-1 font-app-body text-label font-medium text-[var(--ink-primary)] shadow-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
                    : "cursor-pointer rounded-[6px] bg-transparent px-2.5 py-1 font-app-body text-label font-normal text-[var(--ink-tertiary)] shadow-none transition-colors hover:text-[var(--ink-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
            }
        >
            {label}
        </button>
    );

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel
                strip={
                    <>
                        <div className="flex min-w-0 flex-1 items-center gap-x-3">
                            {/* flex-1 (capped) so the strip holds one row at
                                every width instead of wrapping when the
                                switch and button arrive. */}
                            <div className="relative min-w-0 flex-1 sm:max-w-56">
                                <Search
                                    aria-hidden
                                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-tertiary)]"
                                />
                                <input
                                    type="search"
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                    placeholder="Search agents"
                                    aria-label="Search agents"
                                    data-testid="agent-search"
                                    className={SEARCH_CLS}
                                />
                            </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                            {/* All / My agents — the only way to find the cards
                                you made among the built-ins. */}
                            <div
                                role="group"
                                aria-label="Which agents to show"
                                className="flex items-center gap-0.5 rounded-full bg-[var(--surface-recessed)] p-0.5"
                            >
                                {scopeBtn("all", "All")}
                                {scopeBtn("mine", mineCount > 0 ? `My agents · ${mineCount}` : "My agents")}
                            </div>
                            <Button
                                size="sm"
                                className="h-8 gap-1.5 px-3.5 active:scale-95"
                                data-testid="new-agent"
                                onClick={() => navigate("/workspace/agents/new")}
                            >
                                <Plus className="size-4" /> New agent
                            </Button>
                        </div>
                    </>
                }
            >
                {loading ? (
                    <div className="px-4 py-4" role="status" aria-label="Loading agents">
                        <div className="flex gap-3 overflow-hidden">
                            {Array.from({ length: 6 }).map((_, i) => (
                                <div
                                    key={i}
                                    style={{ width: CARD_W }}
                                    className="h-[300px] shrink-0 animate-pulse rounded-[10px] bg-[var(--surface-recessed)] dark:bg-[var(--surface-sunken)]"
                                />
                            ))}
                        </div>
                    </div>
                ) : fetchError ? (
                    <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
                        <p className="font-app-body text-body-lg text-[var(--ink-primary)]">
                            The Workspace could not reach the server.
                        </p>
                        <Button className="mt-4" variant="outline" size="sm" onClick={loadAgents}>
                            Retry
                        </Button>
                    </div>
                ) : rows.length === 0 ? (
                    <div className="m-4 flex flex-col items-center justify-center rounded-[10px] bg-[var(--surface-recessed)] px-5 py-14 text-center">
                        <p className="font-app-body text-body-lg text-[var(--ink-primary)]">
                            {scope === "mine"
                                ? "You haven't created any agents yet."
                                : lower
                                    ? "No agents match that search."
                                    : "No agents yet."}
                        </p>
                        {(scope === "mine" || !lower) && (
                            <>
                                <p className="mx-auto mt-1.5 max-w-[46ch] font-app-body text-body-sm text-[var(--ink-tertiary)]">
                                    Create one: pick skills, a model and a prompt, then run it from the run
                                    form.
                                </p>
                                <Button className="mt-4" size="sm" onClick={() => navigate("/workspace/agents/new")}>
                                    <Plus className="size-4" /> New agent
                                </Button>
                            </>
                        )}
                    </div>
                ) : (
                    <Tooltip.Provider delayDuration={0}>
                        <div className="space-y-7 px-4 py-4">
                            {lanes.map((lane) => (
                                <AgentLane
                                    key={lane.id}
                                    title={lane.title}
                                    description={lane.description}
                                    agents={lane.agents}
                                    statOf={statOf}
                                    accOf={accOf}
                                    onDelete={setDeleting}
                                />
                            ))}
                        </div>
                    </Tooltip.Provider>
                )}
            </DeskPanel>

            <ConfirmDialog
                open={!!deleting}
                title={deleting ? `Delete ${deleting.name}?` : ""}
                message="Runs that used it keep their saved agent name; new runs fall back to the default agent. This can’t be undone."
                confirmLabel="Delete agent"
                onCancel={() => setDeleting(null)}
                onConfirm={removeAgent}
            />
        </WorkspaceDesk>
    );
}
