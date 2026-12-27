/**
 * New research's flow surface — every flow IS a workflow, so every flow
 * gets the same surface: one card per built-in definition (name order, so
 * the list numbers itself) stacked down a left rail, and the run form for
 * the SELECTED flow in the wide right column beside it — its config fields,
 * its static node preview and its Start button. No editing, no "New flow":
 * the flows are fixed.
 *
 * The fifth card is the portfolio health check: not a workflow but an
 * agent run over a whole book, so it owns its own form (portfolio, agent,
 * model, config) instead of the flow preview.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { BadgeCheck, Check, Stethoscope } from "lucide-react";
import { AgentService, AnalysisService, WorkflowService, type AgentCardSummary, type WorkflowSummary } from "@/db";
import { NewRunPanel } from "@/pages/Analysis";
import { AgentSelect, ModelSelect, RunConfigMenu } from "@/components/portfolio/picks";
import { usePortfolios } from "@/lib/portfolio/usePortfolios";
import { managerSymbol } from "@/components/portfolio/tabs";
import { toaster } from "@/compat/ui";
import { cn } from "@/lib/utils";
import { SectorsIcon } from "@/components/icons/sectors";
import { StocksIcon } from "@/components/icons/stocks";
import { FilterIcon } from "@/components/icons/filter";
import { ReportIcon } from "@/components/icons/report";
import "@/portfolio.css";

/** The fifth card's key — a run, not a workflow, so it has no slug. */
const HEALTH_SLUG = "portfolio-health-check";

/** The four flow cards, by the short key the dashboard's buttons deep-link with
 *  (?card=) — one key per card, one card per slug. */
const CARD_SLUG: Record<string, string> = {
    analyze: "analyst-report",
    stocks: "find-awesome-stocks",
    sectors: "find-awesome-sectors",
    screen: "screen-awesome-stocks",
    health: HEALTH_SLUG,
};

/** Each card's icon — the same animated glyphs the dashboard's finder pills
 *  wear, so a flow reads as the same thing on both surfaces. They animate
 *  themselves on hover (no ref needed). */
const FLOW_ICON: Record<string, ReactNode> = {
    "analyst-report": <ReportIcon size={20} aria-hidden />,
    "find-awesome-sectors": <SectorsIcon size={20} aria-hidden />,
    "find-awesome-stocks": <StocksIcon size={20} aria-hidden />,
    "screen-awesome-stocks": <FilterIcon size={20} aria-hidden />,
};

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
        if (defs.length && defs.some((d) => d.slug === cardSlug)) setSel(cardSlug);
    }, [cardSlug, defs]);

    return (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
            {/* The flows — one card each: number, big title, Built-in tag,
                tagline. They stack down a left rail; the run panel takes the
                wide right column beside them. */}
            <div role="radiogroup" aria-label="Flow" className="flex flex-col gap-3" data-testid="mode-cards">
                {defs.map((d, i) => {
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
                                <span className="min-w-0">
                                    <span className="block font-app-body text-label font-normal text-[var(--ink-tertiary)]">Flow {i + 1}</span>
                                    <span className="mt-1 flex items-center gap-2 font-[family-name:var(--font-body)] text-[22px] leading-tight font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
                                        {FLOW_ICON[d.slug] && <span className="shrink-0 text-[var(--ink-secondary)]">{FLOW_ICON[d.slug]}</span>}
                                        {d.name}
                                    </span>
                                </span>
                                <span className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                                    {/* The pick, said out loud: a bright green
                                        tick on the card that owns the form
                                        below it. */}
                                    {active && (
                                        <span
                                            data-testid={`mode-${d.slug}-selected`}
                                            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 font-app-body text-body-sm font-medium leading-none"
                                            style={{
                                                background: "#22c55e",
                                                color: "#052e16",
                                            }}
                                        >
                                            <Check className="size-4" aria-hidden /> Selected
                                        </span>
                                    )}
                                    {d.builtin && (
                                        /* Byte-for-byte the agents page's Built-in tag. */
                                        <span
                                            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 font-app-body text-body-sm font-medium leading-none"
                                            style={{
                                                background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                                color: "var(--accent-primary)",
                                            }}
                                        >
                                            <BadgeCheck className="size-4" aria-hidden /> Built-in
                                        </span>
                                    )}
                                </span>
                            </span>
                            {d.description && (
                                <span className="mt-2 block font-app-body text-body font-normal text-[var(--ink-tertiary)]">{d.description}</span>
                            )}
                        </button>
                    );
                })}

                {/* The fifth card — the portfolio health check. Always here,
                    even before the workflow list answers. */}
                <HealthCard active={sel === HEALTH_SLUG} onClick={() => setSel(HEALTH_SLUG)} />
            </div>

            {/* The selected flow's run form — the flowchart preview and the
                fields — in the wide right column beside the card rail. */}
            <div className="min-w-0">
                {sel === HEALTH_SLUG ? (
                    <HealthRunPanel />
                ) : sel ? (
                    <NewRunPanel flow={sel} />
                ) : (
                    <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 text-body text-[var(--ink-tertiary)]">Loading flow…</div>
                )}
            </div>
        </div>
    );
}

