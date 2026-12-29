import { Star } from "lucide-react";
import { scoreInk, scoreStars, verdictInk, verdictStars } from "@/lib/analysisFormat";

/** Five stars — all five always drawn, the rating filling them. Three ways
 *  to read one: a 0–10 `score` (the workflow's rating), a `value` in stars
 *  (an average has no single word), or a verdict `label` (the word bands
 *  the local runs still use). The ink is the signal colour, so a row reads
 *  green through amber to red before a single number is read, and the count
 *  alone carries the rating for anyone who doesn't read colour. */
export function VerdictStars({
    score,
    label,
    size = 12,
    className,
    value,
    ink: inkOverride,
}: {
    /** A 0–10 rating — the workflow's own scale. Wins over value/label. */
    score?: number | null;
    /** A verdict word — omitted when score or value carries the rating. */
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
    const onScore = score != null && Number.isFinite(score);
    const filled = onScore ? scoreStars(score) : value != null ? Math.round(value) : verdictStars(label);
    const ink = inkOverride ?? (onScore ? scoreInk(score) : verdictInk(label)) ?? "var(--ink-tertiary)";
    const desc = onScore
        ? `${score.toFixed(1)} of 10 — ${filled ?? 0} of 5 stars`
        : value != null
          ? `Average ${value.toFixed(1)} of 5 stars`
          : label
            ? `${label} — ${filled ?? 0} of 5 stars`
            : "Not rated yet — 0 of 5 stars";
    const title = onScore
        ? `${score.toFixed(1)}/10 — ${filled ?? 0}/5 stars`
        : value != null
          ? `Average ${value.toFixed(1)}/5`
          : label
            ? `${label} — ${filled ?? 0}/5`
            : "Not rated yet";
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
