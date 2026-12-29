/** ratings node — one structured-output LLM call → the ratings LIST: every
 *  subject the document names, each with its own 0–10 score and reasoning.
 *  Separate from `rating` (which grades the document as a whole): this is
 *  what the feed turns into one card per subject. */
import { z } from "zod";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { NodeType, NodeCtx } from "./types.js";
import { RefSchema } from "../dsl.js";
import { RatingsSchema, ArtifactSchema } from "../state.js";
import { promptFile } from "../../harness/agents/promptFiles.js";

const RatingsConfig = z.object({
  /** The document to read the subjects from — the research report. */
  document: RefSchema,
  /** Which subjects in it to rate (the report may mention far more). */
  instruction: z.string().min(1),
  /** Extra refs riding along as context (an upstream report, a table). */
  context: z.array(RefSchema).default([]),
});

export const ratingsNode: NodeType<z.infer<typeof RatingsConfig>> = {
  configSchema: RatingsConfig,
  outputs: { ratings: ArtifactSchema },
  run: async (ctx: NodeCtx & { config: z.infer<typeof RatingsConfig> }) => {
    const { config, resolveString, model, trace, put } = ctx;
    const doc = resolveString(config.document);
    if (!doc.trim()) throw new Error(`ratings node: document is empty`);

    // Upstream context, separated so the model reads the subjects first.
    const extra = config.context
      .map((ref) => resolveString(ref))
      .filter((s) => s.trim())
      .join("\n\n---\n\n");

    trace({ type: "log", text: "rating every subject" });
    const m = await model();
    const { invokeStructured } = await import("./structured.js");
    const body = `Scope: ${config.instruction}\n\n${doc}${extra ? `\n\n---\n\nAdditional context:\n\n${extra}` : ""}`;
    const parsed = await invokeStructured<z.infer<typeof RatingsSchema>>(
      m,
      RatingsSchema,
      [new SystemMessage(promptFile("ratings")), new HumanMessage(body)],
      { maxTokens: 4096 },
      trace,
    );

    const ratings = parsed.ratings.map((r) => ({ ...r, score: Math.round(r.score * 10) / 10 }));
    const artifact = await put({
      kind: "ratings",
      title: `Ratings (${ratings.length})`,
      mimeType: "application/json",
      content: JSON.stringify({ ratings }, null, 2),
    });
    return { ratings: artifact };
  },
};
