import { cn } from "@/lib/utils";

/**
 * The app's one "Coming soon" mark — the accent tint pill, identical on the
 * home Opportunities card and the Explore feed, so an unlaunched feature
 * always reads the same way.
 */
export default function ComingSoonBadge({ className }: { className?: string }) {
    return (
        <span
            data-testid="coming-soon-badge"
            className={cn(
                "inline-flex shrink-0 items-center rounded-full border-t border-[var(--hairline)] px-2 py-0.5 font-app-body text-[10.5px] font-normal leading-none",
                className,
            )}
            style={{
                background: "color-mix(in srgb, var(--accent-primary) 14%, transparent)",
                color: "var(--accent-primary)",
            }}
        >
            Coming soon
        </span>
    );
}
