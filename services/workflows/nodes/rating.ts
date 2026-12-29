/** rating node — one structured-output LLM call → {score, rationale} on the
 *  0–10 scale. The stars and the donut downstream are drawn from the number;
 *  no band words are ever produced here. */
import { z } from "zod";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { NodeType, NodeCtx } from "./types.js";
import { RefSchema } from "../dsl.js";
import { RatingSchema, ArtifactSchema } from "../state.js";
import { promptFile } from "../../harness/agents/promptFiles.js";

const RatingConfig = z.object({
  document: RefSchema,
});

export const ratingNode: NodeType<z.infer<typeof RatingConfig>> = {
  configSchema: RatingConfig,
  outputs: { rating: ArtifactSchema },
  run: async (ctx: NodeCtx & { config: z.infer<typeof RatingConfig> }) => {
    const { config, resolveString, model, trace, put } = ctx;
    const doc = resolveString(config.document);
    if (!doc.trim()) throw new Error(`rating node: document is empty`);

    trace({ type: "log", text: "rating" });
    const m = await model();
    const { invokeStructured } = await import("./structured.js");
    const parsed = await invokeStructured<z.infer<typeof RatingSchema>>(
      m,
      RatingSchema,
      [
        new SystemMessage(promptFile("rating")),
        new HumanMessage(doc),
      ],
      { maxTokens: 768 },
      trace,
    );

    const score = Math.round(parsed.score * 10) / 10;
    const artifact = await put({
      kind: "rating",
      title: `Rating: ${score}/10`,
      mimeType: "application/json",
      content: JSON.stringify({ ...parsed, score }, null, 2),
    });
    return { rating: artifact };
  },
};
