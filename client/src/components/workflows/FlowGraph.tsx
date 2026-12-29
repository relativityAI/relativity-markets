/**
 * FlowGraph — the workflow's graph on React Flow, for the run console.
 *
 * The .docx's UI rule for workflows: easy vibe for non-technical readers,
 * and "don't stuff info in the node — have icons, BIG". So a card is one
 * big glyph tile, the step's name and what kind of thing it is; the numbers
 * (tokens, steps, time) live in the console's counters and summary, never
 * on the card. State still reads as an icon AND words (hover dossier +
 * sr-only), never colour alone.
 *
 * Diagram, not canvas: cards aren't draggable or connectable, selection is
 * ours (a real <button>), edges are drawn by React Flow between the real
 * bounds — arrowheads, curves, pan/zoom for free.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ReactFlow, Handle, Position, MarkerType, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { motion, useReducedMotion } from "motion/react";
import { AlertTriangle, Bot, CheckCircle2, Clock, FileText, Loader2, Settings2, Star, Table2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { ease, dur } from "@/lib/motion";

export type FlowState = "pending" | "running" | "done" | "failed" | "skipped" | "unconfigured";

/** The state as words — carried by the dossier and screen readers. */
const STATE_WORDS: Record<FlowState, string> = {
    pending: "Waiting its turn",
    running: "Running now",
    done: "Completed",
    failed: "Failed",
    skipped: "Skipped — an upstream step failed",
    unconfigured: "Not configured",
};

/** What the step IS, as one plain sentence — the dossier's second line. */
const KIND_BLURB: Record<string, string> = {
    input: "Where the run starts — everything downstream studies what's picked here.",
    agent: "An agent works this step on its own, then hands its result downstream.",
    report: "The writer turns the research into the final report.",
    table: "A structured table pulled out of the findings.",
    rating: "The verdict on the app's five-point scale.",
    output: "The run's product — the step before it fills this in.",
};

const KIND_WORD: Record<string, string> = {
    input: "Input",
    agent: "Agent",
    report: "Report",
    table: "Table",
    rating: "Rating",
    output: "Output",
};

export interface FlowGraphNode {
    id: string;
    /** input | agent | report | table | rating | output (legacy defs). */
    kind: string;
    label: string;
    /** Parent ids — depth comes from these (input nodes have none). */
    after?: string[];
    state: FlowState;
    /** The big glyph — the node's identity. Defaults to the kind's icon. */
    icon?: ReactNode;
    /** A second mark the card wears — the web-search provider its agent
     *  rides — as a small logo tucked in the bottom-right corner. */
    badge?: { src: string; title: string };
    /** Clock: ticks while running, freezes as the duration it took. */
    startedAt?: string | null;
    finishedAt?: string | null;
}

// ── layout ──────────────────────────────────────────────────────────────────

const COL_W = 208;
const COL_GAP = 76;
const ROW_H = 168;

/** Dependency depth → column; siblings stack in their parent's column. */
function layout(nodes: FlowGraphNode[]): Map<string, { x: number; y: number }> {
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
    const columns = new Map<number, FlowGraphNode[]>();
    for (const n of nodes) {
        const d = depthOf(n.id);
        const col = columns.get(d) ?? [];
        col.push(n);
        columns.set(d, col);
    }
    const pos = new Map<string, { x: number; y: number }>();
    const tallest = Math.max(1, ...[...columns.values()].map((c) => c.length));
    for (const [d, col] of columns) {
        const y0 = ((tallest - col.length) / 2) * ROW_H;
        col.forEach((n, i) => pos.set(n.id, { x: d * (COL_W + COL_GAP), y: Math.round(y0 + i * ROW_H) }));
    }
    return pos;
}

/** Duration as the console prints it: 45s · 12m 9s · 1h 04m. */
function clock(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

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
        <span className={cn("flex items-center gap-1.5 font-app-body text-caption tabular-nums", live ? "text-[var(--signal-live-text)]" : "text-[var(--ink-tertiary)]")}>
            <Clock size={12} aria-hidden />
            <span className="sr-only">{live ? "Running for " : "Ran for "}</span>
            {live ? clock(end - start) : `ran ${clock(end - start)}`}
        </span>
    );
}

/** Big, bright state glyphs — the run's state must read at a glance. */
function StateGlyph({ state, size = 18 }: { state: FlowState; size?: number }) {
    if (state === "running") return <Loader2 size={size} className="motion-safe:animate-spin text-[var(--signal-live)]" aria-hidden />;
    if (state === "done") return <CheckCircle2 size={size} className="text-[var(--signal-positive)]" aria-hidden />;
    if (state === "failed") return <XCircle size={size} className="text-[var(--signal-negative)]" aria-hidden />;
    if (state === "skipped") return <XCircle size={size} className="text-[var(--ink-tertiary)] opacity-60" aria-hidden />;
    if (state === "unconfigured") return <AlertTriangle size={size} className="text-[var(--signal-warning)]" aria-hidden />;
    return null;
}

const kindGlyph = (kind: string) =>
    kind === "input" ? <Settings2 className="size-6" aria-hidden /> : kind === "agent" ? <Bot className="size-6" aria-hidden /> : kind === "rating" || kind === "ratings" ? (
        <Star className="size-6" aria-hidden />
    ) : kind === "table" || kind === "output" ? (
        <Table2 className="size-6" aria-hidden />
    ) : (
        <FileText className="size-6" aria-hidden />
    );

