/** Step-row vocabulary + the shapes the New Run form's progress bar reads.
 *  (The step list itself renders in AgentActivity — RunStatus only owns the
 *  type and the completion figure.) */

type StepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

/**
 * Share of a run's steps that are done — the completion figure shown while a
 * run is in flight. Returns null while the step list is still unknown, which
 * renders as an indeterminate bar rather than a made-up percentage.
 */
export function runProgressPct(steps?: { status: string }[] | null): number | null {
    if (!Array.isArray(steps) || steps.length === 0) return null;
    const done = steps.filter((s) => s.status === "completed" || s.status === "skipped").length;
    return Math.round((done / steps.length) * 100);
}

export interface RunStep {
    key: string;
    label: string;
    status: StepStatus;
    started_at: string | null;
    finished_at: string | null;
    duration_ms: number | null;
    detail?: string;
}

