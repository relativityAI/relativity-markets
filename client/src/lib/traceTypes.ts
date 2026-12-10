/**
 * The trace event shape — shared by the reasoning feed (AgentActivity), the
 * SSE hook and the result page. Types only: the old TracePanel UI is gone
 * (AgentActivity renders the feed), so this file is the type's home.
 */

export interface TraceEvent {
    seq: number;
    ts: number;
    type: "thought" | "tool_call" | "tool_result" | "decision" | "step" | "log" | "phase" | "canvas_block" | "usage" | "budget";
    key: string;
    text?: string;
    tool?: string;
    tool_call_id?: string;
    args?: unknown;
    result?: unknown;
    status?: string;
    duration_ms?: number;
    score?: number;
    label?: string;
    /** Human summary of what a tool call / section step did. */
    summary?: string;
    /** Friendly error sentence for a failed step (never a raw provider dump). */
    error?: string;
    /** Pipeline phase for grouping (run | assemble). */
    phase?: string;
    /** usage event — the run's final LLM token tally (harness runs). */
    value?: { tokens_in?: number; tokens_out?: number; peak_input?: number; tool_calls?: number; steps?: number; max_steps?: number };
}
