import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { List, MoreHorizontal, Pause, Pencil, Play, Search, Trash2, X, Zap } from "lucide-react";
import {
    AnalysisService,
    AgentService,
    humanize,
    payloadName,
    scheduleLabel,
    type AgentCardSummary,
    type CronJobRow,
} from "@/db";
import AgentIcon from "@/components/shared/AgentIcon";
import ScheduleAgentButton from "@/components/schedule/ScheduleAgentButton";
import { LastRunLine, WhenChip } from "@/components/schedule/scheduleRow";
import { lastRunFor } from "@/lib/scheduleFormat";
import { TickerLogo } from "@/lib/sourceLogos";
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
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScheduleFields, draftFromSpec, useScheduleDraft } from "@/components/schedule/ScheduleFields";
import { toaster } from "@/compat/ui";
import { cn, errorCopy } from "@/lib/utils";
import { FIELD_SEARCH } from "@/lib/fields";

/**
 * Schedule — every scheduled agent at full width, in the same row language
 * the dashboard's overview card uses (mark, name, outcome · cadence in the
 * accent, the time as a mini card), grown into a manage surface with search,
 * an active/paused filter and the row's own controls. "Schedule agent" opens
 * the cadence popup.
 */

type StateFilter = "all" | "active" | "paused";
const FILTERS: { value: StateFilter; label: string; Icon: typeof List }[] = [
    { value: "all", label: "All", Icon: List },
    { value: "active", label: "Active", Icon: Zap },
    { value: "paused", label: "Paused", Icon: Pause },
];

/* 16px below `md`: iOS Safari zooms the page when an input's text is
       smaller, and the panel is full-width on a phone (see fields.ts). */
const SEARCH_CLS = `${FIELD_SEARCH} h-8 w-full font-app-body`;

