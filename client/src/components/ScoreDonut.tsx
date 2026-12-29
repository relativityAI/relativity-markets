/**
 * Score donut — a workflow rating drawn as a ring with the number in the
 * middle and the stars under it. Hand-rolled SVG: the arc is a circle with
 * a dash array, so there is no chart library to carry for one shape.
 *
 *   <ScoreDonut score={6.5} />      6.5/10 in the middle, 3 of 5 stars
 *
 * A missing/invalid score draws an empty ring and "—/10": a rating the model
 * never produced must not look like a rating of zero.
 */
import VerdictStars from "@/components/VerdictStars";
import { scoreInk } from "@/lib/analysisFormat";

const SIZE = 132;
const STROKE = 11;
const R = (SIZE - STROKE) / 2;
const CIRC = 2 * Math.PI * R;

export function ScoreDonut({
    score,
    size = SIZE,
    className,
}: {
    score?: number | null;
    /** Outer edge in px. */
    size?: number;
    className?: string;
}) {
    const ok = score != null && Number.isFinite(score);
    const pct = ok ? Math.max(0, Math.min(1, Number(score) / 10)) : 0;
    const ink = ok ? scoreInk(score) : "var(--ink-tertiary)";
    const scale = size / SIZE;

    return (
        <span
            className={`inline-flex flex-col items-center gap-2 ${className ?? ""}`}
            role="img"
            aria-label={ok ? `Rated ${Number(score).toFixed(1)} of 10` : "Not rated yet"}
            title={ok ? `${Number(score).toFixed(1)}/10` : "Not rated yet"}
        >
            <span className="relative inline-flex" style={{ width: size, height: size }}>
                <svg width={size} height={size} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden className="-rotate-90">
                    {/* Track: the whole scale, always drawn. */}
                    <circle
                        cx={SIZE / 2}
                        cy={SIZE / 2}
                        r={R}
                        fill="none"
                        stroke="var(--surface-recessed)"
                        strokeWidth={STROKE}
                    />
                    {/* Fill: score/10 of the ring. */}
                    <circle
                        cx={SIZE / 2}
                        cy={SIZE / 2}
                        r={R}
                        fill="none"
                        stroke={ink}
                        strokeWidth={STROKE}
                        strokeLinecap="round"
                        strokeDasharray={`${CIRC * pct} ${CIRC}`}
                        style={{ transition: "stroke-dasharray 400ms ease" }}
                    />
                </svg>
                <span className="absolute inset-0 flex flex-col items-center justify-center">
                    <span
                        className="font-[family-name:var(--font-body)] font-normal tracking-[-0.02em] tabular-nums text-[var(--ink-primary)]"
                        style={{ fontSize: Math.round(30 * scale), lineHeight: 1 }}
                    >
                        {ok ? Number(score).toFixed(1) : "—"}
                        <span className="text-[var(--ink-tertiary)]" style={{ fontSize: Math.round(15 * scale) }}>
                            /10
                        </span>
                    </span>
                </span>
            </span>
            <VerdictStars score={ok ? Number(score) : null} size={Math.max(11, Math.round(13 * scale))} />
        </span>
    );
}

export default ScoreDonut;
