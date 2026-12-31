/**
 * Run view — /research/:id — the ONE page every research run opens on,
 * live or months later.
 *
 * The flow renders as fixed status nodes (FlowDiagram): running wears the
 * spinner, complete the tick, failed a red ✗, never-run a dimmed skip,
 * pending a faded card. Click a node → the side panel shows that node's
 * WORKING HISTORY (the agent's streamed reasoning, tool calls and
 * intermediate results — live over SSE while it runs, replayed from the
 * persisted trace after) and its OUTPUT (the analysis, the generated
 * report, the rating card, the screened or ranked table).
 *
 * The id is resolved as a workflow-run id first; an analysis-run id
 * redirects to its flow, and a legacy run with no flow renders as a
 * one-node flow so old reports stay reachable.
 *
 * The head carries the run's own controls: Stop (live only), Rerun (once it
 * settles), Resume (a run that died midway — same checkpoint) and Export
 * PDF (the report's server-rendered PDF, Bearer-authed through db.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Bot, FileDown, FileText, Loader2, Play, RotateCw, Settings2, Square, Star, Table2 } from "lucide-react";
import {
    AgentService,
    AnalysisService,
    WorkflowService,
    type AgentCardSummary,
    type WorkflowDef,
    type WorkflowNode,
    type WorkflowRun,
    type WorkflowStep,
} from "@/db";
import StatusTag from "@/components/shared/StatusTag";
import CollapsibleCard from "@/components/shared/CollapsibleCard";
import AgentIcon from "@/components/shared/AgentIcon";
import ScoreDonut from "@/components/ScoreDonut";
import AgentActivity from "@/components/shared/AgentActivity";
import { GroupMark, TickerLogo } from "@/lib/sourceLogos";
import { ModelLogo } from "@/lib/modelLogos";
import { ReportMarkdown } from "@/components/report/ReportMarkdown";
import FlowDiagram, { type DiagramNode, type NodeState } from "@/components/workflows/FlowDiagram";
import { toaster } from "@/compat/ui";
import { cn } from "@/lib/utils";
import { isOngoingStatus } from "@/lib/runStatus";
import { fmtTokens } from "@/lib/analysisFormat";

/** One run's live shape: the detail payload's steps are full rows, not the
 *  list endpoint's { done, total } counter — Omit keeps the intersection
 *  from demanding both at once. */
type FlowRun = Omit<WorkflowRun, "steps"> & { steps: WorkflowStep[]; tokens?: { tokens_in: number; tokens_out: number; runs: number } };

const stamp = (iso: string | null | undefined) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return isNaN(+d) ? "—" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

