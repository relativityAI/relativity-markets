import { Flex, Text, Spinner, Box, Switch } from "@/compat/ui";
import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef, type ReactNode, type CSSProperties } from "react";
import { MdCheck, MdClose } from "react-icons/md";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AnalysisService, AgentService, PluginService, TaxonomyService, PortfolioService, listAgentTypes, AGENT_TYPE_IDS, agentTypeLabel, type AgentTypeId, type AgentCardSummary, type AgentInputSpec, type GroupDetail } from "@/db";
import { formatSeconds } from "@/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { type RunStep, runProgressPct } from "./shared/RunStatus";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import AgentActivity from "@/components/shared/AgentActivity";
import { motion, AnimatePresence } from "motion/react";
import { dur, ease } from "@/lib/motion";
import { TickerLogo, SourceMark } from "@/lib/sourceLogos";
import EntitySearch, { GroupMark, type EntityPick } from "@/components/search/EntitySearch";
import { ModelLogo, providerDisplayName } from "@/lib/modelLogos";
import { Play, Asterisk, Info, SquareArrowOutUpRight, Check, Search, ChevronLeft, ChevronRight } from "lucide-react";
import {
    MenuDropdown,
    DropdownItem,
    PrimaryButton,
    SecondaryButton,
    ResumingButton,
} from "./shared/AnalysisControls";
import { Input } from "@/components/ui/input";
import { FIELD, FIELD_SEARCH } from "@/lib/fields";
import { errorCopy } from "@/lib/utils";

const MAX_POLL_RETRIES = 600;

/** One line per yfinance tool — what the info icon's hover card lists. */
const YAHOO_TOOL_BLURBS: Record<string, string> = {
    search: "Search Yahoo instruments, companies and news",
    quote: "Real-time quotes for one or more symbols",
    quoteSummary: "Valuation, key stats, holders and earnings",
    chart: "Price, dividend and split history for charting",
    historical: "Raw historical price, dividend and split records",
    options: "Options chain — strikes, IV, open interest",
    screener: "Screen stocks by predefined or custom criteria",
    trendingSymbols: "Trending symbols for a region",
    recommendationsBySymbol: "Similar-stock recommendations",
    insights: "Analyst insights, reports and events",
    fundamentalsTimeSeries: "Income, balance sheet and cash-flow series",
};

type StatusType = "EMPTY" | "PENDING" | "COMPLETED" | "ERROR";

/** The card shell — no border: the floating surface alone separates it from
    the canvas. The run form and the Scheduled-runs totals card wear it. */
const CARD_CLS = "card-shadow rounded-[10px] bg-[var(--surface-floating)]";

/** Every field bar wears the shared field chrome: the card's own surface
 *  behind --field-line and an ordinary 8px corner — no fill of its own, so
 *  a control reads as a control rather than a second card. `pl-8` (search
 *  variants) leaves room for a leading icon, matching EntitySearch's slot. */
const FIELD_BAR = `${FIELD} h-9 w-full min-w-0 font-app-body`;
const FIELD_INPUT = FIELD_BAR;
/** Field label sitting above its control (label → filled box). */
/** Field label sitting above its control (label → filled box). */
function FieldLabel({ children }: { children: ReactNode }) {
    return <div className="mb-1.5 font-app-body text-label font-normal text-[var(--ink-tertiary)]">{children}</div>;
}

/** One input spec's label: the words, the required mark, the quiet hint. */
function InputLabel({ spec }: { spec: AgentInputSpec }) {
    return (
        <span className="flex items-center gap-0.5">
            {spec.label}
            {spec.required && (
                <Asterisk size={12} strokeWidth={2.5} className="text-[var(--signal-negative-text)]" aria-label="Required" />
            )}
            {spec.hint && (
                <span className="font-app-body text-caption font-normal text-console-ink-3">{spec.hint}</span>
            )}
        </span>
    );
}

/** What the form shows before GET /agent-types answers (or if it fails):
 *  the entity picker alone — the form as it was before types declared
 *  their inputs. */
const ENTITY_ONLY: AgentInputSpec[] = [{ key: "entity", kind: "entity", label: "Entity", required: true }];

/** The synthetic symbol's tail: the input's value, safe in a key. */
const slug = (v: string) =>
    v
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "run";

/** Form section: whitespace only — spacing does the separating, no rules,
 *  no fills, so the card reads as one flat form. */
function FormSection({ children }: { children: ReactNode }) {
    // shrink-0: inside the viewport-capped card only the two panes give
    // way — the settings and the footer keep their height and the panes
    // scroll what will not fit.
    return (
        <Box pt={6} className="shrink-0">
            {children}
        </Box>
    );
}

/** One field block: label above, control(s) below — spacing does the rest. */
function FormRow({ label, children }: { label?: ReactNode; children: ReactNode }) {
    return (
        <Box px={4} py={1.5}>
            {label && <FieldLabel>{label}</FieldLabel>}
            <Flex direction="column" gap={2}>
                {children}
            </Flex>
        </Box>
    );
}

/** The agent card's mark: the card's own icon when it carries one, else its
 *  initial. The same mark the picker trigger and the dropdown rows show. */
function AgentLogo({ agent, size }: { agent: AgentCardSummary; size: number }) {
    if (/^(https?:|data:|\/)/.test(agent.icon)) {
        return (
            <img
                src={agent.icon}
                alt=""
                style={{ width: size, height: size }}
                className="shrink-0 rounded-full object-cover"
            />
        );
    }
    return (
        <span
            style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.65)) }}
            className="flex shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] font-app-body text-console-ink"
        >
            {agent.name.charAt(0).toUpperCase()}
        </span>
    );
}

/** "Frequently used": how often the form has been run with each card, kept
 *  in localStorage so the lane means something across sessions. */
const AGENT_USAGE_KEY = "relativity:agent-usage";
type AgentUsage = Record<string, number>;
function readUsage(): AgentUsage {
    try {
        return JSON.parse(localStorage.getItem(AGENT_USAGE_KEY) || "{}");
    } catch {
        return {};
    }
}
function writeUsage(next: AgentUsage) {
    try {
        localStorage.setItem(AGENT_USAGE_KEY, JSON.stringify(next));
    } catch {
        /* private mode — the lane just stops ranking */
    }
}

/** How close to a lane's edge counts as "at the edge" when measuring which
 *  fades to show — the agents library's own tolerance. */
const EDGE_EPS = 8;

/** One lane cell's width — the arrows step two of them. Keep in step with
 *  the track's `auto-cols-[176px]`. */
const CELL_W = 176;

/** The lane's scroll arrows: quiet glyphs, no plate, disabled at the edge
 *  they cannot move to (the agents page's arrow, at the label's size). */
const LANE_ARROW_CLS =
    "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--ink-tertiary)] shadow-none transition-[transform,opacity,color] duration-150 ease-out hover:text-[var(--ink-primary)] active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none disabled:cursor-default disabled:opacity-30 disabled:hover:text-[var(--ink-tertiary)]";

/** One section's lane: cells in two rows, scrolled sideways by wheel or
 *  trackpad. The scrollbar is hidden, so the lane reads as a row of cards
 *  rather than a widget; the wheel hands back to the page at either end, and
 *  a soft fade marks where cells continue past the pane — the agents page's
 *  edge treatment, so both read as the same object. */
