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

/** One field a run of this type asks the user for. The New Run form renders
 *  exactly the picked card's type's specs — nothing else.
 *
 *  `entity` is the existing company/sector picker: its value rides the run's
 *  `symbol`, never `inputs`. Every other kind is a plain value collected into
 *  the run's `inputs` and appended to its prompt. */
export interface AgentInputSpec {
  key: string;
  kind: "entity" | "text" | "select" | "portfolio";
  label: string;
  /** Quiet words under/behind the label. */
  hint?: string;
  placeholder?: string;
  /** select only — the allowed values. */
  options?: string[];
  /** Absent = optional. */
  required?: boolean;
}

/** The agent types, their one-line descriptions and the inputs each needs —
 *  the single source of truth for the picker, the API list, card validation
 *  and the New Run form's fields. */
export const AGENT_TYPES = [
  {
    id: "screener",
    description: "Screen / filter stocks",
    inputs: [
      { key: "market", kind: "select", label: "Market", options: ["NSE", "SEC"], required: true },
      {
        key: "criteria",
        kind: "text",
        label: "Screen criteria",
        placeholder: "e.g. market cap > $1B, ROE > 15%",
        required: true,
      },
    ],
  },
  {
    id: "equity-analyst",
    description: "Analyses publicly traded companies",
    inputs: [
      { key: "entity", kind: "entity", label: "Company", required: true },
      { key: "focus", kind: "text", label: "Focus", placeholder: "e.g. margins, guidance" },
    ],
  },
  {
    id: "macro-analyst",
    description: "Studies economies, interest rates and global markets",
    inputs: [
      {
        key: "region",
        kind: "text",
        label: "Country / region",
        placeholder: "e.g. India, United States, Eurozone",
        required: true,
      },
      { key: "topic", kind: "text", label: "Topic", placeholder: "e.g. rate path, inflation, FX" },
    ],
  },
  {
    id: "sector-analyst",
    description: "Specialises in a particular industry",
    inputs: [
      {
        key: "entity",
        kind: "entity",
        label: "Sector / industry",
        hint: "pick a sector or industry",
        required: true,
      },
      { key: "focus", kind: "text", label: "Focus", placeholder: "e.g. capex cycle, margins" },
    ],
  },
  {
    id: "portfolio-manager",
    description: "Portfolio constructions, allocation, rebalancing",
    inputs: [
      { key: "portfolio", kind: "portfolio", label: "Portfolio", required: true },
      {
        key: "objective",
        kind: "text",
        label: "Objective",
        placeholder: "e.g. income, low volatility, rebalancing bands",
      },
    ],
  },
  {
    id: "investor-clone",
    description: "Modelled after famous investors",
    inputs: [
      { key: "investor", kind: "text", label: "Investor", placeholder: "e.g. Warren Buffett", required: true },
      { key: "entity", kind: "entity", label: "Company", hint: "optional — the company to apply the lens to" },
    ],
  },
] as const satisfies readonly { id: string; description: string; inputs: readonly AgentInputSpec[] }[];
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

/** The static type list — also serves the /agent-types route (each entry
 *  carries its `inputs`, which is what the New Run form renders). */
export function getAgentTypes(): Array<{ id: AgentType; description: string; inputs: readonly AgentInputSpec[] }> {
  return [...AGENT_TYPES];
}

export function isValidAgentType(type: unknown): boolean {
  return typeof type === "string" && (AGENT_TYPE_IDS as readonly string[]).includes(type);
}

/** The input specs for a type; an unknown type has none. */
export function getAgentInputs(type: unknown): readonly AgentInputSpec[] {
  return (AGENT_TYPES as readonly { id: string; inputs: readonly AgentInputSpec[] }[]).find((t) => t.id === type)
    ?.inputs ?? [];
}

/** Carried on the error so the API can answer 400 instead of 503. */
export const RUN_INPUT_ERROR = "INVALID_RUN_INPUTS";

function inputError(message: string): Error {
  return Object.assign(new Error(message), { code: RUN_INPUT_ERROR });
}

/** The run inputs a request carried, filtered to the type's own spec:
 *  unknown keys dropped, `entity` skipped (it rides `symbol`), a missing
 *  required value rejected at the trust boundary. Returns null when the type
 *  declares no inputs at all. */
export function validateRunInputs(type: unknown, raw: unknown): Record<string, string> | null {
  const specs = getAgentInputs(type);
  if (!specs.length) return null;
  const src = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const s of specs) {
    if (s.kind === "entity") continue;
    const v = String(src[s.key] ?? "").trim().slice(0, 4000);
    if (!v) {
      if (s.required) throw inputError(`${s.label} is required.`);
      continue;
    }
    if (s.kind === "select" && s.options?.length && !s.options.includes(v)) {
      throw inputError(`${s.label} must be one of: ${s.options.join(", ")}.`);
    }
    out[s.key] = v;
  }
  return out;
}

/** The inputs as a prompt block, so the agent is told what it was handed.
 *  Empty string when there are none — the prompt then reads as it always did. */
export function formatRunInputs(
  type: unknown,
  inputs: Record<string, string> | null | undefined,
): string {
  if (!inputs) return "";
  const lines = getAgentInputs(type)
    .filter((s) => s.kind !== "entity" && inputs[s.key])
    .map((s) => `- ${s.label}: ${inputs[s.key]}`);
  return lines.length ? `\n\nRun inputs:\n${lines.join("\n")}` : "";
}
