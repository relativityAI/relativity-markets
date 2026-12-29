/** Workflow engine — runs a workflow definition as a LangGraph graph. */
import { randomUUID } from "node:crypto";
import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { compileWorkflow } from "./compile.js";
import { getWorkflowDef } from "./store.js";
import { putArtifact, appendTrace, readArtifact } from "./artifacts.js";
import type { Artifact, WorkflowInput, TraceEvent, WorkflowRunResult } from "./types.js";
import type { NodeCtx } from "./nodes/types.js";
import type { RefState } from "./refs.js";

// ── DB imports (lazy — heavy harness graph loads on first run) ──────────
async function db() {
  return await import("../db/repo.js");
}

// ── State ────────────────────────────────────────────────────────────────

const WorkflowState = Annotation.Root({
  input: Annotation<WorkflowInput>({
    reducer: (_p, n) => n,
    default: () => ({ symbol: "", name: "", source: "SEC" }),
  }),
  artifacts: Annotation<Artifact[]>({
    reducer: (p, n) => [...p, ...n],
    default: () => [],
  }),
  outputs: Annotation<Record<string, Record<string, unknown>>>({
    reducer: (p, n) => ({ ...p, ...n }),
    default: () => ({}),
  }),
});
type State = typeof WorkflowState.State;

// ── Runtime context per workflow run ─────────────────────────────────────

interface WfRuntime {
  userId: string;
  runId: string;
  signal: AbortController;
  modelCache: BaseChatModel | null;
  traceEvents: TraceEvent[];
  stepSeq: number;
  abortSignal: AbortSignal;
}

// ── Public API ───────────────────────────────────────────────────────────

/** Live runs — runId → the graph's abort controller, so the API's Stop
 *  button reaches the actual loop instead of only flipping the DB row. */
const LIVE_RUNS = new Map<string, AbortController>();

/** Stop a live workflow run. False = nothing to stop (already settled). */
export function abortWorkflowRun(runId: string): boolean {
  const ac = LIVE_RUNS.get(runId);
  if (!ac) return false;
  ac.abort();
  return true;
}