function AgentLane({
    label,
    agents,
    agentId,
    onPick,
}: {
    label: string;
    agents: AgentCardSummary[];
    agentId: string;
    onPick: (a: AgentCardSummary) => void;
}) {
    const track = useRef<HTMLDivElement>(null);
    // Edges as measured, not assumed: a fade only promises a scroll the lane
    // can actually make, and neither shows until the track says otherwise.
    const [edges, setEdges] = useState({ left: false, right: false });

    const measure = useCallback(() => {
        const el = track.current;
        if (!el) return;
        const max = el.scrollWidth - el.clientWidth;
        setEdges({ left: el.scrollLeft > EDGE_EPS, right: el.scrollLeft < max - EDGE_EPS });
    }, []);

    /** Two cells a nudge — the agents page's own step, honoured here because
     *  JS smooth-scrolling ignores the stylesheet's reduced-motion override. */
    const scroll = (dir: 1 | -1) => {
        const el = track.current;
        if (!el) return;
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollBy({ left: dir * (CELL_W + 8) * 2, behavior: reduce ? "auto" : "smooth" });
    };

    // Before paint, so a fade never flashes the wrong side; again on resize
    // and scroll, and once more post-commit in case the ref was not attached
    // on the first pass.
    useLayoutEffect(measure, [measure, agents.length]);
    useEffect(() => {
        measure();
        const raf = requestAnimationFrame(measure);
        window.addEventListener("resize", measure);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("resize", measure);
        };
    }, [measure, agents.length]);

    useEffect(() => {
        const el = track.current;
        if (!el) return;
        // React listens for wheel as passive, so the preventDefault that keeps
        // the page from scrolling alongside has to be attached here.
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
            const max = el.scrollWidth - el.clientWidth;
            if (max <= 1) return;
            const atStart = el.scrollLeft <= 0;
            const atEnd = el.scrollLeft >= max - 1;
            // At either end the lane is done — let the page take the scroll.
            if ((e.deltaY < 0 && atStart) || (e.deltaY > 0 && atEnd)) return;
            e.preventDefault();
            el.scrollLeft += e.deltaY;
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, []);

    return (
        <section aria-label={label}>
            <div className="flex items-center justify-between gap-2 px-4 pb-2">
                <div className="flex min-w-0 items-baseline gap-2">
                    <h3 className="font-app-body text-caption font-medium tracking-[0.02em] text-[var(--ink-secondary)]">
                        {label}
                    </h3>
                    <span className="font-app-body text-caption font-normal tabular-nums text-[var(--ink-tertiary)]">
                        {agents.length}
                    </span>
                </div>
                {/* The arrows are asked for, not assumed: they appear only
                    while the lane has somewhere to go, and the side it
                    cannot move to is disabled. */}
                {(edges.left || edges.right) && (
                    <div className="flex shrink-0 items-center gap-0.5">
                        <button
                            type="button"
                            aria-label={`Scroll ${label} left`}
                            disabled={!edges.left}
                            onClick={() => scroll(-1)}
                            className={LANE_ARROW_CLS}
                        >
                            <ChevronLeft className="size-3.5" />
                        </button>
                        <button
                            type="button"
                            aria-label={`Scroll ${label} right`}
                            disabled={!edges.right}
                            onClick={() => scroll(1)}
                            className={LANE_ARROW_CLS}
                        >
                            <ChevronRight className="size-3.5" />
                        </button>
                    </div>
                )}
            </div>
            <div className="relative">
                {/* Scroll-edge fades: where cells continue past the pane, so
                    the lane reads as continuing rather than clipped. */}
                {edges.left && (
                    <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0 left-0 z-10 w-7"
                        style={{ backgroundImage: "linear-gradient(to right, var(--surface-floating), transparent)" }}
                    />
                )}
                {edges.right && (
                    <span
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0 right-0 z-10 w-7"
                        style={{ backgroundImage: "linear-gradient(to left, var(--surface-floating), transparent)" }}
                    />
                )}
                <div
                    ref={track}
                    onScroll={measure}
                    className="grid grid-flow-col grid-rows-2 auto-cols-[176px] gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
                >
                    {agents.map((a) => {
                        const selected = a.id === agentId;
                        return (
                            <button
                                key={a.id}
                                type="button"
                                data-testid={`agent-cell-${a.id}`}
                                aria-pressed={selected}
                                onClick={() => onPick(a)}
                                title={a.name}
                                className={`flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-[10px] border px-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none ${
                                    selected
                                        ? "border-[var(--accent-primary)] bg-[color-mix(in_srgb,var(--accent-primary)_10%,transparent)]"
                                        : "border-[var(--hairline)] bg-[var(--surface-floating)] hover:border-[var(--grid-line)]"
                                }`}
                            >
                                <AgentLogo agent={a} size={16} />
                                <span
                                    className={`min-w-0 flex-1 truncate font-[family-name:var(--font-body)] text-label ${
                                        selected ? "font-medium text-[var(--ink-primary)]" : "font-normal text-[var(--ink-secondary)]"
                                    }`}
                                >
                                    {a.name}
                                </span>
                                {selected && <Check size={13} strokeWidth={2.5} className="shrink-0 text-[var(--accent-primary)]" aria-hidden />}
                            </button>
                        );
                    })}
                </div>
            </div>
        </section>
    );
}

/** Step 1 — the agent pane: search over every card, then one lane per type
 *  (Frequently used first, the seven types after it). The pick is the cell's
 *  own border and tick; every field below the fold is this card's own. */
function AgentPicker({
    agents,
    loading,
    error,
    agentId,
    query,
    onQuery,
    onPick,
    onRetry,
}: {
    agents: AgentCardSummary[];
    loading: boolean;
    error: boolean;
    agentId: string;
    query: string;
    onQuery: (v: string) => void;
    onPick: (a: AgentCardSummary) => void;
    onRetry: () => void;
}) {
    const [usage, setUsage] = useState<AgentUsage>(() => readUsage());
    const q = query.trim().toLowerCase();

    const sections = useMemo(() => {
        const match = (a: AgentCardSummary) => !q || `${a.name} ${a.type}`.toLowerCase().includes(q);
        const out: { id: string; title: string; agents: AgentCardSummary[] }[] = [];

        // Frequently used: the cards this form has been run with most, the
        // built-ins standing in until there is a history to rank. Skipped
        // behind a search so a match is never listed twice.
        if (!q) {
            const ranked = [...agents]
                .sort((a, b) => (usage[b.id] ?? 0) - (usage[a.id] ?? 0))
                .filter((a) => (usage[a.id] ?? 0) > 0 || a.built_in)
                .slice(0, 6);
            if (ranked.length) out.push({ id: "frequent", title: "Frequently used", agents: ranked });
        }

        // One lane per known type; an unrecognised stored type gets its own
        // lane rather than disappearing (the library's rule, same words).
        const grouped = new Map<string, AgentCardSummary[]>();
        for (const a of agents) {
            if (!match(a)) continue;
            const key = AGENT_TYPE_IDS.includes(a.type as AgentTypeId) ? a.type : "other";
            grouped.set(key, [...(grouped.get(key) ?? []), a]);
        }
        for (const id of AGENT_TYPE_IDS) {
            const bucket = grouped.get(id) ?? [];
            if (bucket.length) out.push({ id, title: agentTypeLabel(id), agents: bucket });
        }
        if (grouped.has("other")) out.push({ id: "other", title: "Other", agents: grouped.get("other")! });
        return out;
    }, [agents, q, usage]);

    const pick = (a: AgentCardSummary) => {
        onPick(a);
        setUsage((prev) => {
            const next = { ...prev, [a.id]: (prev[a.id] ?? 0) + 1 };
            writeUsage(next);
            return next;
        });
    };

    return (
        <div data-testid="run-agent" className="flex flex-col gap-4 px-4 pt-1 pb-6">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="flex items-center gap-0.5 font-app-body text-label font-normal text-[var(--ink-tertiary)]">
                    Agent
                    <Asterisk size={12} strokeWidth={2.5} className="text-[var(--signal-negative-text)]" aria-label="Required" />
                </span>
                <Link
                    to="/workspace/agents"
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="more-agents-link"
                    className="inline-flex items-center gap-1 font-app-body text-caption font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    More agents
                    <SquareArrowOutUpRight className="size-3" aria-hidden />
                </Link>
            </div>

            {/* The search field the image leads with: icon inside a 10px box. */}
            <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" aria-hidden />
                <input
                    type="text"
                    value={query}
                    onChange={(e) => onQuery(e.target.value)}
                    placeholder="Search agents…"
                    aria-label="Search agents"
                    data-testid="agent-search"
                    className={`${FIELD_SEARCH} h-9 w-full pr-3 font-app-body text-body-sm`}
                />
            </div>

            {error ? (
                <div className="flex flex-col items-start gap-2 px-4">
                    <p className="font-app-body text-label font-normal text-[var(--signal-negative-text)]">
                        Couldn&apos;t load agents.
                    </p>
                    <button
                        type="button"
                        onClick={onRetry}
                        className="cursor-pointer rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-floating)] px-3 py-1 font-app-body text-label text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                    >
                        Retry
                    </button>
                </div>
            ) : null}
            <p className="px-4 font-app-body text-label font-normal text-[var(--ink-tertiary)]" role="status">
                {error || sections.length
                    ? null
                    : loading
                      ? "Loading agents…"
                      : agents.length
                        ? <>No agent matches “{query}”.</>
                        : "No agents available."}
            </p>
            {!error && !loading && sections.length > 0 && (
                <div className="flex flex-col gap-4">
                    {sections.map((s) => (
                        <AgentLane key={s.id} label={s.title} agents={s.agents} agentId={agentId} onPick={pick} />
                    ))}
                </div>
            )}
        </div>
    );
}

