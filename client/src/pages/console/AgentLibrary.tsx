import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BadgeCheck, List, Pencil, Plus, Search, Trash2, type LucideIcon } from "lucide-react";
import { AgentService, type AgentCardSummary } from "@/db";
import { ModelLogo } from "@/lib/modelLogos";
import { useSkillIndex } from "@/lib/skillLinks";
import { useDefaultModel } from "@/lib/useDefaultModel";
import AgentIcon from "@/components/shared/AgentIcon";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";
import { toaster } from "@/compat/ui";
import { cn } from "@/lib/utils";

/**
 * Manage — one table of agent cards inside the workspace desk: heading line
 * with the count and the New action, a control strip (search + type filter),
 * then the table on the card's own rhythm — fixed columns, uniform cells,
 * badges instead of prose. Built-ins are read-only; custom cards edit and
 * delete.
 */

const HEAD_CLS = "py-2.5 pr-3 align-bottom text-left font-app-body text-[13px] font-normal text-[var(--ink-tertiary)]";
const CELL_CLS = "py-3 pr-3 align-top font-app-body text-[14px] font-normal text-[var(--ink-primary)]";
const ROW_CLS = "cursor-pointer transition-colors hover:bg-[var(--surface-recessed)]";
/** The search bar's chrome — the same raised pill every page wears. */
const SEARCH_CLS =
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! pl-8 pr-3 font-app-body text-sm text-[var(--ink-primary)] shadow-none outline-none placeholder:text-[var(--ink-tertiary)] focus-visible:ring-0";

type TypeFilter = "all" | "builtin" | "custom";
const FILTERS: { value: TypeFilter; label: string; Icon: LucideIcon }[] = [
    { value: "all", label: "All", Icon: List },
    { value: "builtin", label: "Built-in", Icon: BadgeCheck },
    { value: "custom", label: "Custom", Icon: Pencil },
];

/** The mini-card badge language: a rounded chip on the card's shadow, a
 *  quiet tint in its own tone — the same shape StatusTag wears. */
function TypeBadge({ builtIn }: { builtIn: boolean }) {
    return (
        <span
            className="card-shadow inline-flex w-fit shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-app-body text-[11px] leading-none whitespace-nowrap"
            style={{
                background: builtIn
                    ? "color-mix(in srgb, var(--accent-primary) 12%, transparent)"
                    : "var(--surface-recessed)",
                color: builtIn ? "var(--accent-primary)" : "var(--ink-secondary)",
            }}
        >
            {builtIn && <BadgeCheck className="size-3" aria-hidden />}
            {builtIn ? "Built-in" : "Custom"}
        </span>
    );
}

