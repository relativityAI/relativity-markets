/**
 * Skill catalog — built-ins shipped on disk plus user-created custom skills,
 * backed by the FILESYSTEM (deepagents convention: a skill is a directory
 * with a SKILL.md).
 *
 * Every skill lives inside a plugin directory (see Paths below); the engine
 * mounts the SELECTED plugins' skills dirs as deepagents routes so skills
 * from other plugins stay invisible to the run.
 *
 * Parsing/validation stays here (it defines what a skill IS); the filesystem
 * is the storage.
 *
 * Spec: https://agentskills.io/specification
 */

import { mkdirSync, readdirSync, readFileSync, existsSync, statSync, writeFileSync, rmSync, cpSync, renameSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
// Function-level cycle with agents/skill-paths.ts (it parses via here) —
// safe: neither side calls the other at module load.
import { discoverLocalSkills } from "./agents/skill-paths.js";
import { humanizeName } from "./skill-meta.js";

export const SPEC_NAME_RE = /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const SPEC_NAME_ERR =
  "name must be 1-64 chars of lowercase letters, digits and single hyphens (no leading, trailing or doubled hyphen)";

export type SkillSource = "builtin" | "custom" | "local";

export interface HarnessSkill {
  id: string;
  name: string;
  description: string;
  category: string;
  version: number;
  source: SkillSource;
  /** Tools this skill may call, from frontmatter allowed-tools. */
  allowedTools: string[];
  /** Frontmatter `citations: inline` — report-structure forbids footnotes. */
  citations?: "inline";
  /** User labels from frontmatter `metadata.tags` (comma-separated). */
  tags: string[];
  /** ISO created-at, from the skill file's birthtime where available. */
  created_at?: string;
  /** Markdown body (opaque instructions). */
  body: string;
  /** Skill directory on disk (built-ins always; customs resolve to their dir). */
  dir: string | null;
  /** On-demand reference files, loaded by the agent when needed. */
  references: { path: string; text: string }[];
}

export interface SkillIssue {
  line: number;
  message: string;
  severity: "error" | "warn";
}

export interface SkillParseResult {
  skill: HarnessSkill | null;
  issues: SkillIssue[];
}

// ── Paths ───────────────────────────────────────────────────────────────────

/**
 * Skills now live INSIDE plugin directories. Plugins are vendored full clones
 * of upstream GitHub repos (harness/plugins/<id>, committed; refresh with
 * `npm run plugin:pull`) plus custom/imported plugins in data/plugins:
 *   harness/plugins/<pluginId>/…                (vendored clone, as upstream)
 *   data/plugins/<pluginId>/skills/<skillId>/SKILL.md   (custom, editable)
 * "my-skills" is the implicit custom plugin every saved custom skill lands in.
 *
 * Upstream layouts vary, so the harness serves skills from a DERIVED mirror
 * (data/plugin-mirrors, never committed) that normalizes every candidate .md
 * into the one convention below:
 *   data/plugin-mirrors/<pluginId>/skills/<skillId>/SKILL.md
 */
export const RELATIVITY_PLUGINS_DIR = process.env.SERVICES_ROOT
  ? join(process.env.SERVICES_ROOT, "harness", "plugins") // cloud bundle: repo layout
  : join(process.cwd(), "harness", "plugins");
export const MY_SKILLS_PLUGIN_ID = "my-skills";

/** Hub cache root — the relativity-hub tarball extracted here by harness/hub.ts
 *  at boot (data/hub-cache/<sourceId>/skills/<skillId>/, one dir per upstream
 *  source, closures like tools/ beside skills/ so run staging finds them).
 *  Read-only: hub content is overwritten by each sync, never edited in place. */
export const HUB_PLUGINS_DIR = join(process.cwd(), "data", "hub-cache");

/** Custom plugin root — resolved at call time so cwd-isolated tests stay isolated. */
export function customPluginsDir(): string {
  return join(process.cwd(), "data", "plugins");
}

/** Custom skills: data/plugins/my-skills/skills/<skillId>/.
 *  ponytail: userId kept for signature compatibility — the app runs local,
 *  single-user; per-user plugin roots only if multi-tenant ever returns. */
export function customSkillsDir(_userId: string): string {
  return join(customPluginsDir(), MY_SKILLS_PLUGIN_ID, "skills");
}
export function customSkillDir(userId: string, skillId: string): string {
  return join(customSkillsDir(userId), skillId);
}

/** A Relativity plugin's skills dir — the derived mirror (see header). */
export function relativityPluginSkillsDir(pluginId: string): string {
  return pluginMirrorSkillsDir(pluginId);
}

// ── Parsing (agentskills.io) ────────────────────────────────────────────────

function readFrontmatter(src: string): { frontmatter: Record<string, unknown>; body: string } {
  const normalized = src.startsWith("\uFEFF") ? src.slice(1) : src;
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match) throw new Error("SKILL.md must start with YAML frontmatter delimited by ---");
  const parsed: unknown = parseYaml(match[1]);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("YAML frontmatter must be a mapping");
  }
  return { frontmatter: parsed as Record<string, unknown>, body: match[2] || "" };
}

