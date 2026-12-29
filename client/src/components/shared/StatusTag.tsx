import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A run's status as a mini-card badge — the scheduled-agents tag's
 * language: a rounded chip wearing the card's shadow, a quiet tint in the
 * status's own tone, text-safe ink so it stays readable on the tint in
 * both themes. One component, three homes: the past-runs table, the run
 * result page's metadata card, anywhere a run state is shown.
 */
export function statusTone(status: string | null | undefined): {
    label: string;
    bg: string;
    color: string;
} {
    const key = String(status || "").toLowerCase();
    if (["completed", "complete", "success"].includes(key)) {
        return {
            label: "Completed",
            bg: "color-mix(in srgb, var(--signal-positive) 14%, transparent)",
            color: "var(--signal-positive-text)",
        };
    }
    if (["error", "failed", "budget_exhausted"].includes(key)) {
        return {
            label: "Failed",
            bg: "color-mix(in srgb, var(--signal-negative) 14%, transparent)",
            color: "var(--signal-negative-text)",
        };
    }
    if (["canceled", "cancelled", "paused", "aborted"].includes(key)) {
        return { label: key === "paused" ? "Paused" : "Stopped", bg: "var(--surface-recessed)", color: "var(--ink-secondary)" };
    }
    if (["pending", "queued"].includes(key)) {
        return { label: "Queued", bg: "var(--surface-recessed)", color: "var(--ink-secondary)" };
    }
    // Running / processing / anything unrecognised-but-alive: the accent.
    return {
        label: "Running",
        bg: "color-mix(in srgb, var(--signal-live) 14%, transparent)",
        color: "var(--signal-live-text)",
    };
}

export default function StatusTag({
    status,
    className,
}: {
    status: string | null | undefined;
    className?: string;
}) {
    const tone = statusTone(status);
    const running = tone.label === "Running";
    return (
        <span
            className={cn(
                "card-shadow inline-flex w-fit shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-app-body text-caption font-normal leading-none whitespace-nowrap",
                className,
            )}
            style={{ background: tone.bg, color: tone.color }}
        >
            {/* A live run wears the spinner — same mark the run view's
                steps use, so "still going" reads the same everywhere. */}
            {running && <Loader2 size={11} className="shrink-0 animate-spin" aria-hidden />}
            {tone.label}
        </span>
    );
}
