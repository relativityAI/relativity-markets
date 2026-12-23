/**
 * Output formats — the registry that decides what a workflow hands back.
 *
 * An output step receives the artifacts its parents produced (grouped per
 * entity), runs ONE handler, and writes a small JSON summary to its step row.
 * Adding Excel/Word later = one entry here, zero engine edits. The card
 * generator (cards.ts) is just the opportunity-card entry's helper — the
 * LLM-call + deterministic-fallback pattern every format reuses.
 */
import { randomUUID } from "node:crypto";
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import { z } from "zod";
import { jsonrepair } from "jsonrepair";
import { log } from "../api/logger.js";
import { getRunRow, updateRunRow, insertOpportunityCardRow } from "../db/repo.js";
import { fromJson } from "../db/sqlite.js";
import { renderPrompt } from "../harness/agents/promptFiles.js";
import { generateOpportunityCard, cardFromReport, extractJson } from "./cards.js";

/** One thing flowing along an edge: a finished run's report (or a previous
 *  output step's pass-through of it), tagged with where it came from. */
export interface Artifact {
  entity: string | null;
  name: string;
  /** NSE/SEC — carried from the input group so row-fanned runs know it. */
  source: string;
  analysisRunId: string | null;
  markdown: string;
  data: Record<string, unknown>;
}

interface OutputCtx {
  userId: string;
  workflowRunId: string;
  /** Every parent artifact for this entity (1 in a chain, 2+ after a join). */
  group: Artifact[];
  entity: string | null;
  name: string;
  /** The group's reports joined — what handlers read. */
  markdown: string;
  runIds: string[];
  config: { format: string; cardKind?: string };
}

interface OutputResult {
  /** Written to workflow_steps.output — the timeline reads this. */
  output: Record<string, unknown>;
}

interface OutputFormatDef {
  label: string;
  /** Write-side contract: the engine parses every handler's output with this
   *  before the step row lands — a wrong shape fails the step, not the UI. */
  schema: z.ZodType<Record<string, unknown>>;
  run: (ctx: OutputCtx) => Promise<OutputResult>;
}

// ── helpers ─────────────────────────────────────────────────────────────────

/** The first markdown table in the report (header + separator + rows). */
function parseMarkdownTable(md: string): { columns: string[]; rows: string[][] } | null {
  const lines = md.split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    if (!lines[i].trim().startsWith("|") || !/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) continue;
    const columns = cells(lines[i]);
    const rows: string[][] = [];
    for (let j = i + 2; j < lines.length && lines[j].trim().startsWith("|"); j++) rows.push(cells(lines[j]));
    if (columns.length && rows.length) return { columns, rows };
  }
  return null;
}

const TableSchema = z.object({
  // Wide enough for metric-dense screens (CANSLIM alone is ~15 columns).
  columns: z.array(z.string().min(1).max(120)).min(1).max(30),
  rows: z.array(z.array(z.string().max(300))).max(60),
});

/** The fixed rating contract — flow 1's rating node, always structured. */
const RatingSchema = z.object({
  score: z.number().min(1).max(10),
  confidence: z.enum(["low", "medium", "high"]),
  rationale: z.string().min(1).max(600),
});

/** The final ranking contract — flow 2's ranking node, best-first. */
const RankingSchema = z.object({
  rows: z
    .array(
      z.object({
        rank: z.number().int().positive(),
        ticker: z.string().min(1).max(20),
        company: z.string().max(160),
        score: z.number().min(1).max(10),
        thesis: z.string().max(300),
      }),
    )
    .min(1)
    .max(60),
});

/** The default model for output agents — the cards.ts dance, once. */
async function outputModel(userId: string): Promise<{ model: any; modelId: string } | null> {
  const [{ fetchUserKeys }, { keyPool }, harness] = await Promise.all([
    import("../api/provision.js"),
    import("../api/keypool.js"),
    import("../harness/index.js"),
  ]);
  const { llmKeys } = await fetchUserKeys(userId);
  const modelId = keyPool.getDefaultModel(llmKeys);
  if (!modelId) return null;
  const { apiKey } = keyPool.pickKey(modelId, llmKeys);
  return { model: harness.buildModel(modelId, llmKeys as any, apiKey), modelId };
}

/** One structured output-agent call: prompt file → model → extract →
 *  jsonrepair → zod. Null when anything fails (callers fail loudly or fall
 *  back) — the LLM-call + deterministic-fallback pattern, shared. */
async function llmStructured<T>(o: {
  userId: string;
  system: string;
  input: string;
  schema: z.ZodType<T>;
  maxTokens?: number;
}): Promise<T | null> {
  try {
    const built = await outputModel(o.userId);
    if (!built) return null;
    const r = await built.model.invoke([new SystemMessage(o.system), new HumanMessage(o.input)], {
      maxTokens: o.maxTokens ?? 2000,
    } as any);
    const text = typeof r.content === "string" ? r.content : "";
    const parsed = o.schema.safeParse(JSON.parse(jsonrepair(extractJson(text))));
    return parsed.success ? parsed.data : null;
  } catch (e: any) {
    log.warn("[workflow]", `structured output failed: ${e?.message || e}`);
    return null;
  }
}

/** No table in the markdown → one cheap structured call (the card pattern). */
async function llmExtractTable(o: { userId: string; entityName: string; report: string }): Promise<{ columns: string[]; rows: string[][] } | null> {
  return llmStructured({
    userId: o.userId,
    system: renderPrompt("output-table"),
    input: `Entity: ${o.entityName}\n\nReport:\n${o.report.slice(0, 24_000)}`,
    schema: TableSchema,
    maxTokens: 2000,
  });
}

