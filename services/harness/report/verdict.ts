/**
 * Report quality verdict — the titler pattern (ChatGPT chat titles, OpenCode
 * session titles): one cheap call, off the critical path, tiny input, plain
 * reply. Failure = no verdict, never a fabricated grade. Never touches the
 * report.
 */
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

export const VERDICTS = ["Very Poor", "Poor", "Fair", "Good", "Excellent"] as const;
export type Verdict = (typeof VERDICTS)[number];

const SYSTEM =
  "You rate REPORT QUALITY on one fixed scale: Very Poor, Poor, Fair, Good, Excellent. " +
  "Judge the artifact only — completeness against its stated structure, cited evidence behind claims, " +
  "figures, number discipline, coherence. Do NOT judge the investment conclusion. " +
  "Reply with ONE band name and nothing else.";

/** Grading input: the report markdown, capped. */
export function reportDigest(markdown: string): string {
  return markdown.slice(0, 8_000);
}

export async function gradeReport(o: {
  /** The report markdown. */
  text: string;
  model: BaseChatModel;
  abortSignal?: AbortSignal;
}): Promise<Verdict | null> {
  if (o.abortSignal?.aborted || !o.text.trim()) return null;
  try {
    const r = await o.model.invoke([new SystemMessage(SYSTEM), new HumanMessage(reportDigest(o.text))], {
      // ponytail: room for a reasoning model's preamble; a band name is tiny.
      maxTokens: 512,
      ...(o.abortSignal ? { signal: o.abortSignal } : {}),
    } as any);
    const text = (typeof r.content === "string" ? r.content : "").trim();
    return VERDICTS.find((v) => text.toLowerCase().replace(/^a[n]?\s+/, "").includes(v.toLowerCase())) ?? null;
  } catch {
    return null; // no verdict — never a fabricated grade
  }
}
