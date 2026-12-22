import { Star } from "lucide-react";
import { verdictInk, verdictStars } from "@/lib/analysisFormat";

/** Five stars for a five-band verdict — all five always drawn, the rating
 *  filling them (1 = worst … 5 = best; a word the scale doesn’t know leaves
 *  every star empty). The ink is the verdict's own signal colour, so a row
 *  reads green through amber to red before a single word is read, and the
 *  count alone carries the rating for anyone who doesn’t read colour. */
export function VerdictStars({
    label,
    size = 12,
    className,
    value,
    ink: inkOverride,
}: {
    /** A verdict word — omitted when `value` carries the rating instead. */
    label?: string | null;
    /** Star edge in px — 12 in a table cell, larger on the report hero. */
    size?: number;
    className?: string;
    /** A rating in stars (0…5) instead of the label's own band — an
     *  average has no single verdict word. */
    value?: number;
    /** Ink override — a caller's own colour (the radar's ramp). */
    ink?: string;
}) {
    const filled = value != null ? Math.round(value) : verdictStars(label);
    const ink = inkOverride ?? verdictInk(label) ?? "var(--ink-tertiary)";
    const desc =
        value != null
            ? `Average ${value.toFixed(1)} of 5 stars`
            : label
              ? `${label} — ${filled ?? 0} of 5 stars`
              : "Not rated yet — 0 of 5 stars";
    const title =
        value != null ? `Average ${value.toFixed(1)}/5` : label ? `${label} — ${filled ?? 0}/5` : "Not rated yet";
    return (
        <span
            role="img"
            aria-label={desc}
            title={title}
            className={`inline-flex shrink-0 items-center gap-px ${className ?? ""}`}
            style={{ color: ink }}
        >
            {[1, 2, 3, 4, 5].map((star) => {
                const on = filled != null && star <= filled;
                return (
                    <Star
                        key={star}
                        size={size}
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        fill={on ? "currentColor" : "none"}
                        opacity={on ? 1 : 0.35}
                        aria-hidden
                    />
                );
            })}
        </span>
    );
}

export default VerdictStars;
