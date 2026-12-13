import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BadgeCheck, ChevronDown, Pencil } from "lucide-react";
import {
    AgentService,
    type AgentCardSummary,
    type AgentInsights,
    type AgentInsightPoint,
} from "@/db";
import { SkillChips } from "@/lib/skillLinks";
import { useDefaultModel } from "@/lib/useDefaultModel";
import { verdictBandIndex, verdictInk } from "@/lib/analysisFormat";
import AgentIcon from "@/components/shared/AgentIcon";
import { Button } from "@/components/ui/button";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";

/**
 * One agent, read-only — opened by a row in the Manage drawer.
 *
 * Read as a profile, not as a settings dump: the identity comes first at
 * full size, then the agent's real run insights (stocks analyzed, latest
 * verdict per stock, the verdict trend and the price move since it), then
 * the card's fields under Details. Labels are sentence case in the reading
 * ink, values one step up in the primary ink; every face is Inter, and tool
 * ids read as words ("Quote summary"), not as code.
 */

/** Tool and field ids read as prose: `quoteSummary` → "Quote summary". */
function humanize(value: string): string {
    return value
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[_-]+/g, " ")
        .replace(/^./, (c) => c.toUpperCase());
}

const LABEL_CLS = "font-app-body text-[12.5px] font-normal text-[var(--ink-secondary)]";
const VALUE_CLS = "font-app-body text-[14px] font-normal text-[var(--ink-primary)]";
const CHIP_CLS =
    "inline-flex items-center rounded-full bg-[var(--surface-raised)] px-2.5 py-1 font-app-body text-[12.5px] font-normal text-[var(--ink-primary)]";

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <p className={LABEL_CLS}>{label}</p>
            <div className="mt-1">{children}</div>
        </div>
    );
}

/** One group under a rule: a small heading, then its content. The heading
 *  is the only weight step on the page — it groups, it does not decorate. */
function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="min-w-0">
            <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">{title}</h3>
            <div className="mt-2.5">{children}</div>
        </section>
    );
}

function Chips({ values, empty }: { values: string[]; empty: string }) {
    if (!values.length) return <p className={VALUE_CLS}>{empty}</p>;
    return (
        <span className="flex flex-wrap gap-1.5">
            {values.map((v) => (
                <span key={v} className={CHIP_CLS}>{humanize(v)}</span>
            ))}
        </span>
    );
}

/* ── Insights ───────────────────────────────────────────────────────────── */