/** Filesystem birth time as an ISO string; unavailable on some platforms/FS. */
function fileCreatedAt(file: string): string | undefined {
  try {
    return statSync(file).birthtime.toISOString();
  } catch {
    return undefined;
  }
}

function readReferences(dir: string): { path: string; text: string }[] {
  const refDir = join(dir, "references");
  if (!existsSync(refDir)) return [];
  const out: { path: string; text: string }[] = [];
  for (const entry of readdirSync(refDir).sort()) {
    const file = join(refDir, entry);
    try {
      if (statSync(file).isFile()) out.push({ path: `references/${entry}`, text: readFileSync(file, "utf8") });
    } catch {
      // unreadable reference — skip
    }
  }
  return out;
}

export function parseSkillMarkdown(
  src: string,
  source: SkillSource = "custom",
  expectedName?: string,
  dir: string | null = null,
): SkillParseResult {
  const issues: SkillIssue[] = [];
  let frontmatter: Record<string, unknown>;
  let body: string;
  try {
    ({ frontmatter, body } = readFrontmatter(src));
  } catch (error) {
    return {
      skill: null,
      issues: [{ line: 1, message: error instanceof Error ? error.message : "Invalid YAML frontmatter", severity: "error" }],
    };
  }

  const name = frontmatter.name;
  const description = frontmatter.description;
  if (typeof name !== "string" || !SPEC_NAME_RE.test(name)) {
    issues.push({ line: 1, message: typeof name === "string" ? SPEC_NAME_ERR : "frontmatter name is required", severity: "error" });
  }
  if (typeof description !== "string" || description.length < 1 || description.length > 1024) {
    issues.push({
      line: 1,
      message: typeof description !== "string" || !description ? "frontmatter description is required" : "description must be 1024 characters or fewer",
      severity: "error",
    });
  }
  if (frontmatter.license !== undefined && typeof frontmatter.license !== "string") {
    issues.push({ line: 1, message: "license must be a string", severity: "error" });
  }
  if (frontmatter.compatibility !== undefined &&
      (typeof frontmatter.compatibility !== "string" || frontmatter.compatibility.length > 500)) {
    issues.push({ line: 1, message: "compatibility must be a string of 500 characters or fewer", severity: "error" });
  }
  if (frontmatter["allowed-tools"] !== undefined && typeof frontmatter["allowed-tools"] !== "string") {
    issues.push({ line: 1, message: "allowed-tools must be a space-separated string", severity: "error" });
  }
  if (frontmatter.citations !== undefined && frontmatter.citations !== "inline" && frontmatter.citations !== "footnotes") {
    issues.push({ line: 1, message: 'citations must be "inline" or "footnotes"', severity: "error" });
  }
  const metadata = frontmatter.metadata;
  if (metadata !== undefined && (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
      Object.values(metadata as Record<string, unknown>).some((v) => typeof v !== "string"))) {
    issues.push({ line: 1, message: "metadata must be a map of string keys to string values", severity: "error" });
  }
  if (expectedName && typeof name === "string" && name !== expectedName) {
    issues.push({ line: 1, message: `frontmatter name "${name}" must match skill directory "${expectedName}"`, severity: "error" });
  }

  if (issues.some(({ severity }) => severity === "error")) return { skill: null, issues };

  const fmMetadata = (metadata || {}) as Record<string, string>;
  const allowedTools = typeof frontmatter["allowed-tools"] === "string"
    ? frontmatter["allowed-tools"].split(/\s+/).filter(Boolean)
    : [];
  const tags = typeof fmMetadata.tags === "string"
    ? fmMetadata.tags.split(",").map((t) => t.trim()).filter(Boolean)
    : [];

  return {
    skill: {
      id: name as string,
      name: fmMetadata.title || humanizeName(name as string),
      description: description as string,
      category: fmMetadata.category || "custom",
      version: Number(fmMetadata.version) > 0 ? Number(fmMetadata.version) : 1,
      source,
      allowedTools,
      ...(frontmatter.citations === "inline" ? { citations: "inline" as const } : {}),
      tags,
      body: body.trim(),
      dir,
      references: dir ? readReferences(dir) : [],
    },
    issues,
  };
}