/** Selected toggle: the New-agent pill/** Form action bar: status readout left, actions right — the run button lives here. */
function RunFooter({
    status,
    resuming,
    canRun,
    hint,
    onRun,
    onReset,
    elapsedTime,
    analysisDuration,
    correlationId,
}: {
    status: StatusType;
    resuming: boolean;
    canRun: boolean;
    hint: string;
    onRun: () => void;
    onReset: () => void;
    elapsedTime: number;
    analysisDuration: string;
    correlationId: string;
}) {
    const action: CSSProperties = {
        width: "auto",
        height: "40px",
        padding: "0 24px",
        borderRadius: "9999px",
        boxShadow: "none",
        fontWeight: 400,
    };
    // The run button: blue (the app's --primary), fully rounded, greyed while disabled.
    const runAction: CSSProperties = {
        ...action,
        background: canRun ? "var(--primary)" : "var(--surface-recessed)",
        color: canRun ? "var(--primary-foreground)" : "var(--ink-tertiary)",
    };
    const ghost: CSSProperties = { height: "36px", borderRadius: "9999px", fontWeight: 400, border: "none", background: "transparent" };

    return (
        <Flex align="center" justify="space-between" gap={3} flexWrap="wrap" px={4} py={3} mt={2} minH="60px" flexShrink={0} style={{ borderTop: "1px solid var(--hairline)" }}>
            <Flex align="center" gap={2} minW={0} flex={1}>
                {status === "PENDING" && (
                    <>
                        <Spinner size="sm" borderWidth="2px" color="var(--accent-primary)" />
                        <Text fontSize="var(--text-body-sm)" fontWeight={400} color="var(--ink-primary)">
                            {resuming ? "Resuming" : "Running"}
                        </Text>
                        {elapsedTime > 0 && (
                            <Text fontSize="var(--text-label)" fontWeight={400} color="var(--ink-tertiary)" fontVariantNumeric="tabular-nums" ml="auto">
                                {formatSeconds(elapsedTime)}
                            </Text>
                        )}
                    </>
                )}
                {status === "COMPLETED" && (
                    <>
                        <MdCheck size={16} color="var(--signal-positive-text)" />
                        <Text fontSize="var(--text-body-sm)" fontWeight={400} color="var(--ink-primary)">Complete</Text>
                        {analysisDuration && (
                            <Text fontSize="var(--text-label)" fontWeight={400} color="var(--ink-tertiary)" ml="auto">{analysisDuration}</Text>
                        )}
                    </>
                )}
                {status === "ERROR" && (
                    <>
                        <MdClose size={16} color="var(--signal-negative-text)" />
                        <Text fontSize="var(--text-body-sm)" fontWeight={400} color="var(--signal-negative-text)">Failed</Text>
                    </>
                )}
            </Flex>
            <Flex align="center" gap={2} flexShrink={0}>
                {status === "EMPTY" && !resuming && !canRun && hint && (
                    <Text fontSize="var(--text-caption)" fontWeight={400} color="var(--ink-tertiary)" whiteSpace="nowrap">
                        {hint}
                    </Text>
                )}
                {status === "EMPTY" &&
                    (resuming ? (
                        <ResumingButton style={action}>
                            <Flex align="center" gap={2}>
                                <Spinner size="sm" borderWidth="2px" />
                                <Text fontSize="var(--text-body-sm)" fontWeight={400}>Resuming analysis…</Text>
                            </Flex>
                        </ResumingButton>
                    ) : (
                        <PrimaryButton onClick={onRun} disabled={!canRun} style={runAction}>
                            <Play size={16} /> Start run
                        </PrimaryButton>
                    ))}
                {status === "PENDING" && (
                    <SecondaryButton onClick={onReset} style={ghost}>Start a new run</SecondaryButton>
                )}
                {status === "COMPLETED" && (
                    <>
                        {correlationId && (
                            <Link to={`/research/${correlationId}`} style={{ textDecoration: "none" }}>
                                <PrimaryButton style={action}>View report</PrimaryButton>
                            </Link>
                        )}
                        <SecondaryButton onClick={onReset} style={ghost}>Start a new run</SecondaryButton>
                    </>
                )}
                {status === "ERROR" && (
                    <>
                        {correlationId && (
                            <Link to={`/research/${correlationId}`} style={{ textDecoration: "none" }}>
                                <SecondaryButton style={ghost}>View report</SecondaryButton>
                            </Link>
                        )}
                        <SecondaryButton onClick={onReset} style={ghost}>Start a new run</SecondaryButton>
                    </>
                )}
            </Flex>
        </Flex>
    );
}

/* ── New-run draft ────────────────────────────────────────────────────────
   The form asks for a lot — entity, agent, MCP servers, model, schedule —
   and none of it should be re-entered after a refresh or a trip around the
   app. The draft is read once on mount and written back a beat after every
   change. Only a blank form touches it: /analysis/:id loads a run's own
   settings and neither reads nor overwrites the draft. */
const DRAFT_KEY = "relativity:new-run-draft";

type NewRunDraft = {
    config: { source: string; share: string; shareName: string };
    pickedStock: { symbol: string; exchange?: string } | null;
    pickedGroup: GroupDetail | null;
    model: string;
    // maxSteps deliberately NOT persisted — a stale budget from an
    // old session silently ran runs at 15 rounds while the user believed the
    // 50 default applied (the 06:33 runs). Budget knobs start at the shipped
    // defaults every time; change them per run if you care.
    /** The agent card id this run rides ("" = the first built-in card). */
    agent: string;
    /** null = never chosen (fall back to the Settings → MCP defaults);
     *  [] = the user turned every server off. */
    mcp: string[] | null;
    /** yfinance toolbox for this run — absent/true = on (the default). */
    yahoo?: boolean;
    /** The picked agent type's own input values, keyed by the spec's key. */
    inputs?: Record<string, string>;
};

