/**
 * Shared run types — the TraceEvent union is the SSE/trace contract the
 * client's timeline renders; Budget is the step/token/wall-clock cap shape.
 */

export interface Budget {
  /** Max model rounds (LLM turns — one turn may fire several tool calls)
   *  → the graph's recursion backstop. The run normally ends when the agent
   *  stops calling tools; this only bounds a runaway. */
  maxSteps: number;
  /** Wall-clock cap in ms; absent/0 = off. */
  maxMs?: number;
  /** Cumulative token cap for the run (input + output); absent/0 = off.
   *  Catches the gap a step limit leaves open: few steps, enormous context. */
  maxTokens?: number;
  /** Legacy fields — no longer used by the deepagents engine, kept so old
   *  agent rows/requests parse. */
  cbSessions: number;
  cbSessionSteps: number;
}

export const DEFAULT_BUDGET: Budget = {
  // Hours-long runs: the agent stops on its own; 500 rounds only bounds a
  // runaway (the user kill switch and an optional wall clock are the other stops).
  maxSteps: 500,
  // Off by default: no wall clock unless configured (budget.maxMs).
  maxMs: undefined,
  // Off by default: no token ceiling unless configured (budget.maxTokens).
  maxTokens: undefined,
  cbSessions: 3,
  cbSessionSteps: 8,
};

function clampNum(value: number | undefined, def: number, lo: number, hi: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, n));
}

export function clampBudget(partial: Partial<Budget> | undefined): Budget {
  const b = { ...DEFAULT_BUDGET, ...(partial ?? {}) };
  // maxMs: explicit 0 keeps "off"; absent = off too (no default clock — long runs).
  const maxMs = b.maxMs ? clampNum(b.maxMs, b.maxMs, 30_000, 24 * 3_600_000) : undefined;
  const maxTokens = b.maxTokens ? clampNum(b.maxTokens, b.maxTokens, 1_000, 100_000_000) : undefined;
  return {
    maxSteps: clampNum(b.maxSteps, DEFAULT_BUDGET.maxSteps, 1, 5_000),
    ...(maxMs ? { maxMs } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    cbSessions: clampNum(b.cbSessions, DEFAULT_BUDGET.cbSessions, 1, 10),
    cbSessionSteps: clampNum(b.cbSessionSteps, DEFAULT_BUDGET.cbSessionSteps, 1, 20),
  };
}

/** Pipeline phase — groups the live timeline into human-readable stages. */
export type RunPhase = "run";

/** A single evidence event emitted by the loop; the report builder consumes these. */
export type TraceEvent =
  | { type: "thought"; text: string; agent?: string }
  | { type: "tool_call"; tool: string; toolCallId: string; args: unknown; summary?: string; agent?: string }
  | { type: "tool_result"; tool: string; toolCallId: string; status: "ok" | "error"; result: unknown; durationMs: number; summary?: string; agent?: string }
  | { type: "log"; text: string; agent?: string }
  /** Marks a pipeline stage transition for the live timeline. */
  | { type: "phase"; phase: RunPhase; label: string; detail?: string }
  /** Workspace file count/bytes changed after a tool call (advisory). */
  | { type: "kb"; files: number; bytes: number; agent?: string }
  /** Live token burn checkpoint (milestones during the run; the final tally
   *  is appended by the API as its own usage row). */
  | {
      type: "usage";
      tokensIn: number;
      tokensOut: number;
      totalIn: number;
      peakInput: number;
      /** The latest single model call's input — the meter's live fill. */
      lastInput: number;
      steps: number;
      toolCalls: number;
      userMessages: number;
      agent?: string;
    }
  /** The run's configured limits, emitted once at start — the UI renders
   *  used/limit gauges ("9/15 rounds · 626K/5M tokens") from it. */
  | {
      type: "budget";
      maxSteps: number;
      maxMs?: number;
      /** The SELECTED MODEL's real windows (config/models.yaml) — the meter's
       *  denominator and the summarizer's trigger; absent → fallbacks. */
      contextLimit?: number;
      maxOutput?: number;
      agent?: string;
    };

/** Error patterns worth a fresh key/model attempt (key rotation lives in api/runs).
 *  413/"too large" is model-specific context overflow — rotation to another model fixes it. */
export const RETRYABLE_ERROR =
  /rate[-_ ]?limit|429|quota|insufficient|timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|network|socket hang up|502|503|504|529|overloaded|413|too large|context length|max tokens|maximum context/i;

/** Human-facing error message: strip provider noise, keep the actionable bit. */
export function friendlyError(message: string): string {
  return String(message)
    .replace(/\s+/g, " ")
    .replace(/^Error:\s*/i, "")
    .trim()
    .slice(0, 300);
}
