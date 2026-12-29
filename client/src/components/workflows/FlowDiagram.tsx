/**
 * FlowDiagram — the workflow viewer, on React Flow.
 *
 * Same public surface as before (DiagramNode in, one diagram out) so both
 * call sites are untouched; only the rendering changed.  React Flow draws the
 * edges between the real node bounds — arrowheads, curves and all — instead of
 * the old hand-placed wire stubs, and gives us pan/zoom for free.
 *
 * It is a diagram, not a canvas: nodes are not draggable or connectable, and
 * selection is ours (a click on the card, not React Flow's), so the keyboard
 * and screen-reader story is unchanged.  Every state still carries an icon AND
 * words, never colour alone.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
    ReactFlow,
    Handle,
    Position,
    MarkerType,
    type Edge,
    type Node,
    type NodeProps,
} from "@xyflow/react";
import { motion, useReducedMotion } from "motion/react";
import { AlertTriangle, Bot, CheckCircle2, Clock, FileText, Loader2, Settings2, XCircle } from "lucide-react";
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

/** What a node IS, as words — the hover dossier's one sentence. Kinds are
 *  fixed by the flow definition, so the sentence is fixed per kind too. */
const KIND_BLURB: Record<DiagramNode["kind"], string> = {
    input: "Where the run starts — every later step studies what's picked here.",
    agent: "An agent works this step on its own, then hands its result downstream.",
    output: "The run's product — the step before it fills this in as the run finishes.",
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

// ── layout ──────────────────────────────────────────────────────────────────

/** Fixed card pitch.  A card is one line plus at most one row of chips, so a
 *  generous pitch never overlaps — and React Flow measures the real bounds
 *  for the edges either way. */
const COL_W = 240;
const COL_GAP = 72;
const ROW_H = 132;

/** Dependency depth → column, siblings stacked in their parent's column. */
function layout(nodes: DiagramNode[]): Map<string, { x: number; y: number }> {
    const depths = new Map<string, number>();
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const depthOf = (id: string): number => {
        const hit = depths.get(id);
        if (hit !== undefined) return hit;
        const parents = byId.get(id)?.after ?? [];
        const d = parents.length ? 1 + Math.max(...parents.map(depthOf)) : 0;
        depths.set(id, d);
        return d;
    };

    const columns = new Map<number, DiagramNode[]>();
    for (const n of nodes) {
        const d = depthOf(n.id);
        const col = columns.get(d) ?? [];
        col.push(n);
        columns.set(d, col);
    }

    const pos = new Map<string, { x: number; y: number }>();
    const tallest = Math.max(1, ...[...columns.values()].map((c) => c.length));
    for (const [d, col] of columns) {
        // Centre a short column against the tallest one, so a one-node column
        // doesn't hang off the top of the diagram.
        const y0 = ((tallest - col.length) / 2) * ROW_H;
        col.forEach((n, i) => pos.set(n.id, { x: d * (COL_W + COL_GAP), y: Math.round(y0 + i * ROW_H) }));
    }
    return pos;
}

// ── the card ────────────────────────────────────────────────────────────────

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
                "flex items-center gap-1.5 font-app-body text-caption tabular-nums",
                live ? "text-[var(--signal-live-text)]" : "text-[var(--ink-tertiary)]",
            )}
        >
            <Clock size={12} aria-hidden />
            {/* The words carry the tense — color never does it alone. */}
            <span className="sr-only">{live ? "Running for " : "Ran for "}</span>
            {live ? clock(end - start) : `ran ${clock(end - start)}`}
        </span>
    );
}

/** Big, bright status glyphs — the run's state must read at a glance. */
function StateGlyph({ state }: { state: NodeState }) {
    if (state === "running") return <Loader2 size={18} className="motion-safe:animate-spin text-[var(--signal-live)]" aria-hidden />;
    if (state === "done") return <CheckCircle2 size={18} className="text-[var(--signal-positive)]" aria-hidden />;
    if (state === "failed") return <XCircle size={18} className="text-[var(--signal-negative)]" aria-hidden />;
    if (state === "skipped") return <XCircle size={18} className="text-[var(--ink-tertiary)] opacity-60" aria-hidden />;
    if (state === "unconfigured") return <AlertTriangle size={18} className="text-[var(--signal-warning)]" aria-hidden />;
    return null; // configured / pending — the card itself carries those
}

const kindIcon = (kind: DiagramNode["kind"]) =>
    kind === "input" ? <Settings2 className="size-4" aria-hidden /> : kind === "agent" ? <Bot className="size-4" aria-hidden /> : <FileText className="size-4" aria-hidden />;

/** Edge anchors: present for React Flow to measure, invisible to the eye. */
const HANDLE = "pointer-events-none !h-0 !w-0 !border-0 !opacity-0";

type StepData = { step: DiagramNode; selected: boolean; onSelect?: (id: string) => void; index: number };
type StepNode = Node<StepData, "step">;

/** React Flow's custom node — the card body, exactly as it always rendered.
 *  The handles are invisible: they only give the edges something to anchor to. */
