/**
 * Workflow prompt docs — every workflow prompt lives in `workflows/prompts/*.md`
 * and is read on each call, so an edit is live without a restart. `{{key}}`
 * interpolates a value; `{{#key}}…{{/key}}` keeps its block when the value is
 * non-empty; `{{^key}}…{{/key}}` keeps it when empty (same syntax as the
 * harness prompt docs — the renderer is shared).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderPromptText, type PromptVars } from "../harness/agents/promptFiles.js";

const PROMPT_DIR = join(dirname(fileURLToPath(import.meta.url)), "prompts");

/** Raw prompt doc text. Missing file = "" (callers degrade, never crash). */
export function workflowPrompt(name: string): string {
  try {
    return readFileSync(join(PROMPT_DIR, `${name}.md`), "utf8");
  } catch {
    return "";
  }
}

/** Fill a workflow prompt doc's placeholders and return the trimmed text. */
export function renderWorkflowPrompt(name: string, vars: PromptVars = {}): string {
  return renderPromptText(workflowPrompt(name), vars);
}
