/**
 * Prompt docs — every LLM prompt lives beside AGENTS.md in
 * `agents/prompts/*.md` and is read on each call, so an edit is live without a
 * restart. `{{key}}` interpolates a value; `{{#key}}…{{/key}}` keeps its block
 * when the value is non-empty; `{{^key}}…{{/key}}` keeps it when empty.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROMPT_DIR = process.env.SERVICES_ROOT
  ? join(process.env.SERVICES_ROOT, "harness", "agents", "prompts") // cloud bundle: repo layout, not bundle layout
  : join(dirname(fileURLToPath(import.meta.url)), "prompts");

export type PromptVars = Record<string, string | number | boolean | null | undefined>;

/** Raw prompt doc text. Missing file = "" (callers degrade, never crash). */
export function promptFile(name: string): string {
  try {
    return readFileSync(join(PROMPT_DIR, `${name}.md`), "utf8");
  } catch {
    return "";
  }
}

function isSet(v: PromptVars[string]): boolean {
  return v !== null && v !== undefined && v !== false && String(v).trim() !== "";
}

/** Fill a prompt doc's placeholders and return the trimmed text. */
export function renderPrompt(name: string, vars: PromptVars = {}): string {
  return renderPromptText(promptFile(name), vars);
}

export function renderPromptText(raw: string, vars: PromptVars = {}): string {
  let out = raw;
  // Conditionals — a few passes so a block can hold another block.
  for (let pass = 0; pass < 5; pass++) {
    const next = out.replace(
      /\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}/g,
      (_m, sig: string, key: string, body: string) => ((sig === "#" ? isSet(vars[key]) : !isSet(vars[key])) ? body : ""),
    );
    if (next === out) break;
    out = next;
  }
  out = out.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    const v = vars[key];
    return v == null || v === false ? "" : String(v);
  });
  return out.trim();
}
