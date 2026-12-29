/** Node type contract — every node type implements this. */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { Artifact, WorkflowInput, TraceEvent } from "../types.js";
import type { RefState } from "../refs.js";
import type { z } from "zod";

/** What every node executor receives. */
export interface NodeCtx {
  userId: string;
  /** This node's own config from the definition JSON (already Zod-parsed). */
  config: unknown;
  /** Current workflow state: input + accumulated artifacts + outputs. */
  state: RefState;
  /** Resolve a reference to its content. */
  resolve: (ref: string) => unknown;
  /** Resolve a reference to a string (for `document` fields). */
  resolveString: (ref: string) => string;
  /** Key-pool model, built on demand. Pass the card's pinned model id to
   *  get that model instead of the run default. */
  model: (id?: string) => Promise<BaseChatModel>;
  /** Merged key record (DB + env + file in CLI mode) — model + web-search creds. */
  llmKeys?: Record<string, string>;
  /** Abort signal — fires when the workflow is cancelled. */
  signal: AbortSignal;
  /** Push a trace event to the workflow's live feed. */
  trace: (e: TraceEvent) => void;
  /** Persist an artifact to disk and record it in state. */
  put: (a: { kind: Artifact["kind"]; title: string; mimeType: string; content: string }) => Promise<Artifact>;
}

/** A node type: its config schema, declared outputs, and the executor. */
export interface NodeType<C = unknown> {
  /** Zod schema for this node's config in the definition JSON. */
  configSchema: z.ZodType<C>;
  /** Declared output keys → shapes (what $refs may point at). */
  outputs: Record<string, z.ZodType>;
  /** Run the node. Returns the outputs map (keyed by output name). */
  run: (ctx: NodeCtx & { config: C }) => Promise<Record<string, unknown>>;
}
