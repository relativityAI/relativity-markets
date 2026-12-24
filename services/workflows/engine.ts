/**
 * Workflow engine — a DAG of typed steps over the existing run engine.
 *
 * A workflow is a JSON definition (definitions/*.json built-in, data/workflows/
 * user-made): an `input` node names the group to research (collected by the
 * run dialog when the definition leaves it blank); `agent` nodes run analysis
 * through the SAME lanes manual runs ride — fanned out over the input's items,
 * over each ROW of an upstream table (the screener's stocks), or ONCE with
 * everything upstream as context (the comparison step); `output` nodes turn
 * the artifacts upstream produced into a concrete deliverable (report /
 * verdict / opportunity card / screener table — outputs.ts).
 *
 * Edges are declared, not implied: `after: [ids]`. Serial chains, parallel
 * branches (same parent) and joins (multiple parents) all fall out of one
 * rule — a node runs when every parent has finished and receives all their
 * artifacts. Execution is wave-based: each wave's ready nodes run together
 * (n8n's Merge node without the stream machinery — our steps are DB rows).
 * Run-time picks (group, agent) ride `runConfig` and merge over each node's
 * definition config.
 *
 * Durability mirrors batch.ts: workflow_runs is the source of truth, steps
 * record every process (including which analysis_runs they produced), and a
 * crash leaves honest step rows the UI can still render. No queue, no graph
 * runtime — runHarnessSymbol already awaits, so a step is just a promise.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { log } from "../api/logger.js";
import { config } from "../api/config.js";
import { laneAcquire, laneRelease } from "../gateway/lanes.js";
import {
  insertWorkflowRunRow,
  updateWorkflowRunRow,
  getWorkflowRunRow,
  insertWorkflowStepRow,
  updateWorkflowStepRow,
  runningAnalysisRunIds,
  getRunRow,
} from "../db/repo.js";
import { fromJson } from "../db/sqlite.js";
import { OUTPUT_FORMATS, OUTPUT_FORMAT_IDS, type Artifact } from "./outputs.js";

// ── Definitions ─────────────────────────────────────────────────────────────

/** The shared brief an input node carries and agent nodes may override. */
const BriefSchema = z.object({
  agent: z.string().min(1).max(64).optional(),
  prompt: z.string().max(4000).optional(),
  /** Task prompt doc in agents/prompts/ — the def's way of picking its task
   *  without inlining prompt text (every prompt lives in the prompts dir). */
  promptFile: z.string().min(1).max(64).optional(),
  skills: z.array(z.string().min(1).max(120)).max(20).optional(),
  inputs: z.record(z.string(), z.string()).optional(),
});

/** Agent-node-only knobs: what the run dialog filters on, and how the node
 *  expands into step rows at runtime. */
const AgentOpts = {
  agentTypes: z.array(z.string().min(1).max(64)).max(6).optional(),
  fanout: z.enum(["entity", "row", "once"]).optional(),
  rowKey: z.string().min(1).max(64).optional(),
};

const NodeSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string().min(1).max(64),
    kind: z.literal("input"),
    label: z.string().max(120).optional(),
    config: z.object({
      /** The group to research — collected by the run dialog when blank. */
      group: z.string().min(1).max(64).optional(),
      /** …or one ticker typed on the card (group wins when both are set). */
      symbol: z.string().min(1).max(64).optional(),
      name: z.string().max(200).optional(),
      source: z.string().max(8).optional(),
      /** What the target picker may offer: "group" = groups only (the
       *  form derives its own behaviour from the design, not from flow
       *  names). */
      entity: z.enum(["group", "any"]).optional(),
      ...BriefSchema.shape,
    }),
  }),
  z.object({
    id: z.string().min(1).max(64),
    kind: z.literal("agent"),
    label: z.string().max(120).optional(),
    after: z.array(z.string().min(1).max(64)).min(1).max(8),
    config: z.object({ ...BriefSchema.shape, ...AgentOpts }).default({}),
  }),
  z.object({
    id: z.string().min(1).max(64),
    kind: z.literal("output"),
    label: z.string().max(120).optional(),
    after: z.array(z.string().min(1).max(64)).min(1).max(8),
    config: z.object({
      format: z.enum(OUTPUT_FORMAT_IDS),
      cardKind: z.enum(["sector", "stock", "portfolio"]).optional(),
    }),
  }),
]);