export default function AgentLibrary() {
    const navigate = useNavigate();
    const skillIdx = useSkillIndex();
    const defaultModel = useDefaultModel();
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState(false);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<TypeFilter>("all");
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
    }, [loadAgents]);

    const lower = query.trim().toLowerCase();
    const rows = useMemo(
        () =>
            agents.filter(
                (a) =>
                    (filter === "all" || (filter === "builtin" ? a.built_in : !a.built_in)) &&
                    (!lower ||
                        `${a.name} ${a.id} ${a.description} ${a.category}`.toLowerCase().includes(lower)),
            ),
        [agents, lower, filter],
    );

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
                heading="My Agents"
                actions={
                    <Button
                        size="sm"
                        className="h-8 gap-1.5 px-3.5"
                        data-testid="new-agent"
                        onClick={() => navigate("/workspace/agents/new")}
                    >
                        <Plus className="size-4" /> New agent
                    </Button>
                }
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
                        <div
                            role="group"
                            aria-label="Filter by type"
                            className="flex shrink-0 items-center gap-0.5 rounded-[11px] bg-[var(--surface-raised)] p-1"
                        >
                            {FILTERS.map(({ value, label, Icon }) => {
                                const on = filter === value;
                                return (
                                    <button
                                        key={value}
                                        type="button"
                                        aria-pressed={on}
                                        aria-label={label}
                                        title={label}
                                        onClick={() => setFilter(value)}
                                        data-testid={`agent-filter-${value}`}
                                        className={cn(
                                            "flex size-7 cursor-pointer items-center justify-center rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/50",
                                            on
                                                ? "bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-[0_1px_2px_0_rgb(0_0_0_/_0.10)] ring-1 ring-black/[0.06] dark:bg-[var(--surface-raised-hover)] dark:shadow-none dark:ring-white/[0.07]"
                                                : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                                        )}
                                    >
                                        <Icon className="size-4" aria-hidden />
                                        <span className="sr-only">{label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </>
                }
            >
                {loading ? (
                    <div className="space-y-3 px-4 py-4" role="status" aria-label="Loading agents">
                        {Array.from({ length: 4 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]" />
                        ))}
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
                            {lower || filter !== "all" ? "No agents match that search." : "No agents yet."}
                        </p>
                        {!lower && filter === "all" && (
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
                    <div className="overflow-x-auto px-4 pt-1 pb-3">
                        <table className="w-full min-w-[680px] table-fixed border-collapse text-[15px]">
                            {/* Fixed rhythm: the name column takes the slack,
                                every other column holds its width — rows line
                                up no matter what each cell holds. */}
                            <colgroup>
                                <col className="w-[48px]" />
                                <col />
                                <col className="w-[180px]" />
                                <col className="w-[88px]" />
                                <col className="w-[72px]" />
                                <col className="w-[68px]" />
                            </colgroup>
                            <thead>
                                <tr className="border-b border-[var(--hairline)]">
                                    <th scope="col" className={cn(HEAD_CLS, "pl-1")}>
                                        <span className="sr-only">Agent</span>
                                    </th>
                                    <th scope="col" className={HEAD_CLS}>Name</th>
                                    <th scope="col" className={HEAD_CLS}>Desc</th>
                                    <th scope="col" className={HEAD_CLS}>Type</th>
                                    <th scope="col" className={HEAD_CLS}>Skills</th>
                                    <th scope="col" className={cn(HEAD_CLS, "pr-1 text-right")}>
                                        <span className="sr-only">Actions</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((a) => (
                                    <tr
                                        key={a.id}
                                        className={ROW_CLS}
                                        data-testid={`agent-row-${a.id}`}
                                        onClick={(e) => {
                                            // Row = open the agent; the row's own controls keep their clicks.
                                            if ((e.target as HTMLElement).closest("button, a")) return;
                                            navigate(`/workspace/agents/${a.id}`);
                                        }}
                                    >
                                        <td className={cn(CELL_CLS, "pl-1")}>
                                            <AgentIcon name={a.name} icon={a.icon} size={36} />
                                        </td>
                                        <td className={CELL_CLS}>
                                            <div className="flex min-w-0 flex-col gap-0.5">
                                                <Link
                                                    to={`/workspace/agents/${encodeURIComponent(a.id)}`}
                                                    title={a.id}
                                                    className="truncate text-[15px] text-[var(--ink-primary)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                                                >
                                                    {a.name}
                                                </Link>
                                                {/* The model the card rides — a run's second line,
                                                    here where the Model column used to stand. */}
                                                <span className="flex min-w-0 items-center gap-1.5 font-app-body text-[13px] text-[var(--ink-tertiary)]">
                                                    <ModelLogo
                                                        model={a.llm === "default_llm" ? defaultModel || "default" : a.llm}
                                                        size={14}
                                                    />
                                                    <span className="truncate">
                                                        {a.llm === "default_llm" ? defaultModel || "default" : a.llm}
                                                    </span>
                                                </span>
                                            </div>
                                        </td>
                                        <td className="py-3 pr-3 align-top">
                                            <span className="block truncate font-app-body text-[13px] whitespace-nowrap text-[var(--ink-tertiary)] [mask-image:linear-gradient(to_right,#000_72%,transparent)]">
                                                {a.description || "—"}
                                            </span>
                                        </td>
                                        <td className={CELL_CLS}>
                                            <TypeBadge builtIn={!!a.built_in} />
                                        </td>
                                        <td className={cn(CELL_CLS, "whitespace-nowrap")}>
                                            {a.skills.length ? (
                                                `${a.skills.length} skill${a.skills.length === 1 ? "" : "s"}`
                                            ) : (
                                                <span className="text-[var(--ink-tertiary)]">None</span>
                                            )}
                                            <span className="sr-only">
                                                {a.skills.map((id) => skillIdx.get(id)?.name ?? id).join(", ")}
                                            </span>
                                        </td>
                                        <td className={cn(CELL_CLS, "pr-1 text-right")}>
                                            {a.built_in ? (
                                                <span className="font-app-body text-[12px] text-[var(--ink-tertiary)]">
                                                    View only
                                                </span>
                                            ) : (
                                                <span className="flex items-center justify-end gap-1">
                                                    <Link
                                                        to={`/workspace/agents/${encodeURIComponent(a.id)}/edit`}
                                                        aria-label={`Edit ${a.name}`}
                                                        title={`Edit ${a.name}`}
                                                        className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                                                    >
                                                        <Pencil className="size-4" />
                                                    </Link>
                                                    <button
                                                        type="button"
                                                        aria-label={`Delete ${a.name}`}
                                                        title={`Delete ${a.name}`}
                                                        onClick={() => setDeleting(a)}
                                                        className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--signal-negative)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                                                    >
                                                        <Trash2 className="size-4" />
                                                    </button>
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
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
