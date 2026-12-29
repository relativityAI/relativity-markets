/** table node — one structured-output LLM call → {title, columns, rows}. */
import { z } from "zod";
import { HumanMessage } from "@langchain/core/messages";
import type { NodeType, NodeCtx } from "./types.js";
import { RefSchema } from "../dsl.js";
import { TableSchema, ArtifactSchema } from "../state.js";

const TableConfig = z.object({
  document: RefSchema,
  instruction: z.string().min(1),
});

export const tableNode: NodeType<z.infer<typeof TableConfig>> = {
  configSchema: TableConfig,
  outputs: { table: ArtifactSchema },
  run: async (ctx: NodeCtx & { config: z.infer<typeof TableConfig> }) => {
    const { config, resolveString, model, trace, put } = ctx;
    const doc = resolveString(config.document);
    if (!doc.trim()) throw new Error(`table node: document is empty`);

    trace({ type: "log", text: "extracting table" });
    const m = await model();
    const { renderWorkflowPrompt } = await import("../prompts.js");
    const { invokeStructured } = await import("./structured.js");
    const parsed = await invokeStructured<z.infer<typeof TableSchema>>(
      m,
      TableSchema,
      [new HumanMessage(renderWorkflowPrompt("table-extract", { instruction: config.instruction, document: doc }))],
      { maxTokens: 4096 },
      trace,
    );

    const artifact = await put({
      kind: "table",
      title: parsed.title,
      mimeType: "application/json",
      content: JSON.stringify(parsed, null, 2),
    });
    return { table: artifact };
  },
};
