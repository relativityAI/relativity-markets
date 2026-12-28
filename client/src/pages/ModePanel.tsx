/**
 * New research's flow surface — every flow IS a workflow, so every flow
 * gets the same surface: one card per built-in definition (name order, so
 * the list numbers itself) stacked down a left rail, and the run form for
 * the SELECTED flow in the wide right column beside it — its config fields,
 * its static node preview and its Start button. No editing, no "New flow":
 * the flows are fixed. The portfolio health check is one of them now — its
 * builtin definition carries it like every other flow.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Activity, CircleCheck, Stethoscope } from "lucide-react";
import { WorkflowService, type WorkflowSummary } from "@/db";
import { NewRunPanel } from "@/pages/Analysis";
import { cn } from "@/lib/utils";
import { SectorsIcon } from "@/components/icons/sectors";
import { StocksIcon } from "@/components/icons/stocks";
import { ReportIcon } from "@/components/icons/report";
import "@/portfolio.css";

/** The health check's key — a builtin workflow like every other card. */
const HEALTH_SLUG = "portfolio-health-check";

/** The card keys the dashboard's buttons deep-link with (?card=) — one key
 *  per family, mapped onto the flow that family runs today. A deep link
 *  that carries a group lands on the industry-scoped twin instead (the
 *  market-wide flow can't hold a picked group). */
const CARD_SLUG: Record<string, string> = {
    analyze: "analyze-stock",
    stocks: "find-awesome-stocks-market",
    sectors: "find-awesome-industries",
    screen: "find-awesome-stocks-market",
    health: HEALTH_SLUG,
};

const GROUP_SLUG: Record<string, string> = {
    "find-awesome-stocks-market": "find-awesome-stocks-industry",
};

/** Each card's icon — the same animated glyphs the dashboard's finder pills
 *  wear, so a flow reads as the same thing on both surfaces. They animate
 *  themselves on hover (no ref needed). One glyph per flow, keyed by slug. */
const FLOW_ICON: Record<string, ReactNode> = {
    "analyze-stock": <ReportIcon size={20} aria-hidden />,
    "analyze-industry": <SectorsIcon size={20} aria-hidden />,
    "macro-analysis": <Activity size={20} aria-hidden />,
    "find-awesome-industries": <SectorsIcon size={20} aria-hidden />,
    "find-awesome-stocks-industry": <StocksIcon size={20} aria-hidden />,
    "find-awesome-stocks-market": <StocksIcon size={20} aria-hidden />,
    "portfolio-health-check": <Stethoscope size={20} aria-hidden />,
};

/** The pick, said out loud — a green CircleCheck that pops in on the card
 *  that owns the form below it (keyframes in index.css: `.mode-tick`). */
function ModeTick({ testId }: { testId: string }) {
    return (
        <span
            data-testid={testId}
            role="status"
            aria-label="Selected"
            title="Selected"
            className="mode-tick inline-flex shrink-0 items-center justify-center text-[#22c55e]"
        >
            <CircleCheck className="size-5" aria-hidden />
        </span>
    );
}

export default function ModePanel() {
    const [defs, setDefs] = useState<WorkflowSummary[]>([]);
    /** null = nothing picked yet — the first flow takes it once the list lands. */
    const [sel, setSel] = useState<string | null>(null);
    const [searchParams] = useSearchParams();
    const card = searchParams.get("card") || "";
    const cardSlug = CARD_SLUG[card] || "";

    const loadDefs = useCallback(() => {
        WorkflowService.list()
            .then((rows) => {
                if (!Array.isArray(rows)) return;
                setDefs([...rows].sort((a, b) => a.name.localeCompare(b.name)));
            })
            .catch(() => {});
    }, []);

    useEffect(() => {
        loadDefs();
    }, [loadDefs]);

    // Default selection: the first flow — no slug hardcoded anywhere.
    // A deep link (?card=) owns the pick instead, so it never gets overridden.
    useEffect(() => {
        if (sel === null && defs.length && !cardSlug) setSel(defs[0].slug);
    }, [defs, sel, cardSlug]);

    // The dashboard's buttons land here on their own card — re-pick whenever
    // the link changes (or the list arrives after the link was read). The
    // health card is not in the workflow list, so it picks itself.
    useEffect(() => {
        if (!cardSlug) return;
        if (cardSlug === HEALTH_SLUG) {
            setSel(HEALTH_SLUG);
            return;
        }
        // A group deep link rides the industry-scoped twin of the family —
        // the market-wide flow can't hold a picked group.
        const wanted = searchParams.get("group") && GROUP_SLUG[cardSlug] ? GROUP_SLUG[cardSlug] : cardSlug;
        if (defs.length && defs.some((d) => d.slug === wanted)) setSel(wanted);
    }, [cardSlug, defs, searchParams]);

    return (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
            {/* The flows — one card each: number, big title, Built-in tag,
                tagline. They stack down a left rail; the run panel takes the
                wide right column beside them. */}
            <div role="radiogroup" aria-label="Workflow" className="flex flex-col gap-3" data-testid="mode-cards">
                {defs.map((d) => {
                    const active = sel === d.slug;
                    return (
                        <button
                            key={d.slug}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            data-testid={`mode-${d.slug}`}
                            onClick={() => setSel(d.slug)}
                            className={cn(
                                "card-shadow cursor-pointer rounded-[10px] bg-[var(--surface-floating)] p-4 text-left transition-all duration-200",
                                active ? "ring-2 ring-[var(--accent-primary)]" : "hover:-translate-y-0.5 hover:bg-[var(--surface-recessed)]",
                            )}
                        >
                            <span className="flex items-start justify-between gap-3">
                                {/* Top row: the glyph and the tags — the
                                    title takes a line of its own below, so
                                    it never breaks to fit them. */}
                                <span className="block">
                                    {/* DESIGN.md's med chip: pale tint,
                                        accent ink — the glyph wears the
                                        button's own colours. */}
                                    {FLOW_ICON[d.slug] && (
                                        <span className="inline-flex size-10 items-center justify-center rounded-[10px] bg-[var(--btn-med-bg)] text-[var(--btn-med-ink)]">
                                            {FLOW_ICON[d.slug]}
                                        </span>
                                    )}
                                </span>
                                <span className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                                    {/* The pick, said out loud: a green
                                        CircleCheck that pops in on the card
                                        that owns the form below it. */}
                                    {active && <ModeTick testId={`mode-${d.slug}-selected`} />}
                                </span>
                            </span>
                            {/* The title owns its own line — full card
                                width, so it wraps only when the words
                                genuinely don't fit, never to dodge the tags. */}
                            <span className="mt-3 block font-[family-name:var(--font-body)] text-[22px] leading-tight font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
                                {d.name}
                            </span>
                            {d.description && (
                                <span className="mt-2 block font-app-body text-body font-normal text-[var(--ink-tertiary)]">{d.description}</span>
                            )}
                        </button>
                    );
                })}

                {/* The portfolio health check rides the workflow list now —
                    its builtin definition carries it, same as every flow. */}
            </div>

            {/* The selected flow's run form — the flowchart preview and the
                fields — in the wide right column beside the card rail. */}
            <div className="min-w-0">
                {sel ? (
                    <NewRunPanel flow={sel} />
                ) : (
                    <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 text-body text-[var(--ink-tertiary)]">Loading workflow…</div>
                )}
            </div>
        </div>
    );
}

