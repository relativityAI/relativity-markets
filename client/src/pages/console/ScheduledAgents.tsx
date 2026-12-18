import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { List, MoreHorizontal, Pause, Play, Plus, Search, Trash2, Zap } from "lucide-react";
import {
    AnalysisService,
    AgentService,
    humanize,
    payloadName,
    scheduleLabel,
    type AgentCardSummary,
    type CronJobRow,
} from "@/db";
import { timeUntil } from "@/lib/relativeTime";
import AgentIcon from "@/components/shared/AgentIcon";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";
import ScheduleDialog from "./ScheduleDialog";
import { toaster } from "@/compat/ui";
import { cn, errorCopy } from "@/lib/utils";

/**
 * Schedule — every scheduled agent at full width: the homepage inbox's row
 * (mark, name, outcome · cadence in the accent, the time as a mini card),
 * grown into a manage surface with search, an active/paused filter and the
 * row's own controls. "Schedule agent" opens the cadence popup.
 */

const PASSED = ["success", "complete", "completed", "ok"];
const FAILED = ["error", "failed", "timeout", "canceled", "cancelled"];

type StateFilter = "all" | "active" | "paused";
const FILTERS: { value: StateFilter; label: string; Icon: typeof List }[] = [
    { value: "all", label: "All", Icon: List },
    { value: "active", label: "Active", Icon: Zap },
    { value: "paused", label: "Paused", Icon: Pause },
];

const SEARCH_CLS =
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! pl-8 pr-3 font-app-body text-sm text-[var(--ink-primary)] shadow-none outline-none placeholder:text-[var(--ink-tertiary)] focus-visible:ring-0";

/** The row's time reads as a mini card — the homepage's tag, same shape:
 *  paused sits quiet and recessed, an armed schedule wears the accent, a live
 *  run the live signal. */
function whenTone(job: CronJobRow) {
    const running = job.state?.runningAtMs != null;
    if (!job.enabled) return { bg: "var(--surface-recessed)", color: "var(--ink-secondary)" };
    if (running) return { bg: "color-mix(in srgb, var(--signal-live) 14%, transparent)", color: "var(--signal-live-text)" };
    return { bg: "color-mix(in srgb, var(--accent-primary) 12%, transparent)", color: "var(--accent-ink-strong)" };
}

