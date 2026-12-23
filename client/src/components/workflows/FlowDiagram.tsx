/**
 * FlowDiagram — the fixed, non-interactive node diagram shared by both
 * research surfaces: the new-run preview (states come from the form) and
 * the run view (states come from workflow_steps).
 *
 * The arrangement is derived from the definition and packed to the space
 * it gets: dependency depth puts a node in a column, the row measures
 * itself and fits as many columns as can hold their minimum width, and
 * the columns stretch to fill what's left — wide screens get more columns
 * and wider cards, narrow ones wrap to fewer, nothing is ever forced into
 * a ladder. Nodes never zoom, pan or drag; the only interaction is
 * selecting one (run view only). Each node carries a clock: it ticks
 * live while the step runs and freezes into the duration it took.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { AlertTriangle, ArrowDown, ArrowRight, Bot, CheckCircle2, Clock, FileText, Loader2, Settings2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { ease, dur } from "@/lib/motion";

export type NodeState = "configured" | "unconfigured" | "pending" | "running" | "done" | "failed" | "skipped";

/** The state as words — every state is carried by an icon AND text, never color alone. */
const STATE_WORDS: Record<NodeState, string> = {
    configured: "Configured",
    unconfigured: "Not configured",
    pending: "Pending",
    running: "Running",
    done: "Completed",
    failed: "Failed",
    skipped: "Skipped — an upstream step failed",
};

export interface DiagramChip {
    icon?: ReactNode;
    label: string;
}

export interface DiagramNode {
    id: string;
    kind: "input" | "agent" | "output";
    label: string;
    /** Parent node ids — depth comes from these (input nodes have none). */
    after?: string[];
    state: NodeState;
    /** The form's selected values, as icon chips (agent logo, model, group…). */
    chips?: DiagramChip[];
    /** Kind-icon override — the report's FileText, the rating's Star… */
    icon?: ReactNode;
    /** Step timing — the clock ticks from here while running. */
    startedAt?: string | null;
    /** Settled here; null while running so the counter keeps going. */
    finishedAt?: string | null;
}

/** Duration as a node prints it: 45s · 12m 9s · 1h 04m. */
function clock(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** The node's clock: ticks live while the step runs, then freezes as the
 *  duration it took. Renders nothing before a start — a queued or skipped
 *  step never ran, so there is nothing to time. */
function RunClock({ startedAt, finishedAt, live }: { startedAt?: string | null; finishedAt?: string | null; live: boolean }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!live) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [live]);

    const start = startedAt ? Date.parse(startedAt) : NaN;
    if (Number.isNaN(start)) return null;
    const end = live ? now : finishedAt ? Date.parse(finishedAt) : NaN;
    if (Number.isNaN(end)) return null;
    return (
        <span
            className={cn(
                "mt-2.5 flex items-center gap-1.5 font-app-body text-caption tabular-nums",
                live ? "text-[var(--signal-live-text)]" : "text-[var(--ink-tertiary)]",
            )}
        >
            <Clock size={13} aria-hidden />
            {/* The words carry the tense — color never does it alone. */}
            <span className="sr-only">{live ? "Running for " : "Ran for "}</span>
            {live ? clock(end - start) : `ran ${clock(end - start)}`}
        </span>
    );
}

/** Big, bright status glyphs — the run's state must read across the room. */
function StateGlyph({ state }: { state: NodeState }) {
    if (state === "running") return <Loader2 size={30} className="motion-safe:animate-spin text-[var(--signal-live)]" aria-hidden />;
    if (state === "done") return <CheckCircle2 size={30} className="text-[var(--signal-positive)]" aria-hidden />;
    if (state === "failed") return <XCircle size={30} className="text-[var(--signal-negative)]" aria-hidden />;
    if (state === "skipped") return <XCircle size={30} className="text-[var(--ink-tertiary)] opacity-60" aria-hidden />;
    if (state === "unconfigured") return <AlertTriangle size={34} className="text-[var(--signal-warning)]" aria-hidden />;
    return null; // configured / pending — the card itself carries those
}

const kindIcon = (kind: DiagramNode["kind"]) =>
    kind === "input" ? <Settings2 className="size-5" aria-hidden /> : kind === "agent" ? <Bot className="size-5" aria-hidden /> : <FileText className="size-5" aria-hidden />;

