/**
 * Flip the page's look as a circle growing out of the control that asked
 * for it. The View Transitions API snapshots the page old and new; the new
 * root snapshot is clipped to a circle at the click point and expands to
 * cover the view, so the palette change reads as one gesture instead of a
 * repaint (the UA cross-fade is turned off in index.css).
 *
 * No API (Safari < 18) or reduced motion asked for: the update lands
 * instantly, exactly as it did before.
 */
export function revealFrom(x: number, y: number, update: () => void): void {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const doc = document as Document & {
        startViewTransition?: (update: () => void) => { ready: Promise<unknown> };
    };
    if (reduce || typeof doc.startViewTransition !== "function") {
        update();
        return;
    }
    // The circle has to reach the farthest corner, or the old palette
    // survives in it when the animation ends.
    const radius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
    );
    const t = doc.startViewTransition(update);
    void t.ready
        .then(() => {
            document.documentElement.animate(
                {
                    clipPath: [
                        `circle(0px at ${x}px ${y}px)`,
                        `circle(${radius}px at ${x}px ${y}px)`,
                    ],
                },
                {
                    duration: 450,
                    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                    pseudoElement: "::view-transition-new(root)",
                },
            );
        })
        .catch(() => {
            // The transition was skipped (a second click landed first) —
            // the theme update itself has already run.
        });
}