// ── Vendored plugin mirrors ─────────────────────────────────────────────────
//
// One general rule replaces upstream-layout detection: a .md inside a vendored
// clone is a SKILL when it carries YAML frontmatter OR sits under a skills/
// (or codex-skills/) directory — the ecosystem convention. Everything else
// (READMEs, docs, the author's own notes) is ignored. Each candidate becomes
// a normalized <slug>/SKILL.md in the mirror so parseSkillMarkdown and
// deepagents (one-level scan: <source>/<skill>/SKILL.md) always agree.

export const PLUGIN_MIRROR_ROOT = join(process.cwd(), "data", "plugin-mirrors");

const MIRROR_SKIP = new Set([".git", "node_modules", "__pycache__", ".venv"]);

export function pluginMirrorSkillsDir(pluginId: string): string {
  return join(PLUGIN_MIRROR_ROOT, pluginId, "skills");
}

/** spec-valid skill id, or null (also used to derive slugs from filenames). */
function mirrorSlug(raw: string): string | null {
  const slug = raw.toLowerCase().replace(/\.md$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return SPEC_NAME_RE.test(slug) ? slug : null;
}

/** YAML frontmatter block between --- fences, else null. */
function mirrorFrontmatter(src: string): Record<string, unknown> | null {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m || !m[1]) return null;
  try {
    const parsed = parseYaml(m[1]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return null; // broken frontmatter → not a skill
  }
}

interface MirrorCandidate {
  slug: string;
  /** Absolute path of the source .md. */
  src: string;
  /** Repo-relative path (forward slashes) — the upstream Source link. */
  rel: string;
  /** Dir-based skill: copy this folder into the mirror, SKILL.md included. */
  dir: string | null;
  /** Frontmatter override (codex-skills/<slug>/SKILL.md). */
  override: Record<string, unknown> | null;
}

/**
 * Collect skill candidates from a plugin tree. One general rule: a SKILL.md at
 * the root of a directory is one skill (support files ride along — the walk
 * does not descend into claimed skill dirs); a flat .md directly under a
 * skills/ directory is one skill (filename = slug). Docs, examples, READMEs
 * and the author's own reports are ignored.
 */
function collectMirrorCandidates(base: string, rel: string, out: MirrorCandidate[]): void {
  let entries: string[];
  try {
    entries = readdirSync(base).sort();
  } catch {
    return;
  }
  if (entries.includes("SKILL.md")) {
    try {
      const src = join(base, "SKILL.md");
      if (mirrorFrontmatter(readFileSync(src, "utf8")) === null) return; // broken frontmatter — not a skill
      const slug = mirrorSlug(base.split("/").pop()!);
      if (slug) out.push({ slug, src, rel: `${rel}/SKILL.md`, dir: base, override: null });
    } catch {
      // unreadable — skip the subtree
    }
    return;
  }
  for (const entry of entries) {
    const p = join(base, entry);
    const relPath = rel ? `${rel}/${entry}` : entry;
    try {
      const st = statSync(p);
      if (st.isDirectory()) {
        if (MIRROR_SKIP.has(entry) || entry.startsWith(".")) continue;
        collectMirrorCandidates(p, relPath, out);
      } else if (st.isFile() && entry.toLowerCase().endsWith(".md") && !/^(readme|index)\.md$/.test(entry.toLowerCase())) {
        const segments = relPath.split("/");
        if (!segments.slice(0, -1).includes("skills")) continue; // flat skills only
        const slug = mirrorSlug(entry);
        if (!slug) continue;
        // codex-skills/<slug>/SKILL.md supplies frontmatter for canonical .md
        // files that lack it (ai-berkshire convention).
        let override: Record<string, unknown> | null = null;
        const codexPath = join(base.replace(/skills$/, "codex-skills"), slug, "SKILL.md");
        try {
          override = mirrorFrontmatter(readFileSync(codexPath, "utf8"));
        } catch {
          // no codex twin — frontmatter synthesized below
        }
        out.push({ slug, src: p, rel: relPath, dir: null, override });
      }
    } catch {
      // unreadable — skip
    }
  }
}

/** Canonical skills/ paths beat codex-skills/ twins when both exist. */
function mirrorPriority(c: MirrorCandidate): number {
  if (c.rel.startsWith("skills/")) return 0;
  if (c.rel.includes("/skills/")) return 1;
  return 2; // codex-skills/
}

/**
 * Rebuild the derived skill mirror for one plugin (vendored clone by default;
 * pass src for custom plugin dirs). Returns the skill count (0 also when the
 * source dir is missing — the mirror is cleared).
 * ponytail: rebuilt by the pull script + lazily on first access; a clone
 * hand-edited mid-session goes stale until the next build/boot.
 */
export function buildPluginMirror(pluginId: string, src?: string): number {
  const pluginRoot = src ?? join(RELATIVITY_PLUGINS_DIR, pluginId);
  const mirrorRoot = join(PLUGIN_MIRROR_ROOT, pluginId);
  // Build into a sibling temp dir and swap it in at the end. Rebuilding
  // straight into mirrorRoot meant two workers cold-starting the same plugin
  // (vitest forks on a fresh checkout) rmSync'd each other mid-copy — the
  // loser's writes landed in a directory that had just been deleted, every
  // candidate threw, and the plugin came back with 0 skills.
  const tmpRoot = `${mirrorRoot}.tmp-${process.pid}`;
  rmSync(tmpRoot, { recursive: true, force: true });
  const skillsDir = join(tmpRoot, "skills");
  let candidates: MirrorCandidate[] = [];
  try {
    if (!statSync(pluginRoot).isDirectory()) return 0;
  } catch {
    return 0;
  }
  collectMirrorCandidates(pluginRoot, "", candidates);
  candidates.sort((a, b) => mirrorPriority(a) - mirrorPriority(b) || a.rel.localeCompare(b.rel));
  mkdirSync(skillsDir, { recursive: true });
  const sources: Record<string, string> = {};
  const seen = new Set<string>();
  for (const c of candidates) {
    try {
      const src = readFileSync(c.src, "utf8");
      if (seen.has(c.slug)) continue; // first wins
      const fm = c.override ?? mirrorFrontmatter(src) ?? {};
      const heading = src.match(/^#{1,2}\s+(.+)$/m)?.[1]?.trim();
      let description = typeof fm.description === "string" && fm.description.trim() ? fm.description.trim() : heading ?? "";
      if (!description) continue; // nothing to catalog — not a skill
      if (description.length > 1024) description = description.slice(0, 1023) + "…";
      const out: Record<string, unknown> = { ...fm, name: c.slug, description };
      const rest = src.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)([\s\S]*)$/)?.[1] ?? src;
      const body = (c.override ? src : rest).replace(/^\n+/, "");
      const skillDir = join(skillsDir, c.slug);
      mkdirSync(skillDir, { recursive: true });
      if (c.dir) cpSync(c.dir, skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), `---\n${stringifyYaml(out)}---\n${body.startsWith("\n") ? body : `\n${body}`}`);
      sources[c.slug] = c.rel;
      seen.add(c.slug);
    } catch (e: any) {
      console.warn(`[skills] mirror ${pluginId}/${c.slug} failed: ${e?.message || e}`);
    }
  }
  writeFileSync(join(tmpRoot, "sources.json"), JSON.stringify(sources, null, 2));
  // Swap: readers see either the previous complete mirror or this complete
  // one — never a half-built directory.
  rmSync(mirrorRoot, { recursive: true, force: true });
  try {
    renameSync(tmpRoot, mirrorRoot);
  } catch {
    // Another worker won the swap with the same content — keep theirs.
    rmSync(tmpRoot, { recursive: true, force: true });
  }
  return seen.size;
}