/** The saved draft — null for a loaded run, a first visit, or a payload we
 *  can’t read (an older shape, private mode, corrupt JSON). */
function readDraft(id?: string): Partial<NewRunDraft> | null {
    if (id) return null;
    try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as Partial<NewRunDraft>) : null;
    } catch {
        return null;
    }
}

/** The New-run form, standalone: the Runs page embeds it as a tab, the
 *  /analysis/:id page composes it with the Scheduled-agents rail, and the
 *  stock page opens it over the ticker. All form state lives here; presets
 *  still ride the URL's search params. `preset` is the URL-less twin of
 *  ?symbol=&source= for a host that already knows its stock; `onStarted`
 *  replaces the redirect to the run page when the host wants to stay put. */
export function NewRunPanel({ preset, onStarted }: {
    preset?: { symbol: string; source?: string };
    onStarted?: (runId: string) => void;
} = {}) {
    const { id } = useParams();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    // Re-read when the route gains/loses an id (the same component serves
    // /new-run and /analysis/:id).
    const draft = useMemo(() => readDraft(id), [id]);

    const [correlationId, setCorrelationId] = useState<string>(id || "");
    const [status, setStatus] = useState<StatusType>("EMPTY");
    const [loading, setLoading] = useState(false);
    const [analysisDuration, setAnalysisDuration] = useState<string>("");
    const [elapsedTime, setElapsedTime] = useState(0);
    const [steps, setSteps] = useState<RunStep[]>([]);

    const [startedAt, setStartedAt] = useState<number | undefined>(undefined);

    useEffect(() => {
        if (status === "PENDING") {
            const start = startedAt ?? Date.now();
            const tick = () => setElapsedTime(Math.max(0, Math.floor((Date.now() - start) / 1000)));
            tick();
            const interval = setInterval(tick, 1000);
            return () => clearInterval(interval);
        }
    }, [status, startedAt]);

    // CLI parity: the run page passes the same flags as
    // `cli.ts --real --symbol --model --max-steps`.
    // Market is fixed to SEC (the CLI's --source default); the persona comes
    // from the server's seeded default agent — the CLI has no --agent either.
    const [config, setConfig] = useState(draft?.config ?? {
        source: "SEC",
        share: "",
        shareName: "",
    });

    // Entity picker dropdown state + the picked stock row's display metadata.
    const [pickerOpen, setPickerOpen] = useState(false);
    const [pickedStock, setPickedStock] = useState<{ symbol: string; exchange?: string } | null>(draft?.pickedStock ?? null);

    const [model, setModel] = useState(draft?.model ?? "");
    const [availableModels, setAvailableModels] = useState<string[]>([]);
    const [modelError, setModelError] = useState<string | null>(null);
    const [maxSteps, setMaxSteps] = useState("500");
    // The agent card this run rides — GET /agents (built-ins first).
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [agentsLoading, setAgentsLoading] = useState(true);
    const [agentsError, setAgentsError] = useState(false);
    const [agentId, setAgentId] = useState<string>(draft?.agent ?? "");
    // Search text for the agent dropdown: typing filters the card list.
    const [agentQuery, setAgentQuery] = useState("");
    // The picked entity — a stock (config.share = ticker) or a group
    // (config.share = taxonomy key). `pickedGroup` drives the badge and the
    // icon line.
    const [pickedGroup, setPickedGroup] = useState<GroupDetail | null>(draft?.pickedGroup ?? null);

    // The picked type's own fields (GET /agent-types): null until answered,
    // so the form starts as the entity-only one it always was.
    const [typeInputs, setTypeInputs] = useState<Record<string, AgentInputSpec[]> | null>(null);
    // Their values, keyed by spec key — persisted with the rest of the draft.
    const [inputs, setInputs] = useState<Record<string, string>>(draft?.inputs ?? {});
    // Portfolios, fetched only when the picked type asks for one.
    const [portfolios, setPortfolios] = useState<{ id: string; name: string }[] | null>(null);

    // Default MCP allowlist = every configured server enabled. The toggles UI
    // moved to Settings; the list still seeds what a scheduled run may use.
    const [mcpEnabled, setMcpEnabled] = useState<string[]>(() => draft?.mcp ?? []);
    // yfinance toolbox — ON by default; the draft restores a saved off.
    const [yahoo, setYahoo] = useState<boolean>(() => draft?.yahoo ?? true);
    // True once the server list has landed — until then an empty mcpEnabled
    // means "not asked yet", not "nothing on", so the draft isn’t written yet.
    const mcpLoaded = useRef(false);

    const loadAgents = useCallback(() => {
        setAgentsError(false);
        setAgentsLoading(true);
        AgentService.list()
            .then((list) => setAgents(Array.isArray(list) ? list : []))
            .catch(() => {
                setAgents([]);
                setAgentsError(true);
            })
            .finally(() => setAgentsLoading(false));
    }, []);

    useEffect(() => {
        loadAgents();
        PluginService.mcpSources()
            .then(({ servers }) => {
                mcpLoaded.current = true;
                // Settings → MCP decides the default; the toggles still change it
                // per run. A restored draft keeps the pick it already had.
                setMcpEnabled((prev) => (draft?.mcp ? prev : servers.filter((m) => m.enabled).map((m) => m.name)));
            })
            .catch(() => {});
    }, [loadAgents, draft]);

    // The card behind the picker: its mark and name show in the closed trigger.
    const agent = useMemo(() => agents.find((a) => a.id === agentId) ?? null, [agents, agentId]);

    // The fields this form shows are the picked card's type's own — declared
    // in the agent schema and served by GET /agent-types. Until it answers
    // (or refuses) the form is the entity-only one it always was.
    useEffect(() => {
        let alive = true;
        listAgentTypes()
            .then((types) => {
                if (alive) setTypeInputs(Object.fromEntries(types.map((t) => [t.id, t.inputs ?? []])));
            })
            .catch(() => {
                if (alive) setTypeInputs({});
            });
        return () => {
            alive = false;
        };
    }, []);

    /** The picked type's specs; a type /agent-types didn’t name falls back
     *  to the entity picker alone. */
    const specs: AgentInputSpec[] = typeInputs
        ? (typeInputs[agent?.type ?? ""] ?? ENTITY_ONLY)
        : ENTITY_ONLY;
    const hasEntity = specs.some((s) => s.kind === "entity");
    const entityRequired = specs.some((s) => s.kind === "entity" && s.required);
    const setInput = (key: string, value: string) => setInputs((prev) => ({ ...prev, [key]: value }));

    // A portfolio field needs the user's portfolios — fetched once, only for
    // the type that asks for one.
    const needsPortfolio = specs.some((s) => s.kind === "portfolio");
    useEffect(() => {
        if (!needsPortfolio || portfolios) return;
        let alive = true;
        PortfolioService.list()
            .then((rows) => {
                if (alive) setPortfolios(Array.isArray(rows) ? rows : []);
            })
            .catch(() => {
                if (alive) setPortfolios([]);
            });
        return () => {
            alive = false;
        };
    }, [needsPortfolio, portfolios]);
    // A draft may name an agent that no longer exists: fall back to the
    // first built-in card instead of leaving the form with nothing to run.
    useEffect(() => {
        if (!agentsLoading && agents.length && !agent) setAgentId(agents[0].id);
    }, [agents, agentsLoading, agent]);

    /** The picked entity — a stock (config.share = ticker) or a group
     *  (config.share = taxonomy key). `pickedGroup` drives the badge and the
     *  icon line. */
    const pickEntity = useCallback(
        (pick: EntityPick) => {
            if (pick.kind === "group") {
                // Group details (constituents, path) fetch for the display line;
                // the run payload needs key/name/market — market lands with the fetch.
                setPickedGroup({ key: pick.key, name: pick.name } as GroupDetail);
                TaxonomyService.group(pick.key)
                    .then((g) => {
                        setPickedGroup(g);
                        setConfig((prev) => ({ ...prev, share: g.key, shareName: g.name, source: g.market }));
                    })
                    .catch(() => {});
                setPickedStock(null);
                setConfig((prev) => ({ ...prev, share: pick.key, shareName: pick.name }));
                return;
            }
            // Only a stock changes the entity — recents may offer a plugin
            // or a run, which the run form has nothing to say about.
            if (pick.kind !== "stock") return;
            // Rows from /entities/search always carry the source (NSE/SEC).
            setPickedGroup(null);
            setPickedStock({ symbol: pick.symbol, exchange: pick.exchange });
            setConfig((prev) => ({
                ...prev,
                source: pick.source,
                share: pick.symbol || "",
                shareName: pick.name || pick.symbol || "",
            }));
        },
        [],
    );

    /** The bar's ✕ with a selection showing — drop the entity so the form
     *  goes back to "universe required". */
    const clearEntity = useCallback(() => {
        setPickedGroup(null);
        setPickedStock(null);
        setConfig((prev) => ({ ...prev, share: "", shareName: "" }));
    }, []);

    // ?group=<key> preselects a group — the group page's "Run analysis" button.
    const groupPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("group");
        if (!preset || groupPresetApplied.current) return;
        groupPresetApplied.current = true;
        TaxonomyService.group(preset)
            .then((g) => {
                setPickedGroup(g);
                setConfig((prev) => ({ ...prev, share: g.key, shareName: g.name, source: g.market }));
            })
            .catch(() => {});
    }, [searchParams]);

    // ?symbol=X&source=Y preselects a stock — the stock page's "new run" and
    // "new scheduled run" shortcuts. The URL wins over a saved draft's entity;
    // a host that passes `preset` (the stock page's dialog) has no such param.
    const stockPresetApplied = useRef(false);
    useEffect(() => {
        const fromUrl = searchParams.get("symbol");
        const presetSymbol = fromUrl || preset?.symbol;
        if (!presetSymbol || stockPresetApplied.current) return;
        stockPresetApplied.current = true;
        setPickedStock({ symbol: presetSymbol });
        setConfig((prev) => ({
            ...prev,
            share: presetSymbol,
            shareName: presetSymbol,
            source: (searchParams.get("source") || preset?.source || prev.source || "SEC").toUpperCase(),
        }));
    }, [searchParams, preset?.symbol, preset?.source]);

    // ?agent=<id> preselects the agent card: the homepage rail's run/schedule
    // shortcuts land here with the agent chosen. Applied once, after the agent
    // list lands so the picker can show the card; an unknown id is ignored and
    // the fallback below keeps the built-in default.
    const agentPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("agent");
        if (!preset || agentPresetApplied.current || agentsLoading) return;
        agentPresetApplied.current = true;
        if (agents.some((a) => a.id === preset)) setAgentId(preset);
    }, [searchParams, agents, agentsLoading]);



    // /models is already filtered by the user's added API keys.
    useEffect(() => {
        AnalysisService.getAvailableModels()
            .then((data: unknown) => {
                const fromKeys = Array.isArray(data) ? (data as string[]) : [];
                // The server list already carries every keyed provider (incl.
                // opencode when keyed) — the hardcode only stands in when it's
                // empty, so keyless users don't get a dead first option.
                setAvailableModels([...new Set(fromKeys.length ? fromKeys : ["opencode/deepseek-v4.1-flash"])]);
            })
            .catch(() => setAvailableModels(["opencode/deepseek-v4.1-flash"]));
    }, []);

    const checkModel = useCallback(async (modelId: string) => {
        setModelError(null);
        try {
            const result = await AnalysisService.validateModel(modelId);
            if (!result.valid) {
                setModelError(result.error || "Model validation failed.");
                return false;
            }
            return true;
        } catch (e: any) {
            setModelError(e.response?.data?.error || e.message || "Model validation failed.");
            return false;
        }
    }, []);

    useEffect(() => {
        if (id) {
            fetchAnalysisData(id);
        }
        // fetchAnalysisData is a stable useCallback; effect key is the route id.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    const [starting, setStarting] = useState(false);
    const [runError, setRunError] = useState<string | null>(null);
    // The single failure path: message AND status together, so the alert
    // (gated on both) always renders for every failed run.
    const failRun = useCallback((message: string) => {
        setRunError(message);
        setStatus("ERROR");
    }, []);
    /** Keep the draft in step with the form. The payload is rebuilt into a ref
     *  on every render so one debounced write covers every field (a long
     *  dependency list would only invite a missed one), and a loaded run
     *  nulls the ref so it never overwrites the draft. */
    const draftRef = useRef<NewRunDraft | null>(null);
    draftRef.current = id
        ? null
        : {
              config,
              pickedStock,
              // constituents can be hundreds of rows and nothing here reads them.
              pickedGroup: pickedGroup ? { ...pickedGroup, constituents: [] } : null,
              model,
              agent: agentId,
              // Until the server list lands an empty list means "not asked yet".
              mcp: mcpLoaded.current ? mcpEnabled : null,
              yahoo,
              inputs,
          };
    useEffect(() => {
        const payload = draftRef.current;
        if (!payload) return;
        const t = setTimeout(() => {
            try {
                localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
            } catch {
                // Private mode or a full quota: the draft is a convenience,
                // never a reason for the form to fail.
            }
        }, 250);
        return () => clearTimeout(t);
    });

    // What the run is still waiting on — named in the footer's hint, and the
    // reason the Start button is disabled. A type with no entity field (a
    // screen, a macro view) never asks for a company.
    const missingInput = specs.find(
        (s) => s.required && s.kind !== "entity" && !(inputs[s.key] ?? "").trim(),
    );
    const entityMissing = entityRequired && config.share === "";

    const runAnalysis = async () => {
        if (starting || status !== "EMPTY") return;
        if (missingInput || entityMissing || !agentId) return;

        setStarting(true);
        setRunError(null);
        try {
            const isValid = await checkModel(model.trim());
            if (!isValid) return;

            // A type with no entity still needs a symbol and a name for the
            // run lists — both come from its first filled input.
            // ponytail: synthetic keys (`MACRO-ANALYST:india`) are
            // display-only — a per-type entity picker is the upgrade path.
            const first = specs.find((s) => s.kind !== "entity" && (inputs[s.key] ?? "").trim());
            const primary = !first
                ? ""
                : first.kind === "portfolio"
                  ? portfolios?.find((p) => p.id === inputs.portfolio)?.name || inputs.portfolio || ""
                  : inputs[first.key] || "";
            const synthetic = !hasEntity;
            const symbol = synthetic ? `${(agent?.type ?? "run").toUpperCase()}:${slug(primary)}` : config.share;
            // The market select is the run's exchange when no entity carries one.
            const market = inputs.market;
            const source =
                synthetic && (market === "NSE" || market === "SEC") ? market : config.source;
            const filled = Object.fromEntries(
                Object.entries(inputs).filter(([, v]) => v.trim() !== ""),
            );

            // The agent card carries the skills/tools/prompt; the form only
            // adds what it owns (entity, inputs, model, rounds, MCP).
            const result = await AnalysisService.runAnalysis({
                share_name: synthetic ? primary || symbol : config.shareName || config.share,
                symbol,
                model: model.trim(),
                source,
                agent_id: agentId,
                // Until the server list lands, [] means "not asked yet" — send
                // undefined so the server applies its default allowlist instead
                // of disabling every MCP server for this run.
                mcp_enabled: mcpLoaded.current ? mcpEnabled : undefined,
                yahoo_enabled: yahoo,
                max_steps: maxSteps ? Number(maxSteps) : undefined,
                ...(Object.keys(filled).length ? { inputs: filled } : {}),
            });

            if (result?.id) {
                // A host that opened the form to stay put (the stock page's
                // dialog) takes the id; everyone else rides to the run page.
                if (onStarted) onStarted(result.id);
                else navigate(`/research/${result.id}`);
            } else {
                failRun(result?.errors?.join("; ") || "The run could not be started — no run id was returned.");
            }
        } catch (error: any) {
            console.error("Run analysis error:", error);
            failRun(errorCopy(error, "The run could not be started. Check your selection and try again."));
        } finally {
            setStarting(false);
        }
    };

    const fetchAnalysisData = useCallback(async (analysisId: string) => {
        try {
            setLoading(true);
            const data = await AnalysisService.readAnalysis(analysisId);
            if (data) {
                const exchangeSrc = !data.exchange ? "SEC"
                    : data.exchange.toUpperCase().includes("NSE") ? "NSE" : "SEC";
                setConfig(prev => ({
                    ...prev,
                    share: data.symbol || data.share || prev.share,
                    shareName: data.share_name || prev.shareName,
                    source: exchangeSrc,
                }));

                setCorrelationId(analysisId);

                if (Array.isArray(data.steps)) setSteps(data.steps);
                const runStart = data.started_at || data.created_at;
                if (runStart) setStartedAt(+new Date(runStart));

                const s = (data.status || "").toLowerCase();
                if (s === "complete" || s === "completed" || s === "error" || s === "failed" || s === "success" || s === "budget_exhausted") {
                    const isComplete = s === "complete" || s === "completed" || s === "success";
                    if (isComplete) setStatus("COMPLETED");
                    else failRun(data.error || `The run ended with status “${data.status}”.`);
                    if (data.duration != null) {
                        const d = data.duration;
                        setAnalysisDuration(d >= 60 ? `${Math.floor(d / 60)}m ${Math.floor(d % 60)}s` : `${d.toFixed(1)}s`);
                    }
                } else {
                    setStatus("PENDING");
                }

                if (data.model) setModel(data.model);
            }
        } catch (error: any) {
            const code = error?.response?.status;
            failRun(code
                ? `Couldn’t load the run — the server responded ${code}.`
                : "Couldn’t load the run — the server could not be reached.");
        } finally {
            setLoading(false);
        }
    }, []);

    const pollRetriesRef = useRef(0);
    useEffect(() => {
        if (status === "PENDING" && correlationId) {
            pollRetriesRef.current = 0;
            const interval = setInterval(async () => {
                try {
                    const data = await AnalysisService.readAnalysis(correlationId);
                    if (data) {
                        if (Array.isArray(data.steps)) setSteps(data.steps);
                        const s = (data.status || "").toLowerCase();
                        if (s === "complete" || s === "completed" || s === "error" || s === "failed" || s === "success" || s === "budget_exhausted") {
                            const isComplete = s === "complete" || s === "completed" || s === "success";
                            if (isComplete) setStatus("COMPLETED");
                            else failRun(data.error || `The run ended with status “${data.status}”.`);
                            if (data.duration != null) {
                                const d = data.duration;
                                setAnalysisDuration(d >= 60 ? `${Math.floor(d / 60)}m ${Math.floor(d % 60)}s` : `${d.toFixed(1)}s`);
                            }
                            clearInterval(interval);
                            if (isComplete) navigate(`/research/${correlationId}`);
                            return;
                        }
                    }
                } catch {
                    // One failed status poll just retries in 2s; the 20-minute
                    // ceiling below is the path that reports failure loudly.
                }
                pollRetriesRef.current += 1;
                if (pollRetriesRef.current >= MAX_POLL_RETRIES) {
                    clearInterval(interval);
                    failRun("Status checks timed out after 20 minutes — the run may still be going. Reload the page to check on it.");
                }
            }, 2000);
            return () => {
                clearInterval(interval);
                pollRetriesRef.current = 0;
            };
        }
    }, [status, correlationId, navigate]);

    const isConfigComplete = !entityMissing && !missingInput && !!model.trim();
    const canRunAnalysis =
        isConfigComplete &&
        !!agent &&
        !agentsLoading &&
        !agentsError;
    // One line naming what's still missing while the run button is disabled —
    // read top-down, the same order the form asks in: agent → its inputs →
    // the run's own settings.
    const runHint = canRunAnalysis
        ? ""
        : agentsLoading
            ? "Loading agents…"
            : agentsError
                ? "Couldn’t load agents — retry above"
                : !agent
                    ? "Choose an agent"
                    : missingInput
                        ? `${missingInput.label} is required`
                        : entityMissing
                            ? "Pick a company, sector or industry first"
                            : !model.trim()
                                ? "Choose a model"
                                : "Check the form";

    // The card is capped to the viewport so the footer and the last lane
    // never fall below the fold: what sits above it (nav, rail, page head)
    // differs per host, so it is measured against the page scroller. That
    // distance is scroll-invariant — measured on mount and resize only,
    // never while scrolling, where a moving cap would fight the scrollbar.
    const cardRef = useRef<HTMLDivElement>(null);
    const [cap, setCap] = useState<number | null>(null);
    useLayoutEffect(() => {
        const measure = () => {
            const el = cardRef.current;
            const scroller = document.getElementById("main-content");
            if (!el || !scroller) {
                setCap(null);
                return;
            }
            const scrollerTop = scroller.getBoundingClientRect().top;
            const offset = el.getBoundingClientRect().top - scrollerTop + scroller.scrollTop;
            // The viewport minus the card's own distance from the top, with
            // a hand's breadth left under it; the floor keeps the form usable
            // on a short window rather than a sliver.
            setCap(Math.max(420, Math.round(window.innerHeight - (scrollerTop + offset) - 16)));
        };
        measure();
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, []);

    return (
        <>
            {starting && (
                <Box
                    position="fixed"
                    inset="0"
                    zIndex={50}
                    bg="var(--surface-canvas)"
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    opacity={0.92}
                >
                    <Flex direction="column" align="center" gap={3}>
                        <Spinner size="lg" borderWidth="2px" color="var(--accent-primary)" />
                        <Text fontSize="var(--text-body-sm)" fontFamily="var(--font-body)" color="var(--ink-secondary)">
                            Run in progress…
                        </Text>
                    </Flex>
                </Box>
            )}
            <AnimatePresence initial={false}>
                    {status === "ERROR" && runError && (
                        <Box
                            as={motion.div}
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: dur.base, ease }}
                            overflow="hidden"
                            mb={4}
                        >
                            <Alert variant="destructive">
                                <AlertTitle>Run error</AlertTitle>
                                <AlertDescription>{runError}</AlertDescription>
                            </Alert>
                        </Box>
                    )}
                </AnimatePresence>

                {/* One flat form in the home card's shell: quiet sections,
                    action bar — spacing only, no rules. */}
                <Box
                    ref={cardRef}
                    className={`${CARD_CLS} flex flex-col${cap ? " lg:max-h-[var(--newrun-cap)]" : ""}`}
                    style={cap ? ({ "--newrun-cap": `${cap}px` } as CSSProperties) : undefined}
                >
                    {/* Every panel names itself; the schedule that used to
                        live in this form has a door of its own. */}
                    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] px-4 py-3">
                        <h2 className="font-app-body text-body font-normal text-[var(--ink-primary)]">
                            New run
                        </h2>
                        {/* The amber door out of the form: bare amber words
                            plus an up-right arrow (theme amber — #9a6700
                            light / #d29922 dark, so the yellow still reads
                            on a light canvas) — no box, no fill. */}
                        <Link
                            to="/workspace/agents?tab=schedule"
                            className="inline-flex items-center gap-1 rounded-[4px] font-app-body text-label font-medium text-[var(--gh-amber)] transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--gh-amber)_55%,transparent)]"
                        >
                            Schedule instead
                            <SquareArrowOutUpRight className="size-3.5 shrink-0" aria-hidden />
                        </Link>
                    </div>

                    {/* Two panes over one row: the agent browser owns the
                        left one end to end — search plus a lane per type —
                        and everything the picked card asks for sits right.
                        From lg the row is the card's only flexible band: it
                        takes the leftover height and each pane scrolls its
                        own content, so the card never grows past the fold. */}
                    <div className="grid lg:grid-rows-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:min-h-0 lg:flex-auto lg:overflow-hidden">
                        {/* Step 1 — the agent: the picker's own pane, full
                            height, so the lanes can run its whole width. */}
                        {/* Stacked below lg the panes read as two sections
                            over one column, so the rule moves under; from lg
                            it stands between them. */}
                        <div className="border-b border-[var(--hairline)] lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-b-0">
                            <FormSection>
                                {/* Searchable cards over GET /agents, one lane
                                    per type. The pick is the cell's border
                                    and tick; the card's full config lives on
                                    the agents page. */}
                                <AgentPicker
                                    agents={agents}
                                    loading={agentsLoading}
                                    error={agentsError}
                                    agentId={agentId}
                                    query={agentQuery}
                                    onQuery={setAgentQuery}
                                    onPick={(a) => setAgentId(a.id)}
                                    onRetry={loadAgents}
                                />
                            </FormSection>
                        </div>

                        {/* Steps 2 + 3 — everything to the right of the
                            agent: the picked card's own inputs, then the
                            run's own settings. */}
                        {/* The pane owns its own scroll and closes with the
                            same air the agent pane ends with, so the last
                            field never sits flush against the footer. */}
                        <div className="flex flex-col pb-6 lg:min-h-0 lg:overflow-y-auto">
                            {/* Step 2 — the picked agent's requirements. */}
                            <FormSection>
                                {/* The picked type's own fields — declared in the
                                    agent schema, served by /agent-types. The entity
                                    picker is one of them: a type that never asks for
                                    a company (a screen, a macro view) never shows it. */}
                                {specs.map((s) =>
                                    s.kind === "entity" ? (
                                        <FormRow key={s.key} label={<InputLabel spec={s} />}>
                                            {/* Category is inferred from the picked
                                                entity — no select. Picker + picked
                                                entity: the selection lives inside the
                                                bar (select vibe) — clicking it
                                                re-opens the picker to change. */}
                                            <EntitySearch
                                                open={pickerOpen}
                                                onOpenChange={setPickerOpen}
                                                onPick={pickEntity}
                                                groupsOnly={agent?.type === "screener"}
                                                onClear={clearEntity}
                                                placeholder={
                                                    config.share
                                                        ? `Change ${s.label.toLowerCase()}…`
                                                        : `Search ${s.label.toLowerCase()} — index, sector or industry…`
                                                }
                                                showTabs={false}
                                                picked={
                                                    config.share ? (
                                                        <span className="flex min-w-0 items-center gap-2">
                                                            {pickedGroup ? (
                                                                <GroupMark size={16} />
                                                            ) : (
                                                                <TickerLogo symbol={pickedStock?.symbol || config.share} size={16} />
                                                            )}
                                                            <span className="truncate font-[family-name:var(--font-body)] text-body font-normal text-[var(--ink-primary)]">
                                                                {config.shareName || config.share}
                                                            </span>
                                                        </span>
                                                    ) : undefined
                                                }
                                            />
                                        </FormRow>
                                    ) : s.kind === "text" ? (
                                        <FormRow key={s.key} label={<InputLabel spec={s} />}>
                                            <Input
                                                type="text"
                                                value={inputs[s.key] ?? ""}
                                                onChange={(e) => setInput(s.key, e.target.value)}
                                                placeholder={s.placeholder}
                                                aria-label={s.label}
                                                data-testid={`run-input-${s.key}`}
                                                className={FIELD_INPUT}
                                            />
                                        </FormRow>
                                    ) : (
                                        <FormRow key={s.key} label={<InputLabel spec={s} />}>
                                            <select
                                                value={inputs[s.key] ?? ""}
                                                onChange={(e) => setInput(s.key, e.target.value)}
                                                aria-label={s.label}
                                                data-testid={`run-input-${s.key}`}
                                                className={`${FIELD_INPUT} cursor-pointer`}
                                            >
                                                <option value="">
                                                    {s.kind === "portfolio" ? "Select a portfolio…" : `Select ${s.label.toLowerCase()}…`}
                                                </option>
                                                {s.kind === "portfolio"
                                                    ? (portfolios ?? []).map((p) => (
                                                          <option key={p.id} value={p.id}>
                                                              {p.name}
                                                          </option>
                                                      ))
                                                    : (s.options ?? []).map((o) => (
                                                          <option key={o} value={o}>
                                                              {o}
                                                          </option>
                                                      ))}
                                            </select>
                                            {s.kind === "portfolio" && portfolios?.length === 0 && (
                                                <p className="font-app-body text-caption font-normal text-console-ink-3" role="status">
                                                    No portfolios yet — add one on the Portfolios page.
                                                </p>
                                            )}
                                        </FormRow>
                                    ),
                                )}
                            </FormSection>

                            {/* Step 3 — the run's own settings: model and the
                                rounds budget, then the tools note. */}
                            <FormSection>
                                <div className="grid lg:grid-cols-2">
                                    <FormRow
                                        label={
                                            <span className="flex items-center gap-2">
                                                Model
                                                <Link
                                                    to="/settings"
                                                    data-testid="add-models-link"
                                                    className="inline-flex items-center gap-1 font-app-body text-caption font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                >
                                                    Add models
                                                    <SquareArrowOutUpRight className="size-3" aria-hidden />
                                                </Link>
                                            </span>
                                        }
                                    >
                                        <div className="flex items-center gap-3">
                                        <div className="min-w-0 flex-1" data-testid="run-model">
                                            <MenuDropdown
                                                value={model}
                                                placeholder="Select model…"
                                                logo={model ? <ModelLogo model={model} size={16} /> : undefined}
                                            >
                                                {(close) => availableModels.map((m) => (
                                                    <DropdownItem
                                                        key={m}
                                                        label={m}
                                                        sub={providerDisplayName(m)}
                                                        logo={<ModelLogo model={m} size={16} />}
                                                        selected={m === model}
                                                        onClick={() => {
                                                            setModel(m);
                                                            setModelError(null);
                                                            close();
                                                        }}
                                                    />
                                                ))}
                                            </MenuDropdown>
                                        </div>
                                        </div>
                                        {modelError && (
                                            <Text fontSize="var(--text-caption)" fontWeight={400} fontFamily="var(--font-body)" color="var(--signal-negative-text)">
                                                {modelError}
                                            </Text>
                                        )}
                                    </FormRow>

                                    <FormRow>
                                        {/* The two limits are peers — one line, two boxes.
                                            Text inputs with numeric keypad: number inputs
                                            can’t render the US-thousand separators. Digits
                                            only in state; commas are display sugar.
                                            "Steps" means model rounds (one turn of the LLM,
                                            which may fire several tool calls) — a runaway
                                            backstop, not a schedule. */}
                                        <div>
                                            <FieldLabel>Max model rounds</FieldLabel>
                                            <Input
                                                type="text"
                                                inputMode="numeric"
                                                value={maxSteps ? Number(maxSteps).toLocaleString("en-US") : ""}
                                                onChange={(e) => setMaxSteps(e.target.value.replace(/\D/g, ""))}
                                                placeholder="500"
                                                aria-label="Max steps"
                                                data-testid="run-max-steps"
                                                className={FIELD_INPUT}
                                            />
                                        </div>
                                    </FormRow>
                                </div>
                            </FormSection>

                            {/* Built-in web search: the provider is chosen in Settings
                                → Web Search (16 backends, pin or auto-detect); the MCP
                                toggles live in Settings too. Header is two-sided:
                                title + the Settings shortcut on the left, the search
                                shortcut on the right. */}
                            <FormSection>
                                <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-4">
                                    <div>
                                        <h2 className="m-0 font-app-body text-caption font-normal tracking-[0.08em] text-[var(--ink-tertiary)] uppercase">
                                            Agent tools
                                        </h2>
                                        <Link
                                            to="/settings"
                                            data-testid="add-tools-link"
                                            className="mt-2 inline-flex items-center gap-1 font-app-body text-caption font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                        >
                                            Add tools
                                            <SquareArrowOutUpRight className="size-3" aria-hidden />
                                        </Link>
                                    </div>
                                    <div className="flex flex-col items-start sm:items-end">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <Info className="size-3.5 shrink-0 text-console-ink-3" aria-hidden />
                                            <span className="font-app-body text-label font-normal text-console-ink-3">
                                                web search provider is chosen in Settings
                                            </span>
                                        </div>
                                        <Link
                                            to="/settings?tab=websearch"
                                            className="mt-1 inline-flex items-center gap-1 font-app-body text-caption font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                        >
                                            Configure web search
                                            <SquareArrowOutUpRight className="size-3" aria-hidden />
                                        </Link>
                                    </div>
                                </div>
                                {/* The yfinance toolbox — on by default, under the
                                    section's own heading. The info icon hovers
                                    open a card naming every tool it brings;
                                    switching it off warns what the run loses.
                                    Persisted, so a rerun reproduces it. */}
                                <div className="px-4 pt-1 pb-3">
                                    <div className="flex items-center gap-2.5">
                                        <Switch
                                            checked={yahoo}
                                            onCheckedChange={setYahoo}
                                            aria-label="Yahoo Finance tools"
                                            data-testid="run-yahoo-toggle"
                                        />
                                        <SourceMark source="yahoo" size={16} />
                                        <span className="font-app-body text-body-sm font-normal text-[var(--ink-primary)]">
                                            Yahoo Finance tools
                                        </span>
                                        <span className="group relative inline-flex">
                                            <Info
                                                className="size-3.5 shrink-0 cursor-help text-console-ink-3"
                                                aria-label="Which tools"
                                            />
                                            <span
                                                role="tooltip"
                                                className="invisible absolute left-0 top-full z-50 mt-2 w-[19.5rem] rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-3 opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
                                            >
                                                <span className="mb-1.5 block font-app-body text-caption font-normal uppercase tracking-[0.08em] text-[var(--ink-tertiary)]">
                                                    Yahoo Finance tools
                                                </span>
                                                <span className="block">
                                                    {Object.entries(YAHOO_TOOL_BLURBS).map(([name, blurb]) => (
                                                        <span key={name} className="flex gap-2 py-[3px] leading-[1.4]">
                                                            <span className="w-[9.5rem] shrink-0 font-app-mono text-caption text-[var(--ink-primary)]">
                                                                {name}
                                                            </span>
                                                            <span className="min-w-0 font-app-body text-caption text-console-ink-3">
                                                                {blurb}
                                                            </span>
                                                        </span>
                                                    ))}
                                                </span>
                                            </span>
                                        </span>
                                    </div>
                                    {!yahoo && (
                                        <p
                                            role="status"
                                            className="mt-2 font-app-body text-caption font-normal text-[var(--signal-warn-text,#b58105)]"
                                        >
                                            It’s recommended to keep yfinance on — otherwise the agent takes more
                                            time to figure out how to get data.
                                        </p>
                                    )}
                                </div>
                            </FormSection>
                        </div>
                    </div>

                    <RunFooter
                        status={status}
                        resuming={!!id && status === "EMPTY"}
                        canRun={canRunAnalysis && !starting}
                        hint={runHint}
                        onRun={runAnalysis}
                        onReset={() => {
                            navigate("/research?tab=new-run");
                            setStatus("EMPTY");
                            setRunError(null);
                            setSteps([]);
                        }}
                        elapsedTime={elapsedTime}
                        analysisDuration={analysisDuration}
                        correlationId={correlationId}
                    />
                </Box>

                <AnimatePresence mode="wait" initial={false}>
                    {status === "PENDING" && correlationId && (
                        <Box
                            key="progress"
                            as={motion.div}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: dur.base, ease }}
                            overflow="hidden"
                            mt={5}
                        >
                            <Flex justify="space-between" align="center" mb={4}>
                                <Flex align="center" gap={2.5}>
                                    <Spinner size="sm" borderWidth="2px" color="var(--accent-primary)" />
                                    <Text fontSize="var(--text-body-sm)" fontFamily="var(--font-body)" fontWeight={400} color="var(--ink-secondary)" role="status" aria-live="polite">
                                        Analysis in progress.
                                    </Text>
                                </Flex>
                                {elapsedTime > 0 && (
                                    <Text
                                        fontSize="var(--text-label)"
                                        fontFamily="var(--font-body)"
                                        color="var(--ink-tertiary)"
                                        fontVariantNumeric="tabular-nums"
                                        whiteSpace="nowrap"
                                    >
                                        {formatSeconds(elapsedTime)}
                                    </Text>
                                )}
                            </Flex>
                            <Box maxW="400px" mb={5}>
                                <Progress value={runProgressPct(steps)}>
                                    <ProgressLabel>Progress</ProgressLabel>
                                    <ProgressValue />
                                </Progress>
                            </Box>
                            <AgentActivity
                                title={`Analyzing ${config.shareName || config.share}`}
                                subtitle={model}
                                streamUrl={`/analysis/${correlationId}/stream`}
                                steps={steps}
                                startedAt={startedAt}
                                active
                            />
                        </Box>
                    )}
                </AnimatePresence>

            {loading && (
                <Flex justify="center" align="center" gap={3} py={16} color="var(--ink-secondary)">
                    <Spinner size="sm" borderWidth="2px" />
                    <Text fontSize="var(--text-body-sm)" fontFamily="var(--font-body)">Loading analysis data…</Text>
                </Flex>
            )}
        </>
    );
}

/** The /analysis/:id page — the New-run form on its own: scheduling lives on
 *  the workspace's Schedule drawer now, so there is no rail beside it. */
export default function Analysis() {
    return (
        <Box bg="var(--surface-canvas)" minH="100vh" fontFamily="var(--font-body)">
            <Box py={{ base: 4, md: 6 }}>
                <NewRunPanel />
            </Box>
        </Box>
    );
}
