/**
 * Opportunity card generator — the workflow's one non-agent process kind.
 *
 * One cheap structured call per upstream report (the titler pattern again):
 * the report's headline facts become the card's title + one-liner. Failure
 * never blocks the workflow — the caller falls back to deterministic text
 * carved out of the report itself (heading, first paragraph).
 */
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import { z } from "zod";
import { jsonrepair } from "jsonrepair";
import { reportDigest } from "../harness/report/verdict.js";
import { renderPrompt } from "../harness/agents/promptFiles.js";
import { log } from "../api/logger.js";

export const OpportunityCardSchema = z.object({
  title: z.string().min(4).max(160),
  one_liner: z.string().min(10).max(400),
});
export type OpportunityCardDraft = z.infer<typeof OpportunityCardSchema>;

/** Pull the first JSON object out of a reply that may wear prose or fences. */
export function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) return fenced[1];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

/** Deterministic fallback: the report's own heading + opening line. Never an
 *  LLM — a broken model call still yields an honest card. */
export function cardFromReport(entityName: string, report: string): OpportunityCardDraft {
  const lines = report.split("\n").map((l) => l.trim()).filter(Boolean);
  const heading = lines.find((l) => /^#{1,3}\s+/.test(l))?.replace(/^#{1,3}\s+/, "");
  const body = lines.find((l) => !/^#{1,3}\s+/.test(l) && !/^\|/.test(l) && l.length > 30);
  const title = (heading || entityName).slice(0, 90);
  const one_liner = (body || `${entityName} — research report`).replace(/\s+/g, " ").slice(0, 220);
  return { title, one_liner };
}

export async function generateOpportunityCard(o: {
  userId: string;
  entityName: string;
  report: string;
}): Promise<OpportunityCardDraft | null> {
  if (!o.report.trim()) return null;
  try {
    // Lazy: the harness barrel (langgraph, provider SDKs) loads on the first
    // card, not at boot — same trick as runs.ts.
    const [{ fetchUserKeys }, { keyPool }, harness] = await Promise.all([
      import("../api/provision.js"),
      import("../api/keypool.js"),
      import("../harness/index.js"),
    ]);
    const { llmKeys } = await fetchUserKeys(o.userId);
    const modelId = keyPool.getDefaultModel(llmKeys);
    if (!modelId) return null;
    const { apiKey } = keyPool.pickKey(modelId, llmKeys);
    const model = harness.buildModel(modelId, llmKeys as any, apiKey);
    const r = await model.invoke(
      [new SystemMessage(renderPrompt("output-card")), new HumanMessage(`Entity: ${o.entityName}\n\nReport:\n${reportDigest(o.report)}`)],
      { maxTokens: 700 } as any,
    );
    const text = typeof r.content === "string" ? r.content : "";
    const parsed = OpportunityCardSchema.safeParse(JSON.parse(jsonrepair(extractJson(text))));
    return parsed.success ? parsed.data : null;
  } catch (e: any) {
    log.warn("[workflow]", `card generation failed for ${o.entityName}: ${e?.message || e}`);
    return null;
  }
}