function StepNodeCard({ data }: NodeProps<StepNode>) {
    const { step: node, selected, onSelect, index } = data;
    const reduce = useReducedMotion();
    const interactive = !!onSelect;
    const live = node.state === "running";

    const body = (
        <>
            <span className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-[var(--ink-tertiary)]">{node.icon ?? kindIcon(node.kind)}</span>
                <span className="min-w-0 truncate font-app-body text-body-lg font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                    {node.label}
                </span>
                <span className="ml-auto shrink-0 pl-1">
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
                <span className="mt-1.5 flex flex-wrap gap-1">
                    {node.chips.map((c, i) => (
                        <span
                            key={i}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-recessed)] px-2 py-0.5 font-app-body text-caption font-normal leading-[1.4] text-[var(--ink-secondary)]"
                        >
                            {c.icon}
                            <span className="truncate">{c.label}</span>
                        </span>
                    ))}
                </span>
            ) : node.state === "pending" ? (
                <span className="mt-1.5 block font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Pending</span>
            ) : null}
            {/* The dossier — hover or keyboard-focus opens it. Pure CSS, so
                it can't lag the pointer and costs nothing when closed. */}
            <span
                role="tooltip"
                className="pointer-events-none invisible absolute left-1/2 top-full z-50 mt-2.5 w-64 -translate-x-1/2 rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-3 opacity-0 shadow-lg transition-opacity duration-150 group-hover/node:visible group-hover/node:opacity-100 group-focus-within/node:visible group-focus-within/node:opacity-100"
            >
                <span className="mb-1 flex items-center gap-1.5 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">
                    <StateGlyph state={node.state} />
                    {STATE_WORDS[node.state]}
                </span>
                <span className="block font-app-body text-caption leading-[1.5] text-[var(--ink-secondary)]">{KIND_BLURB[node.kind]}</span>
                {node.chips && node.chips.length > 0 && (
                    <span className="mt-2 flex flex-wrap gap-1 border-t border-[var(--hairline)] pt-2">
                        {node.chips.map((c, i) => (
                            <span
                                key={i}
                                className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-recessed)] px-2 py-0.5 font-app-body text-caption font-normal leading-[1.4] text-[var(--ink-secondary)]"
                            >
                                {c.icon}
                                <span className="truncate">{c.label}</span>
                            </span>
                        ))}
                    </span>
                )}
                <RunClock startedAt={node.startedAt} finishedAt={node.finishedAt} live={live} />
            </span>
            {/* State as words for screen readers — never color/shape alone. */}
            <span className="sr-only">{STATE_WORDS[node.state]}</span>
        </>
    );

    const cls = cn(
        "group/node relative w-full rounded-[10px] border bg-[var(--surface-floating)] px-3.5 py-3 text-left",
        selected ? "border-[var(--accent-primary)] ring-2 ring-[var(--accent-primary)]" : "border-[var(--hairline)]",
        "transition-[background-color,border-color,box-shadow] duration-200 ease-out",
        "hover:[background-color:var(--surface-sunken)] hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))]",
        interactive &&
            "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]",
        node.state === "unconfigured" && "node-breathe",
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

    const card = interactive ? (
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
        <motion.article data-testid={`flow-node-${node.id}`} tabIndex={0} className={cls} {...enter} transition={transition}>
            {body}
        </motion.article>
    );
    // The handles are siblings of the card, not children: they exist only to
    // anchor the edges, and a <div> inside a <button> is not valid HTML.
    return (
        <>
            <Handle type="target" position={Position.Left} isConnectable={false} className={HANDLE} />
            {card}
            <Handle type="source" position={Position.Right} isConnectable={false} className={HANDLE} />
        </>
    );
}

/** Registered once, outside the component — React Flow re-creates nodeTypes
 *  on every render otherwise and remounts every card. */
const NODE_TYPES = { step: StepNodeCard };

// ── the diagram ─────────────────────────────────────────────────────────────

export default function FlowDiagram({
    nodes,
    selectedId,
    onSelect,
}: {
    nodes: DiagramNode[];
    selectedId?: string | null;
    onSelect?: (id: string) => void;
}) {
    const { flowNodes, flowEdges, content } = useMemo(() => {
        const pos = layout(nodes);
        const order = new Map(nodes.map((n, i) => [n.id, i]));
        const flowNodes: StepNode[] = nodes.map((n) => ({
            id: n.id,
            type: "step",
            position: pos.get(n.id) ?? { x: 0, y: 0 },
            // Fixed width: React Flow measures height, width comes from us.
            style: { width: COL_W },
            data: { step: n, selected: selectedId === n.id, onSelect, index: order.get(n.id) ?? 0 },
        }));
        const running = new Set(nodes.filter((n) => n.state === "running").map((n) => n.id));
        const flowEdges: Edge[] = [];
        for (const n of nodes) {
            for (const p of n.after ?? []) {
                if (!pos.has(p)) continue; // START reads as no parent
                flowEdges.push({
                    id: `${p}→${n.id}`,
                    source: p,
                    target: n.id,
                    type: "smoothstep",
                    animated: running.has(p) || running.has(n.id),
                    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
                });
            }
        }
        const xs = [...pos.values()].map((p) => p.x);
        const ys = [...pos.values()].map((p) => p.y);
        const content = {
            w: (xs.length ? Math.max(...xs) : 0) + COL_W,
            h: (ys.length ? Math.max(...ys) : 0) + ROW_H,
        };
        return { flowNodes, flowEdges, content };
    }, [nodes, selectedId, onSelect]);

    return (
        <div
            data-testid="flow-diagram"
            className="relative w-full overflow-hidden rounded-[12px]"
            // The canvas is as tall as the flow needs and no taller — a
            // diagram should not leave a hole under a four-step run.
            style={{ height: Math.max(content.h, 1) }}
        >
            <ReactFlow
                nodes={flowNodes}
                edges={flowEdges}
                nodeTypes={NODE_TYPES}
                fitView
                fitViewOptions={{ padding: 0.12, minZoom: 0.65, maxZoom: 1 }}
                minZoom={0.4}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                preventScrolling={false}
                proOptions={{ hideAttribution: true }}
                defaultEdgeOptions={{ type: "smoothstep" }}
                // Selection stays ours: the card is a real <button>, so the
                // keyboard and aria-pressed story is unchanged.
            />
        </div>
    );
}