/** Edge anchors: present for React Flow to measure, invisible to the eye. */
const HANDLE = "pointer-events-none !h-0 !w-0 !border-0 !opacity-0";

type CardData = { step: FlowGraphNode; selected: boolean; onSelect?: (id: string) => void; index: number };
type CardNode = Node<CardData, "flowcard">;

function FlowCard({ data }: NodeProps<CardNode>) {
    const { step: node, selected, onSelect, index } = data;
    const reduce = useReducedMotion();
    const interactive = !!onSelect;
    const live = node.state === "running";

    const body = (
        <>
            {/* The state glyph — top right, always beside the words. */}
            <span className="absolute right-3 top-3">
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

            {/* The BIG icon — the node's identity, per the workflow UI rule. */}
            <span
                aria-hidden
                className={cn(
                    "mx-auto flex size-14 items-center justify-center rounded-[14px]",
                    "bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)] text-[var(--accent-primary)]",
                    node.state === "pending" && "opacity-60",
                    node.state === "skipped" && "opacity-40",
                )}
            >
                {node.icon ?? kindGlyph(node.kind)}
            </span>

            <span className="mt-3 block truncate px-2 text-center font-app-body text-body font-normal text-[var(--ink-primary)]">{node.label || node.id}</span>
            <span className="mt-0.5 block text-center font-app-body text-caption font-normal text-[var(--ink-tertiary)]">{KIND_WORD[node.kind] ?? node.kind}</span>
            {/* The provider mark — which search backend this step rides. */}
            {node.badge && (
                <img
                    src={node.badge.src}
                    alt=""
                    aria-hidden
                    title={node.badge.title}
                    className="absolute bottom-3 right-3 size-4 rounded-[3px] object-contain"
                />
            )}
            {live && node.startedAt ? (
                <span className="mt-1.5 flex justify-center">
                    <RunClock startedAt={node.startedAt} finishedAt={node.finishedAt} live />
                </span>
            ) : null}

            {/* The dossier — hover or keyboard-focus opens it, pure CSS. */}
            <span
                role="tooltip"
                className="pointer-events-none invisible absolute left-1/2 top-full z-50 mt-2.5 w-64 -translate-x-1/2 rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-3 text-left opacity-0 shadow-lg transition-opacity duration-150 group-hover/node:visible group-hover/node:opacity-100 group-focus-within/node:visible group-focus-within/node:opacity-100"
            >
                <span className="mb-1 flex items-center gap-1.5 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">
                    <StateGlyph state={node.state} size={14} />
                    {STATE_WORDS[node.state]}
                </span>
                <span className="block font-app-body text-caption leading-[1.5] text-[var(--ink-secondary)]">{KIND_BLURB[node.kind] ?? KIND_BLURB.output}</span>
                <span className="mt-2 flex justify-end border-t border-[var(--hairline)] pt-2">
                    <RunClock startedAt={node.startedAt} finishedAt={node.finishedAt} live={live} />
                </span>
            </span>
            <span className="sr-only">
                {KIND_WORD[node.kind] ?? node.kind} — {STATE_WORDS[node.state]}
                {node.badge ? ` — web search: ${node.badge.title}` : ""}
            </span>
        </>
    );

    const cls = cn(
        "group/node relative w-full rounded-[12px] border bg-[var(--surface-floating)] px-3.5 pb-3.5 pt-4 text-left",
        selected ? "border-[var(--accent-primary)] ring-2 ring-[var(--accent-primary)]" : "border-[var(--hairline)]",
        "transition-[background-color,border-color,box-shadow] duration-200 ease-out",
        "hover:[background-color:var(--surface-sunken)] hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))]",
        interactive && "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]",
        node.state === "pending" && "opacity-70",
        node.state === "skipped" && "opacity-50",
    );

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

    // Handles are siblings of the card: they anchor the edges only, and a
    // <div> inside a <button> is not valid HTML.
    return (
        <>
            <Handle type="target" position={Position.Left} isConnectable={false} className={HANDLE} />
            {card}
            <Handle type="source" position={Position.Right} isConnectable={false} className={HANDLE} />
        </>
    );
}

/** Registered once — React Flow re-creates nodeTypes every render otherwise. */
const NODE_TYPES = { flowcard: FlowCard };

export default function FlowGraph({
    nodes,
    selectedId,
    onSelect,
}: {
    nodes: FlowGraphNode[];
    selectedId?: string | null;
    onSelect?: (id: string) => void;
}) {
    const { flowNodes, flowEdges, content } = useMemo(() => {
        const pos = layout(nodes);
        const order = new Map(nodes.map((n, i) => [n.id, i]));
        const flowNodes: CardNode[] = nodes.map((n) => ({
            id: n.id,
            type: "flowcard",
            position: pos.get(n.id) ?? { x: 0, y: 0 },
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
            data-testid="flow-graph"
            className="relative w-full overflow-hidden rounded-[12px]"
            // The canvas is as tall as the flow needs and no taller.
            style={{ height: Math.max(content.h, 1) }}
        >
            <ReactFlow
                nodes={flowNodes}
                edges={flowEdges}
                nodeTypes={NODE_TYPES}
                fitView
                fitViewOptions={{ padding: 0.14, minZoom: 0.6, maxZoom: 1 }}
                minZoom={0.35}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                preventScrolling={false}
                proOptions={{ hideAttribution: true }}
                defaultEdgeOptions={{ type: "smoothstep" }}
            />
        </div>
    );
}
