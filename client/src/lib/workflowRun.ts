/** Workflow run plumbing for the console — the stream event shapes the
 *  engine publishes over SSE, the run's stored config snapshot (the CLI's
 *  top block) and artifact reads. One file: nothing else in the client
 *  needs to know the wire format. */
import axios from "axios";
import { API_BASE } from "@/db";

/** The resolved config block the engine stores on the run row at start —
 *  exactly what the CLI prints above the graph. */
export interface WfSnapshotAgent {
    node: string;
    card: string;
    cardId: string;
    /** The card's face — URL/data-URL, or "" for the monogram fallback. */
    icon: string;
    model: string;
    maxSteps?: number;
    maxMs?: number;
    types: string[];
    skills: string[];
}

export interface WfSnapshot {
    entity: string;
    name: string;
    source: string;
    user: string;
    model: string;
    modelOverride: boolean;
    budget: { maxSteps: number; maxTokens?: number };
    agents: WfSnapshotAgent[];
    yahoo: boolean;
    web: { ladder: string[]; pin: string };
    mcp: { name: string; on: boolean }[];
    skills: string[];
    keys: string;
}

/** Every event the workflow stream carries — trace events ride their own
 *  `type`, plus two the engine adds for the UI: per-node step transitions
 *  and the run's final status. `seq`/`ts` identify an event exactly, so a
 *  reconnect's replay never applies an event twice. */
export type WfStreamEvent =
    | { type: "thought"; text: string; seq: number; ts: number; node?: string }
    | { type: "tool_call"; tool: string; args: unknown; summary?: string; seq: number; ts: number; node?: string }
    | {
          type: "tool_result";
          tool: string;
          status: "ok" | "error";
          result: unknown;
          durationMs: number;
          summary?: string;
          seq: number;
          ts: number;
          node?: string;
      }
    | { type: "log"; text: string; seq: number; ts: number; node?: string }
    | {
          type: "usage";
          tokensIn: number;
          tokensOut: number;
          lastInput: number;
          peakInput: number;
          steps: number;
          seq: number;
          ts: number;
          node?: string;
      }
    | { type: "budget"; maxSteps: number; maxMs?: number; contextLimit?: number; seq: number; ts: number; node?: string }
    | { type: "step"; node: string; status: "RUNNING" | "DONE" | "ERROR"; output?: Record<string, unknown>; error?: string; seq: number; ts: number }
    | { type: "run_status"; status: string; error?: string; seq: number; ts: number }
    // phase / kb — advisory stage + workspace notices; the console skips them.
    | { type: string; seq: number; ts: number; node?: string; [k: string]: unknown };

/** The run's config snapshot, read off the run row's `context`. */
export function snapshotOf(context: Record<string, unknown> | undefined | null): WfSnapshot | null {
    const s = context?.__snapshot;
    return s && typeof s === "object" ? (s as WfSnapshot) : null;
}

/** One node's artifact content — report markdown, or the table/rating JSON. */
export async function fetchArtifact(runId: string, node: string, kind: string): Promise<string> {
    const { data } = await axios.get(`${API_BASE}/workflow-runs/${encodeURIComponent(runId)}/artifact`, {
        params: { node, kind },
        // The server picks the content type; axios hands markdown back as a
        // string and JSON back as an object — normalise to text either way.
        transformResponse: [(d: unknown) => d],
    });
    if (typeof data === "string") return data;
    return JSON.stringify(data ?? "", null, 2);
}
