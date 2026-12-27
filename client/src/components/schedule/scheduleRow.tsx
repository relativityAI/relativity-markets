import type { CronJobRow } from "@/db";
import { lastRunFor } from "@/lib/scheduleFormat";
import { timeUntil } from "@/lib/relativeTime";

/**
 * One row language for every surface that shows a schedule: the dashboard's
 * overview card and the workspace's Schedule tab. Same clock chip, same
 * last-run line, same tones — so a schedule reads the same whichever one
 * you meet it on. The tab adds controls; the overview stops at the facts.
 */

/** The clock's tone: paused sits quiet and recessed, an armed schedule
 *  wears the accent, a live run the live signal. */
function whenTone(job: CronJobRow): { bg: string; color: string } {
    const running = job.state?.runningAtMs != null;
    if (!job.enabled) return { bg: "var(--surface-recessed)", color: "var(--ink-secondary)" };
    if (running) return { bg: "color-mix(in srgb, var(--signal-live) 14%, transparent)", color: "var(--signal-live-text)" };
    return { bg: "color-mix(in srgb, var(--accent-primary) 12%, transparent)", color: "var(--accent-ink-strong)" };
}

/** The chip's own text: "in 10h" ahead, "Paused" standing in for a clock
 *  that isn't ticking, "now" for a fire that is due or under way. */
function whenFor(job: CronJobRow, now: number = Date.now()): string {
    if (job.state?.runningAtMs != null) return "now";
    if (!job.enabled) return "Paused";
    if (job.state?.nextRunAtMs != null) return timeUntil(job.state.nextRunAtMs, now);
    if (job.state?.lastRunAtMs != null) return timeUntil(job.state.lastRunAtMs, now);
    return "—";
}

/** The clock chip: a translucent wash of its hue with the hue as ink, no
 *  elevation — the same object in both surfaces. Tabular figures, so a
 *  column of them stacks true down the page. Pass `now` from the surface's
 *  own timer so every chip on screen agrees on the instant. */
export function WhenChip({
    job,
    now,
    className,
}: {
    job: CronJobRow;
    now?: number;
    className?: string;
}) {
    const tone = whenTone(job);
    return (
        <span
            className={`shrink-0 rounded-[6px] px-1.5 py-0.5 font-app-body text-label font-normal leading-[1.5] tabular-nums ${className ?? ""}`}
            style={{ background: tone.bg, color: tone.color }}
        >
            {whenFor(job, now)}
        </span>
    );
}

/** The last-run line: quiet ink under the name, one size up from a caption
 *  so it stays readable at the panel's smallest supported width. */
export function LastRunLine({
    job,
    now,
    className,
    title,
}: {
    job: CronJobRow;
    now?: number;
    className?: string;
    /** The full sentence — age plus cadence — for the truncated form. */
    title?: string;
}) {
    return (
        /* A plain string, not `cn`: tailwind-merge reads an unknown
           `text-*` key like `text-label` as a colour and drops it the
           moment a `text-[…]` ink follows — the line fell back to 16px. */
        <p
            className={`truncate font-app-body text-label font-normal text-[var(--ink-tertiary)] ${className ?? ""}`}
            title={title}
        >
            {lastRunFor(job, now)}
        </p>
    );
}
