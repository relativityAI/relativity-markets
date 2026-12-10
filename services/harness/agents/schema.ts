/**
 * Agent card schema — the single source of truth for user-defined agents.
 * A card is a saved configuration (favorite skills + settings) a run rides:
 * identity, the skills it runs, its model/prompt, and the deepagents knobs
 * (tools, subagents, memory, permissions, rate/retry, shell).
 *
 * Field defaults come from THE ONE file: default-agent.json — the built-in
 * default agent IS the schema's default. Edit it to retune every new agent.
 * (id/name/description are identity inputs — they stay required/blank.)
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const AGENT_CATEGORIES = ["equity", "macro"] as const;
export type AgentCategory = (typeof AGENT_CATEGORIES)[number];

/** Sentinel llm value: "use my default model" (the run's key-pool chain). */
export const DEFAULT_LLM = "default_llm";

const builtIn = JSON.parse(
  readFileSync(fileURLToPath(new URL("./default-agent.json", import.meta.url)), "utf8"),
) as Record<string, unknown>;

/** The default agent's values, with neutral fallbacks if the file drops one. */
const d = {
  category: (builtIn.category ?? "equity") as AgentCategory,
  icon: String(builtIn.icon ?? ""),
  skills: (builtIn.skills ?? []) as string[],
  llm: String(builtIn.llm ?? DEFAULT_LLM),
  system_prompt: String(builtIn.system_prompt ?? ""),
  tools: (builtIn.tools ?? []) as string[],
  max_rpm: (builtIn.max_rpm ?? null) as number | null,
  max_retry_limit: (builtIn.max_retry_limit ?? null) as number | null,
  subagents: (builtIn.subagents ?? []) as Record<string, unknown>[],
  memory: (builtIn.memory ?? []) as string[],
  allow_code_execution: Boolean(builtIn.allow_code_execution),
  permissions: (builtIn.permissions ?? []) as Record<string, unknown>[],
  todo_list: Boolean(builtIn.todo_list),
};

export const AgentCardSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  description: z.string().max(1000).default(""),
  category: z.enum(AGENT_CATEGORIES).default(d.category),
  icon: z.string().max(2048).default(d.icon),
  skills: z.array(z.string().min(1).max(120)).default(d.skills),
  llm: z.string().min(1).max(200).default(d.llm),
  system_prompt: z.string().max(20_000).default(d.system_prompt),
  tools: z.array(z.string().min(1).max(120)).default(d.tools),
  max_rpm: z.number().int().min(1).max(600).nullable().default(d.max_rpm),
  max_retry_limit: z.number().int().min(0).max(10).nullable().default(d.max_retry_limit),
  subagents: z.array(z.record(z.string(), z.unknown())).default(d.subagents),
  memory: z.array(z.string().min(1).max(300)).default(d.memory),
  allow_code_execution: z.boolean().default(d.allow_code_execution),
  permissions: z.array(z.record(z.string(), z.unknown())).default(d.permissions),
  todo_list: z.boolean().default(d.todo_list),
});

export type AgentCard = z.infer<typeof AgentCardSchema>;

/** The static category list — also serves the run form's /categories route. */
export function getAgentCategories(): string[] {
  return [...AGENT_CATEGORIES];
}

export function isValidAgentCategory(category: unknown): boolean {
  return typeof category === "string" && (AGENT_CATEGORIES as readonly string[]).includes(category);
}