const WorkflowDefSchema = z.object({
  // Slugs double as filenames in the user defs dir — path-traversal guard.
  slug: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, numbers and dashes"),
  name: z.string().min(1).max(120),
  description: z.string().max(400).optional(),
  schedule: z.string().nullable().optional(),
  nodes: z.array(NodeSchema).min(1).max(12),
});

export type WorkflowDef = z.infer<typeof WorkflowDefSchema> & { builtin?: boolean };
type WorkflowNode = WorkflowDef["nodes"][number];

/** Graph sanity: one input root, real edges, no loops, nothing orphaned.
 *  Returns the message to show, or null when the chain holds. */
function graphError(nodes: WorkflowNode[]): string | null {
  const ids = new Set(nodes.map((n) => n.id));
  if (ids.size !== nodes.length) return "duplicate step ids";
  const inputs = nodes.filter((n) => n.kind === "input");
  if (inputs.length !== 1) return "a workflow needs exactly one input step";
  const after = (n: WorkflowNode) => (n.kind === "input" ? [] : n.after);
  for (const n of nodes) {
    for (const a of after(n)) {
      if (!ids.has(a)) return `step "${n.id}" follows an unknown step "${a}"`;
      if (a === n.id) return `step "${n.id}" follows itself`;
    }
  }
  // Loop check — settle every node whose parents are settled; repeat.
  const settled = new Set<string>();
  for (let pass = 0; pass <= nodes.length; pass++) {
    const before = settled.size;
    for (const n of nodes) if (!settled.has(n.id) && after(n).every((a) => settled.has(a))) settled.add(n.id);
    if (settled.size === nodes.length) break;
    if (settled.size === before) return "the steps form a loop";
  }
  // Orphan check — everything must hang off the input step.
  const reached = new Set<string>([inputs[0].id]);
  for (let pass = 0; pass <= nodes.length; pass++) {
    const before = reached.size;
    for (const n of nodes) if (!reached.has(n.id) && after(n).some((a) => reached.has(a))) reached.add(n.id);
    if (reached.size === nodes.length) break;
    if (reached.size === before) return "every step must follow the input step";
  }
  return null;
}

const DEFS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "definitions");
/** User-made workflows live beside the SQLite file (data/workflows/*.json). */
const USER_DEFS_DIR = path.join(path.dirname(path.resolve(config.sqlitePath)), "workflows");
let defs: Map<string, WorkflowDef> | null = null;
const builtinIds = new Set<string>();

function loadDir(dir: string, builtin: boolean): void {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch (e: any) {
    if (e?.code !== "ENOENT") log.warn("[workflow]", `definitions dir unreadable: ${e?.message || e}`);
    return;
  }
  for (const file of files) {
    try {
      const parsed = WorkflowDefSchema.safeParse(JSON.parse(readFileSync(path.join(dir, file), "utf8")));
      if (!parsed.success) {
        log.warn("[workflow]", `definition ${file} invalid: ${parsed.error.issues[0]?.message}`);
        continue;
      }
      const loop = graphError(parsed.data.nodes);
      if (loop) {
        log.warn("[workflow]", `definition ${file} invalid: ${loop}`);
        continue;
      }
      defs!.set(parsed.data.slug, { ...parsed.data, builtin });
      if (builtin) builtinIds.add(parsed.data.slug);
    } catch (e: any) {
      log.warn("[workflow]", `definition ${file} unreadable: ${e?.message || e}`);
    }
  }
}

/** Built-in + user definitions, parsed once (reloaded after a save/delete).
 *  An invalid file is skipped + logged — one bad JSON never takes the
 *  endpoint down. User files win a slug conflict (they're the override). */
export function listWorkflowDefs(): WorkflowDef[] {
  if (!defs) {
    defs = new Map();
    builtinIds.clear();
    loadDir(DEFS_DIR, true);
    loadDir(USER_DEFS_DIR, false);
    // A user override of a built-in keeps the Built-in tag — it's still that
    // workflow, just with your config on top.
    for (const id of builtinIds) {
      const d = defs!.get(id);
      if (d) defs!.set(id, { ...d, builtin: true });
    }
  }
  return [...defs.values()];
}

