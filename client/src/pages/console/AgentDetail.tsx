import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BadgeCheck, ChevronDown, Pencil, Plus, Play, Pause, Trash2 } from "lucide-react";
import {
    AgentService,
    AnalysisService,
    scheduleLabel,
    type AgentCardSummary,
    type AgentInsights,
    type AgentInsightPoint,
    type CronJobRow,
} from "@/db";
import { timeUntil } from "@/lib/relativeTime";
import { SkillChips } from "@/lib/skillLinks";
import { useDefaultModel } from "@/lib/useDefaultModel";
import { verdictBandIndex, verdictInk } from "@/lib/analysisFormat";
import AgentIcon from "@/components/shared/AgentIcon";
import { Button } from "@/components/ui/button";
import { toaster } from "@/compat/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import ScheduleDialog from "./ScheduleDialog";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";

/**
 * One agent, read-only — opened by a row in the Manage drawer.
 *
 * Read as a profile, not as a settings dump: the identity comes first at
 * full size, then the agent's real run insights (stocks analyzed, latest
 * verdict per stock, the verdict trend and the price move since it), then
 * the card's fields under Details. Labels are sentence case in the reading
 * ink, values one step up in the primary ink; every face is Inter, and tool
 * ids read as words ("Quote summary"), not as code.
 */

/** Tool and field ids read as prose: `quoteSummary` → "Quote summary". */
function humanize(value: string): string {
    return value
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[_-]+/g, " ")
        .replace(/^./, (c) => c.toUpperCase());
}

const LABEL_CLS = "font-app-body text-[12.5px] font-normal text-[var(--ink-secondary)]";
const VALUE_CLS = "font-app-body text-[14px] font-normal text-[var(--ink-primary)]";
const CHIP_CLS =
    "inline-flex items-center rounded-full bg-[var(--surface-raised)] px-2.5 py-1 font-app-body text-[12.5px] font-normal text-[var(--ink-primary)]";

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <p className={LABEL_CLS}>{label}</p>
            <div className="mt-1">{children}</div>
        </div>
    );
}

/** One group under a rule: a small heading, then its content. The heading
 *  is the only weight step on the page — it groups, it does not decorate. */
function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="min-w-0">
            <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">{title}</h3>
            <div className="mt-2.5">{children}</div>
        </section>
    );
}

function Chips({ values, empty }: { values: string[]; empty: string }) {
    if (!values.length) return <p className={VALUE_CLS}>{empty}</p>;
    return (
        <span className="flex flex-wrap gap-1.5">
            {values.map((v) => (
                <span key={v} className={CHIP_CLS}>{humanize(v)}</span>
            ))}
        </span>
    );
}

/* ── Insights ───────────────────────────────────────────────────────────── */