/** The health check's own card — same shape as the flow cards. */
function HealthCard({ active, onClick }: { active: boolean; onClick: () => void }) {
    return (
        <button
            type="button"
            role="radio"
            aria-checked={active}
            data-testid="mode-portfolio-health-check"
            onClick={onClick}
            className={cn(
                "card-shadow cursor-pointer rounded-[10px] bg-[var(--surface-floating)] p-4 text-left transition-all duration-200",
                active ? "ring-2 ring-[var(--accent-primary)]" : "hover:-translate-y-0.5 hover:bg-[var(--surface-recessed)]",
            )}
        >
            <span className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                    <span className="block font-app-body text-label font-normal text-[var(--ink-tertiary)]">Flow 5</span>
                    <span className="mt-1 flex items-center gap-2 font-[family-name:var(--font-body)] text-[22px] leading-tight font-normal tracking-[-0.015em] text-[var(--ink-primary)]">
                        <Stethoscope className="size-5 shrink-0 text-[var(--ink-secondary)]" aria-hidden />
                        Portfolio health check
                    </span>
                </span>
                {active && (
                    <span
                        data-testid="mode-portfolio-health-check-selected"
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 font-app-body text-body-sm font-medium leading-none"
                        style={{ background: "#22c55e", color: "#052e16" }}
                    >
                        <Check className="size-4" aria-hidden /> Selected
                    </span>
                )}
            </span>
            <span className="mt-2 block font-app-body text-body font-normal text-[var(--ink-tertiary)]">
                Runs the portfolio assistant over one book — health first, full context.
            </span>
        </button>
    );
}

/** The health check's run form — portfolio, assistant, model, config, Start. */
function HealthRunPanel() {
    const navigate = useNavigate();
    const { portfolios, active, loading, select, save } = usePortfolios();
    const [cards, setCards] = useState<AgentCardSummary[] | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => {
                if (alive) setCards((Array.isArray(all) ? all : []).filter((a) => a.type === "portfolio-manager"));
            })
            .catch(() => {
                if (alive) setCards([]);
            });
        return () => {
            alive = false;
        };
    }, []);

    const manager = useMemo(() => {
        if (!cards?.length || !active) return null;
        return (
            cards.find((c) => c.id === active.data.managerAgentId) ??
            cards.find((c) => c.id === "portfolio-review-agent") ??
            cards[0]
        );
    }, [cards, active]);

    const data = active?.data;
    /** Every pick writes back to the portfolio row — the same store the
     *  portfolio page's manager section reads, so the two never disagree. */
    const patch = async (p: Partial<NonNullable<typeof data>>) => {
        if (!active) return;
        try {
            await save({ ...active.data, ...p });
        } catch (e) {
            toaster.create({ title: "Couldn't save", description: e instanceof Error ? e.message : undefined, type: "error" });
        }
    };

    const start = async () => {
        if (busy || !manager || !active) return;
        setBusy(true);
        try {
            const res = await AnalysisService.runAnalysis({
                symbol: managerSymbol(active.name),
                source: "NSE",
                share_name: active.name,
                agent_id: manager.id,
                model: data?.managerModel || undefined,
                max_steps: data?.managerConfig?.maxSteps || undefined,
                yahoo_enabled: data?.managerConfig?.yahoo,
                inputs: { portfolio: active.id },
            });
            toaster.create({ title: "Health check started", description: active.name, type: "success" });
            navigate(`/research/${res.id}`);
        } catch (e) {
            const err = e as { message?: string; response?: { data?: { error?: string } } };
            toaster.create({
                title: "Couldn't start the health check",
                description: err?.response?.data?.error || err?.message,
                type: "error",
            });
        } finally {
            setBusy(false);
        }
    };

    if (loading) {
        return (
            <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 text-body text-[var(--ink-tertiary)]">
                Loading portfolio…
            </div>
        );
    }

    if (!active) {
        return (
            <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 text-body text-[var(--ink-tertiary)]">
                Create a portfolio first — a health check runs over one book.
            </div>
        );
    }

    return (
        <div className="pf card-shadow rounded-[10px] bg-[var(--surface-floating)] p-5" data-testid="health-run-panel">
            <div className="pf-card-head">
                <h2 className="pf-sec-title">Portfolio health check</h2>
                <span className="pf-kicker">{active.name}</span>
            </div>

            <div className="pf-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
                <label style={{ display: "grid", gap: 5 }}>
                    <span className="pf-kicker">Portfolio</span>
                    <select className="pf-select" value={active.id} onChange={(e) => select(e.target.value)}>
                        {portfolios.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name}
                            </option>
                        ))}
                    </select>
                </label>

                <div style={{ display: "grid", gap: 5 }}>
                    <span className="pf-kicker">Assistant</span>
                    {manager && cards ? (
                        <AgentSelect
                            cards={cards}
                            value={manager.id}
                            onChange={(id) => void patch({ managerAgentId: id })}
                            align="start"
                            ariaLabel={`Change portfolio assistant (currently ${manager.name})`}
                        />
                    ) : (
                        <span className="pf-kicker">No Portfolio Manager agent yet</span>
                    )}
                </div>

                <div style={{ display: "grid", gap: 5 }}>
                    <span className="pf-kicker">Model</span>
                    <span style={{ display: "flex", gap: 8 }}>
                        <ModelSelect
                            value={data?.managerModel ?? ""}
                            onChange={(id) => void patch({ managerModel: id })}
                            align="start"
                            ariaLabel={`Health check model (currently ${data?.managerModel || "default"})`}
                        />
                        <RunConfigMenu
                            value={data?.managerConfig ?? {}}
                            onChange={(p) => void patch({ managerConfig: { ...data?.managerConfig, ...p } })}
                            align="start"
                            label="Health check config"
                        />
                    </span>
                </div>
            </div>

            <div style={{ marginTop: 16, display: "flex", gap: 10, alignItems: "center" }}>
                <button type="button" className="pf-btn primary" disabled={busy || !manager} onClick={() => void start()}>
                    <Stethoscope size={15} aria-hidden="true" />
                    {busy ? "Starting…" : "Start health check"}
                </button>
                <span className="pf-kicker">The assistant gets the whole book as context.</span>
            </div>
        </div>
    );
}
