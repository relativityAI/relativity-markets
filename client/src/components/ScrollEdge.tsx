import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A horizontal pane with measured scroll-edge fades and keyboard chevrons —
 * the agents lane's cue (Analysis.tsx), packaged for any table that runs
 * past the pane. Edges are measured, never assumed: a fade only promises a
 * scroll the pane can actually make.
 */
export default function ScrollEdge({
    children,
    className,
    rootClassName,
    label,
    step = 320,
}: {
    children: ReactNode;
    className?: string;
    rootClassName?: string;
    label: string;
    step?: number;
}) {
    const track = useRef<HTMLDivElement>(null);
    const [edges, setEdges] = useState({ left: false, right: false });
    const measure = useCallback(() => {
        const el = track.current;
        if (!el) return;
        const max = el.scrollWidth - el.clientWidth;
        const next = { left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 };
        // Same-shape update returns prev so the every-render effect below
        // cannot spin: identity-equal state bails out of the re-render.
        setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
    }, []);
    // Re-measure after every render: tables fill in async, and the pane's
    // width follows the window.
    useEffect(measure);
    const scroll = (dir: 1 | -1) => {
        const el = track.current;
        if (!el) return;
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollBy({ left: dir * step, behavior: reduce ? "auto" : "smooth" });
    };
    return (
        <div className={cn("relative", rootClassName)}>
            {edges.left && (
                <span
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 left-0 z-10 w-7"
                    style={{ backgroundImage: "linear-gradient(to right, var(--surface-floating), transparent)" }}
                />
            )}
            {edges.right && (
                <span
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 right-0 z-10 w-7"
                    style={{ backgroundImage: "linear-gradient(to left, var(--surface-floating), transparent)" }}
                />
            )}
            {(edges.left || edges.right) && (
                <div className="pointer-events-none absolute inset-y-0 left-0 right-0 z-20 flex items-center justify-between px-1">
                    {edges.left && (
                        <button
                            type="button"
                            aria-label={`Scroll ${label} left`}
                            onClick={() => scroll(-1)}
                            className="pointer-events-auto flex size-6 cursor-pointer items-center justify-center rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-floating)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
                        >
                            <ChevronLeft className="size-3.5" aria-hidden />
                        </button>
                    )}
                    {edges.right && (
                        <button
                            type="button"
                            aria-label={`Scroll ${label} right`}
                            onClick={() => scroll(1)}
                            className="pointer-events-auto flex size-6 cursor-pointer items-center justify-center rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-floating)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none"
                        >
                            <ChevronRight className="size-3.5" aria-hidden />
                        </button>
                    )}
                </div>
            )}
            <div ref={track} onScroll={measure} className={className}>
                {children}
            </div>
        </div>
    );
}
