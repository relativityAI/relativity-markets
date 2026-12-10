/**
 * Agent cards — the default card ships in the codebase (default-agent.json,
 * read-only via the API), user cards live in the `user_agents` table (the
 * whole card as one JSON column). resolveAgentCardForRun() always answers
 * with a usable card: unknown or corrupt ids fall back to the default, so
 * agent config can never kill a run.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentCardSchema, DEFAULT_LLM, type AgentCard } from "./schema.js";
import { resolveSkill, saveCustomSkill, fixSkillMarkdown, slugifySkillName } from "../skills.js";
import { fetchSkillMarkdown, resolveSkillPath } from "../skill-repos.js";
import {
  deleteAgentCardRow,
  getAgentCardRow,
  insertAgentCardRow,
  listAgentCardRows,
  updateAgentCardRow,
} from "../../db/repo.js";

export const DEFAULT_AGENT_ID = "default";

/** Repo-shipped skills the built-in cards reference — imported into the
 *  user's library on first run when missing (the card must just work). */
const REPO_SKILLS: Record<string, { repoId: string; path: string }> = {
  "i-have-adhd": { repoId: "ayghri-i-have-adhd", path: "skills/i-have-adhd/SKILL.md" },
};

const DEFAULT_CARD_FILE = fileURLToPath(new URL("./default-agent.json", import.meta.url));
const BUILTIN_DIR = join(dirname(DEFAULT_CARD_FILE), "builtin");

let cachedBuiltins: AgentCard[] | null = null;

/** Repo-shipped recommended agents (builtin/*.json) — read-only, like the
 *  default card. Adding one is dropping a JSON file in that folder. */
export function builtinAgentCards(): AgentCard[] {
  if (!cachedBuiltins) {
    cachedBuiltins = [];
    try {
      for (const f of readdirSync(BUILTIN_DIR).filter((f) => f.endsWith(".json")).sort()) {
        try {
          cachedBuiltins.push(AgentCardSchema.parse(JSON.parse(readFileSync(join(BUILTIN_DIR, f), "utf8"))));
        } catch (e: any) {
          console.warn(`[agents] builtin card "${f}" is unreadable — skipped (${e?.message || e})`);
        }
      }
    } catch {
      // No builtin folder (or unreadable) = only the default card ships.
    }
  }
  return cachedBuiltins;
}

/** True for the default card and every builtin/*.json card — all read-only. */
export function isBuiltinAgentId(id: string): boolean {
  return id === DEFAULT_AGENT_ID || builtinAgentCards().some((c) => c.id === id);
}

let cachedDefault: AgentCard | null = null;

/** The built-in default agent, validated once at first use. */
export function defaultAgentCard(): AgentCard {
  if (!cachedDefault) {
    cachedDefault = AgentCardSchema.parse({
      ...JSON.parse(readFileSync(DEFAULT_CARD_FILE, "utf8")),
      id: DEFAULT_AGENT_ID,
    });
  }
  return cachedDefault;
}

