import type { ButtonHTMLAttributes } from "react";
import { motion, useReducedMotion } from "motion/react";
import { CalendarClock } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The schedule action, one look everywhere: no fill — a hairline border that
 * lights up on hover — and a lucide calendar-clock that ticks on its own, so
 * the button reads as live without shouting. Shared by the watchlist header
 * and the workspace's Schedule tab.
 */
export function ScheduleAgentButton({
    onClick,
    label = "Schedule agent",
    className,
    ...rest
}: {
    onClick: () => void;
    /** The face text; both surfaces read "Schedule agent". */
    label?: string;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "children">) {
    const reduced = useReducedMotion();
    return (
        <button
            type="button"
            onClick={onClick}
            className={cn(
                "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--hairline)] bg-transparent px-3 font-app-body text-label font-normal text-[var(--ink-tertiary)] transition-colors",
                "hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] hover:bg-[var(--surface-recessed)] hover:text-[var(--ink-primary)]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
                className,
            )}
            {...rest}
        >
            {/* The tick: a short wiggle every few seconds, parked entirely
                under reduced motion. */}
            <motion.span
                className="flex text-[var(--accent-primary)]"
                animate={reduced ? undefined : { rotate: [0, -9, 9, -4, 0] }}
                transition={{ duration: 0.9, repeat: Infinity, repeatDelay: 3.4, ease: "easeInOut" }}
            >
                <CalendarClock size={15} aria-hidden />
            </motion.span>
            {label}
        </button>
    );
}

export default ScheduleAgentButton;
