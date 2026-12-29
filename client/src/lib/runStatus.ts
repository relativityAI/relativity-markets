// One definition of "still going" shared by the navbar badge and the runs list,
// so the badge count and the filtered list can never disagree. Anything the
// server can still move is ongoing; every status we know ends the run.
const TERMINAL = new Set([
    "completed",
    "complete",
    "success",
    "error",
    "failed",
    "canceled",
    "cancelled",
    // Workflow runs end here too — without it an aborted run counted as
    // ongoing forever and the badge never cleared.
    "aborted",
    "timeout",
    "budget_exhausted",
]);

/** Pending/running/processing — the run has not reached a final status yet. */
export function isOngoingStatus(status: unknown): boolean {
    const key = String(status ?? "").trim().toLowerCase();
    return key !== "" && !TERMINAL.has(key);
}

/** "1 research ongoing" / "3 research ongoing" — the badge's label. */
export function ongoingLabel(count: number): string {
    return `${count} research ongoing`;
}