/** Rebuild mirrors for every vendored plugin (pull script; boot is lazy). */
export function buildAllPluginMirrors(): void {
  let ids: string[] = [];
  try {
    ids = readdirSync(RELATIVITY_PLUGINS_DIR);
  } catch {
    return;
  }
  for (const id of ids) {
    if (id.startsWith(".") || id.endsWith(".json")) continue;
    try {
      if (!statSync(join(RELATIVITY_PLUGINS_DIR, id)).isDirectory()) continue;
    } catch {
      continue;
    }
    buildPluginMirror(id);
  }
}

// ── Built-ins ───────────────────────────────────────────────────────────────

let builtinCache: HarnessSkill[] | null = null;

function builtinSkillFiles(): { slug: string; file: string; dir: string }[] {
  const out: { slug: string; file: string; dir: string }[] = [];
  const seen = new Set<string>();
  let plugins: string[];
  try {
    plugins = readdirSync(PLUGIN_MIRROR_ROOT).sort();
  } catch {
    return out;
  }
  for (const plugin of plugins) {
    const skillsDir = join(PLUGIN_MIRROR_ROOT, plugin, "skills");
    let entries: string[];
    try {
      entries = readdirSync(skillsDir).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (seen.has(entry)) continue; // first plugin wins a duplicate skill id
      const dir = join(skillsDir, entry);
      const file = join(dir, "SKILL.md");
      if (existsSync(file)) {
        seen.add(entry);
        out.push({ slug: entry, file, dir });
      }
    }
  }
  return out;
}