const shortDay = (iso?: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(+d) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const pctText = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%`;

function VerdictChip({ label }: { label: string | null }) {
    const ink = verdictInk(label);
    return (
        <span
            className="inline-flex shrink-0 items-center rounded-[6px] px-1.5 py-0.5 font-app-body text-[11.5px] font-medium whitespace-nowrap"
            style={{
                color: ink ?? "var(--ink-tertiary)",
                background: ink
                    ? `color-mix(in srgb, ${ink} 12%, transparent)`
                    : "var(--surface-raised)",
            }}
        >
            {label || "Unscored"}
        </span>
    );
}

/** A stock's verdict history as one quiet line: time on x, quality band on y,
 *  each dot in its verdict's ink. Hover/focus a dot for its date and word. */
function VerdictTimeline({ points }: { points: AgentInsightPoint[] }) {
    const [hover, setHover] = useState<number | null>(null);
    const plotted = points
        .map((p) => ({ ...p, band: verdictBandIndex(p.verdict) }))
        .filter((p): p is AgentInsightPoint & { band: number } => p.band != null);

    if (!plotted.length) {
        return <span className="w-[108px] shrink-0 text-right font-app-body text-[12px] text-[var(--ink-tertiary)]">—</span>;
    }

    const W = 108;
    const H = 32;
    const PX = 6;
    const PY = 4;
    const x = (i: number) => (plotted.length === 1 ? W / 2 : PX + (i / (plotted.length - 1)) * (W - 2 * PX));
    const y = (band: number) => PY + ((5 - band) / 4) * (H - 2 * PY);
    const line = plotted.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.band)}`).join(" ");
    const active = hover != null ? plotted[hover] : null;

    return (
        <span className="relative w-[108px] shrink-0">
            <svg
                viewBox={`0 0 ${W} ${H}`}
                className="block h-8 w-full overflow-visible"
                role="img"
                aria-label={`Verdict history: ${plotted.map((p) => `${shortDay(p.date)} ${p.verdict}`).join(", ")}`}
            >
                {[1, 3, 5].map((band) => (
                    <line
                        key={band}
                        x1={PX}
                        x2={W - PX}
                        y1={y(band)}
                        y2={y(band)}
                        stroke="var(--hairline)"
                        strokeWidth="1"
                    />
                ))}
                <path d={line} fill="none" stroke="var(--hairline)" strokeWidth="1.5" />
                {plotted.map((p, i) => (
                    <g
                        key={`${p.date}-${i}`}
                        tabIndex={0}
                        role="img"
                        aria-label={`${shortDay(p.date)}: ${p.verdict}`}
                        onMouseEnter={() => setHover(i)}
                        onMouseLeave={() => setHover(null)}
                        onFocus={() => setHover(i)}
                        onBlur={() => setHover(null)}
                        className="cursor-pointer outline-none"
                    >
                        <circle
                            cx={x(i)}
                            cy={y(p.band)}
                            r={hover === i ? 4 : 2.75}
                            fill={verdictInk(p.verdict) ?? "var(--ink-tertiary)"}
                            stroke="var(--surface-floating)"
                            strokeWidth={hover === i ? 2 : 1}
                        />
                        <circle cx={x(i)} cy={y(p.band)} r={9} fill="transparent" />
                        <title>{`${shortDay(p.date)} · ${p.verdict}`}</title>
                    </g>
                ))}
            </svg>
            {active && (
                <span className="pointer-events-none absolute -top-0.5 left-1/2 z-10 -translate-x-1/2 -translate-y-full rounded-[5px] border border-[var(--hairline)] bg-[var(--surface-floating)] px-1.5 py-0.5 font-app-body text-[10.5px] whitespace-nowrap text-[var(--ink-secondary)] shadow-sm">
                    {shortDay(active.date)} · {active.verdict}
                </span>
            )}
        </span>
    );
}