export async function runWorkflow(o: {
  userId: string;
  slug: string;
  input: WorkflowInput;
  trigger?: string;
  /** CLI mode: pass env keys directly instead of the API keypool. */
  llmKeys?: Record<string, string | undefined>;
  /** Override the model id (CLI --model). */
  modelId?: string;
  /** Override max steps for agent nodes (CLI --max-steps). */
  maxSteps?: number;
  /** Override the default agent card id for agent nodes (CLI --agent). */
  agentId?: string;
  /** Fires the moment the run row exists — the API answers 202 with the id
   *  instead of holding the request open for the whole run. */
  onCreated?: (runId: string) => void;  /** Called for every trace event as it happens (CLI live view). The node id
   *  rides along so concurrent branches (report ∥ rating) stay attributable. */
  onTrace?: (e: TraceEvent, nodeId?: string) => void;
  onStep?: (nodeId: string, status: string, output?: Record<string, unknown>) => void;
}): Promise<WorkflowRunResult> {
  const { userId, slug, input, trigger = "manual", llmKeys, modelId: modelOverride, maxSteps, agentId, onCreated, onTrace, onStep } = o;

  // 1. Load + validate the definition
  const def = getWorkflowDef(userId, slug);
  if (!def) throw new Error(`workflow "${slug}" not found`);
  const compiled = compileWorkflow(def);

  // Entity kind rides the input so prompts can say "market, not a ticker".
  const defEntity = (def.input?.config as { entity?: string } | undefined)?.entity;

  // The run form posts its knobs (model, yahoo, webProvider, mcp) inside each
  // agent node's entry; they are RUN-level — lift them so the nodes' runCfg
  // reads and the model override see them. Absent keys stay absent: an
  // absent webProvider deliberately falls back to the stored Settings pin.
  const cfg = { ...((input.config ?? {}) as Record<string, unknown>) };
  const RUN_KEYS = ["model", "yahoo", "webProvider", "mcp"] as const;
  for (const n of def.nodes) {
    const f = cfg[n.name];
    if (!f || typeof f !== "object") continue;
    for (const k of RUN_KEYS) {
      const v = (f as Record<string, unknown>)[k];
      if (cfg[k] === undefined && v !== undefined) cfg[k] = v;
    }
  }
  const runModel = modelOverride ?? (typeof cfg.model === "string" && cfg.model.trim() ? cfg.model.trim() : undefined);
  const fullInput: WorkflowInput = {
    ...input,
    ...(defEntity && !input.entity ? { entity: defEntity } : {}),
    config: cfg,
  };

  // 2. Create the workflow run row
  const runId = randomUUID();
  const { insertWorkflowRunRow, updateWorkflowRunRow, insertWorkflowStepRow, updateWorkflowStepRow, listWorkflowStepRows } = await db();
  insertWorkflowRunRow({
    id: runId,
    user_id: userId,
    workflow_slug: def.slug,
    name: def.name,
    status: "RUNNING",
    trigger,
    total_steps: compiled.nodes.length,
  });
  // Register the stop handle and hand the id back BEFORE anything slow —
  // the API answers 202 here and the run view opens its stream at once.
  const ac = new AbortController();
  LIVE_RUNS.set(runId, ac);
  onCreated?.(runId);

  // Snapshot the resolved config block (the CLI's top section) onto the run
  // row so the UI can show what this run rode — display-only, never fatal.
  let snapshotCache: unknown = null;
  try {
    const { resolveRunSnapshot } = await import("./snapshot.js");
    const snapshot = await resolveRunSnapshot({
      userId,
      def,
      input: fullInput,
      ...(runModel ? { modelId: runModel } : {}),
      ...(maxSteps ? { maxSteps } : {}),
      ...(agentId ? { agentId } : {}),
    });
    snapshotCache = snapshot;
    updateWorkflowRunRow(runId, { context: JSON.stringify({ ...(input.config ?? {}), __snapshot: snapshot }) });
  } catch {
    /* no snapshot — the run view falls back to what the steps carry */
  }

  // Per-node token totals (the last cumulative usage event wins) — summed
  // into context.__tokens at the end, so the runs list shows real numbers
  // without re-reading every trace file.
  const tokenTotals = new Map<string, { in: number; out: number }>();

  // 3. Build runtime
  const runtime: WfRuntime = {
    userId,
    runId,
    signal: ac,
    modelCache: null,
    traceEvents: [],
    stepSeq: 0,
    abortSignal: ac.signal,
  };

  // Live delivery: every event goes to the trace hub the moment it happens
  // (the SSE endpoint streams it), and the trace file flushes on a throttle
  // so a reader that connects mid-run can replay what it missed.
  const { traceHub, nextSeq } = await import("../harness/trace.js");
  let flushed = 0;
  let flushTimer: NodeJS.Timeout | null = null;
  const publish = (ev: Record<string, unknown>): void => {
    traceHub.publish(runId, { seq: nextSeq(), ts: Date.now(), ...ev } as never);
  };
  const flushNow = (): void => {
    const pending = runtime.traceEvents.slice(flushed);
    if (!pending.length) return;
    flushed += pending.length;
    try {
      appendTrace(runId, pending);
    } catch {
      /* disk trouble never kills the run — the hub still streams live */
    }
  };
  const scheduleFlush = (): void => {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushNow();
    }, 1500);
  };

  // 4. Build the model lazily (key-pool, on first agent/table/rating node)
  const modelCache = new Map<string, BaseChatModel>();
  const getModel = async (idOverride?: string): Promise<BaseChatModel> => {
    const { buildModel } = await import("../harness/model-build.js");
    if (llmKeys) {
      // CLI mode: env keys passed directly
      const { resolveRunConfig, loadRunFileConfig } = await import("../harness/run-config.js");
      const { config: fileCfg } = loadRunFileConfig();
      const resolved = resolveRunConfig(process.env, fileCfg);
      const mid = idOverride ?? modelOverride ?? resolved.model;
      const cached = modelCache.get(mid);
      if (cached) return cached;
      const { providerFor } = await import("../harness/model.js");
      const provider = providerFor(mid);
      const key = (llmKeys as Record<string, string | undefined>)[provider] ?? "";
      const m = buildModel(mid, llmKeys as any, key);
      modelCache.set(mid, m);
      return m;
    }
    const { fetchUserKeys } = await import("../api/provision.js");
    const { keyPool } = await import("../api/keypool.js");
    const { llmKeys: poolKeys } = await fetchUserKeys(userId);
    const mid = idOverride ?? runModel ?? keyPool.getDefaultModel(poolKeys);
    const cached = modelCache.get(mid);
    if (cached) return cached;
    const { apiKey } = keyPool.pickKey(mid, poolKeys);
    const m = buildModel(mid, poolKeys as any, apiKey);
    modelCache.set(mid, m);
    return m;
  };

  // 5. Build the graph with runtime deps wired in
  const g = new StateGraph(WorkflowState);

  for (const node of compiled.nodes) {
    const defNode = def.nodes.find((d) => d.name === node.name);
    const nodeKind = defNode?.function ?? "node";
    g.addNode(node.name, async (state: State) => {
      const seq = ++runtime.stepSeq;
      const stepId = randomUUID();

      insertWorkflowStepRow({
        id: stepId,
        workflow_run_id: runId,
        seq,
        node_id: node.name,
        kind: nodeKind,
        label: defNode?.description || node.name,
        status: "RUNNING",
        config: (node.config ?? {}) as Record<string, unknown>,
        entity: state.input.symbol,
      });
      onStep?.(node.name, "RUNNING");
      publish({ type: "step", node: node.name, status: "RUNNING" });

      // Build the node context. The definition's config is the base; the run
      // form's per-node picks (agent card, rounds) ride on top; the CLI's
      // --agent/--max-steps flags win over both.
      const nodeConfig = { ...(node.config as Record<string, unknown>) };
      const formCfg = cfg[node.name];
      if (formCfg && typeof formCfg === "object" && nodeKind === "agent") {
        const f = formCfg as Record<string, unknown>;
        if (typeof f.agent === "string" && f.agent.trim()) nodeConfig.defaultAgent = f.agent.trim();
      }
      const defBounds = (node.config as { bounds?: Record<string, unknown> } | undefined)?.bounds ?? {};
      const formBounds =
        formCfg && typeof formCfg === "object" && (formCfg as { bounds?: Record<string, unknown> }).bounds
          ? ((formCfg as { bounds: Record<string, unknown> }).bounds ?? {})
          : {};
      const rounds = (maxSteps ?? (formCfg as { maxSteps?: unknown } | undefined)?.maxSteps) as number | undefined;
      const bounds: Record<string, unknown> = { ...defBounds, ...formBounds };
      if (rounds && (nodeKind === "agent" || nodeKind === "report")) bounds.maxSteps = rounds;
      if (Object.keys(bounds).length) nodeConfig.bounds = bounds;
      if (agentId && nodeKind === "agent") {
        nodeConfig.defaultAgent = agentId;
      }
      // Artifacts this node wrote — folded into state so the run's result
      // (and the cloud feed runner) can read them back after the graph ends.
      const putArtifacts: Artifact[] = [];
      const ctx: NodeCtx = {
        userId,
        config: nodeConfig,
        state: {
          input: state.input,
          artifacts: state.artifacts,
          outputs: state.outputs,
        } as RefState,
        resolve: (ref: string) => {
          if (ref.startsWith("$inputs.")) return (state.input as unknown as Record<string, unknown>)[ref.slice(8)];
          const m = ref.match(/^\$nodes\.([A-Za-z0-9_]+)\.outputs\.([A-Za-z0-9_]+)$/);
          if (m) return state.outputs[m[1]]?.[m[2]];
          return undefined;
        },
        resolveString: (ref: string) => {
          const v = ctx.resolve(ref);
          if (typeof v === "string") return v;
          if (v && typeof v === "object" && "uri" in (v as Record<string, unknown>)) {
            return readArtifact(v as Artifact);
          }
          return JSON.stringify(v ?? "");
        },
        model: getModel,
        // The run's key record may carry undefined gaps; nodes only read
        // present keys, so the narrower ctx type stands.
        llmKeys: llmKeys as Record<string, string> | undefined,
        signal: runtime.abortSignal,
        trace: (e: TraceEvent) => {
          runtime.traceEvents.push(e);
          if (e.type === "usage") tokenTotals.set(node.name, { in: e.tokensIn, out: e.tokensOut });
          publish({ ...e, node: node.name });
          scheduleFlush();
          onTrace?.(e, node.name);
        },
        put: async (a) => {
          const artifact = await putArtifact(runId, node.name, a.kind, a.title, a.mimeType, a.content);
          putArtifacts.push(artifact);
          // Also write to workflow_steps.output for the UI
          updateWorkflowStepRow(stepId, {
            output: { kind: a.kind, title: a.title, uri: artifact.uri, ...safeParse(a.content) },
          });
          return artifact;
        },
      };

      try {
        const outputs = await (node.type.run as any)({ ...ctx, config: nodeConfig });
        // The step row already carries the artifact {kind,title,uri} (put
        // wrote it); the node's return adds the workspace path — the CLI's
        // 📁 line — so merge both onto the row and publish that same shape.
        const current = listWorkflowStepRows(runId).find((r) => r.id === stepId)?.output;
        const stepOutput: Record<string, unknown> = {
          ...(current && typeof current === "object" ? current : {}),
          ...((outputs as Record<string, unknown> | undefined)?.workspace
            ? { workspace: (outputs as Record<string, unknown>).workspace }
            : {}),
        };
        updateWorkflowStepRow(stepId, {
          status: "DONE",
          finished_at: new Date().toISOString(),
          ...(Object.keys(stepOutput).length ? { output: stepOutput } : {}),
        });
        onStep?.(node.name, "DONE", outputs);
        publish({ type: "step", node: node.name, status: "DONE", output: stepOutput });
        return { artifacts: putArtifacts, outputs: { [node.name]: outputs } };
      } catch (e: any) {
        const msg = e?.message || String(e);
        updateWorkflowStepRow(stepId, {
          status: "ERROR",
          error: msg,
          finished_at: new Date().toISOString(),
        });
        onStep?.(node.name, "ERROR", { error: msg });
        publish({ type: "step", node: node.name, status: "ERROR", error: msg });
        throw e;
      }
    });
  }

  // Edges — def ids are plain strings; LangGraph wants its own endpoint
  // union (START/END/nodes), which a compiled definition can't prove.
  for (const edge of def.edges) {
    if (edge.source === "START") g.addEdge(START, edge.target as never);
    else if (edge.target === "END") g.addEdge(edge.source as never, END);
    else g.addEdge(edge.source as never, edge.target as never);
  }

  // 6. Run the graph
  const graph = g.compile();
  let status: WorkflowRunResult["status"] = "COMPLETED";
  let error: string | null = null;

  /** Flush the tail of the trace, tell every subscriber the run settled,
   *  and release the abort registry — one place for both exit paths. */
  const settle = (finalStatus: WorkflowRunResult["status"], finalError: string | null): void => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushNow();
    publish({ type: "run_status", status: finalStatus, ...(finalError ? { error: finalError } : {}) });
    LIVE_RUNS.delete(runId);
  };

  /** The run's final context: the posted config + the snapshot + the token
   *  totals the runs list prints (context.__tokens). */
  const finalContext = (): string => {
    let tokensIn = 0;
    let tokensOut = 0;
    for (const v of tokenTotals.values()) {
      tokensIn += v.in;
      tokensOut += v.out;
    }
    return JSON.stringify({
      ...(input.config ?? {}),
      __snapshot: snapshotCache,
      __tokens: { tokens_in: tokensIn, tokens_out: tokensOut, runs: tokenTotals.size },
    });
  };

  try {
    const result = await graph.invoke(
      { input: fullInput, artifacts: [], outputs: {} },
      { configurable: { thread_id: `wf:${runId}` } },
    );
    // Collect artifacts from the final state
    const artifacts = result.artifacts ?? [];
    // A stop that lands after the last node still reads as aborted, not done.
    status = runtime.abortSignal.aborted ? "ABORTED" : "COMPLETED";
    settle(status, null);
    updateWorkflowRunRow(runId, {
      status,
      context: finalContext(),
      finished_at: new Date().toISOString(),
    });
    return { id: runId, status, artifacts, error: null };
  } catch (e: any) {
    error = e?.message || String(e);
    status = runtime.abortSignal.aborted ? "ABORTED" : "FAILED";
    settle(status, error);
    updateWorkflowRunRow(runId, {
      status,
      error,
      context: finalContext(),
      finished_at: new Date().toISOString(),
    });
    return { id: runId, status, artifacts: [], error };
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────

function safeParse(content: string): Record<string, unknown> {
  try {
    const v = JSON.parse(content);
    return typeof v === "object" && v !== null ? v : {};
  } catch {
    return {};
  }
}

// ── Re-exports for the API and CLI ───────────────────────────────────────

export { listWorkflowDefs, getWorkflowDef, saveWorkflowDef, deleteWorkflowDef } from "./store.js";
export { compileWorkflow } from "./compile.js";
