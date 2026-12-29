/**
 * Workflow console — /workflows/run/:id — the run view with every number
 * the CLI shows, on screen.
 *
 * The CLI's output maps one-to-one onto this page: the config block (entity,
 * model, budget, each agent's card and bounds, the web-search ladder, MCP
 * servers, skills, where the keys came from), the graph, the live counters
 * (elapsed · ctx window · tokens in/out · steps % · time %), the activity
 * log (tool calls with their dates, results with their ms, the budget
 * line), each node's ✓ line with its output rendered once — report, table,
 * rating, workspace path — and the end-of-run status line plus the Tokens
 * summary table with per-node rows, totals and the context peak.
 *
 * Data comes from useWorkflowRun: the run row + definition (polled while it
 * moves) and the SSE stream (the persisted trace replayed first, then live).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, FileText, Folder, Loader2, RotateCw, Settings2, Square, Star, Table2, XCircle } from "lucide-react";
import { WorkflowService, type WorkflowNode, type WorkflowStep } from "@/db";
import StatusTag from "@/components/shared/StatusTag";
import CollapsibleCard from "@/components/shared/CollapsibleCard";
import AgentIcon from "@/components/shared/AgentIcon";
import FlowGraph, { type FlowGraphNode, type FlowState } from "@/components/workflows/FlowGraph";
import { ReportMarkdown } from "@/components/report/ReportMarkdown";
import { OutputTable } from "@/pages/RunView";
import { GroupMark, TickerLogo } from "@/lib/sourceLogos";
import { MCP_LOGOS } from "@/lib/mcp";
import { useWorkflowRun, type LogLine, type NodeUsage } from "@/lib/useWorkflowRun";
import { snapshotOf, type WfSnapshot } from "@/lib/workflowRun";
import { toaster } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";

// ── formatting (the CLI's helpers, verbatim) ────────────────────────────────

const fmtTok = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n));

/** Human time: "45s", "6m 20s", "30m", "1h 04m" — a zero tail is dropped
 *  ("30m 0s" reads as a typo, "30m" reads as half an hour). */
const fmtElapsed = (ms: number): string => {
    const s = Math.floor(Math.max(0, ms) / 1000);
    const m = Math.floor(s / 60);
    if (m < 60) return m > 0 ? (s % 60 ? `${m}m ${s % 60}s` : `${m}m`) : `${s}s`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
};

const pctOf = (a: number, b: number): number => Math.min(100, Math.round((a / Math.max(1, b)) * 100));

const roundMin = (ms?: number): string | null => (ms ? `${Math.round(ms / 60_000)}m` : null);

const TERMINAL = new Set(["COMPLETED", "FAILED", "ABORTED", "CANCELED", "CANCELLED"]);

/** One config-block line: a muted label column + the value, the CLI's pad(11). */
function CfgRow({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex gap-3 py-[3px]">
            <span className="w-[76px] shrink-0 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">{label}</span>
            <span className="min-w-0 flex-1 font-app-body text-body-sm font-normal text-[var(--ink-primary)]">{children}</span>
        </div>
    );
}

/** The five-point verdict — the app's own scale, shown as words + band. */
function VerdictCard({ content }: { content: string }) {
    let verdict = "";
    let rationale = "";
    try {
        const raw = JSON.parse(content) as { verdict?: string; rationale?: string };
        verdict = String(raw?.verdict ?? "");
        rationale = String(raw?.rationale ?? "");
    } catch {
        /* not JSON — show it raw below */
    }
    if (!verdict) {
        return <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">{content}</p>;
    }
    const BANDS = ["Very Poor", "Poor", "Fair", "Good", "Excellent"];
    const band = BANDS.findIndex((b) => b.toLowerCase() === verdict.toLowerCase());
    return (
        <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-recessed)] p-5">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-[family-name:var(--font-body)] text-[40px] leading-none font-normal tracking-[-0.02em] text-[var(--ink-primary)]">{verdict}</span>
                <span className="ml-auto flex items-center gap-1.5" aria-label={`Band ${band >= 0 ? band + 1 : "?"} of 5`}>
                    {BANDS.map((b, i) => (
                        <span
                            key={b}
                            title={b}
                            className={cn(
                                "size-2.5 rounded-full",
                                band >= 0 && i <= band ? "bg-[var(--accent-primary)]" : "bg-[var(--surface-raised)]",
                            )}
                        />
                    ))}
                </span>
            </div>
            {rationale && <p className="mt-3 font-app-body text-body leading-[1.6] text-[var(--ink-secondary)]">{rationale}</p>}
        </div>
    );
}

