import type { EventInput } from "@fullcalendar/react";
import { runPluginLabel, scheduleLabel, type CronJobRow, type PluginSummary } from "@/db";
import { skillLabel, type SkillIndexEntry } from "@/lib/skillLinks";

/** One due instant of one job (the calendar derives its local date itself). */
export type Occurrence = { job_id: string; at: number };

/** The run fields the calendar matches on. */
export type RunRow = {
    id?: string;
    analysis_id?: string;
    symbol?: string;
    plugin_ids?: string[];
    /** Chosen skills — the event title names these, not the plugin. */
    skill_ids?: string[];
    verdict?: string;
    status?: string;
    created_at: string;
};

/** What each event carries to the chip renderer. */
export type EventProps = {
    at: number;
    past: boolean;
    verdict: string;
    runId: string | null;
    symbol: string;
    plugin: string | null;
    schedule: string;
    tz: string;
};

/** "YYYY-MM-DD" of an instant as seen in `tz` — how a run is matched to the
 *  occurrence it fired from. en-CA formats dates as YYYY-MM-DD. */
function localDate(iso: string, tz: string): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
        new Date(iso),
    );
}

/** The zone an occurrence lives in: cron expressions carry one; `at`/`every`
 *  are absolute instants, so the viewer's zone reads them. */
function jobTz(job: CronJobRow, fallback: string): string {
    return job.schedule.kind === "cron" && job.schedule.timezone ? job.schedule.timezone : fallback;
}

/** Occurrences → calendar events. An occurrence that already ran carries the
 *  verdict of the same-symbol, same-day run on the job's plugins (the match
 *  the old scheduled-run cards did) plus its id, so a click opens the result. */
export function buildEvents(
    jobs: CronJobRow[],
    occurrences: Occurrence[],
    runs: RunRow[],
    plugins: PluginSummary[],
    now: number = Date.now(),
    skillIdx: Map<string, SkillIndexEntry> = new Map(),
): EventInput[] {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const out: EventInput[] = [];
    const claimed = new Set<string>();
    for (const o of occurrences) {
        const job = jobs.find((j) => j.id === o.job_id);
        if (!job || job.payload.kind !== "agentTurn") continue;
        const payload = job.payload;
        const tz = jobTz(job, localTz);
        const date = localDate(new Date(o.at).toISOString(), tz);
        const run =
            runs
                .filter(
                    (r) =>
                        r.symbol === payload.symbol &&
                        (!payload.plugin_ids?.length ||
                            (r.plugin_ids || []).some((p) => payload.plugin_ids?.includes(p))) &&
                        localDate(r.created_at, tz) === date,
                )
                .sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at))[0] || null;
        const verdict = run ? run.verdict || (run.status === "ERROR" ? "Failed" : "") : "";
        if (run) claimed.add(run.id || run.analysis_id || "");
        const props: EventProps = {
            at: o.at,
            past: o.at < now,
            verdict,
            runId: run ? run.id || run.analysis_id || null : null,
            symbol: payload.symbol,
            plugin: payload.plugin_ids?.[0] || null,
            schedule: scheduleLabel(job.schedule),
            tz,
        };
        out.push({
            id: `${o.job_id}:${o.at}`,
            // Timed, not all-day: FullCalendar only renders a time for timed
            // events, and this instant is when the job actually fires.
            start: new Date(o.at).toISOString(),
            allDay: false,
            title: (() => {
                const ids = payload.kind === "agentTurn" ? payload.skills ?? [] : [];
                return skillLabel(ids, skillIdx, runPluginLabel(payload.plugin_ids, plugins, null) || "Scheduled run");
            })(),
            extendedProps: props,
        });
    }

    // Runs no occurrence claims — manual runs and runs from before the window,
    // so the calendar shows every run (past), not only scheduled fires.
    for (const r of runs) {
        const rid = r.id || r.analysis_id || "";
        if (!rid || claimed.has(rid)) continue;
        claimed.add(rid);
        const at = +new Date(r.created_at);
        if (!Number.isFinite(at)) continue;
        const d = new Date(at);
        out.push({
            id: `run:${rid}`,
            start: d.toISOString(),
            allDay: false,
            title: skillLabel(r.skill_ids ?? [], skillIdx, runPluginLabel(r.plugin_ids, plugins, null) || "Run"),
            extendedProps: {
                at,
                past: at < now,
                verdict: r.verdict || (r.status === "ERROR" ? "Failed" : ""),
                runId: rid,
                symbol: r.symbol || "",
                plugin: r.plugin_ids?.[0] || null,
                schedule: "Manual run",
                tz: localTz,
            } satisfies EventProps,
        });
    }
    return out;
}
