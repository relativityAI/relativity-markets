import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BadgeCheck, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { AgentService, AnalysisService, type AgentCardSummary } from "@/db";
import AgentIcon from "@/components/shared/AgentIcon";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";
import { toaster } from "@/compat/ui";

/**
 * Manage — the agent library as a marketplace: two sections of cards under
 * one search strip. **Featured** holds the shipped, read-only cards;
 * **My Agents** holds what the user saved. Each card says the two things a
 * reader asks before opening one — how many runs it has taken and how many
 * stocks it has covered — read from the run list the page already loads,
 * so there is no call per agent. The class marks live once, on the section
 * heading, not on every card; a custom card keeps its edit and delete
 * behind its own hover, so the grid stays a grid of agents.
 */

/** The search bar's chrome — the same raised pill every page wears. */
const SEARCH_CLS =
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! pl-8 pr-3 font-app-body text-sm text-[var(--ink-primary)] shadow-none outline-none placeholder:text-[var(--ink-tertiary)] focus-visible:ring-0";

/** The card grid's rhythm at every width: two up on a phone, five on a
 *  wide desk, one gutter throughout. */
const GRID_CLS = "grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5";

/** The section's one mark as a quiet chip beside its heading — the
 *  built-in badge the cards used to wear, said once for the whole row of
 *  them. */
function SectionNote({ children }: { children: ReactNode }) {
    return (
        <span
            className="card-shadow inline-flex shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-app-body text-[11px] leading-none"
            style={{
                background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                color: "var(--accent-primary)",
            }}
        >
            <BadgeCheck className="size-3" aria-hidden />
            {children}
        </span>
    );
}

/** One run row as the library reads it — enough to count an agent's runs
 *  and the stocks it covered. */
type RunRow = {
    agent_id?: string | null;
    symbol?: string | null;
    source?: string | null;
    status?: string | null;
};

type RunStat = { runs: number; stocks: number };

/** Statuses a run counts as analysed — the same set the insights endpoint
 *  groups by, so a card's number and the detail page's number agree. */
const DONE = new Set(["complete", "completed", "success"]);

/** Fold the run list into one count per agent: every run it took, and the
 *  distinct source:symbol pairs among the runs that finished. */
