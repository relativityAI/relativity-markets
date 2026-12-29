/**
 * Ratings list — the `ratings` node's output as rows: rank, donut, score,
 * reasoning. Shared by the run pages (workflow console, cloud run page) so
 * the list reads identically wherever a run's ratings are shown.
 *
 * Malformed rows are skipped rather than rendered as blanks — a model that
 * returned half a shape must not leave empty boxes on the page.
 */
import ScoreDonut from "@/components/ScoreDonut";

export interface RatingRow {
    subject?: unknown;
    score?: unknown;
    rationale?: unknown;
}

/** Anything that might be a ratings output → the rows it actually holds. */
function ratingRows(value: unknown): RatingRow[] {
    const list =
        value && typeof value === "object" && Array.isArray((value as { ratings?: unknown }).ratings)
            ? ((value as { ratings: unknown[] }).ratings)
            : Array.isArray(value)
              ? value
              : [];
    return list.filter((r): r is RatingRow => !!r && typeof r === "object");
}

export function RatingsList({ value }: { value: unknown }) {
    const rows = ratingRows(value);
    if (!rows.length) {
        return <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">No ratings were produced.</p>;
    }
    return (
        <ul className="flex flex-col gap-3" data-testid="ratings-list">
            {rows.map((r, i) => {
                const score = typeof r.score === "number" && Number.isFinite(r.score) ? r.score : null;
                const subject = String(r.subject ?? "").trim();
                const rationale = String(r.rationale ?? "").trim();
                if (!subject && score == null) return null;
                return (
                    <li key={`${subject || i}`} className="flex gap-3.5 rounded-[8px] border border-[var(--hairline)] p-3.5">
                        <span className="flex shrink-0 flex-col items-center gap-1.5">
                            <span className="font-app-body text-caption tabular-nums text-[var(--ink-tertiary)]">#{i + 1}</span>
                            <ScoreDonut score={score} size={74} />
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="block font-app-body text-body font-medium text-[var(--ink-primary)]">{subject}</span>
                            {rationale && (
                                <span className="mt-1.5 block font-app-body text-body-sm leading-[1.6] text-[var(--ink-secondary)]">
                                    {rationale}
                                </span>
                            )}
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}

export default RatingsList;