export default function ScheduledAgents() {
    const [searchParams, setSearchParams] = useSearchParams();
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<StateFilter>("all");
    const [busyId, setBusyId] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<CronJobRow | null>(null);
    const [dialogOpen, setDialogOpen] = useState(false);
    /** The job the dialog is open to edit — null = creating a new one. */
    const [editing, setEditing] = useState<CronJobRow | null>(null);
    /** A payload the full form would rewrite (a watchlist batch, a command):
     *  its cadence alone, patched on its own. */
    const [cadence, setCadence] = useState<CronJobRow | null>(null);

    /** One edit entry point for every row: agent turns get the full form,
     *  anything else gets the cadence-only one. */
    const openEdit = (job: CronJobRow) => {
        if (job.payload.kind === "agentTurn") {
            setEditing(job);
            setDialogOpen(true);
        } else {
            setCadence(job);
        }
    };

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
        if (!open) setEditing(null);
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
                count={jobsLoaded ? `${rows.length} schedule${rows.length === 1 ? "" : "s"}` : undefined}
                actions={
                    <ScheduleAgentButton
                        data-testid="schedule-agent"
                        onClick={() => setDialogOpen(true)}
                    />
                }
                strip={
                    <>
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
                                <ScheduleAgentButton className="mt-4" onClick={() => setDialogOpen(true)} />
                            </>
                        )}
                    </div>
                ) : (
                    <ul className="divide-y divide-[var(--hairline)]">
                        {rows.map((job) => {
                            const payload = job.payload;
                            const isAgent = payload.kind === "agentTurn";
                            const agent = agentFor(job);
                            const label = labelFor(job);
                            const symbol = isAgent ? payload.symbol : null;
                            const running = job.state?.runningAtMs != null;
                            const paused = !job.enabled;
                            const lastRun = lastRunFor(job, now);
                            const href = job.state?.lastRunId
                                ? `/research/${encodeURIComponent(job.state.lastRunId)}`
                                : agent
                                    ? `/workspace/agents/${encodeURIComponent(agent.id)}`
                                    : "/research?tab=new-run";

                            return (
                                <li
                                    key={job.id}
                                    data-state={paused ? "paused" : running ? "running" : "active"}
                                    className="relative flex items-center gap-3 px-4 py-3 transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                >
                                    <Link
                                        to={href}
                                        aria-label={`${label} — ${lastRun}`}
                                        title={job.state?.lastError || `${lastRun} · ${scheduleLabel(job.schedule)}`}
                                        className="absolute inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                    />
                                    <AgentIcon name={label || "Agent"} icon={agent?.icon} size={40} />

                                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                                        <span className="flex min-w-0 items-baseline gap-2">
                                            <span className="truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                {label || "Agent"}
                                            </span>
                                            {symbol && (
                                                <span className="flex shrink-0 items-center gap-1.5 font-app-body text-label font-normal text-[var(--ink-secondary)]">
                                                    <TickerLogo symbol={symbol} size={16} />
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
                                        {/* The past, under the name; the chip
                                            to the right carries the future. */}
                                        <LastRunLine job={job} now={now} />
                                        {job.state.consecutiveErrors >= 2 && (
                                            <span
                                                className="truncate font-app-body text-label font-normal text-[var(--signal-negative-text)]"
                                                title={job.state.lastError ?? undefined}
                                            >
                                                {job.state.consecutiveErrors} consecutive failures —{" "}
                                                {job.state.lastError || "see run history"}
                                            </span>
                                        )}
                                    </div>

                                    {/* The clock: one chip, a column of its
                                        own, so every time lines up down the
                                        list instead of drifting with its
                                        label's width. */}
                                    <WhenChip job={job} now={now} className="min-w-[72px] text-center" />

                                    {/* Edit is a first-class control, not a
                                        buried menu item: the row you are
                                        reading is the row you change. */}
                                    <button
                                        type="button"
                                        aria-label={`Edit ${label} schedule`}
                                        title="Edit schedule"
                                        disabled={busyId === job.id}
                                        onClick={() => openEdit(job)}
                                        className="relative z-10 flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:pointer-events-none disabled:opacity-50"
                                    >
                                        <Pencil size={15} aria-hidden />
                                    </button>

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
                                            {/* Every payload edits here — the
                                                full form for an agent turn,
                                                the cadence alone otherwise. */}
                                            <DropdownMenuItem
                                                className="gap-2.5 text-body"
                                                onSelect={(e) => {
                                                    e.preventDefault();
                                                    openEdit(job);
                                                }}
                                            >
                                                <Pencil size={15} aria-hidden /> Edit schedule
                                            </DropdownMenuItem>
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

            {/* Mounted per open: each visit starts from the job (or a clean
                create form), never a stale draft. */}
            {dialogOpen && (
                <ScheduleDialog
                    open
                    onOpenChange={closeDialog}
                    job={editing ?? undefined}
                    preset={
                        presetSymbol
                            ? { share: presetSymbol, shareName: presetSymbol, source: (presetSource || "SEC").toUpperCase() }
                            : undefined
                    }
                />
            )}

            {/* Cadence-only edit for the payloads the full form would
                rewrite — same schedule fields, only the schedule saves. */}
            {cadence && <CadenceDialog job={cadence} onClose={() => setCadence(null)} />}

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

/**
 * Cadence-only edit — for a job whose payload the full ScheduleDialog would
 * rewrite (a watchlist batch, a command). Only the schedule is patched; what
 * runs is untouched.
 */
function CadenceDialog({ job, onClose }: { job: CronJobRow; onClose: () => void }) {
    const s = useScheduleDraft(draftFromSpec(job.schedule));
    const [busy, setBusy] = useState(false);
    const name = payloadName(job.payload) || "schedule";

    const save = async () => {
        setBusy(true);
        try {
            await AnalysisService.updateCronJob(job.id, { schedule: s.spec() });
            toaster.create({ title: "Schedule updated", description: `${name} · ${s.label()}`, type: "success" });
            onClose();
        } catch (e) {
            toaster.create({ title: "Couldn’t save the schedule", description: errorCopy(e, "The schedule could not be saved."), type: "error" });
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
            <DialogContent showCloseButton={false} className="gap-4 p-5 sm:max-w-md" data-testid="schedule-dialog">
                <DialogTitle className="flex items-center gap-2.5 pr-6 font-app-body text-body-lg font-normal text-[var(--ink-primary)]">
                    <span className="flex size-6 items-center justify-center rounded-[6px] bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)]">
                        <Pencil size={14} className="text-[var(--accent-primary)]" aria-hidden />
                    </span>
                    Edit schedule
                    <button
                        type="button"
                        aria-label="Close"
                        onClick={onClose}
                        className="ml-auto rounded-[6px] p-1 text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                    >
                        <X size={15} aria-hidden />
                    </button>
                </DialogTitle>

                <p className="font-app-body text-body-sm text-[var(--ink-secondary)]">
                    {name} — what it runs stays as it is; only when it runs changes here.
                </p>

                <ScheduleFields s={s} />

                <div className="flex items-center justify-end gap-3">
                    <Button size="sm" variant="ghost" className="rounded-[8px]" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button size="sm" className="gap-1.5 rounded-[8px] px-4" disabled={busy} onClick={() => void save()} data-testid="schedule-save">
                        {busy ? "Saving…" : <>Save changes</>}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
