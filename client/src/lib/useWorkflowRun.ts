/**
 * The workflow run's live state — the console's data layer. One hook owns
 * everything the CLI's main() owns: the run row + definition, per-node
 * statuses and timings, per-node token/step/budget usage, the activity log,
 * and each node's artifact content. Trace events arrive over SSE (with the
 * persisted trace replayed first); the run row is polled while it moves, so
 * a dropped stream never leaves the page stale.
 *
 * Usage events are cumulative per node — `lastIn/lastOut` turn them into
 * per-node deltas, exactly like the CLI's nodeStats buckets. Events are
 * deduped on seq+ts+type+node, so a reconnect's replay never double-counts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { WorkflowService, type WorkflowDef, type WorkflowRun, type WorkflowStep } from "@/db";
import { useSseTrace } from "./useSseTrace";
import { fetchArtifact, type WfStreamEvent } from "./workflowRun";

/** One node's burned tokens and budget — the CLI's NodeStat, minus the
 *  wall clock (the step row's started/finished carry that). */
export interface NodeUsage {
    in: number;
    out: number;
    lastIn: number;
    lastOut: number;
    steps: number;
    maxSteps?: number;
    maxMs?: number;
}

/** One activity-log line — the CLI's formatted trace output, pre-truncated
 *  to the same budgets (args 100, thoughts 100, error results 140). */
export interface LogLine {
    key: string;
    at: number;
    node?: string;
    kind: "call" | "result" | "log" | "thought" | "budget";
    text: string;
    detail?: string;
    error?: boolean;
}

export interface WfArtifact {
    kind: string;
    title: string;
    content: string;
}

export type WfRunRow = WorkflowRun & { steps: WorkflowStep[] };

const LOG_CAP = 600;
const TERMINAL = new Set(["COMPLETED", "FAILED", "ABORTED", "CANCELED", "CANCELLED"]);

const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

/** Args as display text — epoch period bounds shown as yyyy-mm-dd, the
 *  same conversion the CLI's fmtArgs does. */
function fmtArgs(args: unknown): string {
    let s = "";
    try {
        s = JSON.stringify(args) ?? "undefined";
    } catch {
        s = String(args);
    }
    return trunc(
        s.replace(/"(period[12])":\s*(\d{10,13})/g, (_m, k: string, n: string) => {
            const ms = n.length > 10 ? Number(n) : Number(n) * 1000;
            return `"${k}":"${new Date(ms).toISOString().slice(0, 10)}"`;
        }),
        100,
    );
}

/** Tools return errors as text with status ok — surface them anyway. */
function looksLikeError(s: string): boolean {
    return /^([A-Za-z]*Error\b:|Yahoo screener \d{3}:|Failed\b|Invalid\b)/.test(s.trim());
}