/** A node's output, rendered once — the CLI's printArtifactContent. */
function NodeOutput({ artifact }: { artifact: { kind: string; title: string; content: string } }) {
    if (artifact.kind === "rating") return <VerdictCard content={artifact.content} />;
    if (artifact.kind === "table") {
        let parsed: Record<string, unknown> | null = null;
        try {
            parsed = JSON.parse(artifact.content) as Record<string, unknown>;
        } catch {
            parsed = null;
        }
        if (!parsed) return <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">{artifact.content}</p>;
        return (
            <div>
                {artifact.title && <p className="mb-2 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">{artifact.title}</p>}
                <OutputTable output={parsed} />
            </div>
        );
    }
    return <ReportMarkdown markdown={artifact.content} />;
}

/** The activity log's one row — the CLI's formatted trace line. */
function LogRow({ line }: { line: LogLine }) {
    const isTool = line.kind === "call" || line.kind === "result";
    const marker =
        line.kind === "call" ? (
            <span className="text-[var(--signal-positive)]">→</span>
        ) : line.kind === "result" ? (
            <span className={line.error ? "text-[var(--signal-negative)]" : "text-[var(--signal-positive)]"}>←</span>
        ) : line.kind === "thought" ? (
            <span aria-hidden>💭</span>
        ) : (
            <span className="text-[var(--ink-tertiary)]">·</span>
        );
    return (
        <div className="flex items-baseline gap-2 py-[3px] font-app-body text-caption leading-[1.5]">
            {line.node && (
                <span className="shrink-0 rounded-full bg-[var(--surface-recessed)] px-2 py-px text-[var(--ink-tertiary)]">{line.node}</span>
            )}
            <span className="shrink-0">{marker}</span>
            <span className={cn("shrink-0", isTool ? "text-[var(--signal-caution-text)]" : "text-[var(--ink-tertiary)]")}>{line.text}</span>
            {line.detail && (
                <span className={cn("min-w-0 break-all", line.error ? "text-[var(--signal-negative-text)]" : "text-[var(--ink-tertiary)]")}>{line.detail}</span>
            )}
        </div>
    );
}

// ── the page ────────────────────────────────────────────────────────────────

