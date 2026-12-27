import type { ReactNode } from "react";

/**
 * A status pill in the dashboard's scheduled-agents treatment: a translucent
 * wash of its hue as the fill, the hue as ink, the card's shadow lifting it.
 * One component so the Settings tables and the dashboard agree — `positive`
 * for "this is live", `quiet` for "nothing here yet".
 */
export type StatusBadgeTone = "positive" | "quiet";

const TONES: Record<StatusBadgeTone, { background: string; color: string }> = {
    positive: {
        background: "color-mix(in srgb, var(--signal-positive) 14%, transparent)",
        color: "var(--signal-positive-text)",
    },
    quiet: {
        background: "var(--surface-recessed)",
        color: "var(--ink-tertiary)",
    },
};

export function StatusBadge({ tone = "quiet", children }: { tone?: StatusBadgeTone; children: ReactNode }) {
    return (
        <span
            className="card-shadow inline-flex shrink-0 items-center rounded-[6px] px-1.5 py-0.5 font-app-body text-caption font-normal whitespace-nowrap"
            style={TONES[tone]}
        >
            {children}
        </span>
    );
}