export function useWorkflowRun(runId: string | undefined) {
    const [run, setRun] = useState<WfRunRow | null>(null);
    const [def, setDef] = useState<WorkflowDef | null>(null);
    const [steps, setSteps] = useState<WorkflowStep[]>([]);
    const [usage, setUsage] = useState<Record<string, NodeUsage>>({});
    const [log, setLog] = useState<LogLine[]>([]);
    const [artifacts, setArtifacts] = useState<Record<string, WfArtifact>>({});
    const [status, setStatus] = useState<string>("QUEUED");
    const [error, setError] = useState<string | null>(null);
    const [connected, setConnected] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    /** The context-window meter: latest call's input, the run's peak, and
     *  the selected model's real window (the budget event's denominator). */
    const [ctx, setCtx] = useState({ last: 0, peak: 0, limit: 0 });

    /** seq:ts:type:node — replay-safe identity for one event. */
    const seenRef = useRef<Set<string>>(new Set());
    /** Nodes whose artifact content is already fetched (or being fetched). */
    const fetchedRef = useRef<Set<string>>(new Set());

    const ongoing = !TERMINAL.has(String(status).toUpperCase());

    // A new run id starts from zero — log, usage and artifacts belong to the
    // previous run until this one's own events arrive.
    useEffect(() => {
        setRun(null);
        setDef(null);
        setSteps([]);
        setUsage({});
        setLog([]);
        setArtifacts({});
        setStatus("QUEUED");
        setError(null);
        setLoadError(null);
        setCtx({ last: 0, peak: 0, limit: 0 });
        seenRef.current.clear();
        fetchedRef.current.clear();
    }, [runId]);

    // ── the run row: steps, status, definition ──────────────────────────
    const load = useCallback(async () => {
        if (!runId) return;
        try {
            const row = await WorkflowService.read(runId);
            setRun(row);
            setSteps(Array.isArray(row.steps) ? row.steps : []);
            setStatus(row.status);
            setError(row.error ?? null);
            setLoadError(null);
            const d = await WorkflowService.get(row.workflow_slug).catch(() => null);
            if (d) setDef(d);
        } catch (e: any) {
            setLoadError(e?.response?.data?.error || e?.message || "Couldn’t load this run.");
        }
    }, [runId]);

    useEffect(() => {
        void load();
    }, [load]);

    // Poll while the run moves — the belt to the stream's suspenders.
    useEffect(() => {
        if (!runId || !ongoing) return;
        const t = setInterval(() => void load(), 4_000);
        return () => clearInterval(t);
    }, [runId, ongoing, load]);

    // ── artifacts: a finished node's content, fetched once ──────────────
    const ensureArtifact = useCallback(
        (nodeId: string, output: Record<string, unknown> | null | undefined) => {
            const kind = String(output?.kind ?? "");
            if (!runId || !nodeId || !["report", "table", "rating", "ratings"].includes(kind)) return;
            if (fetchedRef.current.has(nodeId)) return;
            fetchedRef.current.add(nodeId);
            const title = String(output?.title ?? nodeId);
            fetchArtifact(runId, nodeId, kind)
                .then((content) => setArtifacts((prev) => ({ ...prev, [nodeId]: { kind, title, content } })))
                .catch(() => fetchedRef.current.delete(nodeId)); // retry on the next pass
        },
        [runId],
    );

    useEffect(() => {
        for (const s of steps) {
            if (String(s.status).toUpperCase() === "DONE") ensureArtifact(s.node_id, s.output);
        }
    }, [steps, ensureArtifact]);

    // ── the stream ──────────────────────────────────────────────────────
    const handleEvent = useCallback(
        (raw: unknown) => {
            const ev = raw as WfStreamEvent;
            if (!ev || typeof ev.type !== "string") return;
            const key = `${ev.seq}:${ev.ts}:${ev.type}:${(ev as { node?: string }).node ?? ""}`;
            if (seenRef.current.has(key)) return;
            seenRef.current.add(key);

            if (ev.type === "step") {
                const s = ev as Extract<WfStreamEvent, { type: "step" }>;
                const now = new Date(s.ts).toISOString();
                setSteps((prev) => {
                    const i = prev.findIndex((r) => r.node_id === s.node);
                    const base: WorkflowStep =
                        i >= 0
                            ? prev[i]
                            : {
                                  id: `${s.node}-live`,
                                  seq: prev.length + 1,
                                  node_id: s.node,
                                  kind: "agent",
                                  label: s.node,
                                  status: "RUNNING",
                                  entity: null,
                                  analysis_run_id: null,
                                  output: null,
                                  error: null,
                                  started_at: now,
                                  finished_at: null,
                              };
                    const next: WorkflowStep =
                        s.status === "RUNNING"
                            ? { ...base, status: "RUNNING", started_at: now, finished_at: null, error: null }
                            : s.status === "DONE"
                              ? { ...base, status: "DONE", finished_at: now, output: (s.output as WorkflowStep["output"]) ?? base.output }
                              : { ...base, status: "ERROR", finished_at: now, error: s.error ?? "This step failed." };
                    const copy = prev.slice();
                    if (i >= 0) copy[i] = next;
                    else copy.push(next);
                    return copy;
                });
                if (s.status === "DONE") ensureArtifact(s.node, (s.output as Record<string, unknown>) ?? null);
                if (s.status === "ERROR" && s.error) {
                    setLog((prev) =>
                        prev.slice(-(LOG_CAP - 1)).concat({
                            key,
                            at: s.ts,
                            node: s.node,
                            kind: "log",
                            text: s.error ?? "This step failed.",
                            error: true,
                        }),
                    );
                }
                return;
            }

            if (ev.type === "run_status") {
                const s = ev as Extract<WfStreamEvent, { type: "run_status" }>;
                setStatus(s.status);
                if (s.error) setError(s.error);
                return;
            }

            if (ev.type === "usage") {
                const u = ev as Extract<WfStreamEvent, { type: "usage" }>;
                const node = u.node ?? "";
                setCtx((c) => ({ last: u.lastInput, peak: Math.max(c.peak, u.peakInput), limit: c.limit }));
                setUsage((prev) => {
                    const cur = prev[node] ?? { in: 0, out: 0, lastIn: 0, lastOut: 0, steps: 0 };
                    const dIn = Math.max(0, u.tokensIn - cur.lastIn);
                    const dOut = Math.max(0, u.tokensOut - cur.lastOut);
                    return {
                        ...prev,
                        [node]: {
                            ...cur,
                            in: cur.in + dIn,
                            out: cur.out + dOut,
                            lastIn: u.tokensIn,
                            lastOut: u.tokensOut,
                            steps: u.steps,
                        },
                    };
                });
                return;
            }

            if (ev.type === "budget") {
                const b = ev as Extract<WfStreamEvent, { type: "budget" }>;
                const node = b.node ?? "";
                if (b.contextLimit) setCtx((c) => ({ ...c, limit: b.contextLimit! }));
                setUsage((prev) => {
                    const cur = prev[node] ?? { in: 0, out: 0, lastIn: 0, lastOut: 0, steps: 0 };
                    return {
                        ...prev,
                        [node]: { ...cur, maxSteps: b.maxSteps, ...(b.maxMs ? { maxMs: b.maxMs } : {}) },
                    };
                });
                setLog((prev) =>
                    prev.slice(-(LOG_CAP - 1)).concat({
                        key,
                        at: b.ts,
                        node,
                        kind: "budget",
                        text: `budget: ${b.maxSteps} steps${b.maxMs ? ` · ${Math.round(b.maxMs / 60_000)}m` : ""}`,
                    }),
                );
                return;
            }

            if (ev.type === "tool_call") {
                const c = ev as Extract<WfStreamEvent, { type: "tool_call" }>;
                setLog((prev) =>
                    prev.slice(-(LOG_CAP - 1)).concat({ key, at: c.ts, node: c.node, kind: "call", text: c.tool, detail: fmtArgs(c.args) }),
                );
                return;
            }

            if (ev.type === "tool_result") {
                const r = ev as Extract<WfStreamEvent, { type: "tool_result" }>;
                const ok = r.status === "ok";
                let detail = ok ? `${r.durationMs}ms` : "ERR";
                let bad = !ok;
                if (ok && typeof r.result === "string" && looksLikeError(r.result)) {
                    detail = trunc(r.result.replace(/\s+/g, " "), 140);
                    bad = true;
                } else if (!ok && r.summary) {
                    detail += ` ${trunc(String(r.summary).replace(/\s+/g, " "), 120)}`;
                }
                setLog((prev) => prev.slice(-(LOG_CAP - 1)).concat({ key, at: r.ts, node: r.node, kind: "result", text: r.tool, detail, error: bad }));
                return;
            }

            if (ev.type === "log") {
                const l = ev as Extract<WfStreamEvent, { type: "log" }>;
                setLog((prev) => prev.slice(-(LOG_CAP - 1)).concat({ key, at: l.ts, node: l.node, kind: "log", text: l.text }));
                return;
            }

            if (ev.type === "thought") {
                const t = ev as Extract<WfStreamEvent, { type: "thought" }>;
                setLog((prev) =>
                    prev.slice(-(LOG_CAP - 1)).concat({ key, at: t.ts, node: t.node, kind: "thought", text: trunc(t.text.replace(/\s+/g, " "), 100) }),
                );
            }
            // phase / kb — advisory; the CLI skips them too.
        },
        [ensureArtifact],
    );

    const streamUrl = runId ? `/workflow-runs/${runId}/stream` : undefined;
    const sseConnected = useSseTrace(streamUrl, handleEvent, ongoing);
    useEffect(() => setConnected(sseConnected), [sseConnected]);

    const reload = useCallback(() => void load(), [load]);

    return { run, def, steps, usage, log, artifacts, status, error, loadError, connected, ongoing, ctx, reload };
}
