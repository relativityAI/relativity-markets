/**
 * Opportunity run — the results BEHIND a card, read straight from Supabase
 * (public anon key, no API, no sign-in).
 *
 *   /opportunities/run/:runId            the funnel's end result: the final
 *                                        ranking + the analysis behind it
 *   /opportunities/industry/:runId/:key  ONE industry's reasoning: why it
 *                                        ranked where it did, and what the
 *                                        screening found inside it
 *
 * Both render the same `feed_steps` rows the runner uploaded — every
 * intermediate of a published run, in full.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Cloud } from "lucide-react";
import { fetchRunSteps, type FeedStep } from "@/lib/feed";
import { ReportMarkdown } from "@/components/report/ReportMarkdown";
import ScoreDonut from "@/components/ScoreDonut";
import RatingsList from "@/components/RatingsList";
import { OutputTable } from "@/pages/RunView";

/** Heading + body for one step, or null when the step isn't there. */
function Step({ step, title, children }: { step?: FeedStep | null; title: string; children?: ReactNode }) {
    if (!step) return null;
    return (
        <section className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-5">
            <h2 className="font-app-body text-title font-normal text-[var(--ink-primary)]">{title}</h2>
            {step.entity && (
                <p className="mt-1 font-app-body text-caption text-[var(--ink-tertiary)]">{step.entity}</p>
            )}
            <div className="mt-3">{children ?? (step.report ? <ReportMarkdown markdown={step.report} /> : null)}</div>
        </section>
    );
}

/** Node id → the title it wears — the weekly funnel's ids, then the
 *  original's. Unknown ids fall back to the row's own label. */
const STEP_TITLES: Record<string, string> = {
    awesome_industries: "The industries the market picked",
    industries_table: "The industries table",
    industry_ratings: "The industry ratings",
    awesome_stocks: "What the screen found",
    report: "The report",
    stock_table: "The final table of stocks",
    stock_ratings: "The stock ratings",
    rating: "Overall market read",
    industries: "Why it ranked where it did",
    ranking: "The ranking",
    analyse: "The analysis behind the ranking",
};

/** A single rating — the donut with the 0–10 score, then the reasoning
 *  that produced it. */
function ScoreBlock({ output }: { output: Record<string, unknown> }) {
    const score = Number(output?.score);
    return (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <ScoreDonut score={Number.isFinite(score) ? score : null} />
            <p className="min-w-0 flex-1 font-app-body text-body leading-[1.65] whitespace-pre-line text-[var(--ink-secondary)]">
                {String(output?.rationale ?? "No reasoning was produced.")}
            </p>
        </div>
    );
}

/** The ratings list — one row per subject: rank, donut, reasoning. */
function RatingsBlock({ output }: { output: Record<string, unknown> }) {
    return <RatingsList value={output} />;
}

/** One step's output, by SHAPE — the node ids changed when the tables
 *  became ratings, published runs carry both. */
function stepBody(s: FeedStep): ReactNode {
    const o = s.output;
    if (!o) return null;
    if (Array.isArray(o.ratings)) return <RatingsBlock output={o} />;
    if (typeof o.score === "number") return <ScoreBlock output={o} />;
    if (Array.isArray(o.rows)) return <OutputTable output={o} />;
    return <Fields output={o} />;
}

/** Scalar fields of a step's output (the rating's verdict, sizes) — shown
 *  when the output isn't a table. */
function Fields({ output }: { output: Record<string, unknown> }) {
    const entries = Object.entries(output ?? {}).filter(([, v]) => v == null || typeof v !== "object");
    if (!entries.length) return null;
    return (
        <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {entries.map(([k, v]) => (
                <div key={k} className="flex min-w-0 gap-2 font-app-body text-body-sm">
                    <dt className="shrink-0 text-[var(--ink-tertiary)]">{k}</dt>
                    <dd className="min-w-0 text-[var(--ink-primary)]">{String(v)}</dd>
                </div>
            ))}
        </dl>
    );
}

export default function OpportunityRun() {
    const { runId = "", entity } = useParams();
    const [steps, setSteps] = useState<FeedStep[] | null>(null);

    useEffect(() => {
        let alive = true;
        setSteps(null);
        fetchRunSteps(runId).then((s) => alive && setSteps(s));
        return () => {
            alive = false;
        };
    }, [runId]);

    const find = (node: string, kind: string) => steps?.find((s) => s.node_id === node && s.kind === kind);
    const industry = entity ? decodeURIComponent(entity) : null;
    // The fan-out's entity is the platform key the card's ref carries, so a
    // sector card lands on exactly its own screening run.
    const screening = industry ? steps?.find((s) => s.kind === "agent" && s.entity === industry) : null;
    const ranker = find("industries", "agent");
    const ranking = find("ranking", "output");
    const analysis = find("analyse", "agent");
    /** The original funnel's steps are present → render them the way they
     *  always read. Else (the weekly funnel) every intermediate renders, in
     *  order, under its own title. */
    const legacy = !!(industry ? screening || ranker : ranking || analysis);

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-16 text-[var(--ink-primary)]">
            <div className="flex flex-wrap items-center justify-between gap-3 pt-8 pb-4">
                <Link
                    to="/opportunities"
                    className="flex items-center gap-1.5 font-app-body text-body-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                    <ArrowLeft size={15} aria-hidden />
                    Opportunities
                </Link>
                <span className="flex items-center gap-1.5 font-app-body text-caption text-[var(--ink-tertiary)]">
                    <Cloud size={14} aria-hidden />
                    Cloud feed · {runId.slice(0, 8)}
                </span>
            </div>

            <h1 className="font-[family-name:var(--font-body)] text-[32px] leading-tight font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                {industry ? "Why this industry" : "Top stocks — the funnel's result"}
            </h1>
            <p className="mt-2 mb-6 max-w-[68ch] font-app-body text-body-sm text-[var(--ink-tertiary)]">
                {industry
                    ? "The full reasoning this recommendation came from — the market's pick, then what the screen found inside it."
                    : "Everything the weekly funnel concluded, in the order it concluded it."}
            </p>

            {steps === null ? (
                <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">Loading…</p>
            ) : steps.length === 0 ? (
                <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">
                    No results for this run — it may have been rejected by the quality gate.
                </p>
            ) : (
                <div className="flex flex-col gap-5">
                    {legacy ? (
                        <>
                            {industry && <Step step={screening} title="What the screen found inside it" />}
                            {industry && <Step step={ranker} title="Why it ranked where it did" />}
                            {!industry && <Step step={ranking} title="The ranking">{ranking?.output ? <OutputTable output={ranking.output} /> : null}</Step>}
                            {!industry && <Step step={analysis} title="The analysis behind the ranking" />}
                        </>
                    ) : (
                        /* The weekly funnel: every intermediate, in order. */
                        (steps ?? []).map((s) => (
                            <Step key={`${s.seq}-${s.node_id}`} step={s} title={STEP_TITLES[s.node_id] ?? s.label ?? s.node_id}>
                                {stepBody(s)}
                            </Step>
                        ))
                    )}
                    {industry && (
                        <Link
                            to={`/opportunities/run/${runId}`}
                            className="font-app-body text-body-sm text-[var(--accent-primary)] hover:underline"
                        >
                            See the full funnel result →
                        </Link>
                    )}
                </div>
            )}
        </div>
    );
}
