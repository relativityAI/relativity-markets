/**
 * Admission lanes (OpenClaw's main/cron lanes, at ponytail scale): scheduled
 * work and manual runs hold slots in separate pools, so a burst of morning
 * cron fires can never exhaust the pool a user clicking "Run" needs.
 *
 * Slots are keyed by id (job id / run token) and released by the dispatcher
 * when the work settles — the DB reservation (running_at_ms) stays the source
 * of truth for "is this job in flight"; lanes only track in-flight counts
 * (shutdown drain, health) and dedupe dispatch. No concurrency cap: any
 * number of runs may hold slots. ponytail: if an unbounded batch ever
 * starves the box, put a number back here — every caller reads it from here.
 */

export const LANE_CAP = { main: Infinity, cron: Infinity } as const;
export type Lane = keyof typeof LANE_CAP;

/** Back-compat name — no longer a cap (see LANE_CAP); kept for importers. */
export const MAX_CONCURRENT_RUNS = LANE_CAP.cron;

const held: Record<Lane, Set<string>> = { main: new Set(), cron: new Set() };

export function laneHasRoom(lane: Lane): boolean {
  return held[lane].size < LANE_CAP[lane];
}

export function laneAcquire(lane: Lane, key: string): boolean {
  if (held[lane].size >= LANE_CAP[lane] || held[lane].has(key)) return false;
  held[lane].add(key);
  return true;
}

export function laneRelease(lane: Lane, key: string): void {
  held[lane].delete(key);
}

export function laneSize(lane: Lane): number {
  return held[lane].size;
}