export default function WorkflowConsole() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { run, def, steps, usage, log, artifacts, status, error, loadError, connected, ongoing, ctx, reload } = useWorkflowRun(id);

    const [selected, setSelected] = useState<string | null>(null);
    const followRef = useRef(true);
    const [now, setNow] = useState(() => Date.now());
    const [aborting, setAborting] = useState(false);
    const [reruning, setReruning] = useState(false);
    const logRef = useRef<HTMLDivElement>(null);
    const stickRef = useRef(true);

    // The 1s tick: live clock, live node durations, live time %.
    useEffect(() => {
        if (!ongoing) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [ongoing]);

    // A new run id: forget the previous run's selection — auto-follow takes
    // over again until the user picks a node.
    useEffect(() => {
        setSelected(null);
        followRef.current = true;
    }, [id]);

    // Auto-follow the running node until the user picks one themselves.
    const runningId = useMemo(() => {
        for (const n of def?.nodes ?? []) {
            const s = steps.find((r) => r.node_id === n.id);
            if (s && ["RUNNING", "PENDING", "PROCESSING"].includes(String(s.status).toUpperCase())) return n.id;
        }
        return null;
    }, [def, steps]);
    useEffect(() => {
        if (followRef.current && runningId) setSelected(runningId);
    }, [runningId]);

    // Keep the log pinned to the bottom while the user reads the live end.
    useEffect(() => {
        const el = logRef.current;
        if (el && stickRef.current) el.scrollTop = el.scrollHeight;
    }, [log]);
    const onLogScroll = useCallback(() => {
        const el = logRef.current;
        if (!el) return;
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    }, []);

    const stepFor = useCallback((nodeId: string): WorkflowStep | null => steps.find((s) => s.node_id === nodeId) ?? null, [steps]);

    const nodeMs = useCallback(
        (s: WorkflowStep | null): number => {
            if (!s?.started_at) return 0;
            const start = Date.parse(s.started_at);
            if (Number.isNaN(start)) return 0;
            const end = s.finished_at ? Date.parse(s.finished_at) : now;
            return Math.max(0, end - start);
        },
        [now],
    );

    const stateOf = useCallback(
        (nodeId: string): FlowState => {
            const s = stepFor(nodeId);
            if (!s) return ongoing ? "pending" : "skipped";
            const st = String(s.status).toUpperCase();
            if (["RUNNING", "PENDING", "PROCESSING"].includes(st)) return "running";
            if (st === "DONE") return "done";
            if (st === "ERROR") return "failed";
            return ongoing ? "pending" : "skipped";
        },
        [stepFor, ongoing],
    );

    // ── the graph ───────────────────────────────────────────────────────
    const flowNodes = useMemo<FlowGraphNode[]>(() => {
        if (!def) return [];
        const snap = run ? snapshotOf(run.context) : null;
        // The search backend this run rides — pinned provider first, else
        // the top of the ladder — as a logo on every agent that searches.
        const webId = snap ? snap.web.pin || snap.web.ladder[0] || "" : "";
        const webLogo = webId ? MCP_LOGOS[webId] : undefined;
        return def.nodes.map((n) => {
            const kind = String(n.kind);
            const s = stepFor(n.id);
            const st = stateOf(n.id);
            const agent = kind === "agent" ? snap?.agents.find((a) => a.node === n.id) : undefined;
            let icon: ReactNode;
            if (kind === "input") {
                const entity = snap?.entity || s?.entity || "";
                icon = entity.includes(":") ? <GroupMark size={26} /> : entity ? <TickerLogo symbol={entity} size={26} /> : <Settings2 className="size-6" aria-hidden />;
            } else if (kind === "agent") {
                // The agent card's own face, so the card on the diagram is
                // the same person as the card in Config and in the form.
                // No snapshot (a legacy run) → the kind's default glyph.
                icon = agent ? <AgentIcon name={agent.card} icon={agent.icon} size={26} /> : undefined;
            } else if (kind === "rating") {
                icon = <Star className="size-6" aria-hidden />;
            } else if (kind === "table" || kind === "output") {
                icon = <Table2 className="size-6" aria-hidden />;
            } else {
                icon = <FileText className="size-6" aria-hidden />;
            }
            return {
                id: n.id,
                kind,
                label: n.label || n.id,
                after: n.after,
                state: kind === "input" ? (run ? "done" : "pending") : st,
                icon,
                ...(kind === "agent" && webLogo ? { badge: { src: webLogo, title: webId } } : {}),
                startedAt: s?.started_at ?? null,
                finishedAt: s?.finished_at ?? null,
            };
        });
    }, [def, run, stepFor, stateOf]);

    const select = useCallback((nodeId: string) => {
        followRef.current = false;
        setSelected(nodeId);
        document.getElementById(`noderow-${nodeId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, []);

    // ── counters ────────────────────────────────────────────────────────
    const startedAt = run?.started_at || run?.created_at || null;
    const finishedAt = run?.finished_at || null;
    const elapsedMs = startedAt ? Math.max(0, (TERMINAL.has(status.toUpperCase()) && finishedAt ? Date.parse(finishedAt) : now) - Date.parse(startedAt)) : 0;

    const totals = useMemo(() => {
        let tIn = 0;
        let tOut = 0;
        let stepsUsed = 0;
        let stepsCap = 0;
        let ms = 0;
        let msCap = 0;
        for (const [nodeId, u] of Object.entries(usage)) {
            tIn += u.in;
            tOut += u.out;
            if (u.maxSteps) {
                stepsUsed += u.steps;
                stepsCap += u.maxSteps;
            }
            if (u.maxMs) {
                ms += nodeMs(stepFor(nodeId));
                msCap += u.maxMs;
            }
        }
        return { tIn, tOut, stepsUsed, stepsCap, ms, msCap };
    }, [usage, nodeMs, stepFor]);

    const snap: WfSnapshot | null = run ? snapshotOf(run.context) : null;

    // ── actions ─────────────────────────────────────────────────────────
    const abort = async () => {
        if (!id) return;
        setAborting(true);
        try {
            await WorkflowService.abort(id);
            toaster.create({ title: "Run stopped", description: "Finished steps and reports are kept.", type: "info" });
            reload();
        } catch (e: any) {
            toaster.create({ title: "Couldn’t stop the run", description: e?.message || "Try again.", type: "error" });
        } finally {
            setAborting(false);
        }
    };

    const rerun = async () => {
        if (!run || reruning) return;
        setReruning(true);
        try {
            // The snapshot is display-only — never re-post it as config.
            const cfg: Record<string, Record<string, unknown>> = { ...(run.context as Record<string, Record<string, unknown>>) };
            delete cfg.__snapshot;
            const next = await WorkflowService.run(run.workflow_slug, cfg);
            navigate(`/workflows/run/${next.id}`);
        } catch (e: any) {
            toaster.create({ title: "Couldn’t rerun", description: e?.message || "Try again.", type: "error" });
        } finally {
            setReruning(false);
        }
    };

    // ── states ──────────────────────────────────────────────────────────
    // A legacy run whose definition is gone still shows its steps — the
    // rows carry node id, kind and label on their own.
    const inferredNodes = useMemo<WorkflowNode[]>(() => {
        const out: WorkflowNode[] = [];
        const seen = new Set<string>();
        for (const s of steps) {
            if (seen.has(s.node_id)) continue;
            seen.add(s.node_id);
            out.push({ id: s.node_id, kind: s.kind as WorkflowNode["kind"], label: s.label || s.node_id, after: [], config: {} });
        }
        return out;
    }, [steps]);

    if (loadError) {
        return (
            <div className="min-h-full bg-[var(--surface-canvas)] pt-8 pb-16 text-[var(--ink-primary)]">
                <Link to="/research" className="mb-4 inline-flex items-center gap-1.5 font-app-body text-body-sm font-normal text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
                    <ArrowLeft size={14} aria-hidden /> Past research
                </Link>
                <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 font-app-body text-body text-[var(--ink-tertiary)]">{loadError}</div>
            </div>
        );
    }
    if (!run) {
        return (
            <div className="min-h-full bg-[var(--surface-canvas)] pt-8 pb-16 text-[var(--ink-primary)]">
                <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 font-app-body text-body text-[var(--ink-tertiary)]">Loading run…</div>
            </div>
        );
    }

    const nodeOrder = def?.nodes ?? inferredNodes;
    const failed = status.toUpperCase() === "FAILED";
    const aborted = status.toUpperCase() === "ABORTED" || status.toUpperCase() === "CANCELED" || status.toUpperCase() === "CANCELLED";
    const terminal = TERMINAL.has(status.toUpperCase());
    const doneCount = steps.filter((s) => String(s.status).toUpperCase() === "DONE").length;

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pt-8 pb-16 text-[var(--ink-primary)]">
            <Link
                to="/research"
                className="inline-flex items-center gap-1.5 font-app-body text-body-sm font-normal text-[var(--ink-secondary)] underline-offset-4 transition-colors hover:text-[var(--ink-primary)]"
            >
                <ArrowLeft size={14} aria-hidden /> Past research
            </Link>

            {/* Head — the run's name, state, clock, controls. */}
            <div className="mt-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="font-[family-name:var(--font-body)] text-[32px] leading-tight font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                            {run.name || run.workflow_slug}
                        </h1>
                        <StatusTag status={status} />
                        {ongoing && (
                            <span className="flex items-center gap-1.5 font-app-body text-body-sm tabular-nums text-[var(--signal-live-text)]">
                                <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden />
                                {fmtElapsed(elapsedMs)}
                            </span>
                        )}
                    </div>
                    <p className="mt-2.5 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                        {nodeOrder.length ? `${doneCount} of ${nodeOrder.length} steps` : `${doneCount} steps`}
                        {steps.some((s) => String(s.status).toUpperCase() === "ERROR") ? ` · ${steps.filter((s) => String(s.status).toUpperCase() === "ERROR").length} failed` : ""}
                        {startedAt ? ` · started ${new Date(startedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}
                        {!ongoing && startedAt && finishedAt ? ` · ${fmtElapsed(Date.parse(finishedAt) - Date.parse(startedAt))}` : ""}
                        {error ? ` · ${error}` : ""}
                    </p>
                </div>
                <div className="mt-1 flex shrink-0 items-center gap-2">
                    {/* DESIGN.md button anatomy — 28px canvas height, 0 13px,
                        radius 6px, 6px gap, 0.8rem sentence-case label, a 14px
                        leading icon, no border. Stop = light, Rerun = med;
                        both always on screen, each disabled when it has
                        nothing to do. */}
                    <button
                        type="button"
                        onClick={() => void abort()}
                        disabled={aborting || terminal}
                        data-testid="run-stop"
                        title={terminal ? "This run has already finished" : "Stop this run"}
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-[13px] font-app-body text-[0.8rem] leading-none font-normal whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                        style={{ background: "var(--btn-light-bg)", color: terminal ? "var(--btn-light-ink)" : "var(--signal-negative-text)" }}
                    >
                        <Square size={14} fill="currentColor" aria-hidden />
                        {aborting ? "Stopping…" : "Stop"}
                    </button>
                    <button
                        type="button"
                        onClick={() => void rerun()}
                        disabled={reruning || !terminal}
                        data-testid="run-rerun"
                        title={terminal ? "Start this run again with the same settings" : "Available once the run finishes"}
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-[13px] font-app-body text-[0.8rem] leading-none font-normal whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                        style={{ background: "var(--btn-med-bg)", color: "var(--btn-med-ink)" }}
                    >
                        <RotateCw size={14} aria-hidden />
                        {reruning ? "Starting…" : "Rerun"}
                    </button>
                </div>
            </div>

            {/* Live counters — the CLI's spinner line, always on screen. */}
            <CollapsibleCard
                testId="wf-counters"
                header={<span className="font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Live counters</span>}
                headerClass="mt-5 px-4 pt-3 pb-1"
                bodyClass="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 pb-3"
            >
                <Counter label="elapsed" value={fmtElapsed(elapsedMs)} />
                {ctx.limit > 0 && (
                    <Counter
                        label="ctx"
                        value={`${pctOf(ctx.last, ctx.limit)}%`}
                        extra={`${fmtTok(ctx.last)} of ${fmtTok(ctx.limit)}`}
                        accent="magenta"
                    />
                )}
                <Counter label="in" value={fmtTok(totals.tIn)} accent="green" />
                <Counter label="out" value={fmtTok(totals.tOut)} accent="yellow" />
                {totals.stepsCap > 0 && (
                    <Counter
                        label="steps"
                        value={`${pctOf(totals.stepsUsed, totals.stepsCap)}%`}
                        extra={`${totals.stepsUsed} of ${totals.stepsCap}`}
                        accent="magenta"
                        bar={pctOf(totals.stepsUsed, totals.stepsCap)}
                    />
                )}
                {totals.msCap > 0 && (
                    <Counter
                        label="time"
                        value={`${pctOf(totals.ms, totals.msCap)}%`}
                        extra={`${fmtElapsed(totals.ms)} of ${fmtElapsed(totals.msCap)}`}
                        accent="magenta"
                        bar={pctOf(totals.ms, totals.msCap)}
                    />
                )}
                {!connected && ongoing && <span className="ml-auto font-app-body text-caption text-[var(--ink-tertiary)]">reconnecting…</span>}
            </CollapsibleCard>

            <div className="mt-6 flex flex-col gap-6">
                {/* Config block — the CLI's top section, the run's own snapshot. */}
                {snap && (
                    <CollapsibleCard
                        testId="wf-config"
                        header={<span className="font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Config</span>}
                        headerClass="px-5 pt-4 pb-1"
                        bodyClass="px-5 pb-4"
                    >
                        <div className="grid gap-x-8 lg:grid-cols-2">
                            <div>
                                <CfgRow label="entity">
                                    <span className="inline-flex items-center gap-2">
                                        {snap.entity.includes(":") ? <GroupMark size={16} /> : <TickerLogo symbol={snap.entity} size={16} />}
                                        <span>
                                            {snap.entity} <span className="text-[var(--ink-tertiary)]">({snap.source})</span>
                                        </span>
                                    </span>
                                </CfgRow>
                                <CfgRow label="user">{snap.user}</CfgRow>
                                <CfgRow label="model">
                                    {snap.model}
                                    {snap.modelOverride && <span className="text-[var(--ink-tertiary)]"> (override)</span>}
                                </CfgRow>
                                <CfgRow label="budget">
                                    {snap.budget.maxSteps} steps · {snap.budget.maxTokens ? `${fmtTok(snap.budget.maxTokens)} tokens` : "no token cap"}
                                </CfgRow>
                                <CfgRow label="yf tools">
                                    <span className={snap.yahoo ? "text-[var(--signal-positive-text)]" : "text-[var(--signal-negative-text)]"}>
                                        {snap.yahoo ? "enabled" : "disabled"}
                                    </span>
                                </CfgRow>
                                <CfgRow label="web search">
                                    {snap.web.pin ? (
                                        <span className="inline-flex items-center gap-1.5">
                                            {MCP_LOGOS[snap.web.pin] && (
                                                <img src={MCP_LOGOS[snap.web.pin]} alt="" aria-hidden className="size-4 object-contain" />
                                            )}
                                            {snap.web.pin} <span className="text-[var(--ink-tertiary)]">(pinned)</span>
                                        </span>
                                    ) : snap.web.ladder.length ? (
                                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                            {snap.web.ladder.map((p) => (
                                                <span key={p} className="inline-flex items-center gap-1.5">
                                                    {MCP_LOGOS[p] && <img src={MCP_LOGOS[p]} alt="" aria-hidden className="size-4 object-contain" />}
                                                    {p}
                                                </span>
                                            ))}
                                        </span>
                                    ) : (
                                        <span className="text-[var(--signal-negative-text)]">not configured</span>
                                    )}
                                </CfgRow>
                            </div>
                            <div>
                                <CfgRow label="mcp">
                                    {snap.mcp.length ? (
                                        <span className="flex flex-wrap gap-x-3 gap-y-1">
                                            {snap.mcp.map((m) => (
                                                <span key={m.name} className={m.on ? "text-[var(--signal-positive-text)]" : "text-[var(--signal-negative-text)]"}>
                                                    {m.name} {m.on ? "✓" : "✗"}
                                                </span>
                                            ))}
                                        </span>
                                    ) : (
                                        <span className="text-[var(--ink-tertiary)]">none configured</span>
                                    )}
                                </CfgRow>
                                <CfgRow label="skills">{snap.skills.length ? snap.skills.join(", ") : <span className="text-[var(--ink-tertiary)]">none</span>}</CfgRow>
                                <CfgRow label="keys">{snap.keys}</CfgRow>
                                {snap.agents.map((a) => {
                                    // Runs snapshotted before skills rode the
                                    // card carry no list — render nothing.
                                    const skills = a.skills ?? [];
                                    return (
                                    <CfgRow key={a.node} label="agent">
                                        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                                            <AgentIcon name={a.card} icon={a.icon} size={18} />
                                            <span className="text-[var(--accent-primary)]">{a.node}</span>
                                            <span className="text-[var(--ink-tertiary)]">→</span>
                                            <span>{a.card}</span>
                                            <span className="text-[var(--ink-tertiary)]">
                                                · {a.model}
                                                {a.maxSteps ? ` · ${a.maxSteps} steps` : ""}
                                                {a.maxMs ? ` · ${roundMin(a.maxMs)}` : ""}
                                            </span>
                                        </span>
                                        {(a.types.length > 0 || skills.length > 0) && (
                                            <div className="text-caption text-[var(--ink-tertiary)]">
                                                {a.types.length > 0 && <>types: {a.types.join(", ")}</>}
                                                {a.types.length > 0 && skills.length > 0 && " · "}
                                                {skills.length > 0 && <>skills: {skills.join(", ")}</>}
                                            </div>
                                        )}
                                    </CfgRow>
                                    );
                                })}
                            </div>
                        </div>
                    </CollapsibleCard>
                )}

                {/* The graph — big-icon cards, click one to jump to its line. */}
                {flowNodes.length > 0 && (
                    <CollapsibleCard
                        header={<span className="font-[family-name:var(--font-body)] text-[21px] leading-snug font-normal tracking-[-0.01em] text-[var(--ink-primary)]">Flow</span>}
                        headerClass="px-4 pt-6 pb-3 sm:px-8"
                        bodyClass="px-4 pb-8 sm:px-8"
                    >
                        <FlowGraph nodes={flowNodes} selectedId={selected} onSelect={select} />
                    </CollapsibleCard>
                )}

                {/* Activity — the CLI's trace lines, live. */}
                <CollapsibleCard
                    testId="wf-log"
                    header={
                        <span className="flex w-full items-center justify-between gap-3">
                            <span className="font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Working</span>
                            <span className="font-app-body text-caption tabular-nums text-[var(--ink-tertiary)]">{log.length} events</span>
                        </span>
                    }
                    headerClass="px-5 pt-4 pb-1"
                    bodyClass="px-5 pb-4"
                >
                    <div ref={logRef} onScroll={onLogScroll} className="max-h-[340px] min-h-[64px] overflow-y-auto pr-1">
                        {log.length === 0 ? (
                            <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">
                                {ongoing ? "The working history appears here as soon as the first step calls a tool." : "No working history was kept for this run."}
                            </p>
                        ) : (
                            log.map((l) => <LogRow key={l.key} line={l} />)
                        )}
                    </div>
                </CollapsibleCard>

                {/* The run — every node's line, output rendered once at it. */}
                <CollapsibleCard
                    testId="wf-nodes"
                    header={<span className="font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Run</span>}
                    headerClass="px-5 pt-4 pb-1"
                    bodyClass="px-5 pb-4"
                >
                    <div className="flex flex-col gap-5">
                        {nodeOrder.map((n) => {
                            const nodeId = n.id;
                            const s = stepFor(nodeId);
                            const u: NodeUsage | undefined = usage[nodeId];
                            const st = stateOf(nodeId);
                            const art = artifacts[nodeId];
                            const workspace = typeof (s?.output as Record<string, unknown> | null)?.workspace === "string" ? String((s?.output as Record<string, unknown>).workspace) : "";
                            const stepRow = s && String(s.status).toUpperCase() === "ERROR" ? s : null;
                            const ms = nodeMs(s);
                            // Hierarchy on one line: the percentage leads
                            // (bright), its counts sit quieter, tokens are
                            // the faintest — three shades, not one run-on.
                            const timeStat = u?.maxMs ? (
                                <>
                                    <Pct>{pctOf(ms, u.maxMs)}%</Pct> <Quiet>{fmtElapsed(ms)} of {fmtElapsed(u.maxMs)}</Quiet>
                                </>
                            ) : ms > 0 ? (
                                <Quiet>{fmtElapsed(ms)}</Quiet>
                            ) : null;
                            const stepStat = u?.maxSteps ? (
                                <>
                                    <Pct>{pctOf(u.steps, u.maxSteps)}%</Pct> <Quiet>steps {u.steps}/{u.maxSteps}</Quiet>
                                </>
                            ) : null;
                            const tokStat = u && u.in + u.out > 0 ? (
                                <span className="tabular-nums text-[var(--ink-secondary)]">in {fmtTok(u.in)} · out {fmtTok(u.out)}</span>
                            ) : null;
                            const stats = [timeStat, stepStat, tokStat].filter(Boolean);

                            return (
                                <div key={nodeId} id={`noderow-${nodeId}`} data-testid={`noderow-${nodeId}`} className="scroll-mt-24">
                                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                                        {st === "running" ? (
                                            <Loader2 size={15} className="motion-safe:animate-spin text-[var(--signal-live)]" aria-hidden />
                                        ) : st === "done" ? (
                                            <CheckCircle2 size={15} className="text-[var(--signal-positive)]" aria-hidden />
                                        ) : st === "failed" ? (
                                            <XCircle size={15} className="text-[var(--signal-negative)]" aria-hidden />
                                        ) : (
                                            <span className="inline-block size-[15px] rounded-full border border-[var(--hairline)]" aria-hidden />
                                        )}
                                        <span className="font-app-body text-body font-normal text-[var(--ink-primary)]">{n.label || nodeId}</span>
                                        {n.label && n.label !== nodeId && (
                                            <span className="font-app-body text-caption text-[var(--ink-tertiary)]">({nodeId})</span>
                                        )}
                                        <span className="flex flex-wrap items-baseline gap-x-1.5 font-app-body text-caption">
                                            {st === "pending" ? (
                                                <span className="text-[var(--ink-tertiary)]">waiting…</span>
                                            ) : (
                                                stats.map((part, i) => (
                                                    <span key={i} className={i ? "text-[var(--ink-tertiary)] before:mr-1.5 before:content-['·']" : ""}>
                                                        {part}
                                                    </span>
                                                ))
                                            )}
                                        </span>
                                        <span className="sr-only">{st}</span>
                                    </div>
                                    {stepRow?.error && <p className="mt-1.5 pl-[25px] font-app-body text-body-sm text-[var(--signal-negative-text)]">{stepRow.error}</p>}
                                    {workspace && (
                                        <p className="mt-1 flex items-center gap-1.5 pl-[25px] font-app-body text-caption text-[var(--ink-tertiary)]">
                                            <Folder size={12} aria-hidden />
                                            {workspace}
                                        </p>
                                    )}
                                    {st === "done" && art && (
                                        <div className="mt-3 ml-[25px] min-w-0 rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-canvas)] p-4">
                                            <NodeOutput artifact={art} />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                        {nodeOrder.length === 0 && <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">This run has no steps.</p>}
                    </div>
                </CollapsibleCard>

                {/* Summary — the CLI's result line + the Tokens table, last. */}
                {TERMINAL.has(status.toUpperCase()) && (
                    <CollapsibleCard
                        testId="wf-summary"
                        header={<span className="font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Summary</span>}
                        headerClass="px-5 pt-4 pb-1"
                        bodyClass="px-5 pb-4"
                    >
                        <div className="flex flex-wrap items-baseline gap-x-2 font-app-body text-body">
                            <span
                                className={cn(
                                    "inline-flex items-center gap-1.5",
                                    failed ? "text-[var(--signal-negative-text)]" : aborted ? "text-[var(--signal-warning)]" : "text-[var(--signal-positive-text)]",
                                )}
                            >
                                {failed ? <XCircle size={15} aria-hidden /> : aborted ? <XCircle size={15} aria-hidden /> : <CheckCircle2 size={15} aria-hidden />}
                                {failed ? "Failed" : aborted ? "Aborted" : "Completed"}
                            </span>
                            <span className="text-[var(--ink-tertiary)]">
                                took {fmtElapsed(startedAt && finishedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : elapsedMs)}
                            </span>
                            <span className="text-[var(--ink-tertiary)]">
                                · tokens {fmtTok(totals.tIn)} in / {fmtTok(totals.tOut)} out
                                {ctx.limit > 0 ? ` · ctx peak ${fmtTok(ctx.peak)}/${fmtTok(ctx.limit)}` : ""}
                            </span>
                        </div>
                        {failed && error && <p className="mt-2 font-app-body text-body-sm text-[var(--signal-negative-text)]">{error}</p>}

                        {(Object.keys(usage).length > 0 || totals.tIn + totals.tOut > 0) && (
                            <div className="mt-4 overflow-x-auto">
                                <table className="w-full border-collapse font-app-body text-body-sm">
                                    <thead>
                                        <tr className="border-b border-[var(--hairline)]">
                                            <th scope="col" className="py-2 pr-4 text-left font-normal text-[var(--ink-tertiary)]">Step</th>
                                            <th scope="col" className="py-2 pr-4 text-right font-normal text-[var(--ink-tertiary)]">Tokens in</th>
                                            <th scope="col" className="py-2 pr-4 text-right font-normal text-[var(--ink-tertiary)]">Tokens out</th>
                                            <th scope="col" className="py-2 pr-4 text-right font-normal text-[var(--ink-tertiary)]">Steps</th>
                                            <th scope="col" className="py-2 text-right font-normal text-[var(--ink-tertiary)]">Time</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {nodeOrder.map((n) => {
                                            const u = usage[n.id];
                                            const s = stepFor(n.id);
                                            if (!u && !s) return null;
                                            const ms = nodeMs(s);
                                            return (
                                                <tr key={n.id} className="border-b border-[var(--hairline)] last:border-0">
                                                    <td className="py-2 pr-4 text-[var(--ink-primary)]">{n.label || n.id}</td>
                                                    <td className="py-2 pr-4 text-right tabular-nums text-[var(--ink-secondary)]">{u ? fmtTok(u.in) : "—"}</td>
                                                    <td className="py-2 pr-4 text-right tabular-nums text-[var(--ink-secondary)]">{u ? fmtTok(u.out) : "—"}</td>
                                                    <td className="py-2 pr-4 text-right tabular-nums">
                                                        {u?.maxSteps ? (
                                                            <>
                                                                <Pct>{pctOf(u.steps, u.maxSteps)}%</Pct> <Quiet>{u.steps}/{u.maxSteps}</Quiet>
                                                            </>
                                                        ) : (
                                                            <span className="text-[var(--ink-secondary)]">—</span>
                                                        )}
                                                    </td>
                                                    <td className="py-2 text-right tabular-nums">
                                                        {u?.maxMs ? (
                                                            <>
                                                                <Pct>{pctOf(ms, u.maxMs)}%</Pct> <Quiet>{fmtElapsed(ms)} of {fmtElapsed(u.maxMs)}</Quiet>
                                                            </>
                                                        ) : ms > 0 ? (
                                                            <span className="text-[var(--ink-secondary)]">{fmtElapsed(ms)}</span>
                                                        ) : (
                                                            <span className="text-[var(--ink-secondary)]">—</span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                        <tr className="border-t-2 border-[var(--hairline)]">
                                            <td className="py-2 pr-4 font-normal text-[var(--ink-primary)]">total</td>
                                            <td className="py-2 pr-4 text-right tabular-nums text-[var(--ink-primary)]">{fmtTok(totals.tIn)}</td>
                                            <td className="py-2 pr-4 text-right tabular-nums text-[var(--ink-primary)]">{fmtTok(totals.tOut)}</td>
                                            <td className="py-2 pr-4 text-right tabular-nums">
                                                {totals.stepsCap > 0 ? (
                                                    <>
                                                        <Pct>{pctOf(totals.stepsUsed, totals.stepsCap)}%</Pct> <Quiet>{totals.stepsUsed}/{totals.stepsCap}</Quiet>
                                                    </>
                                                ) : (
                                                    <span className="text-[var(--ink-secondary)]">—</span>
                                                )}
                                            </td>
                                            <td className="py-2 text-right tabular-nums">
                                                {totals.msCap > 0 ? (
                                                    <>
                                                        <Pct>{pctOf(totals.ms, totals.msCap)}%</Pct> <Quiet>{fmtElapsed(totals.ms)} of {fmtElapsed(totals.msCap)}</Quiet>
                                                    </>
                                                ) : (
                                                    <span className="text-[var(--ink-secondary)]">{fmtElapsed(elapsedMs)}</span>
                                                )}
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>
                        )}

                        <div className="mt-4 flex flex-wrap gap-x-6 font-app-body text-caption text-[var(--ink-tertiary)]">
                            <span>
                                run id: <span className="tabular-nums">{run.id}</span>
                            </span>
                            <span>
                                dir: <span className="tabular-nums">data/runs/{run.id}</span>
                            </span>
                        </div>
                    </CollapsibleCard>
                )}
            </div>
        </div>
    );
}

/** The number that leads — the percentage — in the brightest row shade.
 *  Counts sit one shade quieter beside it (Quiet): two values that live on
 *  the same line must not compete for the same eye-stop. */
function Pct({ children }: { children: ReactNode }) {
    return <span className="tabular-nums text-[var(--ink-primary)]">{children}</span>;
}

function Quiet({ children }: { children: ReactNode }) {
    return <span className="tabular-nums text-[var(--ink-tertiary)]">{children}</span>;
}

/** One live counter — the spinner's bits as a labelled chip. */
function Counter({
    label,
    value,
    extra,
    accent,
    bar,
}: {
    label: string;
    value: string;
    extra?: string;
    accent?: "green" | "yellow" | "magenta";
    bar?: number;
}) {
    const accentCls =
        accent === "green" ? "text-[var(--signal-positive-text)]" : accent === "yellow" ? "text-[var(--signal-caution-text)]" : "text-[var(--accent-primary)]";
    return (
        <span className="flex flex-col gap-1">
            <span className="flex items-baseline gap-1.5">
                <span className="font-app-body text-caption font-normal text-[var(--ink-tertiary)]">{label}</span>
                <span className={cn("font-app-body text-body-sm tabular-nums", accentCls)}>{value}</span>
                {extra && <span className="font-app-body text-caption tabular-nums text-[var(--ink-tertiary)]">{extra}</span>}
            </span>
            {bar !== undefined && (
                <span className="h-1 w-20 overflow-hidden rounded-full bg-[var(--surface-recessed)]" aria-hidden>
                    <span className="block h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-500" style={{ width: `${bar}%` }} />
                </span>
            )}
        </span>
    );
}
