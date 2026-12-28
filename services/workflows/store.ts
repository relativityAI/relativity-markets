/** Definition store — builtins (read-only) + user workflows on disk. */
import { join } from "node:path";
import { readFileSync, readdirSync, existsSync, writeFileSync, unlinkSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseWorkflowDef, type WorkflowDef } from "./dsl.js";

const BUILTIN_DIR = join(fileURLToPath(new URL("./builtin", import.meta.url)));

function userDir(userId: string): string {
  return join(process.cwd(), "data", "workflows", userId);
}

function safeName(slug: string): string {
  return slug.replace(/[^a-z0-9_-]/gi, "-").toLowerCase();
}

/** Load every workflow definition (builtin + user's own). */
export function listWorkflowDefs(userId: string): WorkflowDef[] {
  const out: WorkflowDef[] = [];
  // Builtins
  if (existsSync(BUILTIN_DIR)) {
    for (const f of readdirSync(BUILTIN_DIR).sort()) {
      if (!f.endsWith(".json")) continue;
      try {
        out.push(parseWorkflowDef(JSON.parse(readFileSync(join(BUILTIN_DIR, f), "utf8"))));
      } catch { /* skip broken builtin */ }
    }
  }
  // User's own
  const udir = userDir(userId);
  if (existsSync(udir)) {
    for (const f of readdirSync(udir).sort()) {
      if (!f.endsWith(".json")) continue;
      try {
        const def = parseWorkflowDef(JSON.parse(readFileSync(join(udir, f), "utf8")));
        if (!out.some((d) => d.slug === def.slug)) out.push(def);
      } catch { /* skip broken user def */ }
    }
  }
  return out;
}

/** Load one definition by slug (builtin first, then user's). */
export function getWorkflowDef(userId: string, slug: string): WorkflowDef | null {
  const safe = safeName(slug);
  const builtin = join(BUILTIN_DIR, `${safe}.json`);
  if (existsSync(builtin)) {
    try {
      return parseWorkflowDef(JSON.parse(readFileSync(builtin, "utf8")));
    } catch { /* fall through */ }
  }
  const user = join(userDir(userId), `${safe}.json`);
  if (existsSync(user)) {
    try {
      return parseWorkflowDef(JSON.parse(readFileSync(user, "utf8")));
    } catch { /* fall through */ }
  }
  return null;
}

/** Save a user definition. Builtins are immutable. */
export function saveWorkflowDef(userId: string, raw: unknown): WorkflowDef {
  const def = parseWorkflowDef(raw);
  if (def.builtin) throw new Error("builtin workflows are read-only");
  const dir = userDir(userId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${safeName(def.slug)}.json`), JSON.stringify(def, null, 2));
  return def;
}

/** Delete a user definition. Builtins are immutable. */
export function deleteWorkflowDef(userId: string, slug: string): boolean {
  const file = join(userDir(userId), `${safeName(slug)}.json`);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}