const shortDay = (iso?: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(+d) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const pctText = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%`;

function VerdictChip({ label }: { label: string | null }) {
    const ink = verdictInk(label);
    return (
        <span
            className="inline-flex shrink-0 items-center rounded-[6px] px-1.5 py-0.5 font-app-body text-[11.5px] font-medium whitespace-nowrap"
            style={{
                color: ink ?? "var(--ink-tertiary)",
                background: ink
                    ? `color-mix(in srgb, ${ink} 12%, transparent)`
                    : "var(--surface-raised)",
            }}
        >
            {label || "Unscored"}
        </span>
    );
}

/** Recent verdicts as colored marks (no custom SVG plot). */
function VerdictTimeline({ points }: { points: AgentInsightPoint[] }) {
    const plotted = points
        .map((p) => ({ ...p, band: verdictBandIndex(p.verdict) }))
        .filter((p): p is AgentInsightPoint & { band: number } => p.band != null)
        .slice(-5);
    if (!plotted.length) {
        return <span className="w-[108px] shrink-0 text-right font-app-body text-[12px] text-[var(--ink-secondary)]">No history</span>;
    }
    return (
        <span className="flex w-[108px] shrink-0 items-center justify-end gap-1">
            {plotted.map((p, i) => (
                <span
                    key={`${p.date}-${i}`}
                    title={`${shortDay(p.date)} · ${p.verdict}`}
                    className="size-2.5 rounded-full"
                    style={{ background: verdictInk(p.verdict) ?? "var(--ink-tertiary)" }}
                />
            ))}
        </span>
    );
}

function InsightsSection({
    data,
    onRetry,
}: {
    data: AgentInsights | null | undefined;
    onRetry: () => void;
}) {
    const [showAll, setShowAll] = useState(false);

    if (data === undefined) {
        return (
            <section aria-label="Insights" className="min-w-0">
                <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">Insights</h3>
                <div className="flex items-center justify-center gap-2 py-10" role="status" aria-label="Loading insights">
                    <span className="size-4 animate-spin rounded-full border-2 border-[var(--ink-tertiary)] border-t-transparent" />
                    <span className="sr-only">Loading insights</span>
                </div>
            </section>
        );
    }

    if (data === null) {
        return (
            <section aria-label="Insights" className="min-w-0">
                <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">Insights</h3>
                <div className="flex items-center gap-2 py-6">
                    <span className="font-app-body text-[13px] text-[var(--ink-tertiary)]">Couldn't load insights.</span>
                    <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
                </div>
            </section>
        );
    }

    const shown = showAll ? data.stocks : data.stocks.slice(0, 3);

    return (
        <section aria-label="Insights" className="min-w-0">
            <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">Insights</h3>
            <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
                <div className="flex items-baseline gap-2">
                    <span className="font-app-body text-[30px] leading-none font-medium tabular-nums text-[var(--ink-primary)]">
                        {data.stocks_analyzed}
                    </span>
                    <span className="font-app-body text-[13px] text-[var(--ink-tertiary)]">stocks analyzed</span>
                </div>
                {data.stocks.length > 3 && (
                    <button
                        type="button"
                        onClick={() => setShowAll((v) => !v)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-1 font-app-body text-[12px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                    >
                        {showAll ? "Show less" : `Show all ${data.stocks.length}`}
                        <ChevronDown
                            className={`size-3.5 transition-transform ${showAll ? "rotate-180" : ""}`}
                            aria-hidden
                        />
                    </button>
                )}
            </div>

            {data.stocks.length === 0 ? (
                <p className="mt-4 font-app-body text-[13px] text-[var(--ink-tertiary)]">No runs yet.</p>
            ) : (
                <ul className="mt-3 flex flex-col gap-3">
                    {shown.map((s) => (
                        <li key={`${s.source || ""}:${s.symbol}`} className="flex items-center gap-3 rounded-[8px] bg-[var(--surface-raised)] px-3 py-2.5">
                            <span className="min-w-0 flex-1">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate font-app-body text-[14px] text-[var(--ink-primary)]">
                                        {s.symbol}
                                    </span>
                                    <VerdictChip label={s.last_verdict} />
                                </span>
                                <span className="mt-0.5 block truncate font-app-body text-[12px] text-[var(--ink-secondary)]">
                                    {s.share_name}
                                    {s.last_verdict_date ? ` · ${shortDay(s.last_verdict_date)}` : ""}
                                </span>
                            </span>
                            <span className="w-[74px] shrink-0 text-right">
                                <span
                                    className="block font-app-body text-[13px] tabular-nums"
                                    style={{
                                        color: s.price
                                            ? s.price.change_pct >= 0
                                                ? "var(--signal-positive-text)"
                                                : "var(--signal-negative-text)"
                                            : "var(--ink-secondary)",
                                    }}
                                >
                                    {s.price ? pctText(s.price.change_pct) : "—"}
                                </span>
                                <span className="mt-0.5 block font-app-body text-[10.5px] text-[var(--ink-secondary)]">
                                    since verdict
                                </span>
                            </span>
                            <VerdictTimeline points={s.history} />
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

const BACK_CLS =
    "inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 font-app-body text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/50";

export default function AgentDetail() {
    const { id = "" } = useParams();
    const defaultModel = useDefaultModel();
    // undefined = loading; null = not found.
    const [card, setCard] = useState<AgentCardSummary | null | undefined>(undefined);
    // undefined = loading, null = failed; the card still renders without it.
    const [insights, setInsights] = useState<AgentInsights | null | undefined>(undefined);

    // Schedules for this agent
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [jobsLoading, setJobsLoading] = useState(true);
    const [scheduleOpen, setScheduleOpen] = useState(false);
    const [deletingJob, setDeletingJob] = useState<CronJobRow | null>(null);
    const [busyJobId, setBusyJobId] = useState<string | null>(null);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => { if (alive) setCard(all.find((a) => a.id === id) ?? null); })
            .catch(() => { if (alive) setCard(null); });
        return () => { alive = false; };
    }, [id]);

    const loadInsights = useCallback(() => {
        setInsights(undefined);
        AgentService.insights(id)
            .then(setInsights)
            .catch(() => setInsights(null));
    }, [id]);

    useEffect(() => {
        loadInsights();
    }, [loadInsights]);

    const loadJobs = useCallback(() => {
        setJobsLoading(true);
        AnalysisService.listCronJobs()
            .then((r) => {
                const all = Array.isArray(r) ? r : [];
                // filter to this agent
                setJobs(all.filter((j) => j.payload.kind === "agentTurn" && j.payload.agent_id === id));
            })
            .catch(() => setJobs([]))
            .finally(() => setJobsLoading(false));
    }, [id]);

    useEffect(() => {
        loadJobs();
        window.addEventListener("cron-jobs-changed", loadJobs);
        return () => window.removeEventListener("cron-jobs-changed", loadJobs);
    }, [loadJobs]);

    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(t);
    }, []);

    const toggleJob = async (job: CronJobRow) => {
        setBusyJobId(job.id);
        try {
            await AnalysisService.setCronJobEnabled(job.id, !job.enabled);
        } catch {
            toaster.create({ title: "Couldn't update the schedule", type: "error" });
        } finally {
            setBusyJobId(null);
        }
    };

    const confirmDeleteJob = async () => {
        if (!deletingJob) return;
        setBusyJobId(deletingJob.id);
        try {
            await AnalysisService.deleteCronJob(deletingJob.id);
            toaster.create({ title: "Schedule deleted", type: "success" });
            setDeletingJob(null);
        } catch {
            toaster.create({ title: "Couldn't delete the schedule", type: "error" });
        } finally {
            setBusyJobId(null);
        }
    };

    if (card === undefined) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="space-y-3 px-4 py-4" role="status" aria-label="Loading agent">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]" />
                        ))}
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }
    if (!card) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
                        <p className="font-app-body text-[15px] text-[var(--ink-primary)]">Agent not found.</p>
                        <Button className="mt-4" variant="outline" size="sm" asChild>
                            <Link to="/workspace/agents">Back to My Agents</Link>
                        </Button>
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }

    const typeLabel = humanize(card.type);

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel
                heading="Agent"
                actions={
                    <span className="flex items-center gap-2">
                        {!card.built_in && (
                            <Button asChild size="sm" className="h-8 gap-1.5 px-3.5">
                                <Link to={`/workspace/agents/${encodeURIComponent(card.id)}/edit`}>
                                    <Pencil className="size-3.5" /> Edit
                                </Link>
                            </Button>
                        )}
                        <Link to="/workspace/agents" className={BACK_CLS}>
                            <ArrowLeft className="size-3.5" aria-hidden /> My Agents
                        </Link>
                    </span>
                }
            >
                <div className="px-4 pb-8 pt-4 flex flex-col gap-6">
                    {/* Card 1: Identity (hero) */}
                    <div className="rounded-[14px] bg-[var(--surface-raised)] p-5 md:p-6">
                        <div className="flex items-center gap-5">
                            <AgentIcon name={card.name} icon={card.icon} size={120} className="shrink-0" />
                            <div className="flex min-w-0 flex-col gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                                    <span className="min-w-0 truncate font-app-body text-[28px] md:text-[32px] font-medium leading-tight text-[var(--ink-primary)]">
                                        {card.name}
                                    </span>
                                    {card.built_in && (
                                        <span
                                            className="inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 font-app-body text-[13px] font-medium leading-none"
                                            style={{
                                                background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                                color: "var(--accent-primary)",
                                            }}
                                        >
                                            <BadgeCheck className="size-4" aria-hidden /> Built-in
                                        </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <span
                                        className="shrink-0 rounded-[6px] px-2 py-0.5 font-app-body text-[12px] font-normal"
                                        style={{
                                            background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                            color: "var(--accent-primary)",
                                        }}
                                    >
                                        {typeLabel}
                                    </span>
                                    <span className="font-app-body text-[13px] font-normal text-[var(--ink-secondary)]">
                                        {card.built_in ? "Ships with Relativity" : "Your agent"}
                                    </span>
                                </div>
                                {card.description && (
                                    <p className="font-app-body text-[13px] leading-[1.45] text-[var(--ink-secondary)]">
                                        {card.description}
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Card 2: Insights */}
                    <div className="rounded-[14px] bg-[var(--surface-raised)] p-5 md:p-6">
                        <InsightsSection data={insights} onRetry={loadInsights} />
                    </div>

                    {/* Card 3: Schedules */}
                    <div className="rounded-[14px] bg-[var(--surface-raised)] p-5 md:p-6">
                        <div className="flex items-start justify-between gap-4">
                            <div>
                                <h3 className="font-app-body text-[18px] font-medium text-[var(--ink-primary)]">Schedules</h3>
                                <p className="mt-1 font-app-body text-[13px] text-[var(--ink-secondary)]">Runs set for this agent</p>
                            </div>
                            <Button size="sm" className="h-8 gap-1.5 px-3.5 shrink-0" onClick={() => setScheduleOpen(true)}>
                                <Plus className="size-4" /> New schedule
                            </Button>
                        </div>
                        <div className="mt-4">
                            {jobsLoading ? (
                                <div className="py-6 font-app-body text-[13px] text-[var(--ink-secondary)]">Loading schedules</div>
                            ) : jobs.length === 0 ? (
                                <div className="py-6">
                                    <p className="font-app-body text-[14px] text-[var(--ink-primary)]">No schedules yet</p>
                                    <p className="mt-1 font-app-body text-[13px] text-[var(--ink-secondary)]">Set this agent to run on a schedule.</p>
                                </div>
                            ) : (
                                <ul className="flex flex-col gap-2">
                                    {jobs.map((job) => {
                                        const isAgent = job.payload.kind === "agentTurn";
                                        const name = isAgent ? (job.payload.share_name || job.payload.symbol) : job.payload.command;
                                        const symbol = isAgent ? job.payload.symbol : null;
                                        const running = job.state?.runningAtMs != null;
                                        const paused = !job.enabled;
                                        const when = running ? "Now" : paused ? "Paused" : job.state?.nextRunAtMs != null ? timeUntil(job.state.nextRunAtMs, now) : "—";
                                        return (
                                            <li key={job.id} className="flex items-center gap-3 rounded-[10px] bg-[var(--surface-panel)] px-4 py-3">
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-baseline gap-2">
                                                        <span className="truncate font-app-body text-[15px] text-[var(--ink-primary)]">{name}</span>
                                                        {symbol && <span className="shrink-0 font-app-body text-[12px] text-[var(--ink-secondary)]">{symbol}</span>}
                                                    </div>
                                                    <div className="mt-0.5 font-app-body text-[13px] text-[var(--ink-secondary)]">{scheduleLabel(job.schedule)}</div>
                                                </div>
                                                <span className="shrink-0 font-app-body text-[13px] text-[var(--ink-secondary)]">{when}</span>
                                                <button
                                                    type="button"
                                                    aria-label={paused ? `Resume ${name}` : `Pause ${name}`}
                                                    disabled={busyJobId === job.id}
                                                    onClick={() => void toggleJob(job)}
                                                    className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-none"
                                                >
                                                    {paused ? <Play size={16} aria-hidden /> : <Pause size={16} aria-hidden />}
                                                </button>
                                                <button
                                                    type="button"
                                                    aria-label={`Delete schedule for ${name}`}
                                                    disabled={busyJobId === job.id}
                                                    onClick={() => setDeletingJob(job)}
                                                    className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-none"
                                                >
                                                    <Trash2 size={16} aria-hidden />
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                    </div>

                    {/* Card 4: Details */}
                    <div className="rounded-[14px] bg-[var(--surface-raised)] p-5 md:p-6">
                        <h3 className="font-app-body text-[18px] font-medium text-[var(--ink-primary)]">Details</h3>
                        <div className="mt-4 flex flex-col gap-5">
                            <div>
                                <p className="font-app-body text-[12.5px] text-[var(--ink-secondary)]">Skills</p>
                                <div className="mt-2">
                                    {card.skills.length ? <SkillChips ids={card.skills} /> : <p className={VALUE_CLS}>None</p>}
                                </div>
                            </div>
                            <div className="flex flex-col gap-2">
                                <p className="font-app-body text-[12.5px] text-[var(--ink-secondary)]">Configuration</p>
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-[14px]">
                                        <span className="text-[var(--ink-secondary)]">Model</span>
                                        <span className="text-[var(--ink-primary)]">{card.llm === "default_llm" ? defaultModel || "default" : card.llm}</span>
                                    </div>
                                    <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-[14px]">
                                        <span className="text-[var(--ink-secondary)]">Rate limit</span>
                                        <span className="text-[var(--ink-primary)]">{card.max_rpm != null ? `${card.max_rpm} calls/min` : "None"}</span>
                                    </div>
                                    <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-[14px]">
                                        <span className="text-[var(--ink-secondary)]">Retries</span>
                                        <span className="text-[var(--ink-primary)]">{card.max_retry_limit ?? "None"}</span>
                                    </div>
                                    <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-[14px]">
                                        <span className="text-[var(--ink-secondary)]">Code execution</span>
                                        <span className="text-[var(--ink-primary)]">{card.allow_code_execution ? "Allowed" : "Off"}</span>
                                    </div>
                                    <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-[14px]">
                                        <span className="text-[var(--ink-secondary)]">Todo list</span>
                                        <span className="text-[var(--ink-primary)]">{card.todo_list ? "On" : "Off"}</span>
                                    </div>
                                    <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-[14px]">
                                        <span className="text-[var(--ink-secondary)]">Subagents</span>
                                        <span className="text-[var(--ink-primary)]">{card.subagents.length ? `${card.subagents.length} configured` : "None"}</span>
                                    </div>
                                    <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-[14px]">
                                        <span className="text-[var(--ink-secondary)]">Permissions</span>
                                        <span className="text-[var(--ink-primary)]">{card.permissions.length ? `${card.permissions.length} rules` : "Default"}</span>
                                    </div>
                                </div>
                            </div>
                            <div>
                                <p className="font-app-body text-[12.5px] text-[var(--ink-secondary)]">Tools</p>
                                <div className="mt-2">
                                    <Chips values={card.tools} empty="Every configured tool" />
                                </div>
                            </div>
                            {card.instructions && (
                                <div>
                                    <p className="font-app-body text-[12.5px] text-[var(--ink-secondary)]">Instructions</p>
                                    <details className="mt-2 rounded-[10px] bg-[var(--surface-panel)] p-4">
                                        <summary className="cursor-pointer font-app-body text-[13px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-none">
                                            Show instructions
                                        </summary>
                                        <div className="mt-3 max-h-[420px] overflow-y-auto whitespace-pre-wrap font-app-body text-[13.5px] leading-[1.6] text-[var(--ink-secondary)]">
                                            {card.instructions}
                                        </div>
                                    </details>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
                <ScheduleDialog
                    open={scheduleOpen}
                    onOpenChange={(o) => {
                        setScheduleOpen(o);
                        if (!o) loadJobs();
                    }}
                    presetAgentId={id}
                />
                <ConfirmDialog
                    open={!!deletingJob}
                    title="Delete schedule?"
                    description="This stops future runs for this schedule."
                    confirmLabel="Delete"
                    destructive
                    loading={busyJobId === deletingJob?.id}
                    onCancel={() => setDeletingJob(null)}
                    onConfirm={() => void confirmDeleteJob()}
                />
            </DeskPanel>
        </WorkspaceDesk>
    );
}