const dur = (from: string | null | undefined, to: string | null | undefined) => {
    if (!from) return "";
    const ms = (+new Date(to ?? Date.now()) || 0) - (+new Date(from) || 0);
    if (!(ms >= 0)) return "";
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

/** One node's rows, in process order. */
const rowsOf = (steps: WorkflowStep[], nodeId: string) => steps.filter((s) => s.node_id === nodeId);

/** The node's state from its rows: live → skipped family → failed → done. */
function stateOf(rows: WorkflowStep[], runStatus: string): NodeState {
    if (!rows.length) return ["QUEUED", "RUNNING"].includes(runStatus) ? "pending" : "skipped";
    if (rows.some((r) => r.status === "RUNNING" || r.status === "PENDING")) return "running";
    if (rows.every((r) => r.status === "ERROR" && (r.error ?? "").startsWith("Skipped"))) return "skipped";
    if (rows.some((r) => r.status === "ERROR")) return "failed";
    if (rows.every((r) => r.status === "DONE")) return "done";
    return "pending";
}

const STATE_PILL: Record<NodeState, { label: string; cls: string }> = {
    configured: { label: "Configured", cls: "bg-[var(--surface-recessed)] text-[var(--ink-tertiary)]" },
    unconfigured: { label: "Not configured", cls: "bg-[color-mix(in_srgb,var(--signal-warning)_16%,transparent)] text-[var(--signal-caution-text)]" },
    pending: { label: "Pending", cls: "bg-[var(--surface-recessed)] text-[var(--ink-tertiary)]" },
    running: { label: "Running", cls: "bg-[color-mix(in_srgb,var(--signal-live)_16%,transparent)] text-[var(--signal-live-text)]" },
    done: { label: "Completed", cls: "bg-[color-mix(in_srgb,var(--signal-positive)_16%,transparent)] text-[var(--signal-positive-text)]" },
    failed: { label: "Failed", cls: "bg-[color-mix(in_srgb,var(--signal-negative)_16%,transparent)] text-[var(--signal-negative-text)]" },
    skipped: { label: "Skipped", cls: "bg-[var(--surface-recessed)] text-[var(--ink-tertiary)]" },
};

const kindGlyph = (kind: WorkflowNode["kind"]) =>
    kind === "input" ? <Settings2 className="size-4" aria-hidden /> : kind === "agent" ? <Bot className="size-4" aria-hidden /> : <FileText className="size-4" aria-hidden />;

/**
 * Run states `POST /analysis/:id/resume` accepts from the UI — the run ended
 * without finishing, so its checkpoint still holds the evidence and the
 * sections already written. Anything still RUNNING answers 409 (a run parked
 * on an interrupt stays RUNNING and resumes through the decisions flow), and
 * a COMPLETED run has nothing left to write. Same words as analysisFormat's
 * dead/cancelled vocabulary, plus "paused".
 */
const RESUMABLE_STATUS = new Set([
    "error", "failed", "failure", "errored", "crashed",
    "budget_exhausted", "budget exhausted", "timeout", "timed_out", "timed out",
    "aborted", "interrupted", "stopped", "killed", "incomplete", "partial",
    "canceled", "cancelled", "paused",
]);

/** Column labels arrive data-shaped ("TICKER", "SETUP QUALITY (30%)") — the
 *  UI reads them sentence case (DESIGN.md: never full caps). Only labels
 *  that are ALL CAPS are touched; mixed-case labels pass through untouched. */
const colLabel = (s: string) =>
    s === s.toUpperCase() && /[A-Z]/.test(s)
        ? s.toLowerCase().replace(/(^|[\s(/])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
        : s;

/** A structured table (screener rows) or an object list (ranking rows). */
export function OutputTable({ output }: { output: Record<string, any> }) {
    if (Array.isArray(output?.rows) && output.rows.length) {
        if (Array.isArray(output.rows[0])) {
            const columns = (output.columns as string[]) ?? [];
            return (
                <div className="max-h-[28rem] overflow-auto rounded-[8px] border border-[var(--hairline)]">
                    <table className="w-full border-collapse font-app-body text-body-sm">
                        <thead className="sticky top-0 bg-[var(--surface-recessed)]">
                            <tr>
                                {columns.map((c) => (
                                    <th key={c} scope="col" className="px-3 py-2 text-left font-medium text-[var(--ink-secondary)]">
                                        {colLabel(c)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {(output.rows as string[][]).map((row, i) => (
                                <tr key={i} className="border-t border-[var(--hairline)]">
                                    {row.map((cell, j) => (
                                        <td key={j} className="px-3 py-2 text-[var(--ink-primary)]">
                                            {cell}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        }
        // Ranking rows: { rank, ticker, company, score, thesis } — the flow's
        // own schema, rendered as the big ranked table.
        const rows = output.rows as Record<string, any>[];
        return (
            <div className="max-h-[28rem] overflow-auto rounded-[8px] border border-[var(--hairline)]">
                <table className="w-full border-collapse font-app-body text-body-sm">
                    <thead className="sticky top-0 bg-[var(--surface-recessed)]">
                        <tr>
                            {["Rank", "Ticker", "Company", "Score", "Thesis"].map((c) => (
                                <th key={c} scope="col" className="px-3 py-2 text-left font-medium text-[var(--ink-secondary)]">
                                    {c}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((r, i) => (
                            <tr key={i} className="border-t border-[var(--hairline)]">
                                <td className="px-3 py-2 tabular-nums text-[var(--ink-secondary)]">{String(r.rank ?? i + 1)}</td>
                                <td className="px-3 py-2 font-medium text-[var(--ink-primary)]">{String(r.ticker ?? "")}</td>
                                <td className="px-3 py-2 text-[var(--ink-primary)]">{String(r.company ?? "")}</td>
                                <td className="px-3 py-2 tabular-nums text-[var(--ink-primary)]">{r.score != null ? `${r.score}/10` : "—"}</td>
                                <td className="px-3 py-2 text-[var(--ink-secondary)]">{String(r.thesis ?? "")}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        );
    }
    return <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">This step produced no table.</p>;
}

/** The rating card — the fixed structured output of flow 1's rating node. */
/** A single rating: the donut with the 0–10 score, then the reasoning. */
function RatingCard({ output }: { output: Record<string, any> }) {
    const score = Number(output?.score);
    if (!Number.isFinite(score)) return <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">No rating was produced.</p>;
    return (
        <div className="rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-recessed)] p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                <ScoreDonut score={score} />
                <div className="min-w-0 flex-1">
                    {output?.confidence && (
                        <span className="rounded-full bg-[var(--surface-floating)] px-3 py-1.5 font-app-body text-caption font-medium text-[var(--ink-secondary)]">
                            {String(output.confidence)} confidence
                        </span>
                    )}
                    {output?.rationale && (
                        <p className="mt-3 font-app-body text-body leading-[1.65] whitespace-pre-line text-[var(--ink-secondary)]">
                            {String(output.rationale)}
                        </p>
                    )}
                </div>
            </div>
        </div>
    );
}

export default function RunView() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    // Workflow runs redirect to their console above — `run`/`def` only ever
    // hold for the legacy analysis path, which rides in through `orphan`.
    const [run] = useState<FlowRun | null>(null);
    /** Legacy analysis run with no flow behind it — rendered as one node. */
    const [orphan, setOrphan] = useState<any | null>(null);
    const [def] = useState<WorkflowDef | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    /** Auto-follow the running node until the user picks one themselves. */
    const followRef = useRef(true);
    const [aborting, setAborting] = useState(false);
    const [reruning, setReruning] = useState(false);
    /** Resume (checkpoint continue) in flight. */
    const [resuming, setResuming] = useState(false);
    /** PDF export in flight + the last failure, shown under the buttons. */
    const [exportingPdf, setExportingPdf] = useState(false);
    const [pdfError, setPdfError] = useState<string | null>(null);
    /** analysisRunId → its full row (trace + report) for settled agent panels. */
    const [runRows, setRunRows] = useState<Record<string, any>>({});
    /** Agent cards — their logos ride the node headers and chips. */
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);

    useEffect(() => {
        AgentService.list()
            .then((rows) => Array.isArray(rows) && setAgents(rows))
            .catch(() => {});
    }, []);

    // ── resolution: workflow id, else analysis id (redirect / legacy) ──
    const load = useCallback(() => {
        if (!id) return;
        if (orphan) {
            AnalysisService.readAnalysis(id)
                .then((a: any) => a && setOrphan(a))
                .catch(() => {});
            return;
        }
        WorkflowService.read(id)
            .then(async (row) => {
                // Workflow runs have their own console — the full CLI display
                // (config block, live counters, log, tokens summary). Any
                // address that resolves to one lands there.
                navigate(`/workflows/run/${encodeURIComponent(row.id)}`, { replace: true });
            })
            .catch(async (e) => {
                try {
                    const a: any = await AnalysisService.readAnalysis(id);
                    if (a?.workflow_run_id) {
                        navigate(`/research/${a.workflow_run_id}`, { replace: true });
                        return;
                    }
                    if (a) setOrphan(a);
                    else setError(e?.response?.data?.error || "Couldn’t load this run.");
                } catch {
                    setError(e?.response?.data?.error || "Couldn’t load this run.");
                }
            });
    }, [id, orphan, navigate]);

    useEffect(() => {
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    // Legacy run: its own def/step/status, so every panel path below is shared.
    const view = useMemo(() => {
        if (orphan) {
            // Anything the server can still move reads as running — a queued
            // health check must not render as failed just because it hasn't
            // picked up a worker yet.
            const status =
                orphan.status === "COMPLETED"
                    ? "COMPLETED"
                    : isOngoingStatus(orphan.status)
                      ? "RUNNING"
                      : "FAILED";
            const stepStatus = status === "COMPLETED" ? "DONE" : status === "RUNNING" ? "RUNNING" : "ERROR";
            const odef: WorkflowDef = {
                slug: "run",
                name: orphan.share_name || orphan.symbol || "Run",
                nodes: [{ id: "run", kind: "agent", label: orphan.agent_name || "Agent", config: {} }],
            };
            const ostep: WorkflowStep = {
                id: "run",
                seq: 1,
                node_id: "run",
                kind: "agent",
                label: orphan.agent_name || "Agent",
                status: stepStatus,
                entity: orphan.symbol ?? null,
                analysis_run_id: orphan.id,
                output: null,
                error: orphan.error ?? null,
                started_at: orphan.started_at ?? null,
                finished_at: orphan.updated_at ?? null,
            };
            const orun: FlowRun = {
                id: orphan.id,
                workflow_slug: "run",
                name: odef.name,
                status,
                trigger: "manual",
                total_steps: 1,
                error: orphan.error ?? null,
                created_at: orphan.created_at,
                started_at: orphan.started_at ?? null,
                finished_at: isOngoingStatus(orphan.status) ? null : orphan.updated_at ?? null,
                tokens: { tokens_in: orphan.tokens_in ?? 0, tokens_out: orphan.tokens_out ?? 0, runs: 1 },
                steps: [ostep],
            };
            return { def: odef, run: orun, steps: [ostep] };
        }
        if (!run || !def) return null;
        return { def, run, steps: run.steps ?? [] };
    }, [orphan, run, def]);

    // ── live polling while the run moves ──
    const ongoing = !!view && isOngoingStatus(view.run.status);
    useEffect(() => {
        if (!ongoing) return;
        const t = setInterval(load, 4_000);
        return () => clearInterval(t);
    }, [ongoing, load]);

    // ── node states, wearing the run's real logos ──
    const diagramNodes = useMemo<DiagramNode[]>(() => {
        if (!view) return [];
        const cardFor = (id: unknown) => agents.find((a) => a.id === String(id ?? "")) ?? null;
        /** An entity key that isn't a taxonomy group reads as a ticker. */
        const entityMark = (key: string, size: number) =>
            key && !key.includes(":") ? <TickerLogo symbol={key} size={size} /> : <GroupMark size={size} />;
        return view.def.nodes.map((n) => {
            const rows = rowsOf(view.steps, n.id);
            const state = stateOf(rows, view.run.status);
            const first = rows[0];
            const chips: DiagramNode["chips"] = [];
            let icon: DiagramNode["icon"];
            if (n.kind === "input") {
                const cfg = { ...(n.config ?? {}), ...(first?.config ?? {}) } as Record<string, any>;
                const target = String(cfg.group || cfg.symbol || "");
                if (target) {
                    icon = entityMark(target, 22);
                    chips.push({ icon: entityMark(target, 13), label: String(cfg.name || target) });
                }
                if (cfg.model) chips.push({ icon: <ModelLogo model={String(cfg.model)} size={13} />, label: String(cfg.model) });
                if (cfg.maxSteps) chips.push({ label: `${Number(cfg.maxSteps).toLocaleString("en-US")} model rounds` });
            } else if (n.kind === "agent") {
                const cfg = { ...(n.config ?? {}), ...(first?.config ?? {}) } as Record<string, any>;
                const card = cardFor(cfg.agent);
                const who = first?.agent_name || card?.name || cfg.agent;
                if (who) {
                    icon = <AgentIcon name={String(who)} icon={card?.icon} size={22} />;
                    chips.push({ icon: <AgentIcon name={String(who)} icon={card?.icon} size={13} />, label: String(who) });
                }
                // Each fanned entity gets its own mark beside its name.
                const seen = new Set<string>();
                for (const r of rows) {
                    const label = String(r.share_name || r.entity || "");
                    if (!label || seen.has(label)) continue;
                    seen.add(label);
                    if (seen.size > 4) break;
                    chips.push({ icon: entityMark(String(r.entity || ""), 13), label });
                }
                if (cfg.model) chips.push({ icon: <ModelLogo model={String(cfg.model)} size={13} />, label: String(cfg.model) });
            } else {
                const fmt = String((first?.config as any)?.format ?? (n.config as any)?.format ?? "");
                icon =
                    fmt === "rating" ? (
                        <Star className="size-5" aria-hidden />
                    ) : fmt === "report" ? (
                        <FileText className="size-5" aria-hidden />
                    ) : (
                        <Table2 className="size-5" aria-hidden />
                    );
                chips.push({
                    icon: fmt === "rating" ? <Star className="size-3.5" aria-hidden /> : fmt === "report" ? <FileText className="size-3.5" aria-hidden /> : <Table2 className="size-3.5" aria-hidden />,
                    label:
                        fmt === "report"
                            ? "Markdown report"
                            : fmt === "rating"
                                ? "Structured rating"
                                : fmt === "ranking"
                                    ? "Ranked table"
                                    : fmt === "screener-table"
                                        ? (n.config as any)?.card_kind === "sector"
                                            ? "Sector table"
                                            : "Stock table"
                                        : fmt || "Output",
                });
            }
            // The node's clock: earliest start over its rows, latest finish.
            // Null while the step runs (the counter keeps ticking) and null
            // for the input step — it configures, it doesn't run.
            const starts = rows.map((r) => r.started_at).filter(Boolean).sort() as string[];
            const ends = rows.map((r) => r.finished_at).filter(Boolean).sort() as string[];
            const startedAt = n.kind === "input" || !starts.length ? null : starts[0];
            const finishedAt = n.kind === "input" || state === "running" || !ends.length ? null : ends[ends.length - 1];
            return {
                id: n.id,
                kind: n.kind,
                label: n.label || (n.kind === "input" ? "Input" : n.kind === "agent" ? "Agent" : "Output"),
                after: n.after,
                state,
                chips,
                icon,
                startedAt,
                finishedAt,
            };
        });
    }, [view, agents]);

    // ── selection: follow the running node, else the latest touched one ──
    const runningId = diagramNodes.find((n) => n.state === "running")?.id ?? null;
    useEffect(() => {
        if (!view) return;
        if (followRef.current && runningId) {
            setSelected(runningId);
            return;
        }
        if (!selected) {
            setSelected(view.steps.length ? view.steps[view.steps.length - 1].node_id : (view.def.nodes[0]?.id ?? null));
        }
    }, [view, runningId, selected]);

    const select = useCallback((nodeId: string) => {
        followRef.current = false;
        setSelected(nodeId);
    }, []);

    // ── the selected node's primary row (first of its rows) ──
    const selectedNode = view?.def.nodes.find((n) => n.id === selected) ?? null;
    const selectedRows = view && selected ? rowsOf(view.steps, selected) : [];
    const primaryRow = selectedRows[0] ?? null;

    // The selected agent row's full run (trace + report) — settled runs only;
    // live rows stream through the SSE url instead.
    const primaryActive =
        !!primaryRow && (primaryRow.status === "RUNNING" || ["RUNNING", "PENDING", "PROCESSING"].includes((primaryRow.run_status ?? "").toUpperCase()));
    const primaryRunId = primaryRow?.analysis_run_id ?? null;
    useEffect(() => {
        if (!primaryRunId || primaryActive || runRows[primaryRunId]) return;
        let alive = true;
        AnalysisService.readAnalysis(primaryRunId)
            .then((r: any) => {
                if (alive && r) setRunRows((prev) => ({ ...prev, [primaryRunId]: r }));
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [primaryRunId, primaryActive, runRows]);
    const primaryRun = primaryRunId ? runRows[primaryRunId] : null;

    /** The analysis run whose report is on screen — the orphan itself, or
     *  the selected agent step's run — and only once that row has landed
     *  with a report on it: that is the row `GET /analysis/:id/pdf` renders.
     *  The orphan's own payload counts too, so the head does not wait on the
     *  node panel's second fetch of the same row. */
    const reportRunId = primaryRunId && (primaryRun?.report || orphan?.report) ? primaryRunId : null;

    /** A run that ended without finishing can be continued from its
     *  checkpoint (`POST /analysis/:id/resume`). Analysis runs only — a flow
     *  row has no resume endpoint; its agent runs resume individually. */
    const canResume =
        !!orphan && RESUMABLE_STATUS.has(String(orphan.status ?? "").trim().toLowerCase());

    // An output node's INPUT = its parent agent's final message — fetched the
    // same way, so "what went in" sits beside "what came out".
    const parentId = selectedNode?.after?.[0] ?? null;
    const parentRow = parentId && view ? rowsOf(view.steps, parentId)[0] ?? null : null;
    const parentRunId = parentRow?.analysis_run_id ?? null;
    useEffect(() => {
        if (!parentRunId || runRows[parentRunId]) return;
        let alive = true;
        AnalysisService.readAnalysis(parentRunId)
            .then((r: any) => {
                if (alive && r) setRunRows((prev) => ({ ...prev, [parentRunId]: r }));
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [parentRunId, runRows]);
    const parentRun = parentRunId ? runRows[parentRunId] : null;

    const abort = async () => {
        if (!id) return;
        setAborting(true);
        try {
            // An orphan is an analysis run with no workflow row behind it
            // (a portfolio health check, a card run): it stops through the
            // analysis endpoint, which is the one that owns it.
            if (orphan) await AnalysisService.cancelAnalysis(id);
            else await WorkflowService.abort(id);
            toaster.create({ title: "Run stopped", description: "Finished steps and reports are kept.", type: "info" });
            load();
        } catch (e: any) {
            toaster.create({ title: "Couldn’t stop the run", description: e?.message || "Try again.", type: "error" });
        } finally {
            setAborting(false);
        }
    };

    if (error) {
        return (
            <div className="min-h-full bg-[var(--surface-canvas)] pt-8 pb-16 text-[var(--ink-primary)]">
                <Link to="/research" className="mb-4 inline-flex items-center gap-1.5 text-body-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
                    <ArrowLeft size={14} aria-hidden /> Past research
                </Link>
                <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 text-body text-[var(--ink-tertiary)]">{error}</div>
            </div>
        );
    }

    if (!view) {
        return (
            <div className="min-h-full bg-[var(--surface-canvas)] pt-8 pb-16 text-[var(--ink-primary)]">
                <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-6 text-body text-[var(--ink-tertiary)]">Loading run…</div>
            </div>
        );
    }

    const { run: rr, steps, def: ndef } = view;

    /** Re-fire this run with the same picks: the run's own persisted config
     *  when it carries one, else recovered from the step rows (a skipped
     *  step never saw the run's knobs — borrow them from one that ran). */
    const rerun = async () => {
        if (!id || reruning) return;
        setReruning(true);
        try {
            if (orphan) {
                const next = await AnalysisService.rerunAnalysis(id);
                navigate(`/research/${next.id}`);
                return;
            }
            let cfg: Record<string, Record<string, unknown>> | null =
                rr.context && Object.keys(rr.context).length ? rr.context : null;
            if (!cfg) {
                cfg = {};
                const kinds: Record<string, string> = {};
                for (const s of steps) {
                    if (!cfg[s.node_id] && s.config && Object.keys(s.config).length) cfg[s.node_id] = { ...s.config };
                    kinds[s.node_id] = s.kind;
                }
                const donor = steps.find((s) => s.config?.model)?.config;
                if (donor) {
                    for (const [nid, c] of Object.entries(cfg)) {
                        if (kinds[nid] !== "agent") continue;
                        for (const k of ["model", "mcp", "yahoo", "maxSteps"] as const) {
                            if (c[k] === undefined && donor[k] !== undefined) c[k] = donor[k];
                        }
                    }
                }
            }
            const next = await WorkflowService.run(rr.workflow_slug, cfg);
            navigate(`/research/${next.id}`);
        } catch (e: any) {
            toaster.create({ title: "Couldn’t rerun", description: e?.message || "Try again.", type: "error" });
        } finally {
            setReruning(false);
        }
    };

    /** Continue a run that died or was stopped: same checkpoint, one bounded
     *  "write the report now" round — evidence already gathered is kept. The
     *  row flips to RUNNING, so `load()` hands the page back to its polling
     *  loop and the status chip follows it to the finish. */
    const resume = async () => {
        if (!orphan || resuming) return;
        setResuming(true);
        try {
            await AnalysisService.resumeAnalysis(String(orphan.id));
            toaster.create({
                title: "Resuming the run",
                description: "It picks up from its checkpoint — everything written so far is kept.",
                type: "info",
            });
            load();
        } catch (e: any) {
            toaster.create({
                title: "Couldn’t resume the run",
                description: e?.response?.data?.error || e?.message || "Try again.",
                type: "error",
            });
        } finally {
            setResuming(false);
        }
    };

    /** Server-rendered PDF of the report above — GET /analysis/:id/pdf, which
     *  is Bearer-authed, so the blob has to come back through AnalysisService
     *  (the request interceptor attaches the token) instead of an <a href>. */
    const exportPdf = async () => {
        if (!reportRunId || exportingPdf) return;
        setExportingPdf(true);
        setPdfError(null);
        try {
            await AnalysisService.exportPdf(
                reportRunId,
                primaryRun?.share_name || primaryRun?.symbol || rr.name || undefined,
            );
        } catch (e: any) {
            setPdfError(e?.message || "The PDF could not be exported — try again.");
        } finally {
            setExportingPdf(false);
        }
    };

    const doneCount = steps.filter((s) => s.status === "DONE").length;
    const errorCount = steps.filter((s) => s.status === "ERROR" && !(s.error ?? "").startsWith("Skipped")).length;
    const tokens = rr.tokens;

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pt-8 pb-16 text-[var(--ink-primary)]">
            <Link
                to="/research"
                className="inline-flex items-center gap-1.5 font-app-body text-body-sm font-normal text-[var(--ink-secondary)] underline-offset-4 transition-colors hover:text-[var(--ink-primary)]"
            >
                <ArrowLeft size={14} aria-hidden /> Past research
            </Link>

            {/* Head — the flow's name, its state, its collective cost. */}
            <div className="mt-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="font-[family-name:var(--font-body)] text-[32px] leading-tight font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                            {rr.name || rr.workflow_slug}
                        </h1>
                        <StatusTag status={rr.status} />
                    </div>
                    <p className="mt-2.5 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                        {doneCount} of {ndef.nodes.length} steps
                        {errorCount ? ` · ${errorCount} failed` : ""} · started {stamp(rr.started_at || rr.created_at)}
                        {rr.started_at && rr.finished_at ? ` · ${dur(rr.started_at, rr.finished_at)}` : ""}
                        {tokens && (tokens.tokens_in || tokens.tokens_out)
                            ? ` · ${fmtTokens(tokens.tokens_in)} in / ${fmtTokens(tokens.tokens_out)} out tokens`
                            : ""}
                        {rr.error ? ` · ${rr.error}` : ""}
                    </p>
                </div>
                <div className="mt-1 flex shrink-0 flex-col items-end gap-1.5">
                    <div className="flex items-center gap-2">
                        {/* DESIGN.md button anatomy — 28px canvas height, 0 13px,
                            radius 6px, 6px gap, 0.8rem sentence-case label, a 14px
                            leading icon, no border. Stop = light, Rerun = med. */}
                        <button
                            type="button"
                            onClick={() => void abort()}
                            disabled={!ongoing || aborting}
                            data-testid="run-stop"
                            title={ongoing ? "Stop this run" : "This run has already finished"}
                            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-[13px] font-app-body text-[0.8rem] leading-none font-normal whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                            style={{ background: "var(--btn-light-bg)", color: ongoing ? "var(--signal-negative-text)" : "var(--btn-light-ink)" }}
                        >
                            <Square size={14} fill="currentColor" aria-hidden />
                            {aborting ? "Stopping…" : "Stop"}
                        </button>
                        <button
                            type="button"
                            onClick={() => void rerun()}
                            disabled={ongoing || reruning}
                            data-testid="run-rerun"
                            title={ongoing ? "Available once the run finishes" : "Start this run again with the same settings"}
                            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-[13px] font-app-body text-[0.8rem] leading-none font-normal whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                            style={{ background: "var(--btn-med-bg)", color: "var(--btn-med-ink)" }}
                        >
                            <RotateCw size={14} aria-hidden />
                            {reruning ? "Starting…" : "Rerun"}
                        </button>
                        {/* Resume — only where the checkpoint still holds an
                            unfinished run (see RESUMABLE_STATUS): it continues
                            the SAME run, while Rerun starts a fresh one. */}
                        {canResume && (
                            <button
                                type="button"
                                onClick={() => void resume()}
                                disabled={resuming}
                                aria-busy={resuming}
                                data-testid="run-resume"
                                title="Continue this run from its checkpoint — everything written so far is kept"
                                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-[13px] font-app-body text-[0.8rem] leading-none font-normal whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                                style={{ background: "var(--btn-light-bg)", color: "var(--btn-light-ink)" }}
                            >
                                {resuming ? (
                                    <Loader2 size={14} className="animate-spin" aria-hidden />
                                ) : (
                                    <Play size={14} aria-hidden />
                                )}
                                {resuming ? "Resuming…" : "Resume"}
                            </button>
                        )}
                        {/* Export PDF — only once a report has actually landed
                            for this view's run; the route 409s without one. */}
                        {reportRunId && (
                            <button
                                type="button"
                                onClick={() => void exportPdf()}
                                disabled={exportingPdf}
                                aria-busy={exportingPdf}
                                data-testid="run-export-pdf"
                                title="Download this run's report as a PDF"
                                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-[13px] font-app-body text-[0.8rem] leading-none font-normal whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                                style={{ background: "var(--btn-med-bg)", color: "var(--btn-med-ink)" }}
                            >
                                {exportingPdf ? (
                                    <Loader2 size={14} className="animate-spin" aria-hidden />
                                ) : (
                                    <FileDown size={14} aria-hidden />
                                )}
                                {exportingPdf ? "Exporting…" : "Export PDF"}
                            </button>
                        )}
                    </div>
                    {/* A failed export stays on screen (role=alert announces
                        it) instead of vanishing with the toast. */}
                    {pdfError && (
                        <p
                            role="alert"
                            className="max-w-[26rem] text-right font-app-body text-caption leading-snug text-[var(--signal-negative-text)]"
                        >
                            {pdfError}
                        </p>
                    )}
                </div>
            </div>

            {/* Two cards, one below the other — the flow on top, the
                selected node's detail beneath it. Full width each, with
                real breathing room between them. */}
            <div className="mt-6 flex flex-col gap-8">
                {/* The flow: fixed status nodes, click to inspect. */}
                <CollapsibleCard
                    header={
                        <span className="font-[family-name:var(--font-body)] text-[21px] leading-snug font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                            Flow
                        </span>
                    }
                    headerClass="px-4 pt-6 pb-3 sm:px-8"
                    bodyClass="px-4 pb-8 sm:px-8"
                >
                    <FlowDiagram nodes={diagramNodes} selectedId={selected} onSelect={select} />
                </CollapsibleCard>

                {/* The detail: the selected node's working history + output. */}
                <aside className="w-full" aria-label="Node detail">
                    {selectedNode && primaryRow ? (
                        <NodePanel
                            node={selectedNode}
                            rows={selectedRows}
                            row={primaryRow}
                            state={stateOf(selectedRows, rr.status)}
                            active={primaryActive}
                            runRow={primaryRun}
                            parentLabel={parentId ? ndef.nodes.find((n) => n.id === parentId)?.label ?? null : null}
                            parentMarkdown={parentRun?.report?.markdown ?? null}
                            ongoing={ongoing}
                        />
                    ) : selectedNode && !primaryRow ? (
                        <CollapsibleCard header={<PanelHead node={selectedNode} state={stateOf([], rr.status)} />}>
                            <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">
                                {stateOf([], rr.status) === "pending"
                                    ? "This step hasn’t started yet — its working history appears here as soon as it runs."
                                    : "This step never ran."}
                            </p>
                        </CollapsibleCard>
                    ) : (
                        <CollapsibleCard
                            header={
                                <span className="font-[family-name:var(--font-body)] text-[21px] leading-snug font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                                    Node detail
                                </span>
                            }
                        >
                            <p className="text-body text-[var(--ink-tertiary)]">
                                Select a node to see its working history and output.
                            </p>
                        </CollapsibleCard>
                    )}
                </aside>
            </div>
        </div>
    );
}

/** One result card that folds — see the shared component. */
function PanelHead({ node, state }: { node: WorkflowNode; state: NodeState }) {
    const pill = STATE_PILL[state];
    return (
        <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2.5">
                <span className="shrink-0 text-[var(--ink-tertiary)]">{kindGlyph(node.kind)}</span>
                <span className="min-w-0 truncate font-[family-name:var(--font-body)] text-[21px] leading-snug font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                    {node.label || node.id}
                </span>
            </span>
            <span className={cn("shrink-0 rounded-full px-2.5 py-1 font-app-body text-caption font-medium leading-none", pill.cls)}>{pill.label}</span>
        </div>
    );
}

/** The panel body: working history above, output below — for both node kinds. */
function NodePanel({
    node,
    rows,
    row,
    state,
    active,
    runRow,
    parentLabel,
    parentMarkdown,
    ongoing,
}: {
    node: WorkflowNode;
    rows: WorkflowStep[];
    row: WorkflowStep;
    state: NodeState;
    active: boolean;
    runRow: any | null;
    parentLabel: string | null;
    parentMarkdown: string | null;
    ongoing: boolean;
}) {
    const isAgent = node.kind === "agent";
    const format = String((row.config as any)?.format ?? (node.config as any)?.format ?? "");
    const output = (row.output ?? {}) as Record<string, any>;

    // The output node's input: the parent agent's final message.
    const inputMarkdown = node.kind === "output" ? parentMarkdown : null;
    // The agent node's output: its final message (report field).
    const agentMarkdown = runRow?.report?.markdown ?? null;

    let outputBody: ReactNode = null;
    if (node.kind === "output") {
        if (row.status !== "DONE") {
            outputBody = (
                <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">
                    {row.status === "ERROR" ? row.error || "This step failed." : ongoing ? "Waiting on the step before it…" : "This step produced no output."}
                </p>
            );
        } else if (format === "report" && output.markdown) {
            outputBody = <ReportMarkdown markdown={String(output.markdown)} />;
        } else if (format === "rating") {
            outputBody = <RatingCard output={output} />;
        } else if (output.rows || output.columns) {
            outputBody = <OutputTable output={output} />;
        } else if (output.title) {
            outputBody = (
                <div className="rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-recessed)] px-4 py-3">
                    <p className="font-app-body text-body font-medium text-[var(--ink-primary)]">{String(output.title)}</p>
                    {output.one_liner && <p className="mt-1 font-app-body text-body-sm leading-[1.5] text-[var(--ink-tertiary)]">{String(output.one_liner)}</p>}
                </div>
            );
        } else {
            outputBody = <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">This step produced no output.</p>;
        }
    } else if (row.status === "ERROR") {
        outputBody = <p className="font-app-body text-body-sm text-[var(--signal-negative-text)]">{row.error || "This step failed."}</p>;
    } else if (agentMarkdown) {
        outputBody = <ReportMarkdown markdown={agentMarkdown} />;
    } else if (active) {
        outputBody = <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">The final output lands here when the agent finishes.</p>;
    } else {
        outputBody = <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">No output was produced.</p>;
    }

    return (
        <CollapsibleCard header={<PanelHead node={node} state={state} />} bodyClass="flex flex-col gap-5 px-5 pb-5">
            {/* Multi-entity rows (a fanned group): which entity each run was. */}
            {rows.length > 1 && (
                <ul className="flex flex-wrap gap-1.5">
                    {rows.map((r) => (
                        <li
                            key={r.id}
                            className={cn(
                                "rounded-full px-2.5 py-1 font-app-body text-caption leading-none",
                                r.id === row.id ? "bg-[var(--surface-raised)] text-[var(--ink-primary)]" : "bg-[var(--surface-recessed)] text-[var(--ink-tertiary)]",
                            )}
                        >
                            {r.share_name || r.entity || "run"}
                            {r.status === "DONE" ? " ✓" : r.status === "ERROR" ? " ✗" : " …"}
                        </li>
                    ))}
                </ul>
            )}

            {/* Working history: the agent's reasoning, tool calls and
                intermediate results — live over SSE while it runs, replayed
                from the persisted trace after. Output nodes have no loop to
                stream, so they show their input below instead. */}
            {isAgent && (active || runRow?.trace?.length || row.status === "RUNNING") ? (
                <div className="min-w-0">
                    <h3 className="mb-2 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Working</h3>
                    <AgentActivity
                        showIdentity={false}
                        events={runRow?.trace ?? []}
                        streamUrl={active && row.analysis_run_id ? `/analysis/${row.analysis_run_id}/stream` : undefined}
                        startedAt={row.started_at ? +new Date(row.started_at) : undefined}
                        active={active}
                        maxHeight={360}
                    />
                </div>
            ) : null}
            {isAgent && !active && !runRow?.trace?.length && row.status !== "RUNNING" && (
                <div>
                    <h3 className="mb-2 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Working</h3>
                    <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">
                        {row.status === "DONE" ? "The working history for this step was not kept." : "Nothing has run yet."}
                    </p>
                </div>
            )}

            {/* The output node's input: what the upstream agent delivered. */}
            {node.kind === "output" && (
                <details className="group">
                    <summary className="cursor-pointer list-none font-app-body text-caption font-normal text-[var(--ink-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]">
                        Input{parentLabel ? ` from ${parentLabel}` : ""} ▸
                    </summary>
                    <div className="mt-2.5 max-h-72 overflow-auto rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-recessed)] p-4">
                        {inputMarkdown ? (
                            <ReportMarkdown markdown={inputMarkdown} />
                        ) : (
                            <p className="font-app-body text-body-sm text-[var(--ink-tertiary)]">The upstream output is still being produced…</p>
                        )}
                    </div>
                </details>
            )}

            {/* Output: the node's deliverable — report, rating, table, analysis. */}
            <div className="min-w-0">
                <h3 className="mb-2.5 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">Output</h3>
                <div className="min-w-0">{outputBody}</div>
            </div>

            {/* The run behind this step — model, tokens, open the raw run. */}
            {runRow && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[var(--hairline)] pt-3.5 font-app-body text-caption text-[var(--ink-tertiary)]">
                    {runRow.model && <span>{runRow.model}</span>}
                    {(runRow.tokens_in || runRow.tokens_out) && (
                        <span className="tabular-nums">
                            {fmtTokens(runRow.tokens_in ?? 0)} in / {fmtTokens(runRow.tokens_out ?? 0)} out tokens
                        </span>
                    )}
                    {row.analysis_run_id && (
                        <Link
                            to={`/research/${row.analysis_run_id}`}
                            className="text-[var(--accent-primary)] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                        >
                            Raw run
                        </Link>
                    )}
                </div>
            )}
        </CollapsibleCard>
    );
}
