import { Flex, Text, Spinner, Box, Switch } from "@/compat/ui";
import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef, type ReactNode, type CSSProperties } from "react";
import { MdCheck, MdClose } from "react-icons/md";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AnalysisService, AgentService, PluginService, TaxonomyService, PortfolioService, WorkflowService, SettingsService, listAgentTypes, AGENT_TYPE_IDS, agentTypeLabel, type AgentTypeId, type AgentCardSummary, type AgentInputSpec, type GroupDetail, type WorkflowDef, type WebSearchProviderInfo } from "@/db";
import { formatSeconds } from "@/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { type RunStep, runProgressPct } from "./shared/RunStatus";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import AgentActivity from "@/components/shared/AgentActivity";
import { motion, AnimatePresence } from "motion/react";
import { dur, ease } from "@/lib/motion";
import { TickerLogo, SourceMark } from "@/lib/sourceLogos";
import EntitySearch, { GroupMark, type EntityPick } from "@/components/search/EntitySearch";
import { FlagLogo } from "@/lib/sourceLogos";
import { ModelLogo, providerDisplayName } from "@/lib/modelLogos";
import { MCP_LOGOS } from "@/lib/mcp";
import { Play, Asterisk, Info, RefreshCw, SquareArrowOutUpRight, Check, Search, ChevronLeft, ChevronRight, FileText, Star, Table2 } from "lucide-react";
import FlowDiagram, { type DiagramNode } from "@/components/workflows/FlowDiagram";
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
/** Field label sitting above its control — DESIGN.md: sentence case, weight
 *  400, no caps; the muted ink and the small size do the header work. */