export function getWorkflowDef(slug: string): WorkflowDef | null {
  listWorkflowDefs();
  return defs?.get(slug) ?? null;
}

/** Create or replace a user workflow (JSON on disk). Saving a built-in's
 *  slug writes an OVERRIDE beside the shipped file (user defs load after the
 *  built-in dir, so yours wins) — that's how a built-in gets its group and
 *  agent picks filled in without touching the template. */
export function saveWorkflowDef(raw: unknown): WorkflowDef {
  const parsed = WorkflowDefSchema.safeParse(raw);
  if (!parsed.success) throw Object.assign(new Error(parsed.error.issues[0]?.message ?? "Invalid workflow"), { status: 400 });
  const loop = graphError(parsed.data.nodes);
  if (loop) throw Object.assign(new Error(loop), { status: 400 });
  listWorkflowDefs();
  mkdirSync(USER_DEFS_DIR, { recursive: true });
  writeFileSync(path.join(USER_DEFS_DIR, `${parsed.data.slug}.json`), `${JSON.stringify(parsed.data, null, 2)}\n`);
  defs = null;
  return getWorkflowDef(parsed.data.slug)!;
}

export function deleteWorkflowDef(slug: string): "deleted" | "builtin" | "missing" {
  listWorkflowDefs();
  const userFile = path.join(USER_DEFS_DIR, `${slug}.json`);
  // The shipped file is never deleted — only your override of it, if any.
  if (builtinIds.has(slug) && !existsSync(userFile)) return "builtin";
  if (!defs!.has(slug)) return "missing";
  try {
    unlinkSync(userFile);
  } catch {
    return "missing";
  }
  defs = null;
  return "deleted";
}

// ── Entity + helpers ────────────────────────────────────────────────────────

