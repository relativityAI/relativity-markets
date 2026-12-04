/**
 * Round budget — the stop condition the graph never had. LangGraph's loop only
 * ends when the model stops calling tools, and run 5cde77d5 shows what happens
 * when a fast model never does: 34 tool calls (8× chart with overlapping
 * windows, 12× historical…), zero report_write calls, and a raw
 * "Recursion limit of 96 reached without hitting a stop condition" crash — the
 * step budget died ~3 minutes in, before any clock-based nudge could fire.
 *
 * This middleware owns the budget in model rounds AND total tokens, and walks
 * the agent home:
 *   rounds < writeFrom AND tokens under budget → everything allowed;
 *   otherwise the write phase: research tools get a refusal pointing at
 *     report_write; the write helpers (report_write, todos, filesystem reads,
 *     workspace execute) keep working;
 *   rounds ≥ ceilingAt → only report_write/write_todos remain, and the graph's
 *     recursionLimit (see engine runConfig) is sized so it can never fire
 *     first.
 *
 * Two triggers feed the same write phase: the STEP budget (writeFrom) and the
 * TOKEN budget (total input+output across the run — the mapper's live stats).
 * Whichever spends first flips the run to writing, so the report always gets
 * dedicated rounds instead of the leftovers.
 */
import { createMiddleware } from "langchain";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import type { ReportCanvas } from "./report/canvas.js";
import type { TraceEvent } from "./types.js";

export interface RoundBudgetState {
  rounds: number;
  /** Model round where the write phase begins (research tools refused). */
  writeFrom: number;
  /** Model round where only report_write/write_todos remain. */
  ceilingAt: number;
  /** Token budget: total LLM tokens (input+output) the run may spend, and the
   *  live counter (the run's TraceMapper stats). Absent/0 max = off. */
  tokens?: { max: number; used: () => number };
  /** Set once the token budget trips — the engine surfaces it in the run notes. */
  tokenSpent?: boolean;
}

/** Tools the write phase keeps: the report surface, plan state, and everything
 *  that serves a report already gathered (evidence re-reads, workspace notes,
 *  calculations). Everything else — the domain/MCP gather tools — is refused. */
export const WRITE_PHASE_TOOLS = new Set([
  "report_write", "write_todos", "read_file", "ls", "write_file", "edit_file",
  "execute", "glob", "grep",
]);

export function createRoundBudgetMiddleware(
  state: RoundBudgetState,
  canvas: ReportCanvas,
  emit?: (e: TraceEvent) => void,
) {
  // writeFrom 1 = the harness's FORCED write mode (the resume path) — the
  // resume announcement already explains it, so no budget switch log and no
  // "budget spent" framing in the steering message.
  const forced = state.writeFrom <= 1;
  const said = { writePhase: forced, tokens: false, ceiling: false, ceilingNudged: false };
  const log = (text: string) => emit?.({ type: "log", text });
  const tokensSpent = () => !!state.tokens && state.tokens.max > 0 && state.tokens.used() >= state.tokens.max;
  return createMiddleware({
    name: "RoundBudget",
    beforeModel: () => {
      state.rounds += 1;
      const tokenSpent = tokensSpent();
      if (tokenSpent) state.tokenSpent = true;
      if (state.rounds >= state.ceilingAt) {
        if (!said.ceiling) {
          said.ceiling = true;
          log("🏁 Write ceiling reached — only report_write (and the todo list) still work; every other tool call is refused until the report is done.");
        }
        if (canvas.sectionCount() === 0) {
          return {
            messages: [new HumanMessage("🏁 FINAL CALL: call report_write once with the sections the evidence you have can support, then stop.")],
          };
        }
        // Sections exist — one explicit wrap-up so the model stops calling
        // tools instead of wandering into the graph's recursion backstop.
        if (!said.ceilingNudged) {
          said.ceilingNudged = true;
          return {
            messages: [new HumanMessage("🏁 Write ceiling: the report is on the canvas — finish a section only if one is still missing, then stop calling tools.")],
          };
        }
        return undefined;
      }
      if (state.rounds >= state.writeFrom || tokenSpent) {
        if (tokenSpent && state.rounds < state.writeFrom && !said.tokens) {
          said.tokens = true;
          log("⚡ Token budget spent — the agent was switched to write mode: gather tools now return a refusal, report_write and its helpers still work.");
        }
        if (!said.writePhase && state.rounds >= state.writeFrom) {
          said.writePhase = true;
          if (!forced) log("🧭 Step budget spent — the agent was switched to write mode: gather tools now return a refusal, report_write and its helpers still work.");
        }
        return {
          messages: [new HumanMessage(forced
            ? "⏳ Write the report now — call report_write once per section, one section per call, with the evidence already in this conversation and the workspace. When the report is done, stop."
            : `⏳ ${tokenSpent && state.rounds < state.writeFrom ? "TOKEN" : "STEP"} BUDGET SPENT: stop gathering. Call report_write once per section — one section per call — with the evidence already in this conversation and the workspace. Partial sections beat no report. When the report is done, stop.`)],
        };
      }
      return undefined;
    },
    wrapToolCall: async (request, handler) => {
      const name = request.toolCall?.name ?? "";
      if (state.rounds < state.writeFrom && !tokensSpent()) return handler(request);
      const ceiling = state.rounds >= state.ceilingAt;
      const allowed = ceiling
        ? name === "report_write" || name === "write_todos"
        : WRITE_PHASE_TOOLS.has(name);
      if (allowed) return handler(request);
      return new ToolMessage({
        content: `⛔ ${name} is unavailable — the run's budget is spent (steps or tokens) and the report still needs writing. Use report_write (one section per call) with the evidence you already have, then finish.`,
        tool_call_id: request.toolCall?.id ?? "",
        name: request.toolCall?.name,
        status: "error",
      });
    },
  });
}