export function loadBuiltinSkills(): HarnessSkill[] {
  if (builtinCache) return builtinCache;
  const out: HarnessSkill[] = [];
  for (const { slug, file, dir } of builtinSkillFiles()) {
    try {
      const { skill, issues } = parseSkillMarkdown(readFileSync(file, "utf8"), "builtin", slug, dir);
      if (skill) out.push({ ...skill, created_at: fileCreatedAt(file) });
      else console.warn(`[skills] builtin ${slug} failed to parse: ${issues.map((i) => i.message).join("; ")}`);
    } catch (e: any) {
      console.warn(`[skills] builtin ${slug} read failed: ${e?.message}`);
    }
  }
  builtinCache = out;
  return out;
}

/** Drop the built-in skill cache — hub sync rebuilds mirrors after a swap. */
export function invalidateBuiltinCache(): void {
  builtinCache = null;
}

export function getBuiltinSkill(id: string): HarnessSkill | null {
  return loadBuiltinSkills().find((s) => s.id === id) || null;
}

// ── Custom skills — files under services/data/skills/<userId>/<skillId>/ ────

export interface CustomSkillRecord {
  skillId: string;
  markdown: string;
  /** Extra files (path → content) beyond SKILL.md, e.g. references/*.md. */
  files: Record<string, string>;
  createdAt?: string;
  updatedAt?: string;
}

function readCustomRecord(userId: string, skillId: string): CustomSkillRecord | null {
  const dir = customSkillDir(userId, skillId);
  const file = join(dir, "SKILL.md");
  if (!existsSync(file)) return null;
  const files: Record<string, string> = {};
  // Files beyond SKILL.md: reference dirs and loose files, one level deep.
  for (const entry of readdirSync(dir)) {
    if (entry === "SKILL.md") continue;
    const p = join(dir, entry);
    try {
      if (statSync(p).isFile()) files[entry] = readFileSync(p, "utf8");
      else if (statSync(p).isDirectory()) {
        for (const sub of readdirSync(p)) {
          const sp = join(p, sub);
          if (statSync(sp).isFile()) files[`${entry}/${sub}`] = readFileSync(sp, "utf8");
        }
      }
    } catch {
      // unreadable — skip
    }
  }
  const stats = statSync(file);
  return {
    skillId,
    markdown: readFileSync(file, "utf8"),
    files,
    createdAt: fileCreatedAt(file),
    updatedAt: stats.mtime.toISOString(),
  };
}

export function listCustomSkillIds(userId: string): string[] {
  const dir = customSkillsDir(userId);
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((e) => existsSync(join(dir, e, "SKILL.md")))
    .sort();
}

