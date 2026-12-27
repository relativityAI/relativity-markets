import type { CronJobRow } from "@/db";
import { timeUntil } from "@/lib/relativeTime";

/**
 * What a schedule's past says, in the words both surfaces use: the
 * dashboard's overview card and the workspace's Schedule tab. A verdict
 * ("passed") tells you nothing you can act on; the age tells you whether
 * the schedule is keeping time. The next-run chip owns the future, so this
 * line never repeats it.
 *
 * `now` is a parameter rather than a call in the render, so a card can pass
 * the instant its own timer last ticked.
 */
export function lastRunFor(job: CronJobRow, now: number = Date.now()): string {
    if (job.state?.runningAtMs != null) return "Running now";
    const at = job.state?.lastRunAtMs;
    if (!at) return "No runs yet";
    if (now - at < 60_000) return "Last run just now";
    return `Last run ${timeUntil(at, now)}`;
}