interface Entity {
  /** What the run rides: a taxonomy group key, or the ticker itself. */
  key: string;
  symbol?: string;
  name: string;
  source: "NSE" | "SEC";
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ── Run ─────────────────────────────────────────────────────────────────────

const now = () => new Date().toISOString();

export async function startWorkflowRun(o: {
  userId: string;
  slug: string;
  trigger?: "manual" | "schedule";
  /** Per-node run-time overrides — what the run dialog collected (group,
   *  agent picks). Merged over each node's definition config at execution. */
  config?: Record<string, Record<string, unknown>>;
}): Promise<string> {
  const def = getWorkflowDef(o.slug);
  if (!def) throw Object.assign(new Error(`Unknown workflow: ${o.slug}`), { status: 404 });
  const id = randomUUID();
  insertWorkflowRunRow({
    id,
    user_id: o.userId,
    workflow_slug: def.slug,
    name: def.name,
    status: "QUEUED",
    trigger: o.trigger ?? "manual",
  });
  // Keep the per-node run config on the row — Rerun re-fires the flow
  // with exactly these picks.
  updateWorkflowRunRow(id, { context: JSON.stringify(o.config ?? {}) });
  void runWorkflow(id, o.config).catch(async (e: any) => {
    log.warn("[workflow]", `${def.slug} run ${id} died: ${e?.message || e}`);
    updateWorkflowRunRow(id, { status: "FAILED", error: String(e?.message || e), finished_at: now() });
  });
  return id;
}

/** Abort: flip the row, then stop the live runs this workflow started. The
 *  executor notices the flip between steps/entities and winds down. */
export async function abortWorkflowRun(userId: string, runId: string): Promise<boolean> {
  const run = getWorkflowRunRow(runId);
  if (!run || run.user_id !== userId) return false;
  if (!["QUEUED", "RUNNING"].includes(run.status)) return false;
  updateWorkflowRunRow(runId, { status: "ABORTED", finished_at: now() });
  const { abortRun } = await import("../api/runs.js");
  for (const id of runningAnalysisRunIds(runId)) await abortRun(id).catch(() => {});
  return true;
}

const isAborted = (runId: string) => getWorkflowRunRow(runId)?.status === "ABORTED";

function stepLabel(node: WorkflowNode): string {
  return (
    node.label ||
    (node.kind === "input" ? "Pick input" : node.kind === "agent" ? "Agent run" : OUTPUT_FORMATS[node.config.format]?.label ?? "Output")
  );
}

/** The input group's market: IN:* rides NSE tools, US:* the SEC side. */
const sourceOfGroup = (key: string) => (key.startsWith("US:") ? "SEC" : "NSE");

async function runWorkflow(runId: string, runConfig?: Record<string, Record<string, unknown>>): Promise<void> {
  const run = getWorkflowRunRow(runId);
  if (!run) return;
  const def = getWorkflowDef(run.workflow_slug);
  if (!def) throw new Error(`definition gone: ${run.workflow_slug}`);
  updateWorkflowRunRow(runId, { status: "RUNNING", started_at: now() });

  const userId = run.user_id;
  // A verdict output step is this run's only grader — the background grade
  // would race it on report.verdict (double AI call, flaky write).
  const skipGrade = def.nodes.some((n) => n.kind === "output" && n.config.format === "verdict");
  const inputNode = def.nodes.find((n) => n.kind === "input")!;

  let seq = 0;
  let failures = 0;
  let entities: Entity[] = [];
  let fatal: string | null = null;
  /** node id → the artifacts it handed downstream (the edge payload). */
  const results = new Map<string, Artifact[]>();
  const done = new Set<string>();
  const doneCounts = { agent: 0, output: 0 };
  const failed = new Set<string>();

  /** A failed node stops its branch: downstream nodes never run — each gets
   *  a visible "Skipped" step row so the run view shows why it never ran.
   *  (References `remaining`, declared below — called only from the scheduler.) */
  const skipDownstream = (): void => {
    let changed = true;
    while (changed) {
      changed = false;
      for (const n of def.nodes) {
        if (!remaining.has(n.id) || n.kind === "input") continue;
        if (!(n.after ?? []).some((a) => failed.has(a))) continue;
        failed.add(n.id);
        done.add(n.id);
        remaining.delete(n.id);
        changed = true;
        const id = randomUUID();
        insertWorkflowStepRow({
          id,
          workflow_run_id: runId,
          seq: ++seq,
          node_id: n.id,
          kind: n.kind,
          label: stepLabel(n),
          status: "ERROR",
          config: n.config as Record<string, unknown>,
        });
        updateWorkflowStepRow(id, { error: "Skipped — an upstream step failed.", finished_at: now() });
      }
    }
  };

  const execNode = async (node: WorkflowNode): Promise<void> => {
    if (await isAborted(runId)) return;

    // ── input: the selected target (group or symbol) is the run's one entity ──
    if (node.kind === "input") {
      const cfg: Record<string, any> = { ...node.config, ...(runConfig?.[node.id] ?? {}) };
      const stepId = randomUUID();
      insertWorkflowStepRow({
        id: stepId,
        workflow_run_id: runId,
        seq: ++seq,
        node_id: node.id,
        kind: "input",
        label: stepLabel(node),
        status: "RUNNING",
        config: cfg as Record<string, unknown>,
      });
      try {
        const group = String(cfg.group ?? "").trim();
        const symbol = String(cfg.symbol ?? "").trim();
        let ent: Entity;
        if (group) {
          const { getGroup } = await import("../api/taxonomy.js"); // light: reads group data
          ent = { key: group, name: getGroup(group)?.name ?? group, source: sourceOfGroup(group) };
        } else if (symbol) {
          // A single company or a synthetic target (a screen, a macro view)
          // — the target typed straight on the input card.
          ent = {
            key: symbol,
            name: String(cfg.name ?? "").trim() || symbol,
            source: String(cfg.source ?? "NSE").toUpperCase() === "SEC" ? "SEC" : "NSE",
          };
        } else {
          throw new Error("No target selected — pick a group or enter a ticker.");
        }
        entities = [ent];
        updateWorkflowStepRow(stepId, {
          status: "DONE",
          output: { entities: [{ key: ent.key, name: ent.name }] },
          finished_at: now(),
        });
        results.set(node.id, [{ entity: ent.key, name: ent.name, source: ent.source, analysisRunId: null, markdown: "", data: {} }]);
      } catch (e: any) {
        failures++;
        fatal = String(e?.message || e);
        updateWorkflowStepRow(stepId, { status: "ERROR", error: fatal, finished_at: now() });
      }
      return;
    }

    // ── agent: one analysis run per entity, parallel, lane-capped ──
    if (node.kind === "agent") {
      const cfg: Record<string, any> = { ...node.config, ...(runConfig?.[node.id] ?? {}) };
      // The input node's brief is the default; the agent node overrides.
      const brief = {
        agent: cfg.agent ?? inputNode.config.agent,
        prompt: cfg.prompt ?? inputNode.config.prompt,
        promptFile: cfg.promptFile ?? inputNode.config.promptFile,
        skills: cfg.skills ?? inputNode.config.skills,
        inputs: { ...inputNode.config.inputs, ...cfg.inputs },
      };
      const parents = (node.after ?? []).flatMap((a) => results.get(a) ?? []);

      // A node that expands to nothing still leaves a visible step row —
      // otherwise the timeline silently shows fewer nodes than the def has.
      const failStep = (error: string) => {
        const id = randomUUID();
        insertWorkflowStepRow({
          id,
          workflow_run_id: runId,
          seq: ++seq,
          node_id: node.id,
          kind: "agent",
          label: stepLabel(node),
          status: "ERROR",
          config: cfg as Record<string, unknown>,
        });
        updateWorkflowStepRow(id, { error, finished_at: now() });
        failures++;
        failed.add(node.id);
        results.set(node.id, []);
      };
      if (!parents.length) {
        failStep("No upstream results to build on.");
        return;
      }

      // How this node expands: over the input's items (default), over every
      // ROW of an upstream table (the screener's stocks — dynamic fan-out),
      // or once with everything upstream as context (the comparison step).
      const fanout = cfg.fanout === "row" || cfg.fanout === "once" ? (cfg.fanout as "row" | "once") : "entity";
      let runEntities: Entity[];
      if (fanout === "row") {
        const table = parents.find((p) => Array.isArray((p.data as any)?.rows) && ((p.data as any).rows as unknown[]).length);
        if (!table) {
          failStep("No rows to analyse — the upstream table step produced no rows.");
          return;
        }
        const cols = ((table.data as any).columns ?? []) as string[];
        const rows = (table.data as any).rows as unknown[][];
        const keyIdx = cfg.rowKey
          ? cols.findIndex((c) => c.toLowerCase() === String(cfg.rowKey).toLowerCase())
          : cols.findIndex((c) => /^(symbol|ticker|stock|scrip)/i.test(c));
        const idx = keyIdx >= 0 ? keyIdx : 0; // ponytail: first-column fallback — a rank column here shows up as failed runs
        // (widened beyond symbol/ticker: screener tables love "Stock" too)
        const nameIdx = cols.findIndex((c) => /^(company|name)/i.test(c));
        runEntities = rows
          .map((r) => {
            const key = String(r[idx] ?? "").trim();
            const name = String((nameIdx >= 0 ? r[nameIdx] : r[idx]) ?? "").trim();
            return { key, name: name || key, source: table.source as "NSE" | "SEC" };
          })
          .filter((e) => e.key);
      } else if (fanout === "once") {
        runEntities = entities.slice(0, 1);
      } else {
        runEntities = entities;
      }
      if (!runEntities.length) {
        failStep(fanout === "row" ? "No rows to analyse — every row was missing a symbol/ticker value." : "Nothing to run — no input items.");
        return;
      }

      const out: Artifact[] = [];
      await Promise.all(
        runEntities.map(async (ent) => {
          if (await isAborted(runId)) return;
          const stepId = randomUUID();
          insertWorkflowStepRow({
            id: stepId,
            workflow_run_id: runId,
            seq: ++seq,
            node_id: node.id,
            kind: "agent",
            label: `${stepLabel(node)} — ${ent.name}`,
            status: "RUNNING",
            config: cfg as Record<string, unknown>,
            entity: ent.key,
          });
          // Prior research rides the prompt so a chained agent builds instead
          // of repeating: per-entity for plain chains, everything upstream for
          // row/once modes (the screener's table note, all reports to compare).
          // ponytail: 16K cap — deeper context wants a digest step, not a
          // bigger prompt.
          const prior = (fanout === "entity" ? parents.filter((p) => p.entity === ent.key) : parents).filter((p) => p.markdown.trim());
          const extraContext = prior.length
            ? `Prior research (build on it — do not repeat work already done):\n\n${prior.map((p) => p.markdown).join("\n\n---\n\n").slice(0, 16_000)}`
            : undefined;
          const slot = randomUUID();
          while (!laneAcquire("main", slot)) await sleep(2000);
          try {
            const { startAnalysisRun } = await import("../api/runs.js"); // lazy: heavy harness graph
            const analysisRunId = await new Promise<string>((resolve, reject) => {
              startAnalysisRun({
                userId,
                symbol: ent.key,
                shareName: ent.name,
                source: ent.source,
                agentId: brief.agent,
                skillIds: brief.skills,
                prompt: brief.prompt,
                promptFile: brief.promptFile,
                // Workflow agents run in chat mode: no report contract, no
                // report.md — the final message IS the node's output.
                mode: "chat",
                rolePrompt: "flow-agent",
                // entity-kind inputs ride the group key / ticker as-is
                // (validateRunInputs skips entity fields by design).
                inputs: { ...brief.inputs, entity: ent.key },
                extraContext,
                skipGrade,
                workflowRunId: runId,
                // The run form's own knobs, when the mode carried them.
                model: cfg.model,
                mcpEnabled: Array.isArray(cfg.mcp) ? (cfg.mcp as string[]) : undefined,
                yahooEnabled: typeof cfg.yahoo === "boolean" ? cfg.yahoo : undefined,
                budget: cfg.maxSteps ? { maxSteps: Number(cfg.maxSteps) } : undefined,
                onDone: (err, id) => (err ? reject(err) : resolve(id!)),
              }).catch(reject);
            });
            // The final report write lands before onDone resolves — same read
            // the old card step did, one line earlier in the chain.
            const row = await getRunRow(userId, analysisRunId);
            // A run that ended in ERROR never delivered — fail the step
            // honestly instead of shipping its partial text downstream.
            if (row?.status === "ERROR") {
              failures++;
              updateWorkflowStepRow(stepId, {
                status: "ERROR",
                analysis_run_id: analysisRunId,
                error: row.error || "The agent run failed.",
                finished_at: now(),
              });
              return;
            }
            const markdown = fromJson<{ markdown?: string }>(row?.report, {}).markdown ?? "";
            out.push({ entity: ent.key, name: ent.name, source: ent.source, analysisRunId, markdown, data: {} });
            doneCounts.agent++;
            updateWorkflowStepRow(stepId, { status: "DONE", analysis_run_id: analysisRunId, finished_at: now() });
          } catch (e: any) {
            failures++;
            updateWorkflowStepRow(stepId, { status: "ERROR", error: String(e?.message || e), finished_at: now() });
          } finally {
            laneRelease("main", slot);
          }
        }),
      );
      // Every entity errored (or none ran) — the node failed; its branch stops.
      if (!out.length) failed.add(node.id);
      results.set(node.id, out);
      return;
    }

    // ── output: group the parents' artifacts per entity, run the format ──
    const outCfg: Record<string, any> = { ...node.config, ...(runConfig?.[node.id] ?? {}) };
    const parents = (node.after ?? []).flatMap((a) => results.get(a) ?? []);
    if (!parents.length) {
      // Upstream produced nothing — still leave a visible step row, so the
      // timeline never shows fewer nodes than the def has.
      const id = randomUUID();
      insertWorkflowStepRow({
        id,
        workflow_run_id: runId,
        seq: ++seq,
        node_id: node.id,
        kind: "output",
        label: stepLabel(node),
        status: "ERROR",
        config: outCfg as Record<string, unknown>,
      });
      updateWorkflowStepRow(id, { error: "No upstream results — the steps before it produced nothing.", finished_at: now() });
      failures++;
      results.set(node.id, []);
      return;
    }
    const groups = new Map<string, Artifact[]>();
    for (const p of parents) {
      const key = p.entity ?? "";
      const g = groups.get(key);
      if (g) g.push(p);
      else groups.set(key, [p]);
    }
    const out: Artifact[] = [];
    let delivered = 0;
    for (const [entity, group] of groups) {
      if (await isAborted(runId)) return;
      const markdown = group.length === 1 ? group[0].markdown : group.map((g) => g.markdown).filter(Boolean).join("\n\n---\n\n");
      const runIds = group.map((g) => g.analysisRunId).filter((id): id is string => !!id);
      const stepId = randomUUID();
      insertWorkflowStepRow({
        id: stepId,
        workflow_run_id: runId,
        seq: ++seq,
        node_id: node.id,
        kind: "output",
        label: stepLabel(node),
        status: "RUNNING",
        config: outCfg as Record<string, unknown>,
        entity: entity || null,
        analysis_run_id: runIds[0] ?? null,
      });
      // The artifact passes through even when the handler fails — a grading
      // miss must not starve a downstream card of its report.
      const passThrough: Artifact = { entity: entity || null, name: group[0].name, source: group[0].source, analysisRunId: runIds[0] ?? null, markdown, data: {} };
      try {
        const handler = OUTPUT_FORMATS[outCfg.format];
        if (!handler) throw new Error(`unknown output format: ${outCfg.format}`);
        const result = await handler.run({
          userId,
          workflowRunId: runId,
          group,
          entity: entity || null,
          name: group[0].name,
          markdown,
          runIds,
          config: outCfg as { format: string; cardKind?: string },
        });
        // Write-side contract: a handler returning the wrong shape fails the
        // step loudly instead of shipping garbage the UI can't render.
        const output = handler.schema.parse(result.output);
        updateWorkflowStepRow(stepId, { status: "DONE", output, finished_at: now() });
        doneCounts.output++;
        delivered++;
        out.push({ ...passThrough, data: output });
      } catch (e: any) {
        failures++;
        updateWorkflowStepRow(stepId, { status: "ERROR", error: String(e?.message || e), finished_at: now() });
        out.push(passThrough);
      }
    }
    // Nothing landed — the node failed; its branch stops.
    if (!delivered) failed.add(node.id);
    results.set(node.id, out);
  };

  // ── the scheduler: waves of ready nodes, branches together ──
  const remaining = new Set(def.nodes.map((n) => n.id));
  while (remaining.size) {
    if (await isAborted(runId)) return;
    if (fatal) {
      updateWorkflowRunRow(runId, { status: "FAILED", error: fatal, finished_at: now() });
      return;
    }
    const ready = def.nodes.filter((n) => remaining.has(n.id) && (n.kind === "input" || n.after.every((a) => done.has(a))));
    if (!ready.length) {
      // Nothing ready: either everything left hangs off a failed node (skip
      // it, visibly) or the steps genuinely form a loop.
      const before = remaining.size;
      skipDownstream();
      if (remaining.size === before) throw new Error("the steps form a loop"); // load-time validation should have caught this
      continue;
    }
    await Promise.all(ready.map(execNode));
    for (const n of ready) {
      done.add(n.id);
      remaining.delete(n.id);
    }
    skipDownstream(); // a failure this wave stops its branch immediately
  }

  // A fatal input failure on a single-step def skips the loop-top check.
  if (fatal) {
    updateWorkflowRunRow(runId, { status: "FAILED", error: fatal, finished_at: now() });
    return;
  }

  if (await isAborted(runId)) return;
  // A workflow "delivered" when its output steps landed; one with no output
  // steps delivered when its agents ran. Same shape as the old cards rule.
  const produced = def.nodes.some((n) => n.kind === "output") ? doneCounts.output : doneCounts.agent;
  const status = produced > 0 ? "COMPLETED" : failures > 0 ? "FAILED" : "COMPLETED";
  updateWorkflowRunRow(runId, {
    status,
    finished_at: now(),
    error: status === "FAILED" ? `${failures} step${failures === 1 ? "" : "s"} failed — see the steps for details.` : null,
  });
  log.info("[workflow]", `${def.slug} run ${runId}: ${status} (${produced} produced, ${failures} failed steps)`);
}