function InsightsSection({
    data,
    onRetry,
}: {
    data: AgentInsights | null | undefined;
    onRetry: () => void;
}) {
    const [showAll, setShowAll] = useState(false);

    if (data === undefined) {
        return (
            <section aria-label="Insights" className="min-w-0">
                <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">Insights</h3>
                <div className="flex items-center justify-center gap-2 py-10" role="status" aria-label="Loading insights">
                    <span className="size-4 animate-spin rounded-full border-2 border-[var(--ink-tertiary)] border-t-transparent" />
                    <span className="sr-only">Loading insights</span>
                </div>
            </section>
        );
    }

    if (data === null) {
        return (
            <section aria-label="Insights" className="min-w-0">
                <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">Insights</h3>
                <div className="flex items-center gap-2 py-6">
                    <span className="font-app-body text-[13px] text-[var(--ink-tertiary)]">Couldn't load insights.</span>
                    <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
                </div>
            </section>
        );
    }

    const shown = showAll ? data.stocks : data.stocks.slice(0, 3);

    return (
        <section aria-label="Insights" className="min-w-0">
            <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">Insights</h3>
            <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
                <div className="flex items-baseline gap-2">
                    <span className="font-app-body text-[30px] leading-none font-medium tabular-nums text-[var(--ink-primary)]">
                        {data.stocks_analyzed}
                    </span>
                    <span className="font-app-body text-[13px] text-[var(--ink-tertiary)]">stocks analyzed</span>
                </div>
                {data.stocks.length > 3 && (
                    <button
                        type="button"
                        onClick={() => setShowAll((v) => !v)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-1 font-app-body text-[12px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                    >
                        {showAll ? "Show less" : `Show all ${data.stocks.length}`}
                        <ChevronDown
                            className={`size-3.5 transition-transform ${showAll ? "rotate-180" : ""}`}
                            aria-hidden
                        />
                    </button>
                )}
            </div>

            {data.stocks.length === 0 ? (
                <p className="mt-4 font-app-body text-[13px] text-[var(--ink-tertiary)]">No runs yet.</p>
            ) : (
                <ul className="mt-2 divide-y divide-[var(--hairline)]">
                    {shown.map((s) => (
                        <li key={`${s.source || ""}:${s.symbol}`} className="flex items-center gap-3 py-2.5">
                            <span className="min-w-0 flex-1">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate font-app-body text-[14px] text-[var(--ink-primary)]">
                                        {s.symbol}
                                    </span>
                                    <VerdictChip label={s.last_verdict} />
                                </span>
                                <span className="mt-0.5 block truncate font-app-body text-[12px] text-[var(--ink-tertiary)]">
                                    {s.share_name}
                                    {s.last_verdict_date ? ` · ${shortDay(s.last_verdict_date)}` : ""}
                                </span>
                            </span>
                            <span className="w-[74px] shrink-0 text-right">
                                <span
                                    className="block font-app-body text-[13px] tabular-nums"
                                    style={{
                                        color: s.price
                                            ? s.price.change_pct >= 0
                                                ? "var(--signal-positive-text)"
                                                : "var(--signal-negative-text)"
                                            : "var(--ink-tertiary)",
                                    }}
                                >
                                    {s.price ? pctText(s.price.change_pct) : "—"}
                                </span>
                                <span className="mt-0.5 block font-app-body text-[10.5px] text-[var(--ink-tertiary)]">
                                    since verdict
                                </span>
                            </span>
                            <VerdictTimeline points={s.history} />
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

const BACK_CLS =
    "inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 font-app-body text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/50";

export default function AgentDetail() {
    const { id = "" } = useParams();
    const defaultModel = useDefaultModel();
    // undefined = loading; null = not found.
    const [card, setCard] = useState<AgentCardSummary | null | undefined>(undefined);
    // undefined = loading, null = failed; the card still renders without it.
    const [insights, setInsights] = useState<AgentInsights | null | undefined>(undefined);

    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => { if (alive) setCard(all.find((a) => a.id === id) ?? null); })
            .catch(() => { if (alive) setCard(null); });
        return () => { alive = false; };
    }, [id]);

    const loadInsights = useCallback(() => {
        setInsights(undefined);
        AgentService.insights(id)
            .then(setInsights)
            .catch(() => setInsights(null));
    }, [id]);

    useEffect(() => {
        loadInsights();
    }, [loadInsights]);

    if (card === undefined) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="space-y-3 px-4 py-4" role="status" aria-label="Loading agent">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]" />
                        ))}
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }
    if (!card) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
                        <p className="font-app-body text-[15px] text-[var(--ink-primary)]">Agent not found.</p>
                        <Button className="mt-4" variant="outline" size="sm" asChild>
                            <Link to="/workspace/agents">Back to My Agents</Link>
                        </Button>
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }

    const category = card.category === "macro" ? "Macro" : "Equity";

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel
                heading="Agent"
                actions={
                    <span className="flex items-center gap-2">
                        {!card.built_in && (
                            <Button asChild size="sm" className="h-8 gap-1.5 px-3.5">
                                <Link to={`/workspace/agents/${encodeURIComponent(card.id)}/edit`}>
                                    <Pencil className="size-3.5" /> Edit
                                </Link>
                            </Button>
                        )}
                        <Link to="/workspace/agents" className={BACK_CLS}>
                            <ArrowLeft className="size-3.5" aria-hidden /> My Agents
                        </Link>
                    </span>
                }
            >
                <div className="px-4 pb-8 pt-4">
                    {/* Identity — the one object at full size. The portrait
                        carries the page, the Built-in mark answers "why can't
                        I edit this?" before the user has to ask, and the line
                        under the name says what kind of agent this is. */}
                    <div className="flex items-center gap-4">
                        <AgentIcon name={card.name} icon={card.icon} size={80} className="shrink-0" />
                        <div className="flex min-w-0 flex-col gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                                <span className="min-w-0 truncate font-app-body text-[24px] font-medium leading-tight text-[var(--ink-primary)]">
                                    {card.name}
                                </span>
                                {card.built_in && (
                                    <span
                                        className="card-shadow inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 font-app-body text-[13px] font-medium leading-none"
                                        style={{
                                            background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                            color: "var(--accent-primary)",
                                        }}
                                    >
                                        <BadgeCheck className="size-4" aria-hidden /> Built-in
                                    </span>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <span
                                    className="card-shadow shrink-0 rounded-[6px] px-2 py-0.5 font-app-body text-[12px] font-normal"
                                    style={{
                                        background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                        color: "var(--accent-primary)",
                                    }}
                                >
                                    {category}
                                </span>
                                <span className="font-app-body text-[13px] font-normal text-[var(--ink-secondary)]">
                                    {card.built_in
                                        ? "Ships with Relativity · read-only"
                                        : "Your agent · editable"}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Insights — the agent's real runs, read back: how many
                        stocks, each stock's latest verdict, the trend behind
                        it and the price move that followed. Nothing seeded. */}
                    <div className="mt-6 border-t border-[var(--hairline)] pt-5">
                        <InsightsSection data={insights} onRetry={loadInsights} />
                    </div>

                    {/* Details — how it runs and what it can use. */}
                    <div className="mt-6 flex flex-col gap-6 border-t border-[var(--hairline)] pt-5">
                        <h3 className="font-app-body text-[13px] font-medium text-[var(--ink-secondary)]">Details</h3>
                        <Section title="Skills">
                            {card.skills.length ? (
                                <SkillChips ids={card.skills} />
                            ) : (
                                <p className={VALUE_CLS}>None</p>
                            )}
                        </Section>

                        <div className="grid gap-x-8 gap-y-6 lg:grid-cols-2">
                            <Section title="How it runs">
                                <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                                    <Field label="Model">
                                        <p className={VALUE_CLS}>
                                            {card.llm === "default_llm" ? defaultModel || "default" : card.llm}
                                        </p>
                                    </Field>
                                    <Field label="Rate limit">
                                        <p className={VALUE_CLS}>
                                            {card.max_rpm != null ? `${card.max_rpm} calls/min` : "None"}
                                        </p>
                                    </Field>
                                    <Field label="Retries">
                                        <p className={VALUE_CLS}>{card.max_retry_limit ?? "None"}</p>
                                    </Field>
                                    <Field label="Code execution">
                                        <p className={VALUE_CLS}>{card.allow_code_execution ? "Allowed" : "Off"}</p>
                                    </Field>
                                    <Field label="Todo list">
                                        <p className={VALUE_CLS}>{card.todo_list ? "On" : "Off"}</p>
                                    </Field>
                                    <Field label="Subagents">
                                        <p className={VALUE_CLS}>
                                            {card.subagents.length
                                                ? `${card.subagents.length} configured`
                                                : "None"}
                                        </p>
                                    </Field>
                                    <Field label="Permissions">
                                        <p className={VALUE_CLS}>
                                            {card.permissions.length
                                                ? `${card.permissions.length} rules`
                                                : "Default"}
                                        </p>
                                    </Field>
                                </div>
                            </Section>

                            <Section title="Tools">
                                <Chips values={card.tools} empty="Every configured tool" />
                            </Section>
                        </div>

                        {card.instructions && (
                            <Section title="Instructions">
                                <details className="rounded-[8px] border border-[color:var(--hairline)] p-3">
                                    <summary className="cursor-pointer font-app-body text-[13px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40">
                                        Show instructions
                                    </summary>
                                    <div className="mt-2 max-h-[420px] overflow-y-auto whitespace-pre-wrap font-app-body text-[13.5px] leading-[1.6] text-[var(--ink-secondary)]">
                                        {card.instructions}
                                    </div>
                                </details>
                            </Section>
                        )}
                    </div>
                </div>
            </DeskPanel>
        </WorkspaceDesk>
    );
}
