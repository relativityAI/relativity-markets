/**
 * Structured LLM calls with usage reporting — table/rating nodes call
 * `withStructuredOutput` directly (no harness loop), so no usage events would
 * ever fire and their token rows read 0. LangChain strips `usage_metadata`
 * from the parsed output; an LLMEnd callback still sees it. Forward it as a
 * cumulative-per-node usage trace event (the CLI's delta logic expects
 * running totals, so accumulate across retries).
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { ZodTypeAny } from "zod";
import type { TraceEvent } from "../types.js";

export async function invokeStructured<T>(
  m: BaseChatModel,
  schema: ZodTypeAny,
  messages: unknown[],
  config: Record<string, unknown>,
  trace: (e: TraceEvent) => void,
): Promise<T> {
  let accIn = 0;
  let accOut = 0;
  const cb = {
    handleLLMEnd(llmOutput: any): void {
      const u = llmOutput?.llmOutput?.usage ?? llmOutput?.llmOutput?.tokenUsage ?? llmOutput?.usage;
      const tokensIn = Number(u?.prompt_tokens ?? u?.promptTokens ?? 0);
      const tokensOut = Number(u?.completion_tokens ?? u?.completionTokens ?? 0);
      if (!tokensIn && !tokensOut) return;
      accIn += tokensIn;
      accOut += tokensOut;
      trace({
        type: "usage",
        tokensIn: accIn,
        tokensOut: accOut,
        totalIn: accIn,
        peakInput: tokensIn,
        lastInput: tokensIn,
        steps: 1,
        toolCalls: 0,
        userMessages: 1,
      });
    },
  };
  return (m as any)
    .withStructuredOutput(schema)
    .invoke(messages, { ...config, callbacks: [cb] }) as Promise<T>;
}