export function listCustomSkills(userId: string): HarnessSkill[] {
  const out: HarnessSkill[] = [];
  for (const id of listCustomSkillIds(userId)) {
    const rec = readCustomRecord(userId, id);
    if (!rec) continue;
    const { skill } = parseSkillMarkdown(rec.markdown, "custom", id, join(customSkillDir(userId, id)));
    if (skill) out.push({ ...skill, created_at: rec.createdAt });
  }
  return out;
}

export function getCustomSkill(userId: string, skillId: string): HarnessSkill | null {
  const rec = readCustomRecord(userId, skillId);
  if (!rec) return null;
  const { skill } = parseSkillMarkdown(rec.markdown, "custom", skillId, customSkillDir(userId, skillId));
  return skill ? { ...skill, id: skillId, source: "custom", created_at: rec.createdAt } : null;
}

export function getCustomSkillFiles(userId: string, skillId: string): CustomSkillRecord | null {
  return readCustomRecord(userId, skillId);
}

export function getBuiltinSkillFiles(id: string): CustomSkillRecord | null {
  const skill = getBuiltinSkill(id);
  if (!skill?.dir) return null;
  const files: Record<string, string> = {};
  const base = skill.dir;
  try {
    for (const entry of readdirSync(base)) {
      const p = join(base, entry);
      if (statSync(p).isFile() && entry !== "SKILL.md") files[entry] = readFileSync(p, "utf8");
      else if (statSync(p).isDirectory()) {
        for (const sub of readdirSync(p)) {
          const sp = join(p, sub);
          if (statSync(sp).isFile()) files[`${entry}/${sub}`] = readFileSync(sp, "utf8");
        }
      }
    }
  } catch {
    // best effort
  }
  return { skillId: id, markdown: readFileSync(join(base, "SKILL.md"), "utf8"), files };
}

/** Save (upsert) a custom skill as a directory: SKILL.md + extra files. */
export function saveCustomSkill(
  userId: string,
  markdown: string,
  files: Record<string, string> = {},
): { skill: HarnessSkill | null; issues: SkillIssue[] } {
  const { skill, issues } = parseSkillMarkdown(markdown, "custom");
  if (!skill) return { skill: null, issues };
  const dir = customSkillDir(userId, skill.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), markdown);
  for (const [path, content] of Object.entries(files)) {
    const dest = join(dir, path);
    if (dest.startsWith(dir) && !path.includes("..")) {
      mkdirSync(join(dest, ".."), { recursive: true });
      writeFileSync(dest, content);
    }
  }
  return { skill: { ...skill, dir, source: "custom", created_at: fileCreatedAt(join(dir, "SKILL.md")) }, issues: [] };
}

export function deleteCustomSkill(userId: string, skillId: string): boolean {
  const dir = customSkillDir(userId, skillId);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

export function resolveSkill(userId: string, skillId: string): HarnessSkill | null {
  return getCustomSkill(userId, skillId) ?? getBuiltinSkill(skillId) ?? getLocalSkill(skillId);
}

/** The standard local-machine locations (agents/skill-paths.ts) — the last
 *  fallback, so cards can reference skills that live anywhere on disk. */
function getLocalSkill(skillId: string): HarnessSkill | null {
  return discoverLocalSkills().find((s) => s.id === skillId) ?? null;
}

/** A custom skill may shadow a builtin id; builtins always keep their id. */
export function listAllSkillsForUser(userId: string): HarnessSkill[] {
  const builtins = loadBuiltinSkills();
  const customs = listCustomSkills(userId);
  const known = new Set([...builtins.map((b) => b.id), ...customs.map((c) => c.id)]);
  const locals = discoverLocalSkills().filter((l) => !known.has(l.id));
  return [...builtins, ...customs, ...locals];
}

/** Import a downloaded skill directory into the user's custom library. */
export function importSkillDir(userId: string, srcDir: string, skillId?: string): HarnessSkill | null {
  const file = join(srcDir, "SKILL.md");
  if (!existsSync(file)) return null;
  const markdown = readFileSync(file, "utf8");
  const { skill } = parseSkillMarkdown(markdown, "custom");
  if (!skill) return null;
  const id = skillId || skill.id;
  const dest = customSkillDir(userId, id);
  cpSync(srcDir, dest, { recursive: true });
  return getCustomSkill(userId, id);
}

export { slugifySkillName } from "./skill-meta.js";

// ── Editor helpers (untrusted input at the API trust boundary) ──────────────

/**
 * A skill's directory as a flat path -> content map (agentskills.io layout).
 * Folder keys end with "/" and hold "" so empty dirs survive the round-trip.
 */
export type SkillFiles = Record<string, string>;

/**
 * Validate an untrusted file map from a request body. Returns null when the
 * tree is unusable: SKILL.md must exist and be non-empty, every value must be
 * a string, folders (trailing "/") must be empty, and no path may be absolute
 * or escape the skill directory.
 */
export function normalizeSkillFiles(raw: unknown): SkillFiles | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: SkillFiles = {};
  for (const [path, content] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof content !== "string") return null;
    if (!path || path.startsWith("/") || path.includes("\\")) return null;
    const segments = path.split("/");
    if (path.endsWith("/")) segments.pop(); // the trailing "" is the folder marker
    if (!segments.length || segments.some((s) => s === "" || s === "." || s === "..")) return null;
    if (path.endsWith("/") && content !== "") return null;
    out[path] = content;
  }
  if (!out["SKILL.md"]?.trim()) return null;
  return out;
}

