/** Zod schemas for the workflow definition JSON — the DSL. */
import { z } from "zod";

/** A reference: "$nodes.<name>.outputs.<key>" or "$inputs.<field>". */
export const RefSchema = z
  .string()
  .regex(/^\$(inputs|nodes)(\.[A-Za-z0-9_]+)+$/, "invalid reference — must be $inputs.<field> or $nodes.<name>.outputs.<key>");

export const InputNodeSchema = z.object({
  label: z.string().default("Input"),
  config: z
    .object({
      entity: z.enum(["stock", "group", "market", "portfolio"]),
      agentTypes: z.array(z.string()).default([]),
    })
    .passthrough(),
});

export const NodeDefSchema = z
  .object({
    name: z.string().min(1),
    function: z.string().min(1),
    description: z.string().default(""),
  })
  .passthrough();

export const EdgeSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
});

export const WorkflowDefSchema = z.object({
  version: z.string().default("1.0"),
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  schedule: z.string().nullable().default(null),
  builtin: z.boolean().default(false),
  input: InputNodeSchema,
  nodes: z.array(NodeDefSchema).min(1),
  edges: z.array(EdgeSchema).min(1),
});

export type WorkflowDef = z.infer<typeof WorkflowDefSchema>;
export type NodeDef = z.infer<typeof NodeDefSchema>;
export type EdgeDef = z.infer<typeof EdgeSchema>;

/** Parse and validate a definition. Throws with the error message on failure. */
export function parseWorkflowDef(raw: unknown): WorkflowDef {
  return WorkflowDefSchema.parse(raw);
}