// ── the formats ─────────────────────────────────────────────────────────────

/** The report output agent: the analyst's raw analysis → the shipped report.
 *  The report rules live ONLY in output-report.md — analysts never see them. */
async function reportOutput(ctx: OutputCtx): Promise<OutputResult> {
  const built = await outputModel(ctx.userId);
  if (!built) throw new Error("no model available for the report agent");
  const r = await built.model.invoke(
    [
      new SystemMessage(renderPrompt("output-report")),
      new HumanMessage(`Entity: ${ctx.name}\n\nAnalysis:\n${ctx.markdown.slice(0, 60_000)}`),
    ],
    { maxTokens: 8000 } as any,
  );
  const markdown = (typeof r.content === "string" ? r.content : "").trim();
  if (!markdown) throw new Error("the report agent returned an empty report");
  return { output: { markdown, chars: markdown.length, sources: ctx.runIds.length } };
}

/** The rating output agent: one structured call over the analysis — always
 *  runs, always structured (no format knob). */
async function ratingOutput(ctx: OutputCtx): Promise<OutputResult> {
  const rating = await llmStructured({
    userId: ctx.userId,
    system: renderPrompt("output-rating"),
    input: `Entity: ${ctx.name}\n\nAnalysis:\n${ctx.markdown.slice(0, 40_000)}`,
    schema: RatingSchema,
    maxTokens: 700,
  });
  if (!rating) throw new Error("the rating agent returned no rating");
  return { output: { ...rating } };
}

/** The ranking output agent: the analyst's per-stock analyses → the final
 *  ranked table, best-first. */
async function rankingOutput(ctx: OutputCtx): Promise<OutputResult> {
  const ranking = await llmStructured({
    userId: ctx.userId,
    system: renderPrompt("output-ranking"),
    input: `Group: ${ctx.name}\n\nAnalyses:\n${ctx.markdown.slice(0, 60_000)}`,
    schema: RankingSchema,
    maxTokens: 4000,
  });
  if (!ranking) throw new Error("the ranking agent returned no ranking");
  return { output: { ...ranking } };
}

/** Grade the group's report and stamp it onto every backing run (their own
 *  markdown preserved) — the feed's live-verdict JOIN then shows the stars. */
async function verdictOutput(ctx: OutputCtx): Promise<OutputResult> {
  const { gradeMarkdown } = await import("../api/runs.js"); // lazy: heavy harness barrel
  const verdict = await gradeMarkdown(ctx.userId, ctx.markdown);
  if (!verdict) throw new Error("the grader returned no verdict");
  for (const id of ctx.runIds) {
    const row = await getRunRow(ctx.userId, id);
    const own = fromJson<{ markdown?: string }>(row?.report, {}).markdown ?? ctx.markdown;
    await updateRunRow(id, { report: { markdown: own, verdict } }).catch((e: any) =>
      log.warn("[workflow]", `verdict write failed for run ${id}: ${e?.message || e}`),
    );
  }
  return { output: { verdict } };
}

/** Title + one-liner for the opportunities feed (cards.ts, unchanged logic). */
async function cardOutput(ctx: OutputCtx): Promise<OutputResult> {
  const draft =
    (await generateOpportunityCard({ userId: ctx.userId, entityName: ctx.name, report: ctx.markdown })) ??
    cardFromReport(ctx.name, ctx.markdown);
  const cardId = randomUUID();
  insertOpportunityCardRow({
    id: cardId,
    user_id: ctx.userId,
    kind: ctx.config.cardKind ?? "stock",
    workflow_run_id: ctx.workflowRunId,
    analysis_run_id: ctx.runIds[0] ?? null,
    title: draft.title,
    one_liner: draft.one_liner,
    payload: { entity: ctx.entity ?? undefined, name: ctx.name },
  });
  return { output: { card_id: cardId, title: draft.title, one_liner: draft.one_liner } };
}

/** The screened candidates as rows — table in the report wins, else one
 *  small extraction call; nothing found = honest ERROR step, never a fake table. */
async function screenerTableOutput(ctx: OutputCtx): Promise<OutputResult> {
  const table = parseMarkdownTable(ctx.markdown) ?? (await llmExtractTable({ userId: ctx.userId, entityName: ctx.name, report: ctx.markdown }));
  if (!table) throw new Error("no screening table found in the report");
  return { output: { columns: table.columns, rows: table.rows, row_count: table.rows.length } };
}

export const OUTPUT_FORMATS: Record<string, OutputFormatDef> = {
  report: {
    label: "Report",
    schema: z.object({ markdown: z.string().min(1), chars: z.number(), sources: z.number() }),
    run: reportOutput,
  },
  rating: { label: "Rating", schema: RatingSchema, run: ratingOutput },
  ranking: { label: "Ranking", schema: RankingSchema, run: rankingOutput },
  verdict: { label: "Verdict", schema: z.object({ verdict: z.string().min(1) }), run: verdictOutput },
  "opportunity-card": {
    label: "Opportunity card",
    schema: z.object({ card_id: z.string().min(1), title: z.string(), one_liner: z.string() }),
    run: cardOutput,
  },
  "screener-table": {
    label: "Screener table",
    schema: TableSchema.extend({ row_count: z.number().int().nonnegative() }),
    run: screenerTableOutput,
  },
};

type OutputFormat = keyof typeof OUTPUT_FORMATS;
export const OUTPUT_FORMAT_IDS = Object.keys(OUTPUT_FORMATS) as [OutputFormat, ...OutputFormat[]];
