import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * One run-page card that folds: its header row IS the toggle, so a card can
 * be collapsed without losing the header's own content — the section title,
 * or a node's name and state pill — which rides in `header`. Open by default;
 * every card keeps its own state.
 */
export default function CollapsibleCard({
    header,
    children,
    headerClass = "px-5 pt-5 pb-2",
    bodyClass = "px-5 pb-5",
    className,
    testId,
}: {
    header: ReactNode;
    children: ReactNode;
    headerClass?: string;
    bodyClass?: string;
    className?: string;
    testId?: string;
}) {
    const [open, setOpen] = useState(true);
    return (
        <section
            data-testid={testId}
            className={cn("card-shadow min-w-0 overflow-hidden rounded-[10px] bg-[var(--surface-floating)]", className)}
        >
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]",
                    headerClass,
                )}
            >
                <span className="flex min-w-0 flex-1 items-center gap-2.5">{header}</span>
                <ChevronDown
                    size={16}
                    aria-hidden
                    className={cn("shrink-0 text-[var(--ink-tertiary)] transition-transform duration-200", open ? "" : "-rotate-90")}
                />
            </button>
            {open && <div className={bodyClass}>{children}</div>}
        </section>
    );
}