export default function ScheduledAgents() {
    const [searchParams, setSearchParams] = useSearchParams();
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<StateFilter>("all");
    const [busyId, setBusyId] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<CronJobRow | null>(null);
    const [dialogOpen, setDialogOpen] = useState(false);

    // The popup opens itself when a stock/watchlist cell sent ?symbol= here.
    const presetSymbol = searchParams.get("symbol");
    const presetSource = searchParams.get("source");
    const presetApplied = useRef(false);
    useEffect(() => {
        if (!presetSymbol || presetApplied.current) return;
        presetApplied.current = true;
        setDialogOpen(true);
    }, [presetSymbol]);

    const loadAgents = useCallback(() => {
        AgentService.list().then((l) => setAgents(Array.isArray(l) ? l : [])).catch(() => {});
    }, []);

    const [jobsLoaded, setJobsLoaded] = useState(false);
    const loadJobs = useCallback(() => {
        AnalysisService.listCronJobs()
            .then((r) => {
                if (Array.isArray(r)) setJobs(r);
                setJobsLoaded(true);
            })
            .catch(() => setJobsLoaded(true));
    }, []);

    useEffect(() => {
        loadAgents();
        loadJobs();
        // Every create/delete/enable pokes this event — the list never goes stale.
        window.addEventListener("cron-jobs-changed", loadJobs);
        return () => window.removeEventListener("cron-jobs-changed", loadJobs);
    }, [loadAgents, loadJobs]);

    // "now" for the relative labels: re-render every 30s so "in 5m" stays true.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(t);
    }, []);

    /** The card a job rides — only when the payload names a card this build
     *  actually ships. A legacy id (`warren-buffett`) must not borrow the
     *  first card's name: the row spells the id out instead (see `label`). */
    const agentFor = (job: CronJobRow) => {
        if (job.payload.kind !== "agentTurn") return undefined;
        // Bound outside the callbacks: the union only narrows here.
        const id = job.payload.agent_id;
        return agents.find((a) => a.id === id);
    };

    /** What the row calls its agent: the card when we have one, the stored
     *  id as words when the job points at an agent no longer listed, else
     *  the payload's own name (a command, a watchlist batch). */
    const labelFor = (job: CronJobRow) => {
        const agent = agentFor(job);
        if (agent) return agent.name;
        if (job.payload.kind === "agentTurn" && job.payload.agent_id) return humanize(job.payload.agent_id);
        return payloadName(job.payload);
    };

    const sorted = useMemo(() => {
        const rank = (j: CronJobRow) => (j.state?.runningAtMs != null ? 0 : j.enabled ? 1 : 2);
        const next = (j: CronJobRow) => j.state?.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
        return [...jobs].sort((a, b) => rank(a) - rank(b) || next(a) - next(b));
    }, [jobs]);

    const lower = query.trim().toLowerCase();
    const rows = sorted.filter((j) => {
        if (filter === "active" && !j.enabled) return false;
        if (filter === "paused" && j.enabled) return false;
        if (!lower) return true;
        const agent = labelFor(j);
        const stock = payloadName(j.payload);
        return `${agent} ${stock ?? ""} ${scheduleLabel(j.schedule)}`.toLowerCase().includes(lower);
    });

    const toggleJob = async (job: CronJobRow) => {
        setBusyId(job.id);
        try {
            await AnalysisService.setCronJobEnabled(job.id, !job.enabled);
        } catch (e) {
            toaster.create({ title: "Couldn’t update the schedule", description: errorCopy(e, "The schedule change didn’t save — try again."), type: "error" });
        } finally {
            setBusyId(null);
        }
    };

    /** Run Now: the manual trigger — dispatched through the engine so it
     *  lands in the job's history like a scheduled fire. */
    const runNow = async (job: CronJobRow) => {
        setBusyId(job.id);
        try {
            await AnalysisService.runCronJob(job.id);
            const name = payloadName(job.payload);
            toaster.create({ title: "Run started", description: name, type: "success" });
        } catch (error) {
            toaster.create({
                title: "Couldn’t run it now",
                description:
                    (error as { response?: { data?: { error?: string } } })?.response?.data?.error ||
                    (error as Error)?.message,
                type: "error",
            });
        } finally {
            setBusyId(null);
        }
    };

    const closeDialog = (open: boolean) => {
        setDialogOpen(open);
        if (!open && presetSymbol) {
            // The preset is spent: reloading the drawer must not re-open it.
            const next = new URLSearchParams(searchParams);
            next.delete("symbol");
            next.delete("source");
            setSearchParams(next, { replace: true });
        }
    };

    return (
        <WorkspaceDesk section="agents" scheduleCount={jobs.length}>
            <DeskPanel
                heading="Scheduled agents"
                actions={
                    <Button
                        size="sm"
                        className="h-8 gap-1.5 px-3.5"
                        data-testid="schedule-agent"
                        onClick={() => setDialogOpen(true)}
                    >
                        <Plus className="size-4" /> Schedule agent
                    </Button>
                }
                strip={
                    <>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                            <div className="relative w-52 sm:w-60">
                                <Search
                                    aria-hidden
                                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-tertiary)]"
                                />
                                <input
                                    type="search"
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                    placeholder="Search schedules"
                                    aria-label="Search schedules"
                                    data-testid="schedule-search"
                                    className={SEARCH_CLS}
                                />
                            </div>
                            {jobsLoaded && (
                                <span className="shrink-0 font-app-body text-body tabular-nums text-[var(--ink-tertiary)]">
                                    {rows.length} schedule{rows.length === 1 ? "" : "s"}
                                </span>
                            )}
                        </div>
                        <div
                            role="group"
                            aria-label="Filter by state"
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
                                        data-testid={`schedule-filter-${value}`}
                                        className={cn(
                                            "flex size-7 cursor-pointer items-center justify-center rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
                                            on
                                                ? "bg-[var(--surface-floating)] text-[var(--ink-primary)] ring-1 ring-black/[0.06] dark:bg-[var(--surface-raised-hover)] dark:shadow-none dark:ring-white/[0.07]"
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
                {rows.length === 0 ? (
                    <div className="m-4 flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[color:var(--hairline)] px-5 py-12 text-center">
                        <p className="font-app-body text-body-lg text-[var(--ink-primary)]">
                            {lower || filter !== "all" ? "No schedules match that search." : "Nothing scheduled yet."}
                        </p>
                        {!lower && filter === "all" && (
                            <>
                                <p className="mx-auto mt-1.5 max-w-[46ch] font-app-body text-body-sm text-[var(--ink-tertiary)]">
                                    Point an agent at a company and a cadence — it runs on its own and lands in Past runs.
                                </p>
                                <Button className="mt-4" size="sm" onClick={() => setDialogOpen(true)}>
                                    <Plus className="size-4" /> Schedule agent
                                </Button>
                            </>
                        )}
                    </div>
                ) : (
                    <ul className="py-1">
                        {rows.map((job) => {
                            const payload = job.payload;
                            const isAgent = payload.kind === "agentTurn";
                            const agent = agentFor(job);
                            const label = labelFor(job);
                            const symbol = isAgent ? payload.symbol : null;
                            const running = job.state?.runningAtMs != null;
                            const paused = !job.enabled;
                            const status = String(job.state?.lastStatus || "").toLowerCase();
                            const outcome = running
                                ? "Running now"
                                : !status
                                    ? "Waiting for the first run"
                                    : PASSED.includes(status)
                                        ? "Last run passed"
                                        : FAILED.includes(status)
                                            ? "Last run failed"
                                            : `Last run ${job.state.lastStatus}`;
                            const when = running
                                ? "now"
                                : paused
                                    ? "Paused"
                                    : job.state?.nextRunAtMs != null
                                        ? timeUntil(job.state.nextRunAtMs, now)
                                        : job.state?.lastRunAtMs != null
                                            ? timeUntil(job.state.lastRunAtMs, now)
                                            : "—";
                            const href = job.state?.lastRunId
                                ? `/runs/${encodeURIComponent(job.state.lastRunId)}`
                                : agent
                                    ? `/workspace/agents/${encodeURIComponent(agent.id)}`
                                    : "/runs?tab=new-run";
                            const tone = whenTone(job);

                            return (
                                <li
                                    key={job.id}
                                    data-state={paused ? "paused" : running ? "running" : "active"}
                                    className="relative flex items-center gap-3 px-4 py-3 transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                >
                                    <Link
                                        to={href}
                                        aria-label={`${label} — ${outcome}`}
                                        title={job.state?.lastError || `${outcome} · ${scheduleLabel(job.schedule)}`}
                                        className="absolute inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                    />
                                    <AgentIcon name={label || "Agent"} icon={agent?.icon} size={40} />

                                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                                        <span className="flex min-w-0 items-baseline gap-2">
                                            <span className="truncate font-app-body text-body text-[var(--ink-primary)]">
                                                {label || "Agent"}
                                            </span>
                                            {symbol && (
                                                <span className="shrink-0 font-app-body text-label text-[var(--ink-tertiary)]">
                                                    {symbol}
                                                </span>
                                            )}
                                            {running && (
                                                <span
                                                    aria-hidden
                                                    className="size-[6px] shrink-0 animate-pulse rounded-full"
                                                    style={{ background: "var(--signal-live-text)" }}
                                                />
                                            )}
                                        </span>
                                        <span className="truncate font-app-body text-label text-[var(--ink-tertiary)]">
                                            {outcome}
                                            {/* The cadence is the line's live part — it wears the accent. */}
                                            <span className="text-[var(--accent-primary)]">
                                                {" · "}{scheduleLabel(job.schedule)}
                                            </span>
                                        </span>
                                        {job.state.consecutiveErrors >= 2 && (
                                            <span
                                                className="truncate font-app-body text-label text-[var(--signal-negative-text)]"
                                                title={job.state.lastError ?? undefined}
                                            >
                                                {job.state.consecutiveErrors} consecutive failures —{" "}
                                                {job.state.lastError || "see run history"}
                                            </span>
                                        )}
                                    </span>

                                    <span
                                        className="card-shadow shrink-0 rounded-[6px] px-1.5 py-0.5 font-app-body text-caption tabular-nums"
                                        style={{ background: tone.bg, color: tone.color }}
                                    >
                                        {when}
                                    </span>

                                    {/* z-10: the row's stretched link covers the card. */}
                                    <button
                                        type="button"
                                        aria-label={paused ? `Resume ${label}` : `Pause ${label}`}
                                        title={paused ? "Resume" : "Pause"}
                                        disabled={busyId === job.id}
                                        aria-busy={busyId === job.id || undefined}
                                        onClick={() => void toggleJob(job)}
                                        className="relative z-10 flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:pointer-events-none disabled:opacity-50"
                                    >
                                        {paused ? <Play size={15} aria-hidden /> : <Pause size={15} aria-hidden />}
                                    </button>

                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <button
                                                type="button"
                                                aria-label={`Schedule actions for ${label}`}
                                                disabled={busyId === job.id}
                                                className="relative z-10 flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:pointer-events-none disabled:opacity-50"
                                            >
                                                <MoreHorizontal size={16} aria-hidden />
                                            </button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent
                                            align="end"
                                            className="min-w-[190px] rounded-[8px] [&_[data-slot=dropdown-menu-item]]:rounded-[6px]"
                                        >
                                            <DropdownMenuItem
                                                className="gap-2.5 text-body"
                                                disabled={running}
                                                onSelect={(e) => {
                                                    e.preventDefault();
                                                    void runNow(job);
                                                }}
                                            >
                                                <Zap size={15} aria-hidden /> Run it once, now
                                            </DropdownMenuItem>
                                            <DropdownMenuItem
                                                variant="destructive"
                                                className="gap-2.5 text-body"
                                                onSelect={(e) => {
                                                    e.preventDefault();
                                                    setDeleting(job);
                                                }}
                                            >
                                                <Trash2 size={15} aria-hidden /> Delete schedule
                                            </DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </DeskPanel>

            <ScheduleDialog
                open={dialogOpen}
                onOpenChange={closeDialog}
                preset={
                    presetSymbol
                        ? { share: presetSymbol, shareName: presetSymbol, source: (presetSource || "SEC").toUpperCase() }
                        : undefined
                }
            />

            <ConfirmDialog
                open={!!deleting}
                title="Delete schedule?"
                message={`The ${scheduleLabel(deleting?.schedule ?? { kind: "every", intervalMs: 86_400_000 }).toLowerCase()} check for ${
                    deleting ? payloadName(deleting.payload) : ""
                } will stop. This can’t be undone.`}
                confirmLabel="Delete schedule"
                onCancel={() => setDeleting(null)}
                onConfirm={() => {
                    const target = deleting;
                    setDeleting(null);
                    if (!target) return;
                    AnalysisService.deleteCronJob(target.id).catch((e) =>
                        toaster.create({ title: "Couldn’t delete the schedule", description: errorCopy(e, "The schedule didn’t delete — try again."), type: "error" }),
                    );
                }}
            />
        </WorkspaceDesk>
    );
}