function statIndex(rows: RunRow[]): Map<string, RunStat> {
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

/** One marketplace card: the agent's mark at full size, its name, and the
 *  two counts that say how much it has done — left-aligned on the reading
 *  edge, the way a listing sets its metadata under a centered title. The
 *  card carries no border: it is one step of the panel's own surface with
 *  the product's shadow under it, and it lifts to the panel's white under
 *  the pointer. The body opens the agent; a custom card's edit and delete
 *  sit at its foot, where a listing keeps its actions. */
function AgentCard({
    agent,
    stat,
    onDelete,
}: {
    agent: AgentCardSummary;
    /** null until the run list answers — the card shows em dashes, not a
     *  zero it has not earned. */
    stat: RunStat | null;
    onDelete: (a: AgentCardSummary) => void;
}) {
    const href = `/workspace/agents/${encodeURIComponent(agent.id)}`;
    return (
        <li
            data-testid={`agent-card-${agent.id}`}
            className="card-shadow flex min-w-0 flex-col overflow-hidden rounded-[10px] bg-[var(--surface-recessed)] transition-[box-shadow,background-color] duration-150 hover:[background-color:var(--surface-floating)] focus-within:[background-color:var(--surface-floating)] dark:bg-[var(--surface-sunken)]"
        >
            <Link
                to={href}
                className="flex min-w-0 flex-1 flex-col px-4 pt-5 pb-4 text-center focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)]/40 focus-visible:outline-none"
            >
                <span className="mb-3 flex justify-center">
                    <AgentIcon name={agent.name || "Agent"} icon={agent.icon} size={64} />
                </span>
                <span className="mb-1.5 w-full truncate font-app-body text-[15px] leading-[1.3] font-medium text-[var(--ink-primary)]">
                    {agent.name}
                </span>
                {/* The card's evidence: two quiet counts on the left,
                    no plot — the numbers a reader weighs before opening
                    it. */}
                <span className="flex flex-col gap-1.5 text-left font-app-body text-[12.5px] leading-[1.3] tabular-nums text-[var(--ink-secondary)]">
                    <span>
                        {stat ? stat.stocks : "—"} stock{stat && stat.stocks === 1 ? "" : "s"} analyzed
                    </span>
                    <span>
                        {stat ? stat.runs : "—"} run{stat && stat.runs === 1 ? "" : "s"}
                    </span>
                </span>
            </Link>
            {!agent.built_in && (
                <span className="flex items-center justify-end gap-0.5 px-4 pb-1.5 pt-3">
                    <Link
                        to={`${href}/edit`}
                        aria-label={`Edit ${agent.name}`}
                        title={`Edit ${agent.name}`}
                        className="flex size-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-floating)] hover:text-[var(--ink-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40 focus-visible:outline-none"
                    >
                        <Pencil className="size-3.5" />
                    </Link>
                    <button
                        type="button"
                        aria-label={`Delete ${agent.name}`}
                        title={`Delete ${agent.name}`}
                        onClick={() => onDelete(agent)}
                        className="flex size-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-floating)] hover:text-[var(--signal-negative)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40 focus-visible:outline-none"
                    >
                        <Trash2 className="size-3.5" />
                    </button>
                </span>
            )}
        </li>
    );
}

/** One section heading over its own grid: the name on the left, how many
 *  of this kind the search left on the right. */
function AgentSection({
    title,
    note,
    agents,
    statOf,
    onDelete,
}: {
    title: string;
    /** The section's one fact — said here once, not on every card. */
    note?: ReactNode;
    agents: AgentCardSummary[];
    statOf: (a: AgentCardSummary) => RunStat | null;
    onDelete: (a: AgentCardSummary) => void;
}) {
    return (
        <section
            aria-label={title}
            data-testid={`agent-section-${title.toLowerCase().replace(/\s+/g, "-")}`}
        >
            <div className="flex items-center justify-between gap-3 px-1 pb-2.5">
                <div className="flex min-w-0 items-center gap-2">
                    <h3 className="min-w-0 truncate font-app-body text-[14px] font-medium text-[var(--ink-primary)]">
                        {title}
                    </h3>
                    {note}
                </div>
                <span className="shrink-0 font-app-body text-[12px] tabular-nums text-[var(--ink-tertiary)]">
                    {agents.length} agent{agents.length === 1 ? "" : "s"}
                </span>
            </div>
            <ul className={GRID_CLS}>
                {agents.map((a) => (
                    <AgentCard key={a.id} agent={a} stat={statOf(a)} onDelete={onDelete} />
                ))}
            </ul>
        </section>
    );
}

export default function AgentLibrary() {
    const navigate = useNavigate();
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    // null = the run list has not answered (or could not) — every card
    // shows em dashes until it does, rather than a zero it has not earned.
    const [runRows, setRunRows] = useState<RunRow[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState(false);
    const [query, setQuery] = useState("");
    const [deleting, setDeleting] = useState<AgentCardSummary | null>(null);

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
    }, [loadAgents]);

    const stats = useMemo(() => (runRows ? statIndex(runRows) : null), [runRows]);
    // An agent absent from the index simply has no runs — the run list has
    // answered, so it earns a zero. Only a list that never arrived shows
    // the em dashes.
    const statOf = useCallback(
        (a: AgentCardSummary): RunStat | null =>
            stats ? (stats.get(a.id) ?? { runs: 0, stocks: 0 }) : null,
        [stats],
    );

    const lower = query.trim().toLowerCase();
    const rows = useMemo(
        () =>
            agents.filter(
                (a) => !lower || `${a.name} ${a.id} ${a.category}`.toLowerCase().includes(lower),
            ),
        [agents, lower],
    );
    const featured = useMemo(() => rows.filter((a) => a.built_in), [rows]);
    const mine = useMemo(() => rows.filter((a) => !a.built_in), [rows]);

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

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel
                strip={
                    <>
                        <div className="flex min-w-0 shrink-0 items-center gap-x-4">
                            <div className="relative w-52 sm:w-60">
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
                            {!loading && (
                                <span className="shrink-0 font-app-body text-[14px] tabular-nums text-[var(--ink-tertiary)]">
                                    {rows.length} agent{rows.length === 1 ? "" : "s"}
                                </span>
                            )}
                        </div>
                        <Button
                            size="sm"
                            className="h-8 gap-1.5 px-3.5"
                            data-testid="new-agent"
                            onClick={() => navigate("/workspace/agents/new")}
                        >
                            <Plus className="size-4" /> New agent
                        </Button>
                    </>
                }
            >
                {loading ? (
                    <div
                        className="px-4 py-4"
                        role="status"
                        aria-label="Loading agents"
                    >
                        {/* The cards' own geometry, so the grid lands
                            without the panel moving. */}
                        <div className={GRID_CLS}>
                            {Array.from({ length: 6 }).map((_, i) => (
                                <div
                                    key={i}
                                    className="card-shadow h-[176px] animate-pulse rounded-[10px] bg-[var(--surface-recessed)] dark:bg-[var(--surface-sunken)]"
                                />
                            ))}
                        </div>
                    </div>
                ) : fetchError ? (
                    <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
                        <p className="font-app-body text-[15px] text-[var(--ink-primary)]">
                            The Workspace could not reach the server.
                        </p>
                        <Button className="mt-4" variant="outline" size="sm" onClick={loadAgents}>
                            Retry
                        </Button>
                    </div>
                ) : rows.length === 0 ? (
                    <div className="m-4 flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[color:var(--hairline)] px-5 py-12 text-center">
                        <p className="font-app-body text-[15px] text-[var(--ink-primary)]">
                            {lower ? "No agents match that search." : "No agents yet."}
                        </p>
                        {!lower && (
                            <>
                                <p className="mx-auto mt-1.5 max-w-[46ch] font-app-body text-[13px] text-[var(--ink-tertiary)]">
                                    Create one: pick skills, a model and a prompt, then run it from the run form.
                                </p>
                                <Button className="mt-4" size="sm" onClick={() => navigate("/workspace/agents/new")}>
                                    <Plus className="size-4" /> New agent
                                </Button>
                            </>
                        )}
                    </div>
                ) : (
                    <div className="space-y-6 px-4 py-4">
                        {featured.length > 0 && (
                            <AgentSection
                                title="Featured"
                                note={<SectionNote>Built-in</SectionNote>}
                                agents={featured}
                                statOf={statOf}
                                onDelete={setDeleting}
                            />
                        )}

                        {mine.length > 0 ? (
                            <AgentSection
                                title="My Agents"
                                agents={mine}
                                statOf={statOf}
                                onDelete={setDeleting}
                            />
                        ) : (
                            !lower && (
                                <section aria-label="My Agents" data-testid="agent-section-my-agents">
                                    <div className="flex items-baseline justify-between gap-3 px-1 pb-2.5">
                                        <h3 className="font-app-body text-[14px] font-medium text-[var(--ink-primary)]">
                                            My Agents
                                        </h3>
                                        <span className="shrink-0 font-app-body text-[12px] tabular-nums text-[var(--ink-tertiary)]">
                                            0 agents
                                        </span>
                                    </div>
                                    <div className="flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[color:var(--hairline)] px-5 py-10 text-center">
                                        <p className="font-app-body text-[14px] text-[var(--ink-primary)]">
                                            No agents of your own yet.
                                        </p>
                                        <p className="mx-auto mt-1.5 max-w-[46ch] font-app-body text-[13px] text-[var(--ink-tertiary)]">
                                            Create one: pick skills, a model and a prompt, then run it from the run form.
                                        </p>
                                        <Button className="mt-4" size="sm" onClick={() => navigate("/workspace/agents/new")}>
                                            <Plus className="size-4" /> New agent
                                        </Button>
                                    </div>
                                </section>
                            )
                        )}
                    </div>
                )}
            </DeskPanel>

            <ConfirmDialog
                open={!!deleting}
                title={deleting ? `Delete ${deleting.name}?` : ""}
                message="Runs that used it keep their saved agent name; new runs fall back to the default agent."
                confirmLabel="Delete"
                onCancel={() => setDeleting(null)}
                onConfirm={removeAgent}
            />
        </WorkspaceDesk>
    );
}
