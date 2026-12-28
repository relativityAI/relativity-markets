/** Artifact store — files on disk under the workflow run's directory. */
import { join } from "node:path";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import type { Artifact } from "./types.js";

export function workflowDir(runId: string): string {
  return join(process.cwd(), "data", "runs", runId);
}

export function artifactsDir(runId: string): string {
  return join(workflowDir(runId), "artifacts");
}

export function tracesDir(runId: string): string {
  return join(workflowDir(runId), "traces");
}

/** Write an artifact file and return its record. */
export async function putArtifact(
  runId: string,
  nodeId: string,
  kind: Artifact["kind"],
  title: string,
  mimeType: string,
  content: string,
): Promise<Artifact> {
  const dir = artifactsDir(runId);
  mkdirSync(dir, { recursive: true });
  const ext = kind === "report" ? "md" : "json";
  const filename = `${nodeId}-${kind}.${ext}`;
  const uri = join(dir, filename);
  writeFileSync(uri, content);
  return { id: `${runId}-${nodeId}-${kind}`, kind, title, nodeId, uri, mimeType };
}

/** Read an artifact's content from disk. */
export function readArtifact(a: Artifact): string {
  try {
    return readFileSync(a.uri, "utf8");
  } catch {
    return "";
  }
}

/** Append a node's trace events to the run's trace file. */
export function appendTrace(runId: string, events: unknown[]): void {
  const dir = tracesDir(runId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "trace.json");
  let existing: unknown[] = [];
  if (existsSync(file)) {
    try {
      existing = JSON.parse(readFileSync(file, "utf8"));
    } catch { /* fresh start */ }
  }
  writeFileSync(file, JSON.stringify([...existing, ...events], null, 2));
}

/** The run's persisted trace — what the SSE endpoint replays for a reader
 *  that connects after the events happened (or after a restart emptied the
 *  in-memory hub). Missing file = no events yet, never an error. */
export function readTrace(runId: string): unknown[] {
  try {
    const v = JSON.parse(readFileSync(join(tracesDir(runId), "trace.json"), "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
