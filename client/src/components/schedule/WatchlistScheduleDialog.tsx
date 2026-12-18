import { useState } from "react";
import { CalendarDays, Pause, Play, Trash2, X } from "lucide-react";
import { AnalysisService, scheduleLabel, type CronJobRow, type ScheduleSpec } from "@/db";
import { ScheduleFields, useScheduleDraft, type ScheduleDraft } from "@/components/schedule/ScheduleFields";
import { toDateKey } from "@/pages/shared/DateTimePicker";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ConfirmDialog";
import { timeUntil } from "@/lib/relativeTime";
import { errorCopy } from "@/lib/utils";
import { toaster } from "@/compat/ui";

/**
 * Schedule a whole watchlist — the run form's cadence block (preset chips →
 * the one input that preset needs → the plain-English preview) compacted
 * into a popup, plus the confidence summary a recurring edit needs: what one
 * fire actually runs, the existing schedule with its next run, and
 * pause / update / delete in place instead of buried in a list page.
 */

/** Read an existing spec back into the draft, so editing a schedule never
 *  resets its cadence to the defaults. Unrecognized shapes fall back to the
 *  raw cron field with the expression intact. */
function draftFromSpec(spec: ScheduleSpec): Partial<ScheduleDraft> {
    if (spec.kind === "every") {
        const units: [number, ScheduleDraft["everyUnit"]][] = [
            [60_000, "minutes"],
            [3_600_000, "hours"],
            [86_400_000, "days"],
        ];
        for (const [unitMs, id] of units) {
            if (spec.intervalMs % unitMs === 0) return { freq: "every", everyN: spec.intervalMs / unitMs, everyUnit: id };
        }
        return { freq: "every", everyN: Math.max(1, Math.round(spec.intervalMs / 60_000)), everyUnit: "minutes" };
    }
    if (spec.kind === "at") {
        const d = new Date(spec.atMs);
        const pad = (n: number) => String(n).padStart(2, "0");
        return { freq: "once", at: { date: toDateKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` } };
    }
    const parts = spec.expression.trim().split(/\s+/);
    if (parts.length !== 5) return { freq: "cron", cronExpr: spec.expression };
    const [min, hour, dom, , dow] = parts;
    if (!/^\d+$/.test(min) || !/^\d+$/.test(hour)) return { freq: "cron", cronExpr: spec.expression };
    const atTime = `${String(Number(hour)).padStart(2, "0")}:${String(Number(min)).padStart(2, "0")}`;
    if (dom === "*" && dow === "*") return { freq: "daily", atTime };
    if (dom === "*" && dow === "1-5") return { freq: "trading", atTime };
    if (dom === "*" && /^\d+(,\d+)*$/.test(dow)) {
        return { freq: "weekly", atTime, weekdays: dow.split(",").map(Number) };
    }
    if (/^\d+$/.test(dom) && dow === "*") return { freq: "monthly", atTime, monthDay: Number(dom) };
    return { freq: "cron", cronExpr: spec.expression };
}

export function WatchlistScheduleDialog({
    open,
    onOpenChange,
    watchlist,
    job,
    onSaved,
    onRemoved,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** What one fire covers — the confidence summary up top. */
    watchlist: { id: string; name: string; stocks: number; agents: number };
    /** This list's existing schedule, when it has one (edit-in-place mode). */
    job?: CronJobRow;
    onSaved: (job: CronJobRow) => void;
    onRemoved: (jobId: string) => void;
}) {
    const [busy, setBusy] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    // Mounted per open (the panel conditionally renders this), so the draft
    // always starts from the existing cadence — never a stale reset.
    const s = useScheduleDraft(job ? draftFromSpec(job.schedule) : undefined);
    const canSave = watchlist.agents > 0 && watchlist.stocks > 0 && !busy;

    const fail = (e: unknown, title: string) =>
        toaster.create({ title, description: errorCopy(e, "The schedule could not be saved."), type: "error" });

    const save = async () => {
        if (!canSave) return;
        setBusy(true);
        try {
            const out = job
                ? await AnalysisService.updateCronJob(job.id, { schedule: s.spec() })
                : await AnalysisService.createCronJob({
                      schedule: s.spec(),
                      payload: { kind: "watchlistBatch", watchlist_id: watchlist.id },
                  });
            toaster.create({
                title: job ? "Schedule updated" : "Schedule created",
                description: `${watchlist.name} · ${s.label()}`,
                type: "success",
            });
            onSaved(out);
            onOpenChange(false);
        } catch (e) {
            fail(e, "Couldn’t save the schedule");
        } finally {
            setBusy(false);
        }
    };

    const togglePause = async () => {
        if (!job || busy) return;
        setBusy(true);
        try {
            onSaved(await AnalysisService.setCronJobEnabled(job.id, !job.enabled));
        } catch (e) {
            fail(e, "Couldn’t update the schedule");
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (!job) return;
        try {
            await AnalysisService.deleteCronJob(job.id);
            onRemoved(job.id);
            onOpenChange(false);
        } catch (e) {
            fail(e, "Couldn’t delete the schedule");
        }
    };

    const runs = watchlist.agents * watchlist.stocks;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                showCloseButton={false}
                className="gap-3.5 p-5 sm:max-w-lg"
                data-testid="watchlist-schedule-dialog"
            >
                <DialogTitle className="flex items-center gap-2.5 pr-6 font-app-body text-body-lg font-normal text-[var(--ink-primary)]">
                    <span className="flex size-6 items-center justify-center rounded-[6px] bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)]">
                        <CalendarDays size={14} className="text-[var(--accent-primary)]" aria-hidden />
                    </span>
                    Schedule {watchlist.name}
                    <button
                        type="button"
                        aria-label="Close"
                        onClick={() => onOpenChange(false)}
                        className="ml-auto rounded-[6px] p-1 text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                    >
                        <X size={15} aria-hidden />
                    </button>
                </DialogTitle>

                {/* Confidence summary — what one fire actually does, before
                    the user commits to a cadence. */}
                <p className="font-app-body text-label leading-relaxed text-[var(--ink-secondary)]">
                    Each fire runs{" "}
                    <span className="text-[var(--ink-primary)]">
                        {watchlist.agents} linked agent{watchlist.agents === 1 ? "" : "s"}
                    </span>{" "}
                    across{" "}
                    <span className="text-[var(--ink-primary)]">
                        {watchlist.stocks} stock{watchlist.stocks === 1 ? "" : "s"}
                    </span>{" "}
                    — {runs} analysis run{runs === 1 ? "" : "s"}.
                </p>
                {(watchlist.agents === 0 || watchlist.stocks === 0) && (
                    <p role="alert" className="font-app-body text-label text-[var(--signal-negative-text)]">
                        {watchlist.agents === 0
                            ? "Link at least one agent to this watchlist first."
                            : "Add at least one stock to this watchlist first."}
                    </p>
                )}

                {/* Existing schedule, managed in place: label + next run,
                    pause/resume and delete where the cadence lives. */}
                {job && (
                    <div className="flex items-center justify-between gap-3 rounded-[10px] bg-[var(--surface-recessed)] px-3 py-2.5">
                        <div className="min-w-0">
                            <p className="truncate font-app-body text-body-sm font-medium text-[var(--ink-primary)]">
                                {scheduleLabel(job.schedule)}
                                {!job.enabled && (
                                    <span className="ml-1.5 font-normal text-[var(--ink-tertiary)]">· Paused</span>
                                )}
                            </p>
                            <p className="font-app-body text-caption text-[var(--ink-tertiary)]">
                                {job.state.nextRunAtMs
                                    ? `Next run ${timeUntil(job.state.nextRunAtMs)}`
                                    : job.enabled
                                      ? "No upcoming run"
                                      : "Resume to schedule the next run"}
                            </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                            <button
                                type="button"
                                onClick={() => void togglePause()}
                                disabled={busy}
                                aria-label={job.enabled ? "Pause schedule" : "Resume schedule"}
                                title={job.enabled ? "Pause" : "Resume"}
                                className="flex size-7 items-center justify-center rounded-[6px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                            >
                                {job.enabled ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}
                            </button>
                            <button
                                type="button"
                                onClick={() => setConfirmDelete(true)}
                                aria-label="Delete schedule"
                                title="Delete"
                                className="flex size-7 items-center justify-center rounded-[6px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--signal-negative-text)]"
                            >
                                <Trash2 size={14} aria-hidden />
                            </button>
                        </div>
                    </div>
                )}

                {/* Cadence — the shared block: chips → contextual input →
                    plain-English preview in the accent. */}
                <div className="rounded-[10px] bg-[var(--surface-recessed)] p-3">
                    <ScheduleFields s={s} />
                </div>

                {/* Action bar — the live label left, the one action right. */}
                <div className="flex items-center justify-between gap-3 border-t border-[var(--hairline)] pt-3">
                    <span className="min-w-0 truncate font-app-body text-label text-[var(--ink-tertiary)]">
                        {s.label()}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                        <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
                            Cancel
                        </Button>
                        <Button
                            size="sm"
                            className="gap-1.5 px-4"
                            disabled={!canSave}
                            onClick={() => void save()}
                            data-testid="watchlist-schedule-save"
                        >
                            {busy ? (
                                "Saving…"
                            ) : (
                                <>
                                    <CalendarDays size={14} aria-hidden />{" "}
                                    {job ? "Update schedule" : "Create schedule"}
                                </>
                            )}
                        </Button>
                    </div>
                </div>
            </DialogContent>

            <ConfirmDialog
                open={confirmDelete}
                title="Delete schedule?"
                message={`The ${scheduleLabel(job?.schedule ?? { kind: "every", intervalMs: 86_400_000 }).toLowerCase()} check for ${watchlist.name} will stop. This can’t be undone.`}
                onCancel={() => setConfirmDelete(false)}
                confirmLabel="Delete schedule"
                onConfirm={() => {
                    setConfirmDelete(false);
                    void remove();
                }}
            />
        </Dialog>
    );
}

export default WatchlistScheduleDialog;