function FieldLabel({ children }: { children: ReactNode }) {
    return (
        <div className="mb-1.5 font-app-body text-label font-normal text-[var(--ink-secondary)]">{children}</div>
    );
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
                <span className="font-app-body text-label font-normal normal-case text-console-ink-3">{spec.hint}</span>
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

/** Form section: the heading column on the left (title + one quiet line),
 *  the fields in a bounded grid on the right — the shape of the reference
 *  form. Spacing and a hairline do the separating: no fills, no rules. */
function FormSection({ title, desc, children }: { title: ReactNode; desc?: ReactNode; children: ReactNode }) {
    // shrink-0: the settings block keeps its height; the card grows past
    // the fold rather than squeezing anything.
    // max-w keeps the bars from stretching the full card width — two fields
    // per row, each as wide as its cell, not as wide as the page.
    return (
        <Box className="shrink-0 border-t border-[var(--hairline)] px-4 pb-2 pt-6 first:border-t-0 first:pt-0">
            <div className="grid gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,210px)_minmax(0,1fr)]">
                <div className="min-w-0">
                    <div className="font-app-body text-body-lg font-normal text-[var(--ink-primary)]">{title}</div>
                    {desc && (
                        <div className="mt-1 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">{desc}</div>
                    )}
                </div>
                {/* Every row inside a section takes the section's own
                    padding — the rows carry none of their own. */}
                <div className="grid min-w-0 max-w-[640px] grid-cols-1 gap-x-5 gap-y-3.5 sm:grid-cols-2">
                    {children}
                </div>
            </div>
        </Box>
    );
}

/** One field block: label above, control(s) below — spacing does the rest.
 *  `wide` spans both field columns (a picker, a bar that wants the room). */
function FormRow({ label, children, wide }: { label?: ReactNode; children: ReactNode; wide?: boolean }) {
    return (
        <Box py={1.5} className={wide ? "sm:col-span-2" : undefined}>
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

/** One agent node's field: a search bar over the node's own card list
 *  (its type filter comes from the flow's design) and one two-row,
 *  horizontally scrollable strip — no sections, no ranking. The pick is
 *  the cell's own border and tick. */
function AgentPicker({
    agents,
    loading,
    error,
    agentId,
    onPick,
    onRetry,
    label = "Agent",
    testId = "run-agent",
}: {
    agents: AgentCardSummary[];
    loading: boolean;
    error: boolean;
    agentId: string;
    onPick: (a: AgentCardSummary) => void;
    onRetry: () => void;
    /** The node's own label — "Screener", "Analyst", from the design. */
    label?: string;
    testId?: string;
}) {
    const [query, setQuery] = useState("");
    const q = query.trim().toLowerCase();
    const list = q ? agents.filter((a) => `${a.name} ${a.type}`.toLowerCase().includes(q)) : agents;

    // Scroll-edge fades: where cells continue past the strip, so it reads
    // as continuing rather than clipped.
    const track = useRef<HTMLDivElement>(null);
    const [edges, setEdges] = useState({ left: false, right: false });
    const measure = useCallback(() => {
        const el = track.current;
        if (!el) return;
        const max = el.scrollWidth - el.clientWidth;
        setEdges({ left: el.scrollLeft > EDGE_EPS, right: el.scrollLeft < max - EDGE_EPS });
    }, []);
    useLayoutEffect(() => {
        measure();
        const el = track.current;
        if (!el) return;
        el.addEventListener("scroll", measure, { passive: true });
        window.addEventListener("resize", measure);
        return () => {
            el.removeEventListener("scroll", measure);
            window.removeEventListener("resize", measure);
        };
    }, [measure, list.length]);

    // No sections, no ranking — the strip is the node's whole list,
    // filtered live by the search above.

    return (
        <div data-testid={testId} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                <Link
                    to="/workspace/agents"
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="more-agents-link"
                    className="inline-flex items-center gap-1 font-app-body text-body-sm font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    More agents
                    <SquareArrowOutUpRight className="size-3" aria-hidden />
                </Link>
            </div>

            {/* The search the strip leads with: icon inside a 10px box. */}
            <div className="relative">
                <Search className="pointer-events-none absolute left-[11px] top-1/2 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" aria-hidden />
                <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search agents…"
                    aria-label={`Search ${label.toLowerCase()} agents`}
                    data-testid={`${testId}-search`}
                    className={`${FIELD_SEARCH} h-9 w-full pr-3 font-app-body`}
                />
            </div>

            {error ? (
                <div className="flex flex-col items-start gap-2">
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
            <p className="font-app-body text-label font-normal text-[var(--ink-tertiary)]" role="status">
                {error || list.length
                    ? null
                    : loading
                      ? "Loading agents…"
                      : agents.length
                        ? <>No agent matches “{query}”.</>
                        : "No agents available."}
            </p>
            {/* One strip, two rows, scrolling sideways — the whole list
                for this node, no categorisation. */}
            {!error && !loading && list.length > 0 && (
                <div className="relative">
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
                        className="grid grid-flow-col grid-rows-2 auto-cols-[176px] gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
                    >
                        {list.map((a) => {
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
                                        className={`min-w-0 flex-1 truncate font-[family-name:var(--font-body)] text-body ${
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
    /** DESIGN.md button anatomy (forms/dialogs): 34px, 0 13px, radius 6px,
     *  0.8rem label, 6px gap, leading icon 14px, no border. */
    const action: CSSProperties = {
        width: "auto",
        height: "34px",
        padding: "0 13px",
        borderRadius: "6px",
        boxShadow: "none",
        fontWeight: 400,
        fontSize: "0.8rem",
        gap: "6px",
        border: "none",
    };
    // The run button: DESIGN.md heavy — solid #286CD2, white ink (tokens so
    // both themes read the spec's fill), greyed while disabled.
    const runAction: CSSProperties = {
        ...action,
        background: canRun ? "var(--btn-heavy-bg)" : "var(--surface-recessed)",
        color: canRun ? "var(--btn-heavy-ink)" : "var(--ink-tertiary)",
    };
    const ghost: CSSProperties = { height: "34px", padding: "0 13px", borderRadius: "6px", fontSize: "0.8rem", gap: "6px", fontWeight: 400, border: "none", background: "transparent" };

    return (
        <Flex align="center" justify="space-between" gap={3} flexWrap="wrap" px={4} py={3} mt={2} minH="60px" flexShrink={0}>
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
                    <Text fontSize="var(--text-body-sm)" fontWeight={400} color="var(--ink-tertiary)" whiteSpace="nowrap">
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
                            <Play size={14} /> Start run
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

/** Market mode's targets — the key doubles as the run's symbol, so it reads
 *  as a country in the prompt ("Screen India using…"). */
const MARKETS: Record<string, "NSE" | "SEC"> = { India: "NSE", "United States": "SEC" };

type NewRunDraft = {
    config: { source: string; share: string; shareName: string };
    pickedStock: { symbol: string; exchange?: string } | null;
    pickedGroup: GroupDetail | null;
    model: string;
    // maxSteps deliberately NOT persisted — a stale budget from an
    // old session silently ran runs at 15 rounds while the user believed the
    // 50 default applied (the 06:33 runs). Budget knobs start at the shipped
    // defaults every time; change them per run if you care.
    /** Per-node agent picks — node id → card id, from the flow's design. */
    nodeAgents?: Record<string, string>;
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

/** The report run rides the Analyst Report flow (a workflow); the run view
 *  at /research/:workflowRunId renders its progress — no id polling. */

export function NewRunPanel({ preset, onStarted, flow = "analyst-report" }: {
    preset?: { symbol: string; source?: string };
    onStarted?: (runId: string) => void;
    /** Which flow this form configures — the flow cards pass their selection. */
    flow?: string;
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
    // The agent cards — GET /agents (built-ins first).
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [agentsLoading, setAgentsLoading] = useState(true);
    const [agentsError, setAgentsError] = useState(false);
    // One pick per agent node of the flow (node id → card id) — the flow's
    // design decides how many there are, never the form.
    const [nodeAgents, setNodeAgents] = useState<Record<string, string>>(draft?.nodeAgents ?? {});
    // The URL's ?agent= preset, applied to the first agent node once the
    // flow's design says which node that is.
    const presetAgent = useRef<string | null>(null);
    // The selected flow's definition — the form and the preview both
    // render from it.
    const [flowDef, setFlowDef] = useState<WorkflowDef | null>(null);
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
    // Web-search backend for THIS run: sent as webProvider on every agent
    // node, and the server treats a present key (even "auto") as final — the
    // Settings pin never applies to a run started here. "auto" = let the
    // server pick across the credentialed backends.
    const [webProvider, setWebProvider] = useState("auto");
    // The registry for the dropdown — labels, hints, logos. Unloaded ⇒ the
    // one Auto row still renders; the run works without the list.
    const [webProviders, setWebProviders] = useState<WebSearchProviderInfo[]>([]);
    const [webAutoDetect, setWebAutoDetect] = useState<string[]>([]);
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

    // The web-search registry for the run form's provider dropdown.
    useEffect(() => {
        SettingsService.getWebProviders()
            .then((d) => {
                setWebProviders(d.providers ?? []);
                setWebAutoDetect(d.autoDetect ?? []);
            })
            .catch(() => {});
    }, []);

    // The trigger's label: the picked backend's own name — and with Auto
    // chosen, the backend auto-detect would use right now, so the field
    // always names a provider instead of the word "Auto".
    const autoServing = webProviders.find((p) => p.id === webAutoDetect[0]) ?? null;
    const webProviderLabel =
        (webProvider === "auto" ? autoServing?.label : webProviders.find((p) => p.id === webProvider)?.label) ?? "Auto";
    const webProviderLogoId = webProvider === "auto" ? autoServing?.id ?? "" : webProvider;
    // What Auto would serve with right now — the Auto row's sub-label.
    const autoServingLabel = autoServing?.label;

    // The flow's own design drives the form: the input node carries the
    // target, every agent node carries a card pick and that card's inputs,
    // output nodes carry nothing. Add a node to the definition and a
    // section appears — no flow-specific code anywhere below.
    const inputNode = flowDef?.nodes.find((n) => n.kind === "input") ?? null;
    const agentNodes = useMemo(() => (flowDef?.nodes ?? []).filter((n) => n.kind === "agent"), [flowDef]);
    // The input node's own config decides what may be picked: "group" =
    // groups only (Find awesome stocks), "stock"/"share" = stocks only
    // (Analyze a stock), "market" = the US/India select, "portfolio" =
    // the form's portfolio field (the picker stays hidden), anything else
    // = both.
    const entityMode = (inputNode?.config?.entity as string | undefined) ?? "any";
    const groupsOnly = entityMode === "group";
    const stocksOnly = entityMode === "share" || entityMode === "stock";
    const marketOnly = entityMode === "market";
    // The portfolio flow's target rides its own field on the agent node —
    // the entity picker never shows for it.
    const portfolioOnly = entityMode === "portfolio";
    const agentFor = (nodeId: string) => agents.find((a) => a.id === nodeAgents[nodeId]) ?? null;
    /** Every agent node has a card — the form's gate before Start. */
    const picksReady = agentNodes.length > 0 && agentNodes.every((n) => !!nodeAgents[n.id]);

    // The selected flow's definition — powers the static node preview.
    useEffect(() => {
        let alive = true;
        setFlowDef(null);
        WorkflowService.get(flow)
            .then((d) => alive && setFlowDef(d))
            .catch(() => alive && setFlowDef(null));
        return () => {
            alive = false;
        };
    }, [flow]);

    // Switching flows resets what the other flow owned: each flow's agents
    // ask for their own inputs, and flow 2 only takes groups — a stock
    // picked under flow 1 can't ride it into the submit.
    const prevFlow = useRef(flow);
    useEffect(() => {
        if (prevFlow.current === flow) return;
        prevFlow.current = flow;
        setInputs({});
        if (flow === "find-awesome-stocks-industry" && pickedStock) {
            setPickedStock(null);
            setConfig((c) => ({ ...c, share: "", shareName: "" }));
        }
    }, [flow, pickedStock]);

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

    /** One agent node's specs — its card's type's own fields; a type
     *  /agent-types didn’t name falls back to the entity picker alone. */
    const specsFor = (node: { id: string }): AgentInputSpec[] =>
        typeInputs ? (typeInputs[agentFor(node.id)?.type ?? ""] ?? ENTITY_ONLY) : ENTITY_ONLY;
    /** The fields shown under an agent node — the entity field belongs to
     *  the input node, so it lives there, not here. */
    const fieldSpecs = (node: { id: string }) => specsFor(node).filter((s) => s.kind !== "entity");
    /** Every agent node's field specs — what Start waits on. */
    const allFieldSpecs = agentNodes.flatMap(fieldSpecs);
    /** The target field's spec (label + required) — the first agent node's
     *  type declares it; before types land, the standing default. */
    const entitySpec: AgentInputSpec =
        (agentNodes.length ? specsFor(agentNodes[0]).find((s) => s.kind === "entity") : undefined) ??
        { key: "entity", kind: "entity", label: "Target", required: true };
    const hasEntity = agentNodes.some((n) => specsFor(n).some((s) => s.kind === "entity"));
    const entityRequired = hasEntity && entitySpec.required;
    // The flow's own words win over the picked card's type — the field is
    // the input node's, not the card's.
    const targetLabel = (inputNode?.config?.entityLabel as string | undefined) ?? entitySpec.label;
    const targetHint = (inputNode?.config?.entityHint as string | undefined) ?? entitySpec.hint;
    const setInput = (key: string, value: string) => setInputs((prev) => ({ ...prev, [key]: value }));

    // A portfolio field needs the user's portfolios — fetched once, only for
    // the type that asks for one.
    const needsPortfolio = allFieldSpecs.some((s) => s.kind === "portfolio");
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
    // Every agent node lands on a card the flow's own type filter allows: a
    // draft's saved pick when it still fits, else the URL's ?agent= for the
    // first node, else the first card matching that filter. A saved pick that
    // no longer fits is dropped — a phantom pick would enable Start while the
    // strip shows nothing selected.
    useEffect(() => {
        if (agentsLoading || !agents.length || !flowDef) return;
        setNodeAgents((prev) => {
            let changed = false;
            const next = { ...prev };
            agentNodes.forEach((n, i) => {
                const types: string[] = n.config?.agentTypes ?? [];
                const match = (id?: string | null) =>
                    agents.find((a) => a.id === id && (!types.length || types.includes(a.type)));
                if (match(next[n.id])) return;
                const pick = (i === 0 && match(presetAgent.current)) || agents.find((a) => !types.length || types.includes(a.type));
                if (pick) {
                    if (next[n.id] !== pick.id) {
                        next[n.id] = pick.id;
                        changed = true;
                    }
                } else if (next[n.id]) {
                    delete next[n.id];
                    changed = true;
                }
            });
            return changed ? next : prev;
        });
    }, [agents, agentsLoading, flowDef, agentNodes]);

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

    // One flow's target can't ride into another's shape: a market pick only
    // means something on a market flow, and a ticker/group never does.
    useEffect(() => {
        if (!flowDef || !config.share) return;
        if (marketOnly !== !!MARKETS[config.share]) clearEntity();
    }, [marketOnly, config.share, flowDef, clearEntity]);

    // A deep link owns the entity: drop the saved draft's leftover pick
    // FIRST, so the group/symbol presets below always win — and a finder
    // link (?fresh=1, no entity of its own) never lands on last session's
    // group. One guard here instead of one in every preset.
    const entityLink =
        searchParams.get("group") || searchParams.get("symbol") || (searchParams.get("fresh") === "1" ? "fresh" : "");
    useEffect(() => {
        if (!entityLink) return;
        setPickedGroup(null);
        setPickedStock(null);
        setConfig((prev) => ({ ...prev, share: "", shareName: "" }));
    }, [entityLink]);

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

    // ?agent=<id> preselects the agent card: the dashboard rail's run/schedule
    // shortcuts land here with the agent chosen. Applied once, after the agent
    // list lands so the picker can show the card; an unknown id is ignored and
    // the fallback below keeps the built-in default.
    const agentPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("agent");
        if (!preset || agentPresetApplied.current || agentsLoading) return;
        agentPresetApplied.current = true;
        if (agents.some((a) => a.id === preset)) presetAgent.current = preset;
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
              nodeAgents,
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
    const missingInput = allFieldSpecs.find(
        (s) => s.required && !(inputs[s.key] ?? "").trim(),
    );
    const entityMissing = entityRequired && config.share === "";

    /** The static node preview: the selected flow's nodes wearing the form's
     *  current selections — an unfilled required pick wears the yellow alert. */
    const previewNodes = useMemo<DiagramNode[]>(() => {
        if (!flowDef) return [];
        const entityChip = config.share
            ? [
                  {
                      icon: pickedGroup ? (
                          <GroupMark size={13} />
                      ) : marketOnly ? (
                          <FlagLogo source={config.source} size={13} />
                      ) : (
                          <TickerLogo symbol={pickedStock?.symbol || config.share} size={13} />
                      ),
                      label: config.shareName || config.share,
                  },
              ]
            : [];
        const modelChip = model.trim() ? [{ icon: <ModelLogo model={model.trim()} size={13} />, label: model.trim() }] : [];
        const roundsChip = maxSteps ? [{ label: `${Number(maxSteps).toLocaleString("en-US")} model rounds` }] : [];
        const filledChips = Object.entries(inputs)
            .filter(([, v]) => v.trim() !== "")
            .map(([, v]) => ({ label: v.trim() }));
        const agentChips = (a: AgentCardSummary | null) => (a ? [{ icon: <AgentLogo agent={a} size={14} />, label: a.name }] : []);
        return flowDef.nodes.map((n) => {
            if (n.kind === "input") {
                // A portfolio flow's target is its portfolio field, not a
                // ticker — the chip shows the picked book instead.
                const portfolioPick = portfolioOnly ? String(inputs.portfolio ?? "").trim() : "";
                const ready = portfolioOnly ? !!portfolioPick : !!config.share;
                const bookChip = portfolioPick
                    ? [{ label: portfolios?.find((p) => p.id === portfolioPick)?.name || portfolioPick }]
                    : [];
                return {
                    id: n.id,
                    kind: "input",
                    label: n.label || "Input",
                    state: ready ? "configured" : "unconfigured",
                    icon:
                        !portfolioOnly && config.share
                            ? pickedGroup
                                ? <GroupMark size={22} />
                                : marketOnly
                                  ? <FlagLogo source={config.source} size={22} />
                                  : <TickerLogo symbol={pickedStock?.symbol || config.share} size={22} />
                            : undefined,
                    chips: [...(portfolioOnly ? bookChip : entityChip), ...modelChip, ...roundsChip],
                };
            }
            if (n.kind === "agent") {
                // Every agent node wears its own pick — node id → card.
                const pick = agentFor(n.id);
                return {
                    id: n.id,
                    kind: "agent",
                    label: n.label || "Agent",
                    after: n.after,
                    state: pick ? "configured" : "unconfigured",
                    icon: pick ? <AgentLogo agent={pick} size={22} /> : undefined,
                    chips: [...agentChips(pick), ...filledChips],
                };
            }
            // Output nodes: the flow fixes their format — always configured.
            // The new defs name it by function (report/table/rating); legacy
            // defs carry a format field.
            const fn = String(n.kind);
            const fmt = fn === "report" || fn === "rating" || fn === "table" ? fn : String(n.config?.format ?? "");
            const chip =
                fmt === "report"
                    ? { icon: <FileText className="size-3.5" />, label: "Markdown report" }
                    : fmt === "rating"
                        ? { icon: <Star className="size-3.5" />, label: "Structured rating" }
                        : fmt === "table"
                            ? { icon: <Table2 className="size-3.5" />, label: "Table" }
                            : fmt === "ranking"
                                ? { icon: <Table2 className="size-3.5" />, label: "Ranked table" }
                                : {
                                      icon: <Table2 className="size-3.5" />,
                                      // card_kind decides what the rows are —
                                      // a sector table holds industries, not stocks.
                                      label: n.config?.card_kind === "sector" ? "Sector table" : "Stock table",
                                  };
            const fmtIcon =
                fmt === "report" ? <FileText className="size-5" /> : fmt === "rating" ? <Star className="size-5" /> : <Table2 className="size-5" />;
            return { id: n.id, kind: "output", label: n.label || "Output", after: n.after, state: "configured", icon: fmtIcon, chips: [chip] };
        });
    }, [flowDef, config.share, config.shareName, pickedGroup, pickedStock, model, maxSteps, inputs, nodeAgents, agents, portfolios, portfolioOnly]);

    const runAnalysis = async () => {
        if (starting || status !== "EMPTY") return;
        if (missingInput || entityMissing || !picksReady || !flowDef) return;

        setStarting(true);
        setRunError(null);
        try {
            const isValid = await checkModel(model.trim());
            if (!isValid) return;

            // A type with no entity still needs a symbol and a name for the
            // run lists — both come from its first filled input.
            // ponytail: synthetic keys (`MACRO-ANALYST:india`) are
            // display-only — a per-type entity picker is the upgrade path.
            const first = allFieldSpecs.find((s) => (inputs[s.key] ?? "").trim());
            const primary = !first
                ? ""
                : first.kind === "portfolio"
                  ? portfolios?.find((p) => p.id === inputs.portfolio)?.name || inputs.portfolio || ""
                  : inputs[first.key] || "";
            const synthetic = !hasEntity;
            const symbol = synthetic ? `${(agentFor(agentNodes[0]?.id ?? "")?.type ?? "run").toUpperCase()}:${slug(primary)}` : config.share;
            // The market select is the run's exchange when no entity carries one.
            const market = inputs.market;
            const source =
                synthetic && (market === "NSE" || market === "SEC") ? market : config.source;
            const filled = Object.fromEntries(
                Object.entries(inputs).filter(([, v]) => v.trim() !== ""),
            );
            // The knobs every agent node of the flow rides.
            const runSettings = {
                model: model.trim(),
                // Until the server list lands, [] means "not asked yet" —
                // omit so the server applies its default allowlist.
                ...(mcpLoaded.current ? { mcp: mcpEnabled } : {}),
                yahoo,
                // Search backend for this run — a present key (auto included)
                // beats the stored Settings pin inside the agent node.
                webProvider,
                ...(maxSteps ? { maxSteps: Number(maxSteps) } : {}),
            };
            const inputCfg = pickedGroup
                ? { group: config.share }
                : portfolioOnly && String(inputs.portfolio ?? "").trim()
                  ? {
                        // The portfolio flow rides its own id — never a
                        // synthetic ticker key.
                        portfolio: String(inputs.portfolio).trim(),
                        name: primary || String(inputs.portfolio).trim(),
                        source: "NSE",
                    }
                  : { symbol, name: synthetic ? primary || symbol : config.shareName || config.share, source };

            // The agent cards carry the skills/tools/prompt; the form only
            // adds what it owns — one entry per node, straight from the
            // flow's design: the input node gets the target, each agent node
            // gets its card, its inputs and the run's knobs, output nodes
            // nothing. The run view opens at /research/:workflowRunId.
            const nodeConfig: Record<string, Record<string, unknown>> = {};
            for (const n of flowDef.nodes) {
                if (n.kind === "input") nodeConfig[n.id] = inputCfg;
                else if (n.kind === "agent")
                    nodeConfig[n.id] = {
                        agent: nodeAgents[n.id],
                        ...(Object.keys(filled).length ? { inputs: filled } : {}),
                        ...runSettings,
                    };
            }
            const { id: wfId } = await WorkflowService.run(flow, nodeConfig);
            // A host that opened the form to stay put (the stock page's
            // dialog) takes the id; everyone else rides to the run console —
            // the full live view (counters, log, outputs, summary).
            if (onStarted) onStarted(wfId);
            else navigate(`/workflows/run/${encodeURIComponent(wfId)}`);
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

    const isConfigComplete = !entityMissing && !missingInput && !!model.trim() && picksReady;
    const canRunAnalysis = isConfigComplete && !agentsLoading && !agentsError;
    // One line naming what's still missing while the run button is disabled —
    // read top-down, the same order the form asks in: each node's card →
    // its inputs → the run's own settings.
    const firstUnpicked = agentNodes.find((n) => !nodeAgents[n.id]);
    const runHint = canRunAnalysis
        ? ""
        : agentsLoading
            ? "Loading agents…"
            : agentsError
                ? "Couldn’t load agents — retry above"
                : !flowDef
                    ? "Loading the workflow…"
                    : firstUnpicked
                        ? `${firstUnpicked.label || "Agent"} needs an agent`
                        : missingInput
                            ? `${missingInput.label} is required`
                            : entityMissing
                                ? marketOnly
                                    ? "Pick a market first"
                                    : groupsOnly
                                        ? "Pick an industry group first"
                                        : stocksOnly
                                            ? "Pick a company first"
                                            : "Pick a company, sector or industry first"
                                : !model.trim()
                                    ? "Choose a model"
                                    : "Check the form";

    // The card takes the space down to the fold: a short form fills the
    // viewport, a tall one grows past it and the page scrolls — there is
    // no inner scroll region. What sits above it (nav, rail, page head)
    // differs per host, so the fill height is measured against the page
    // scroller. That distance is scroll-invariant — measured on mount,
    // resize and status changes (the run-error banner sits above the card
    // and eats space), never while scrolling, where a moving value would
    // fight the scrollbar.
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
    }, [status]);

    return (
        <div className="flex flex-col gap-6">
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

                {/* The flow's nodes first — the form below fills them in,
                    in the same order. */}
                {previewNodes.length > 0 && (
                    <Box className={CARD_CLS}>
                        <div className="px-4 pt-4 pb-4" data-testid="run-flow-preview">
                            <FlowDiagram nodes={previewNodes} />
                        </div>
                    </Box>
                )}

                {/* One flat form in the home card's shell: quiet sections,
                    action bar — spacing only, no rules. */}
                <Box
                    ref={cardRef}
                    className={`${CARD_CLS} flex flex-col${cap ? " lg:min-h-[var(--newrun-cap)]" : ""}`}
                    style={cap ? ({ "--newrun-cap": `${cap}px` } as CSSProperties) : undefined}
                >
                    {/* Every panel names itself; the schedule that used to
                        live in this form has a door of its own. */}
                    {/* No title, no rule — the form opens straight into its
                        first field; the schedule door keeps its corner. */}
                    <div className="flex shrink-0 items-end justify-end px-4 pt-4">
                        {/* The amber door out of the form: bare amber words
                            plus an up-right arrow (theme amber — #9a6700
                            light / #d29922 dark, so the yellow still reads
                            on a light canvas) — no box, no fill. */}
                        <Link
                            to="/workspace/agents?tab=schedule"
                            className="inline-flex items-center gap-1 rounded-[4px] font-app-body text-label font-normal text-[var(--gh-amber)] transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--gh-amber)_55%,transparent)]"
                        >
                            Schedule instead
                            <SquareArrowOutUpRight className="size-3.5 shrink-0" aria-hidden />
                        </Link>
                    </div>

                    {/* One flat column, stepped in the flow's own order:
                        each node contributes its field — the input node's
                        target, each agent node's card strip and that card's
                        own inputs — then the run's settings close it.
                        Everything derives from the definition, so a new
                        node is a new section, not new code. The band is the
                        card's flexible region: no inner scroll — the card
                        fills the viewport when the form is short and grows
                        past the fold when it is tall, so the page is the
                        only scroller. overflow-x keeps the strips from
                        pushing the form past the right edge. */}
                    <div className="flex min-w-0 flex-col overflow-x-clip pt-4 pb-6 lg:flex-auto">
                        {flowDef?.nodes.map((n) => {
                            // Output nodes carry no fields — the flow's
                            // design decides, not the form. Neither do the
                            // table/rating/report nodes: only the input
                            // node (target) and agent nodes (card + inputs)
                            // ever contribute a field.
                            if (n.kind !== "input" && n.kind !== "agent") return null;
                            if (n.kind === "input") {
                                // A portfolio flow's target is its own field
                                // on the agent node — no entity picker here.
                                if (portfolioOnly) return null;
                                // The target gets a step heading like every
                                // agent node — the field label role below is
                                // for the smaller captions.
                                return (
                                    <FormSection
                                        key={n.id}
                                        title={
                                            <span className="flex flex-wrap items-baseline gap-x-2">
                                                <span className="font-app-body text-title font-normal text-[var(--ink-primary)]">
                                                    {marketOnly ? "Market" : targetLabel}
                                                </span>
                                                {entitySpec.required && (
                                                    <Asterisk size={13} strokeWidth={2.5} className="text-[var(--signal-negative-text)]" aria-label="Required" />
                                                )}
                                            </span>
                                        }
                                        desc={marketOnly ? undefined : targetHint}
                                    >
                                        {/* Category is inferred from the picked
                                            entity — no select. Picker + picked
                                            entity: the selection lives inside the
                                            bar (select vibe) — clicking it
                                            re-opens the picker to change. */}
                                        <FormRow wide>
                                            {marketOnly ? (
                                                <select
                                                    value={MARKETS[config.share] ? config.share : ""}
                                                    onChange={(e) => {
                                                        const key = e.target.value;
                                                        if (!key) return clearEntity();
                                                        setPickedGroup(null);
                                                        setPickedStock(null);
                                                        setConfig((prev) => ({ ...prev, share: key, shareName: key, source: MARKETS[key] }));
                                                    }}
                                                    aria-label="Market"
                                                    data-testid="run-market"
                                                    className={`${FIELD_INPUT} cursor-pointer`}
                                                >
                                                    <option value="">Select a market…</option>
                                                    {Object.keys(MARKETS).map((m) => (
                                                        <option key={m} value={m}>
                                                            {m}
                                                        </option>
                                                    ))}
                                                </select>
                                            ) : (
                                            <EntitySearch
                                            open={pickerOpen}
                                            onOpenChange={setPickerOpen}
                                            onPick={pickEntity}
                                            groupsOnly={groupsOnly}
                                            stocksOnly={stocksOnly}
                                            onClear={clearEntity}
                                            placeholder={
                                                config.share
                                                    ? `Change ${targetLabel.toLowerCase()}…`
                                                    : groupsOnly
                                                        ? "Search an industry group…"
                                                        : stocksOnly
                                                            ? `Search ${targetLabel.toLowerCase()} — ticker or name…`
                                                            : `Search ${targetLabel.toLowerCase()} — index, sector or industry…`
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
                                            )}
                                        </FormRow>
                                    </FormSection>
                                );
                            }
                            // An agent node: its card strip (the type filter
                            // comes from the node's own config), then that
                            // card's declared inputs.
                            const fieldList = fieldSpecs(n);
                            return (
                                <FormSection
                                    key={n.id}
                                    title={<span className="font-app-body text-title font-normal text-[var(--ink-primary)]">{n.label || "Agent"}</span>}
                                    desc={n.config?.hint || undefined}
                                >
                                    <div className="sm:col-span-2" data-testid={`run-node-${n.id}`}>
                                        <AgentPicker
                                            label={n.label || "Agent"}
                                            testId={`run-node-${n.id}`}
                                            agents={agents.filter((a) => !(n.config?.agentTypes?.length) || n.config.agentTypes.includes(a.type))}
                                            loading={agentsLoading}
                                            error={agentsError}
                                            agentId={nodeAgents[n.id] ?? ""}
                                            onPick={(a) => setNodeAgents((prev) => ({ ...prev, [n.id]: a.id }))}
                                            onRetry={loadAgents}
                                        />
                                    </div>
                                    {fieldList.map((s) =>
                                        s.kind === "text" ? (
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
                                                    <p className="font-app-body text-label font-normal text-console-ink-3" role="status">
                                                        No portfolios yet — add one on the Portfolios page.
                                                    </p>
                                                )}
                                            </FormRow>
                                        ),
                                    )}
                                </FormSection>
                            );
                        })}

                        {/* The run's own settings — the knobs every agent
                            node rides — close the form after its steps. */}
                            {/* Step 3 — the run's own settings: model and the
                                rounds budget, then the tools note. */}
                            <FormSection title="Run settings" desc="The knobs every agent node rides.">
                                    <FormRow
                                        label={
                                            <span className="flex items-center gap-2">
                                                Model
                                                <Link
                                                    to="/settings"
                                                    data-testid="add-models-link"
                                                    className="inline-flex items-center gap-1 font-app-body text-body-sm font-normal normal-case text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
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
                                                className={`${FIELD_INPUT} tabular-nums`}
                                            />
                                        </div>
                                    </FormRow>
                            </FormSection>

                            {/* Built-in web search: the backend is picked per
                                run, right here — the form sends it as
                                webProvider and the agent node honours it over
                                any stored Settings choice. Keys still live in
                                Settings. */}
                            <FormSection title="Tools" desc="What the agent may reach while it runs.">
                                <FormRow
                                    label={
                                        <span className="flex items-center gap-2">
                                            Web search
                                            <Link
                                                to="/settings?tab=websearch"
                                                data-testid="add-tools-link"
                                                className="inline-flex items-center gap-1 font-app-body text-body-sm font-normal normal-case text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                            >
                                                Add keys
                                                <SquareArrowOutUpRight className="size-3" aria-hidden />
                                            </Link>
                                        </span>
                                    }
                                >
                                    <div className="min-w-0 flex-1" data-testid="run-web-provider">
                                        <MenuDropdown
                                            value={webProviderLabel}
                                            placeholder="Select provider…"
                                            logo={
                                                MCP_LOGOS[webProviderLogoId] ? (
                                                    <img src={MCP_LOGOS[webProviderLogoId]} alt="" aria-hidden className="size-4 shrink-0 object-contain" />
                                                ) : webProvider === "auto" ? (
                                                    <RefreshCw size={14} aria-hidden="true" />
                                                ) : undefined
                                            }
                                        >
                                            {(close) => (
                                                <>
                                                    <DropdownItem
                                                        label="Auto"
                                                        sub={
                                                            autoServingLabel
                                                                ? `picks ${autoServingLabel} right now`
                                                                : "server picks a backend"
                                                        }
                                                        selected={webProvider === "auto"}
                                                        onClick={() => {
                                                            setWebProvider("auto");
                                                            close();
                                                        }}
                                                    />
                                                    {webProviders.map((p) => (
                                                        <DropdownItem
                                                            key={p.id}
                                                            label={p.label}
                                                            sub={p.hint}
                                                            logo={
                                                                MCP_LOGOS[p.id] ? (
                                                                    <img src={MCP_LOGOS[p.id]} alt="" aria-hidden className="size-4 shrink-0 object-contain" />
                                                                ) : undefined
                                                            }
                                                            selected={webProvider === p.id}
                                                            onClick={() => {
                                                                setWebProvider(p.id);
                                                                close();
                                                            }}
                                                        />
                                                    ))}
                                                </>
                                            )}
                                        </MenuDropdown>
                                    </div>
                                </FormRow>
                                {/* The yfinance toolbox — on by default, under the
                                    section's own heading. The info icon hovers
                                    open a card naming every tool it brings;
                                    switching it off warns what the run loses.
                                    Persisted, so a rerun reproduces it. */}
                                <div className="pt-1 pb-3 sm:col-span-2">
                                    <div className="flex items-center gap-2.5">
                                        <Switch
                                            checked={yahoo}
                                            onCheckedChange={setYahoo}
                                            aria-label="Yahoo Finance tools"
                                            data-testid="run-yahoo-toggle"
                                        />
                                        <SourceMark source="yahoo" size={16} />
                                        <span className="font-app-body text-body font-normal text-[var(--ink-primary)]">
                                            Yahoo Finance tools
                                        </span>
                                        <span className="group relative inline-flex">
                                            <Info
                                                className="size-3.5 shrink-0 cursor-help text-console-ink-3"
                                                aria-label="Which tools"
                                            />
                                            {/* Opens upward: a downward
                                                tooltip would pad the page's
                                                scroll height with invisible
                                                space now that no ancestor
                                                scrolls it away. */}
                                            <span
                                                role="tooltip"
                                                className="invisible absolute bottom-full left-0 z-50 mb-2 w-[19.5rem] rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-3 opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
                                            >
                                                <span className="mb-1.5 block font-app-body text-caption font-normal text-[var(--ink-tertiary)]">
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
        </div>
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
