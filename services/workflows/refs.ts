/** Reference resolver — "$nodes.x.outputs.report" and "$inputs.symbol" → content. */
import type { Artifact, WorkflowInput } from "./types.js";
import type { Table, Rating } from "./state.js";

export interface RefState {
  input: WorkflowInput;
  artifacts: Artifact[];
  /** node name → its outputs map (report markdown, table/rating JSON). */
  outputs: Record<string, Record<string, unknown>>;
}

/** Resolve a single reference against the current state. Throws on unknown ref. */
export function resolveRef(state: RefState, ref: string): unknown {
  if (ref.startsWith("$inputs.")) {
    const key = ref.slice("$inputs.".length);
    const v = (state.input as unknown as Record<string, unknown>)[key];
    if (v === undefined) throw new Error(`input "${key}" not found`);
    return v;
  }
  // $nodes.<name>.outputs.<key>
  const m = ref.match(/^\$nodes\.([A-Za-z0-9_]+)\.outputs\.([A-Za-z0-9_]+)$/);
  if (!m) throw new Error(`invalid reference "${ref}"`);
  const [, node, key] = m;
  const outs = state.outputs[node];
  if (!outs) throw new Error(`node "${node}" has not produced outputs yet`);
  const v = outs[key];
  if (v === undefined) throw new Error(`node "${node}" has no output "${key}"`);
  return v;
}

/** Resolve a reference to a string (for `document` fields). */
export function resolveRefString(state: RefState, ref: string): string {
  const v = resolveRef(state, ref);
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "report" in (v as Record<string, unknown>)) {
    return String((v as Record<string, unknown>).report ?? "");
  }
  return JSON.stringify(v);
}

/** Resolve a reference to an artifact (for `context` fields). */
export function resolveRefArtifact(state: RefState, ref: string): Artifact | null {
  const m = ref.match(/^\$nodes\.([A-Za-z0-9_]+)\.outputs\.(report|table|rating|ratings)$/);
  if (!m) return null;
  const [, node] = m;
  return state.artifacts.find((a) => a.nodeId === node) ?? null;
}

/** Collect all refs in a node's config (used by the compiler for validation). */
export function collectRefs(config: unknown): string[] {
  const refs: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string" && v.startsWith("$")) refs.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(config);
  return refs;
}
