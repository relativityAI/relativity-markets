/**
 * Local-machine skill discovery — the standard SKILL.md locations every
 * coding agent scans (Claude Code, Codex, OpenCode, Cursor, Gemini, Copilot,
 * Windsurf, Pi), project-local and global, cross-platform: os.homedir() and
 * path.join only, never `~` or hardcoded separators (linux/mac/windows).
 *
 * The SKILL.md format is the open agentskills.io spec — one parse path for
 * every tool's skills. Project-local beats global; first hit wins by id.
 *
 * Function-level cycle with skills.ts is safe: both sides only call each
 * other's functions at call time, never at module load.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseSkillMarkdown, type HarnessSkill } from "../skills.js";

/** Project-local skill dirs, relative to the project root. The shared
 *  .agents/skills serves Codex/Cursor/Gemini — scanned once, not per tool. */
const PROJECT_SKILL_DIRS = [
  ".claude/skills",
  ".agents/skills",
  ".opencode/skills",
  ".github/skills",
  ".windsurf/skills",
  ".pi/skills",
];

/** Global (per-user) skill dirs, relative to the home directory. */
const GLOBAL_SKILL_DIRS = [
  ".claude/skills",
  ".agents/skills",
  join(".config", "opencode", "skills"),
  ".cursor/skills",
  ".gemini/skills",
  ".copilot/skills",
  join(".codeium", "windsurf", "skills"),
  join(".pi", "agent", "skills"),
];

/** Nearest ancestor holding .git — the project root (the same rule the
 *  tools themselves use). Falls back to cwd after 8 levels. */
function projectRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/** Parsed skills keyed by SKILL.md path, re-read only when the file's mtime
 *  moves. A re-scan then costs one stat per skill instead of a read plus a
 *  frontmatter parse — the difference between ~1s and ~10ms on a full rescan. */
const parsedCache = new Map<string, { mtimeMs: number; skill: HarnessSkill | null }>();

function skillInDir(dir: string): HarnessSkill | null {
  const file = join(dir, "SKILL.md");
  let mtimeMs: number;
  try {
    const st = statSync(file);
    if (!st.isFile()) return null;
    mtimeMs = st.mtimeMs;
  } catch {
    parsedCache.delete(file); // gone — never serve it from cache
    return null;
  }
  const hit = parsedCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.skill;
  let skill: HarnessSkill | null = null;
  try {
    skill = parseSkillMarkdown(readFileSync(file, "utf8"), "local", undefined, dir).skill;
  } catch {
    skill = null;
  }
  parsedCache.set(file, { mtimeMs, skill });
  return skill;
}

function scanDir(base: string, out: Map<string, HarnessSkill>): void {
  let entries: string[];
  try {
    entries = readdirSync(base);
  } catch {
    return; // not present on this machine — fine
  }
  for (const entry of entries) {
    // No directory probe: a non-directory (or a dir without SKILL.md) simply
    // fails the stat inside skillInDir and is skipped.
    const skill = skillInDir(join(base, entry));
    if (skill && !out.has(skill.id)) out.set(skill.id, skill);
  }
}

/** Every SKILL.md in the standard locations, deduped by skill id.
 *  ponytail: a re-scan still walks every directory, but each SKILL.md is only
 *  re-read when its mtime moves (see parsedCache), so the 30s memo buys ~0
 *  rather than ~1s — drop it if skills must appear the instant they land. */
let scanCache: { at: number; skills: HarnessSkill[] } | null = null;
const SCAN_TTL_MS = 30_000;

export function discoverLocalSkills(): HarnessSkill[] {
  const now = Date.now();
  if (scanCache && now - scanCache.at < SCAN_TTL_MS) return scanCache.skills;
  const out = new Map<string, HarnessSkill>();
  const root = projectRoot();
  for (const rel of PROJECT_SKILL_DIRS) scanDir(join(root, rel), out);
  for (const rel of GLOBAL_SKILL_DIRS) scanDir(join(homedir(), rel), out);
  scanCache = { at: now, skills: [...out.values()] };
  return scanCache.skills;
}

/** True when this skill id exists in the standard local locations. */
export function isLocalSkill(skillId: string): boolean {
  return discoverLocalSkills().some((s) => s.id === skillId);
}
