import { useCallback, useRef } from "react";

/** The one method pair every lucide-animated icon exposes through its ref. */
export interface AnimatedIconHandle {
    startAnimation: () => void;
    stopAnimation: () => void;
}

/**
 * Parent-hover trigger for the animated icons: the glyph's own hover zone is
 * just the icon, but the motion should answer the CONTROL it belongs to —
 * a button, a link, a field. Attach the returned `ref` to the icon and spread
 * the two handlers on the parent; the animation plays once per hover.
 * (Motion's reduced-motion config stands this down for users who ask for it.)
 */
export function useIconHover() {
    const ref = useRef<AnimatedIconHandle>(null);
    // ?. on the method too: callers may attach a static (lucide) icon whose
    // ref is the SVG node — no handle, no animation, no crash.
    const onMouseEnter = useCallback(() => ref.current?.startAnimation?.(), []);
    const onMouseLeave = useCallback(() => ref.current?.stopAnimation?.(), []);
    return { ref, onMouseEnter, onMouseLeave };
}
