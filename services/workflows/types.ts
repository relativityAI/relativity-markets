/** Shared workflow types — one Artifact record, one input shape, one result. */
import type { TraceEvent } from "../harness/types.js";
export type { TraceEvent };

/** A generated output: report markdown, a table, or a rating (single or
 *  the ratings list). Content lives on disk; the state carries only this
 *  reference. */
export interface Artifact {
  id: string;
  kind: "report" | "table" | "rating" | "ratings";
  title: string;
  nodeId: string;
  /** Relative path to the content file under the workflow run dir. */
  uri: string;
  mimeType: string;
  /** Set when an agent node produced the artifact (for debugging). */
  nodeRunId?: string;
}

/** The validated workflow input — what the run form collected. */
export interface WorkflowInput {
  /** Ticker, taxonomy group key, "US"/"IN" market, or portfolio id. */
  symbol: string;
  /** Display name (group name, share name, etc.). */
  name: string;
  /** NSE / SEC. */
  source: string;
  /** Entity kind from the definition (stock/market/group/portfolio) — the
   *  prompt uses it so an agent never mistakes "IN" for a ticker. */
  entity?: string;
  /** Raw config the form posted (per-node overrides, model, mcp, yahoo…). */
  config?: Record<string, unknown>;
}

export interface WorkflowRunResult {
  id: string;
  status: "COMPLETED" | "FAILED" | "ABORTED";
  artifacts: Artifact[];
  error: string | null;
}
