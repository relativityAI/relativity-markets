/**
 * How a rating-accuracy figure is read and drawn — shared by the agent's
 * detail page and the library card, so the same window always says the same
 * thing in both places.
 */

import type { AgentAccuracy, AgentHorizon } from "@/db";

/** The windows a score can be read over, as the label each one wears. */
export const HORIZON_LABEL: Record<AgentHorizon, string> = { "1w": "1W", "1m": "1M", "3m": "3M" };

/** +0.62 / −0.14 — or the honest dash when there is nothing to correlate. */
const icText = (ic: number | null) => (ic == null ? "—" : `${ic >= 0 ? "+" : "−"}${Math.abs(ic).toFixed(2)}`);

const icInk = (ic: number | null) =>
    ic == null ? "var(--ink-tertiary)" : ic >= 0 ? "var(--signal-positive-text)" : "var(--signal-negative-text)";

/** Hover copy for any accuracy figure: the plain English behind the number. */
const icTitle = (acc?: AgentAccuracy) =>
    acc?.ic == null
        ? "Not enough verdicts yet to score this window"
        : `${acc.hits} of ${acc.calls} directional calls landed · ${acc.n} verdicts scored`;

/** What the figure says right now: the correlation once enough verdicts
 *  have aged past the window, the plain hit rate while only a couple have,
 *  and an honest dash when none have. */
export function accView(acc?: AgentAccuracy) {
    const ic = acc?.ic ?? null;
    if (ic != null) return { text: icText(ic), color: icInk(ic), title: icTitle(acc) };
    const rate = acc?.hit_rate ?? null;
    if (rate != null && acc) {
        return {
            text: `${Math.round(rate * 100)}%`,
            color: rate >= 0.5 ? "var(--signal-positive-text)" : "var(--signal-negative-text)",
            title: `Hit rate — ${acc.hits} of ${acc.calls} directional calls landed · too few verdicts yet for a correlation`,
        };
    }
    return { text: "—", color: "var(--ink-tertiary)", title: "Not enough verdicts yet to score this window" };
}
