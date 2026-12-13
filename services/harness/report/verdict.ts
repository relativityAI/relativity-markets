/**
 * Stock verdict — the titler pattern (ChatGPT chat titles, OpenCode session
 * titles): one cheap call, off the critical path, tiny input, plain reply.
 * Reads the analyst's conclusion and maps it onto the five-band scale; the
 * prompt lives in `agents/prompts/verdict.md`. Failure = no verdict, never a
 * fabricated grade. Never touches the report.
 */
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { promptFile } from "../agents/promptFiles.js";

export const VERDICTS = ["Very Poor", "Poor", "Fair", "Good", "Excellent"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Grading input: the report markdown. Head + tail, so the opening argument
 *  and the closing conclusion both reach the grader on a long report. */
export function reportDigest(markdown: string): string {
  const LIMIT = 12_000;
  if (markdown.length <= LIMIT * 2) return markdown.slice(0, LIMIT * 2);
  return `${markdown.slice(0, LIMIT)}\n\n[…]\n\n${markdown.slice(-LIMIT)}`;
}

export async function gradeReport(o: {
  /** The report markdown. */
  text: string;
  model: BaseChatModel;
  abortSignal?: AbortSignal;
}): Promise<Verdict | null> {
  if (o.abortSignal?.aborted || !o.text.trim()) return null;
  try {
    const r = await o.model.invoke([new SystemMessage(promptFile("verdict")), new HumanMessage(reportDigest(o.text))], {
      // ponytail: room for a reasoning model's preamble; a band name is tiny.
      maxTokens: 512,
      ...(o.abortSignal ? { signal: o.abortSignal } : {}),
    } as any);
    const text = (typeof r.content === "string" ? r.content : "").trim().replace(/^a[n]?\s+/i, "");
    const exact = VERDICTS.find((v) => text.toLowerCase() === v.toLowerCase());
    return exact ?? VERDICTS.find((v) => text.toLowerCase().includes(v.toLowerCase())) ?? null;
  } catch {
    return null; // no verdict — never a fabricated grade
  }
}