function NodeCard({
    node,
    selected,
    onSelect,
    index = 0,
}: {
    node: DiagramNode;
    selected: boolean;
    onSelect?: (id: string) => void;
    /** Position in the flow — the first-load stagger steps 100ms apart. */
    index?: number;
}) {
    const reduce = useReducedMotion();
    const interactive = !!onSelect;
    const live = node.state === "running";
    const body = (
        <>
            <span className="flex items-start justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0 text-[var(--ink-tertiary)]">{node.icon ?? kindIcon(node.kind)}</span>
                    <span className="min-w-0 font-[family-name:var(--font-body)] text-[19px] leading-snug font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                        {node.label}
                    </span>
                </span>
                <span className="shrink-0">
                    {/* State swap: the new glyph pops in on a 0.3 spring
                        (bounce 0). Keyed by state, so only a real change
                        re-runs it; reduced motion gets opacity only. */}
                    <motion.span
                        key={node.state}
                        className="block"
                        initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.25, filter: "blur(4px)" }}
                        animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, filter: "blur(0px)" }}
                        transition={{ type: "spring", duration: 0.3, bounce: 0 }}
                    >
                        <StateGlyph state={node.state} />
                    </motion.span>
                </span>
            </span>
            {node.chips && node.chips.length > 0 ? (
                <span className="mt-3.5 flex flex-wrap gap-1.5">
                    {node.chips.map((c, i) => (
                        <span
                            key={i}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-recessed)] px-2.5 py-1 font-app-body text-caption font-normal text-[var(--ink-secondary)]"
                        >
                            {c.icon}
                            <span className="truncate">{c.label}</span>
                        </span>
                    ))}
                </span>
            ) : node.state === "pending" ? (
                <span className="mt-3.5 block font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Pending</span>
            ) : null}
            <RunClock startedAt={node.startedAt} finishedAt={node.finishedAt} live={live} />
            {/* State as words for screen readers — never color/shape alone. */}
            <span className="sr-only">{STATE_WORDS[node.state]}</span>
        </>
    );
    const cls = cn(
        "w-full rounded-[12px] border bg-[var(--surface-floating)] p-5 text-left",
        selected ? "border-[var(--accent-primary)] ring-2 ring-[var(--accent-primary)]" : "border-[var(--hairline)]",
        interactive &&
            "cursor-pointer transition-colors hover:bg-[var(--surface-recessed)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]",
        node.state === "pending" && "opacity-45",
        node.state === "skipped" && "opacity-60",
    );
    // First load: cards cascade in — opacity, 12px rise, 4px blur over the
    // project's slow beat, 100ms apart, in flow order. Reduced motion keeps
    // the opacity and drops the rest.
    const enter = reduce
        ? { initial: { opacity: 0 }, animate: { opacity: 1 } }
        : { initial: { opacity: 0, y: 12, filter: "blur(4px)" }, animate: { opacity: 1, y: 0, filter: "blur(0px)" } };
    const transition = { duration: dur.slow, ease, delay: index * 0.1 };
    return interactive ? (
        <motion.button
            type="button"
            data-testid={`flow-node-${node.id}`}
            aria-pressed={selected}
            onClick={() => onSelect!(node.id)}
            className={cls}
            {...enter}
            transition={transition}
        >
            {body}
        </motion.button>
    ) : (
        <motion.article data-testid={`flow-node-${node.id}`} className={cls} {...enter} transition={transition}>
            {body}
        </motion.article>
    );
}

export default function FlowDiagram({
    nodes,
    selectedId,
    onSelect,
}: {
    nodes: DiagramNode[];
    selectedId?: string | null;
    onSelect?: (id: string) => void;
}) {
    // Responsive packing: measure the row and fit as many depth-columns
    // as can hold their minimum width — then the columns stretch to fill
    // the room that's left, so no space is wasted. One column costs:
    // min card 300 + arrow 22 + its two 16px gaps = 354, minus the 54px
    // the first column doesn't pay for.
    const rowRef = useRef<HTMLDivElement>(null);
    const [perRow, setPerRow] = useState(3);
    useEffect(() => {
        const el = rowRef.current;
        if (!el) return;
        const measure = () => setPerRow(Math.max(1, Math.floor((el.clientWidth + 54) / 354)));
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // Dependency depth → column (input roots at 0), siblings share one
    // column (the report/rating branch stacks under its parent's row).
    const depths = new Map<string, number>();
    const depthOf = (id: string): number => {
        const hit = depths.get(id);
        if (hit !== undefined) return hit;
        const node = nodes.find((n) => n.id === id);
        const parents = node?.after ?? [];
        const d = parents.length ? 1 + Math.max(...parents.map(depthOf)) : 0;
        depths.set(id, d);
        return d;
    };
    const maxDepth = Math.max(0, ...nodes.map((n) => depthOf(n.id)));
    const columns: DiagramNode[][] = [];
    for (let d = 0; d <= maxDepth; d++) columns.push(nodes.filter((n) => depthOf(n.id) === d));
    const bands: DiagramNode[][][] = [];
    for (let i = 0; i < columns.length; i += perRow) bands.push(columns.slice(i, i + perRow));
    // Stagger order: flow order, regardless of how the rows pack.
    const order = new Map(columns.flat().map((n, i) => [n.id, i]));

    return (
        <div ref={rowRef} className="flex w-full flex-col items-center gap-5" data-testid="flow-diagram">
            {bands.map((band, bi) => (
                <Fragment key={bi}>
                    {bi > 0 && <ArrowDown size={22} className="text-[var(--ink-tertiary)]" aria-hidden />}
                    <div className="flex w-full flex-wrap items-stretch justify-center gap-4">
                        {band.map((col, ci) => (
                            <Fragment key={col[0]?.id ?? ci}>
                                {ci > 0 && <ArrowRight size={22} className="shrink-0 self-center text-[var(--ink-tertiary)]" aria-hidden />}
                                {/* flex-1 + min/max: the cell claims its
                                    minimum, then grows into the leftover
                                    width — the row always fills itself. */}
                                <div className="flex min-w-[min(300px,100%)] max-w-[560px] flex-1 flex-col justify-center gap-4">
                                    {col.map((n) => (
                                        <NodeCard
                                            key={n.id}
                                            node={n}
                                            selected={selectedId === n.id}
                                            onSelect={onSelect}
                                            index={order.get(n.id) ?? 0}
                                        />
                                    ))}
                                </div>
                            </Fragment>
                        ))}
                    </div>
                </Fragment>
            ))}
        </div>
    );
}