/**
 * Repair a skill document so the parser accepts it. Conservative: preserves
 * the body and every readable frontmatter value, and only rewrites the bits
 * that failed validation. Returns null when nothing could be improved.
 */
export function fixSkillMarkdown(src: string, fallbackName?: string): string | null {
  let raw = src.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!raw.trim()) return null;
  let frontmatter: Record<string, unknown> = {};
  let body = raw;
  let salvaged = false;

  if (raw.startsWith("---")) {
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
    if (m) {
      try {
        const parsed = parseYaml(m[1]);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          frontmatter = parsed as Record<string, unknown>;
          body = m[2] ?? "";
        }
      } catch {
        salvaged = true;
        for (const line of m[1].split("\n")) {
          const kv = line.match(/^([^:]+):\s*(.*)$/);
          if (kv) frontmatter[kv[1].trim()] = kv[2].trim();
        }
        body = m[2] ?? "";
      }
    } else {
      salvaged = true;
      const lines = raw.split("\n");
      let i = 1;
      for (; i < lines.length; i++) {
        const t = lines[i].trim();
        if (t === "---") { i++; break; }
        const kv = t.match(/^([^:]+):\s*(.*)$/);
        if (kv) frontmatter[kv[1].trim()] = kv[2].trim();
        else if (t) break;
      }
      body = lines.slice(i).join("\n");
    }
  } else {
    salvaged = true;
  }

  const slugify = (name: string): string =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "custom-skill";

  const final: Record<string, unknown> = {};
  const rawName = frontmatter.name;
  final.name = typeof rawName === "string" && SPEC_NAME_RE.test(rawName)
    ? rawName
    : slugify(typeof rawName === "string" ? rawName : (fallbackName || "custom-skill"));

  const rawDesc = frontmatter.description;
  if (typeof rawDesc === "string" && rawDesc.length >= 1 && rawDesc.length <= 1024) {
    final.description = rawDesc;
  } else {
    const first = body.split("\n").map((l) => l.trim()).find((l) => l && !/^#{1,6}\s/.test(l));
    final.description = String(first ?? rawDesc ?? "(no description)").slice(0, 1024);
  }

  for (const [k, v] of Object.entries(frontmatter)) {
    if (k === "name" || k === "description") continue;
    if (k === "license" || k === "compatibility") { final[k] = typeof v === "string" ? v : String(v); continue; }
    if (k === "allowed-tools") { final[k] = Array.isArray(v) ? v.map(String).join(" ") : String(v); continue; }
    if (k === "metadata") {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        final[k] = Object.fromEntries(
          Object.entries(v as Record<string, unknown>).map(([kk, vv]) => [kk, String(vv)]),
        );
      }
      continue;
    }
    final[k] = v;
  }

  const recognized = ["name", "description", "license", "compatibility", "allowed-tools", "metadata"];
  const changed = salvaged || recognized.some((k) => final[k] !== frontmatter[k]);
  if (!changed) return null;

  const out = `---\n${stringifyYaml(final).trimEnd()}\n---\n\n${body.replace(/^\n+/, "").trimEnd()}\n`;
  return out.trim() === raw.trim() ? null : out.trimEnd();
}