function parseCard(raw: unknown): AgentCard | null {
  // The column stores JSON text; callers may also hand over an object.
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const parsed = AgentCardSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Import any repo-backed skill the card references but the library lacks. */
async function ensureAgentSkills(userId: string, card: AgentCard): Promise<void> {
  for (const skillId of card.skills) {
    if (resolveSkill(userId, skillId)) continue;
    const src = REPO_SKILLS[skillId];
    if (!src) continue;
    try {
      const target = await resolveSkillPath(src.repoId, src.path);
      if (!target) continue;
      const markdown = await fetchSkillMarkdown(target.repo, target.branch, target.path);
      const dirName = slugifySkillName(target.path.split("/").at(-2) || "skill");
      let { skill } = await saveCustomSkill(userId, markdown);
      if (!skill) {
        const fixed = fixSkillMarkdown(markdown, dirName);
        if (fixed) ({ skill } = await saveCustomSkill(userId, fixed));
      }
      if (skill) console.warn(`[agents] imported repo skill "${skillId}" for the default agent`);
      else console.warn(`[agents] repo skill "${skillId}" failed validation — the run continues without it`);
    } catch (e: any) {
      console.warn(`[agents] could not import skill "${skillId}": ${e?.message || e} — the run continues without it`);
    }
  }
}

/** The card a run rides: the given id, else the built-in default. Async only
 *  because a missing repo skill may need one import on first use. */
export async function resolveAgentCardForRun(userId: string, id?: string | null): Promise<AgentCard> {
  let card: AgentCard | null = null;
  if (id && id !== DEFAULT_AGENT_ID) {
    const builtin = builtinAgentCards().find((c) => c.id === id);
    if (builtin) {
      card = builtin;
    } else {
      try {
        const row = await getAgentCardRow(userId, id);
        card = row ? parseCard(row.card) : null;
        if (!card) console.warn(`[agents] card "${id}" missing or unreadable — falling back to the default agent`);
      } catch (e: any) {
        console.warn(`[agents] card "${id}" unreadable (${e?.message || e}) — falling back to the default agent`);
      }
    }
  }
  const resolved = card ?? defaultAgentCard();
  await ensureAgentSkills(userId, resolved);
  return resolved;
}

export interface AgentCardView extends AgentCard {
  built_in: boolean;
}

/** The built-in default first, then the other built-ins (recommended), then
 *  the user's saved cards. */
export async function listAgentCards(userId: string): Promise<AgentCardView[]> {
  const out: AgentCardView[] = [{ ...defaultAgentCard(), built_in: true }];
  for (const b of builtinAgentCards()) {
    if (b.id !== DEFAULT_AGENT_ID) out.push({ ...b, built_in: true });
  }
  for (const row of await listAgentCardRows(userId)) {
    const card = parseCard(row.card);
    if (card) out.push({ ...card, built_in: false });
    else console.warn(`[agents] skipping unreadable card "${row.id}"`);
  }
  return out;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "agent";
}

/** Create a card; the id is slugged from the name with a collision suffix.
 *  Returns null when the input fails schema validation. */
export async function createAgentCard(userId: string, input: unknown): Promise<AgentCard | null> {
  const { id: _ignored, ...rest } = (input ?? {}) as Record<string, unknown>;
  const parsed = AgentCardSchema.safeParse({ ...rest, id: "draft" });
  if (!parsed.success) return null;
  const base = slugify(parsed.data.name);
  let id = base;
  for (let n = 2; isBuiltinAgentId(id) || (await getAgentCardRow(userId, id)); n++) {
    id = `${base}-${n}`;
  }
  const card: AgentCard = { ...parsed.data, id };
  await insertAgentCardRow({ id, user_id: userId, card: JSON.stringify(card) });
  return card;
}

/** Merge a partial update over the stored card. Built-in cards are
 *  read-only; unknown ids return null. */
export async function updateAgentCard(userId: string, id: string, input: unknown): Promise<AgentCard | null> {
  if (isBuiltinAgentId(id)) return null;
  const row = await getAgentCardRow(userId, id);
  if (!row) return null;
  const prev = parseCard(row.card);
  if (!prev) return null;
  const { id: _ignored, ...patch } = (input ?? {}) as Record<string, unknown>;
  const merged = AgentCardSchema.parse({ ...prev, ...patch, id });
  await updateAgentCardRow(userId, id, { card: JSON.stringify(merged), updated_at: new Date().toISOString() });
  return merged;
}

/** False for built-in cards (read-only) and unknown ids. */
export async function deleteAgentCard(userId: string, id: string): Promise<boolean> {
  if (isBuiltinAgentId(id)) return false;
  const row = await getAgentCardRow(userId, id);
  if (!row) return false;
  await deleteAgentCardRow(userId, id);
  return true;
}

/** What a run takes from the card — explicit request values still win
 *  upstream (POST /analysis body beats the card). */
export function cardToRunInputs(card: AgentCard) {
  return {
    skillIds: card.skills,
    model: card.llm !== DEFAULT_LLM ? card.llm : undefined,
    systemPrompt: card.system_prompt || undefined,
    tools: card.tools,
    permissions: card.permissions,
    subagents: card.subagents,
    memory: card.memory,
    allowCodeExecution: card.allow_code_execution,
    todoList: card.todo_list,
    maxRpm: card.max_rpm ?? undefined,
    maxRetryLimit: card.max_retry_limit ?? undefined,
  };
}
