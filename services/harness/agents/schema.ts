/**
 * Agent card schema — the single source of truth for user-defined agents.
 * A card is a saved configuration (favorite skills + settings) a run rides:
 * identity, the skills it runs, its model/instructions, and the deepagents
 * knobs (tools, subagents, permissions, rate/retry, shell).
 *
 * Field defaults come from THE ONE file: default-agent.json — it is the
 * schema's default source, not a listed agent (the "Default" card was
 * removed; edit this file to retune every new agent).
 * AGENTS.md is not part of the card: it ships with every agent, always.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** The agent types and their one-line descriptions — the single source of
 *  truth for the picker, the API list and card validation. */
export const AGENT_TYPES = [
  { id: "screener", description: "Screen / filter stocks" },
  { id: "equity-analyst", description: "Analyses publicly traded companies" },
  { id: "macro-analyst", description: "Studies economies, interest rates and global markets" },
  { id: "sector-analyst", description: "Specialises in a particular industry" },
  { id: "portfolio-manager", description: "Portfolio constructions, allocation, rebalancing" },
  { id: "investor-clone", description: "Modelled after famous investors" },
] as const;
export type AgentType = (typeof AGENT_TYPES)[number]["id"];
const AGENT_TYPE_IDS = AGENT_TYPES.map((t) => t.id) as [AgentType, ...AgentType[]];

/** Sentinel llm value: "use my default model" (the run's key-pool chain). */
export const DEFAULT_LLM = "default_llm";

const builtIn = JSON.parse(
  readFileSync(fileURLToPath(new URL("./default-agent.json", import.meta.url)), "utf8"),
) as Record<string, unknown>;

/** The default agent's values, with neutral fallbacks if the file drops one. */
const d = {
  type: (builtIn.type ?? "equity-analyst") as AgentType,
  description: String(builtIn.description ?? ""),
  icon: String(builtIn.icon ?? ""),
  skills: (builtIn.skills ?? []) as string[],
  llm: String(builtIn.llm ?? DEFAULT_LLM),
  instructions: String(builtIn.instructions ?? ""),
  tools: (builtIn.tools ?? []) as string[],
  max_rpm: (builtIn.max_rpm ?? null) as number | null,
  max_retry_limit: (builtIn.max_retry_limit ?? null) as number | null,
  subagents: (builtIn.subagents ?? []) as Record<string, unknown>[],
  allow_code_execution: Boolean(builtIn.allow_code_execution),
  permissions: (builtIn.permissions ?? []) as Record<string, unknown>[],
  todo_list: Boolean(builtIn.todo_list),
};

export const AgentCardSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  type: z.enum(AGENT_TYPE_IDS).default(d.type),
  /** One-line "what it does" summary — shown on the card in the library. */
  description: z.string().max(500).default(d.description),
  // Generous: a framed icon is baked to a small JPEG data-URL (the form's
  // crop editor), which is tens of KB — a plain URL still fits trivially.
  icon: z.string().max(100_000).default(d.icon),
  skills: z.array(z.string().min(1).max(120)).default(d.skills),
  llm: z.string().min(1).max(200).default(d.llm),
  /** Free-text instructions — rides as its own section beside AGENTS.md. */
  instructions: z.string().max(20_000).default(d.instructions),
  tools: z.array(z.string().min(1).max(120)).default(d.tools),
  max_rpm: z.number().int().min(1).max(600).nullable().default(d.max_rpm),
  max_retry_limit: z.number().int().min(0).max(10).nullable().default(d.max_retry_limit),
  subagents: z.array(z.record(z.string(), z.unknown())).default(d.subagents),
  allow_code_execution: z.boolean().default(d.allow_code_execution),
  permissions: z.array(z.record(z.string(), z.unknown())).default(d.permissions),
  todo_list: z.boolean().default(d.todo_list),
});

export type AgentCard = z.infer<typeof AgentCardSchema>;

/** The static type list — also serves the /agent-types route. */
export function getAgentTypes(): { id: AgentType; description: string }[] {
  return [...AGENT_TYPES];
}

export function isValidAgentType(type: unknown): boolean {
  return typeof type === "string" && (AGENT_TYPE_IDS as readonly string[]).includes(type);
}
