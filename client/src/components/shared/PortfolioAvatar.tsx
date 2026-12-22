import { useMemo } from "react";
import { Avatar, Style } from "@dicebear/core";
import glassDefinition from "@dicebear/styles/glass.json";

const glass = new Style(glassDefinition);

/** Bright neon backdrop picks — glass reads best over saturated color. */
const ELECTRIC = ["#00e5ff", "#ff2d95", "#ffe600", "#00ff85", "#7c4dff", "#ff6b00"];

/**
 * Portfolio identity mark — DiceBear Glass seeded by the portfolio's stable
 * id (so a rename keeps the same face), on an electric backdrop.
 */
export default function PortfolioAvatar({ seed, size = 18 }: { seed: string; size?: number }) {
    const svg = useMemo(
        () =>
            new Avatar(glass, { seed: seed || "portfolio", backgroundColor: ELECTRIC })
                .toString()
                // DiceBear emits no width/height; without them it collapses.
                .replace("<svg ", '<svg width="100%" height="100%" '),
        [seed],
    );
    return (
        <span
            aria-hidden="true"
            style={{
                width: size,
                height: size,
                flexShrink: 0,
                display: "inline-flex",
                // Same soft corners as TickerLogo so the row's marks align.
                borderRadius: Math.max(3, Math.round(size * 0.2)),
                overflow: "hidden",
                lineHeight: 0,
            }}
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
}
