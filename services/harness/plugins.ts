/**
 * Plugins — one directory per plugin:
 *
 *   <root>/<plugin-id>/…            the plugin tree (skills + tools + docs)
 *
 * Vendored plugins are FULL clones of upstream GitHub repos, committed at
 * `harness/plugins/<id>` exactly as upstream ships them (refresh: `npm run
 * plugin:pull`, manifest: harness/plugins/repos.json). Custom / imported
 * plugins live in `data/plugins`. Every skill in the repo lives inside a
 * plugin — a run loads ALL skills of the plugins it selects.
 *
 * Skill discovery is one general rule (see skills.ts): a .md with frontmatter
 * or under a skills/ dir is a skill; the DERIVED mirror under
 * data/plugin-mirrors/<id>/skills/<skillId>/SKILL.md is what the harness
 * serves — built from the clone at runtime, never committed.
 *
 * Split of truth: FILES (skills, tools, references) live on disk and feed
 * deepagents directly. METADATA the UI edits (sources, categories, version,
 * disclaimer…) is the `plugins` DB row — the row wins on read; the generated
 * plugin.json seeds it.
 *
 * Security note: import paths (zip/URL) are untrusted — everything is
 * normalized before it reaches data/plugins, and reads reject traversal.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  MY_SKILLS_PLUGIN_ID,
  PLUGIN_MIRROR_ROOT,
  RELATIVITY_PLUGINS_DIR,
  customPluginsDir,
  buildPluginMirror,
  parseSkillMarkdown,
  pluginMirrorSkillsDir,
  type HarnessSkill,
} from "./skills.js";
import { discoverLocalSkills } from "./agents/skill-paths.js";
import {
  deletePluginRow,
  getPluginRowSync,
  listPluginRows,
  listPluginRowsSync,
  listRunsMissingPlugins,
  setRunPluginIds,
  upsertPluginRow,
  type PluginRow,
} from "../db/repo.js";
import { listAgents } from "./store.js";

const execFileAsync = promisify(execFile);

/** The disclaimer shown on every Relativity plugin's detail page. */
export const RELATIVITY_SAFETY =
  "Relativity scans every plugin for safety and security, but can't guarantee this plugin will work as intended or won't change.";

// ── Paths & discovery ───────────────────────────────────────────────────────

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function pluginDir(id: string): string | null {
  const custom = join(customPluginsDir(), id);
  if (isDir(custom)) return custom;
  const relativity = join(RELATIVITY_PLUGINS_DIR, id);
  if (isDir(relativity)) return relativity;
  return null;
}

export function pluginOrigin(id: string): "relativity" | "custom" | null {
  if (isDir(join(customPluginsDir(), id))) return "custom";
  if (isDir(join(RELATIVITY_PLUGINS_DIR, id))) return "relativity";
  return null;
}

/** The skills dir a plugin serves from — the derived mirror (skills.ts).
 *  Built on first access so fresh checkouts and tests need no boot step. */
export function pluginSkillsDir(id: string): string | null {
  const dir = pluginDir(id);
  if (!dir) return null;
  const skills = pluginMirrorSkillsDir(id);
  if (!isDir(skills)) {
    if (buildPluginMirror(id, dir) === 0) return null; // nothing discovered
  }
  return isDir(skills) ? skills : null;
}

/** Skill directories inside a plugin (each has a SKILL.md). */
function skillSubdirs(skillsDir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(skillsDir).sort();
  } catch {
    return [];
  }
  return entries.filter((e) => existsSync(join(skillsDir, e, "SKILL.md")));
}

interface ManifestData {
  name?: string;
  description?: string;
  version?: string;
  displayName?: string;
  listed?: string;
  versionDate?: string;
  license?: string;
  verified?: boolean;
  safety?: string;
  developerUrl?: string;
  sources?: { label: string; url: string }[];
  categories?: string[];
  /** Which run-form category this plugin serves: "equity" | "industry" (absent = any). */
  agentCategory?: string;
  /** Optional ISO-2 country the plugin targets (absent = any). */
  country?: string;
  /** Custom avatar image URL (absent = generated avatar). */
  avatar?: string;
  /** skill id → upstream file path, so per-skill Source links hit the real file. */
  skillSources?: Record<string, string>;
  /** Branch/tag the skillSources paths belong to (default "main"). */
  sourceBranch?: string;
}

function readManifest(dir: string): ManifestData | null {
  const file = join(dir, "plugin.json");
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as ManifestData) : null;
  } catch {
    return null;
  }
}

function humanize(id: string): string {
  return id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** A plugin dir that exists but has no DB row yet → metadata from its manifest. */
function metaFromDisk(
  id: string,
  dir: string,
  origin: "relativity" | "custom",
): Partial<PluginRow> & { agent_category?: string | null } {
  const m = readManifest(dir) ?? {};
  const base: Partial<PluginRow> & { agent_category?: string | null } = {
    id,
    name: m.name ?? id,
    display_name: m.displayName ?? humanize(id),
    description: m.description ?? "",
    origin,
    verified: (m.verified ?? (origin === "relativity" ? 1 : 0)) ? 1 : 0,
    listed_date: m.listed ?? null,
    version: m.version ?? null,
    version_date: m.versionDate ?? null,
    license: m.license ?? null,
    safety: m.safety ?? RELATIVITY_SAFETY,
    sources: m.sources ?? [],
    categories: m.categories ?? [],
    agent_category: m.agentCategory ?? null,
    developer_url: m.developerUrl ?? null,
    country: m.country ?? null,
    avatar: m.avatar ?? null,
  };
  return base;
}

/** Every plugin directory on disk with its DB row (row wins; disk supplies the rest). */
export interface PluginRecord extends PluginRow {
  dir: string;
  skill_count: number;
  /** Manifest-only: which run-form category this plugin serves. */
  agent_category?: string | null;
}

function recordFor(id: string, dir: string, origin: "relativity" | "custom", row: PluginRow | null, skillCount: number): PluginRecord {
  const disk = metaFromDisk(id, dir, origin);
  const merged: PluginRow = {
    id,
    name: row?.name ?? disk.name ?? id,
    display_name: row?.display_name ?? disk.display_name ?? humanize(id),
    description: row?.description ?? disk.description ?? "",
    origin,
    verified: row?.verified ?? disk.verified ?? 0,
    listed_date: row?.listed_date ?? disk.listed_date ?? null,
    version: row?.version ?? disk.version ?? null,
    version_date: row?.version_date ?? disk.version_date ?? null,
    license: row?.license ?? disk.license ?? null,
    safety: row?.safety ?? disk.safety ?? RELATIVITY_SAFETY,
    sources: row?.sources?.length ? row.sources : (disk.sources ?? []),
    categories: row?.categories?.length ? row.categories : (disk.categories ?? []),
    developer_url: row?.developer_url ?? disk.developer_url ?? null,
    // Row wins only once edited — "" (cleared) beats the manifest, NULL falls through.
    country: row?.country ?? disk.country ?? null,
    avatar: row?.avatar ?? disk.avatar ?? null,
    install_source: row?.install_source ?? null,
    created_at: row?.created_at,
    updated_at: row?.updated_at,
  };
  // agent_category is manifest-only (never persisted) — plugin.json is the
  // single source of truth for which run-form category a plugin serves.
  return { ...merged, dir, skill_count: skillCount, agent_category: disk.agent_category };
}

function scanRoot(root: string, origin: "relativity" | "custom"): { id: string; dir: string }[] {
  let entries: string[];
  try {
    entries = readdirSync(root).sort();
  } catch {
    return [];
  }
  const out: { id: string; dir: string }[] = [];
  for (const id of entries) {
    const dir = join(root, id);
    if (!isDir(dir)) continue;
    // A plugin is a dir with a manifest or a skills/ dir.
    if (!isDir(join(dir, "skills")) && !existsSync(join(dir, "plugin.json"))) continue;
    out.push({ id, dir });
  }
  return out;
}

export function listPlugins(): PluginRecord[] {
  const rows = new Map<string, PluginRow>();
  for (const r of listPluginRowsSync()) rows.set(r.id, r);
  const out: PluginRecord[] = [];
  for (const [root, origin] of [
    [RELATIVITY_PLUGINS_DIR, "relativity"],
    [customPluginsDir(), "custom"],
  ] as const) {
    for (const d of scanRoot(root, origin)) {
      // Skill count from the mirror — the clone's own layout varies upstream.
      out.push(recordFor(d.id, d.dir, origin, rows.get(d.id) ?? null, pluginSkillIds(d.id).length));
    }
  }
  return out;
}

export function getPlugin(id: string): PluginRecord | null {
  return listPlugins().find((p) => p.id === id) ?? null;
}

/** All skills of one plugin, parsed from disk. */
export function pluginSkills(id: string): HarnessSkill[] {
  const dir = pluginSkillsDir(id);
  if (!dir) return [];
  const origin = pluginOrigin(id) ?? "custom";
  const source = origin === "relativity" ? "builtin" : "custom";
  const out: HarnessSkill[] = [];
  for (const slug of skillSubdirs(dir)) {
    try {
      const skillDir = join(dir, slug);
      const { skill, issues } = parseSkillMarkdown(readFileSync(join(skillDir, "SKILL.md"), "utf8"), source, slug, skillDir);
      if (skill) out.push(skill);
      else console.warn(`[plugins] ${id}/${slug} failed to parse: ${issues.map((i) => i.message).join("; ")}`);
    } catch (e: any) {
      console.warn(`[plugins] ${id}/${slug} read failed: ${e?.message}`);
    }
  }
  return out;
}

export function pluginSkillIds(id: string): string[] {
  const dir = pluginSkillsDir(id);
  return dir ? skillSubdirs(dir) : [];
}

/**
 * Upstream file URL for one skill — `<repo>/blob/<branch>/<path>`, where the
 * path is where the skill was found inside the vendored clone (the mirror's
 * sources.json, written by buildPluginMirror) and falls back to the Claude
 * convention `skills/<id>.md`. Null when the plugin has no GitHub source.
 */
export function skillSourceUrl(pluginId: string, skillId: string): string | null {
  const dir = pluginDir(pluginId);
  if (!dir) return null;
  const row = getPluginRowSync(pluginId);
  const m = readManifest(dir);
  const sources = row?.sources?.length ? row.sources : (m?.sources ?? []);
  const gh =
    sources.map((s) => s.url).find((u) => GITHUB_URL.test(u)) ??
    (row?.install_source?.startsWith("https://github.com/") ? row.install_source : null) ??
    (m?.developerUrl && GITHUB_URL.test(m.developerUrl) ? m.developerUrl : null);
  if (!gh) return null;
  let relPaths: Record<string, string> = {};
  try {
    relPaths = JSON.parse(readFileSync(join(PLUGIN_MIRROR_ROOT, pluginId, "sources.json"), "utf8"));
  } catch {
    // no mirror map — fall through to the convention path
  }
  const path = relPaths[skillId] ?? `skills/${skillId}.md`;
  const branch = m?.sourceBranch ?? "main";
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `${gh.replace(/\.git$/, "").replace(/\/+$/, "")}/blob/${branch}/${encoded}`;
}

/**
 * Which skills a run uses: an explicit selection (New Run's skill checkboxes,
 * filtered to what the selected plugins actually contain) — else every skill
 * of the plugins. With no plugins (legacy rows) the requested ids pass
 * through as-is; a selection that resolves to nothing self-heals to "all"
 * rather than silently running bare.
 */
export function selectRunSkills(pluginIds: string[], requested?: string[] | null): string[] {
  const all = [...new Set(pluginIds.flatMap((p) => pluginSkillIds(p)))];
  if (!requested?.length) return all;
  if (!pluginIds.length) return [...new Set(requested)];
  const owned = requested.filter((s) => all.includes(s));
  const rest = requested.filter((s) => !all.includes(s));
  // Every requested id resolved to a selected plugin — no disk scan needed.
  if (!rest.length) return [...new Set(owned)];
  // Machine-local skills (agents/skill-paths.ts) ride along even though no
  // plugin owns them; ids that are neither drop out.
  const local = new Set(discoverLocalSkills().map((s) => s.id));
  const selected = [...new Set([...owned, ...rest.filter((s) => local.has(s))])];
  return selected.length ? selected : all;
}

/**
 * Copy the selected plugin's tools/ into a run workspace — skills shell out to
 * `python3 tools/*.py` relative to the workspace cwd. Skips when the workspace
 * already has one (hydrated content wins).
 * ponytail: first plugin wins a `tools/` name clash; namespace per plugin if
 * a second shipped plugin ever ships its own tools/.
 */
export function stagePluginTools(workspaceDir: string, pluginIds: string[]): void {
  if (existsSync(join(workspaceDir, "tools"))) return;
  for (const id of pluginIds) {
    const dir = pluginDir(id);
    if (!dir) continue;
    const tools = join(dir, "tools");
    if (isDir(tools)) {
      cpSync(tools, join(workspaceDir, "tools"), { recursive: true });
      return;
    }
  }
}

// ── Resolution helpers (run path) ───────────────────────────────────────────

/** skill id → owning plugin id (disk scan; used for legacy backfill). */
export function skillToPluginIndex(): Map<string, string> {
  const index = new Map<string, string>();
  for (const p of listPlugins()) for (const s of pluginSkillIds(p.id)) if (!index.has(s)) index.set(s, p.id);
  return index;
}

/** Which plugins own these skills (unknown skills are dropped). */
export function pluginsForSkills(skillIds: string[]): string[] {
  const index = skillToPluginIndex();
  const out = new Set<string>();
  for (const id of skillIds) {
    const plugin = index.get(id);
    if (plugin) out.add(plugin);
  }
  return [...out];
}

// ── Metadata writes (custom plugins only) ───────────────────────────────────

const META_FIELDS = [
  "display_name", "description", "listed_date", "version", "version_date",
  "license", "safety", "sources", "categories", "developer_url", "verified",
  "country", "avatar",
] as const;

export type PluginMetaPatch = Partial<Record<(typeof META_FIELDS)[number], unknown>>;

/** Update editable metadata. Relativity plugins are read-only → null. */
export async function updatePluginMeta(id: string, patch: PluginMetaPatch): Promise<PluginRecord | null> {
  if (pluginOrigin(id) !== "custom") return null;
  const current = getPlugin(id);
  if (!current) return null;
  // Start from the whole current row: upsertPluginRow INSERT OR REPLACEs, so a
  // patch carrying only its own keys would rebuild the row without the NOT NULL
  // columns (name) and reset every field the patch didn't mention.
  // agent_category is manifest-only — never persisted.
  const { dir: _dir, skill_count: _skillCount, agent_category: _ac, ...fields } = current;
  const clean: Record<string, unknown> = { ...fields, id, updated_at: new Date().toISOString() };
  for (const field of META_FIELDS) {
    if (!(field in patch)) continue;
    const v = patch[field];
    if (field === "verified") clean[field] = v ? 1 : 0;
    else if (field === "sources") {
      if (!Array.isArray(v)) return null;
      clean[field] = v
        .filter((s: any) => s && typeof s.url === "string" && /^https?:\/\//.test(s.url))
        .map((s: any) => ({ label: String(s.label || s.url), url: String(s.url) }));
    } else if (field === "categories") {
      clean[field] = Array.isArray(v) ? v.map(String).slice(0, 24) : [];
    } else if (field === "country") {
      // ISO-2 only; anything else (or cleared) = "" = all countries.
      const code = String(v ?? "").toUpperCase().replace(/[^A-Z]/g, "");
      clean[field] = /^[A-Z]{2}$/.test(code) ? code : "";
    } else if (field === "avatar") {
      // Image URL only — a non-http(s) value (javascript:, junk) clears it.
      const url = String(v ?? "").trim();
      clean[field] = /^https?:\/\/\S+$/i.test(url) ? url.slice(0, 2000) : "";
    } else {
      clean[field] = v == null ? null : String(v).slice(0, 2000);
    }
  }
  const row = await upsertPluginRow(clean);
  const dir = pluginDir(id)!;
  return recordFor(id, dir, "custom", row, skillSubdirs(join(dir, "skills")).length);
}

/** Delete a custom plugin (dir + row). Relativity plugins → false. */
export function deletePlugin(id: string): boolean {
  if (pluginOrigin(id) !== "custom") return false;
  const dir = pluginDir(id);
  if (dir) rmSync(dir, { recursive: true, force: true });
  void deletePluginRow(id);
  return true;
}

// ── Files (the navigator) ───────────────────────────────────────────────────

const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv"]);
const MAX_READ_BYTES = 512 * 1024;

/** Whole plugin as a flat path → content map (text files only, traversal-safe). */
export function readPluginFiles(id: string): { files: Record<string, string>; skipped: string[] } {
  const dir = pluginDir(id);
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  if (!dir) return { files, skipped };
  const walk = (base: string, rel: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(base).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry)) continue;
      const p = join(base, entry);
      const relPath = rel ? `${rel}/${entry}` : entry;
      try {
        const st = statSync(p);
        if (st.isDirectory()) walk(p, relPath);
        else if (st.size > MAX_READ_BYTES) skipped.push(relPath);
        else {
          const buf = readFileSync(p);
          // Null byte in the head → binary; show it as skipped, not garbage.
          if (buf.subarray(0, 1024).includes(0)) skipped.push(relPath);
          else files[relPath] = buf.toString("utf8");
        }
      } catch {
        skipped.push(relPath);
      }
    }
  };
  walk(dir, "");
  return { files, skipped };
}

/** Validate an untrusted flat file map: no absolute paths, no `..`, strings only. */
export function normalizePluginFiles(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [path, content] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof content !== "string") return null;
    if (!path || path.startsWith("/") || path.includes("\\")) return null;
    const segments = path.split("/");
    if (path.endsWith("/")) segments.pop();
    if (!segments.length || segments.some((s) => s === "" || s === "." || s === "..")) return null;
    if (path.endsWith("/") && content !== "") return null;
    out[path] = content;
  }
  return Object.keys(out).length ? out : null;
}

/** Write files into a custom plugin (merge). Returns false when read-only/invalid. */
export function writePluginFiles(id: string, files: Record<string, string>, deleted: string[] = []): boolean {
  if (pluginOrigin(id) !== "custom") return false;
  const dir = pluginDir(id);
  if (!dir) return false;
  const root = resolve(dir);
  for (const path of deleted) {
    if (!path || path.startsWith("/") || path.includes("..") || path.includes("\\")) continue;
    const target = resolve(join(root, path));
    if (!target.startsWith(root + sep)) continue;
    rmSync(target, { recursive: true, force: true });
  }
  for (const [path, content] of Object.entries(files)) {
    const target = resolve(join(root, path));
    if (!target.startsWith(root + sep)) return false;
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
  return true;
}

// ── Import (upload / URL) ───────────────────────────────────────────────────

function slugify(input: string): string {
  return input.toLowerCase().replace(/\.git$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "plugin";
}

const MAX_IMPORT_FILES = 2000;
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;

/** Refuse absurd trees before copying them anywhere. */
function importLooksReasonable(src: string): { ok: boolean; error?: string } {
  let files = 0;
  let bytes = 0;
  const walk = (base: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(base);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry)) continue;
      const p = join(base, entry);
      try {
        const st = statSync(p);
        if (st.isDirectory()) walk(p);
        else {
          files++;
          bytes += st.size;
          if (files > MAX_IMPORT_FILES || bytes > MAX_IMPORT_BYTES) return;
        }
      } catch {
        // unreadable — ignore
      }
    }
  };
  walk(src);
  if (files > MAX_IMPORT_FILES) return { ok: false, error: `too many files (${files} > ${MAX_IMPORT_FILES})` };
  if (bytes > MAX_IMPORT_BYTES) return { ok: false, error: `plugin too large (${Math.round(bytes / 1024 / 1024)} MB > 64 MB)` };
  return { ok: true };
}

/** The plugin root inside a fetched tree: the dir itself, or one level down. */
function findPluginRoot(base: string): string | null {
  const looksLikePlugin = (d: string) => existsSync(join(d, "plugin.json")) || isDir(join(d, "skills"));
  if (looksLikePlugin(base)) return base;
  let entries: string[];
  try {
    entries = readdirSync(base);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const d = join(base, entry);
    if (isDir(d) && looksLikePlugin(d)) return d;
  }
  return null;
}

export interface ImportResult {
  plugin?: PluginRecord;
  error?: string;
}

/** Copy a plugin tree into data/plugins/<id> (re-import overwrites the dir). */
export async function importPluginFromDir(src: string, installSource?: string): Promise<ImportResult> {
  const root = findPluginRoot(src);
  if (!root) return { error: "No plugin.json or skills/ directory found — that folder isn't a plugin." };
  const size = importLooksReasonable(root);
  if (!size.ok) return { error: size.error! };

  const manifest = readManifest(root);
  const id = slugify(manifest?.name || root.split("/").pop() || "plugin");
  const dest = join(customPluginsDir(), id);
  const hadSkills = skillSubdirs(join(dest, "skills")).length;
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(customPluginsDir(), { recursive: true });
  cpSync(root, dest, { recursive: true });

  // A skills-only folder (no manifest) is still a valid plugin — write one so
  // the dir always carries its identity.
  if (!existsSync(join(dest, "plugin.json"))) {
    writeFileSync(join(dest, "plugin.json"), JSON.stringify({ name: id, description: manifest?.description ?? "" }, null, 2));
  }

  const disk = metaFromDisk(id, dest, "custom");
  const existing = getPluginRowSync(id);
  await upsertPluginRow({
    ...(existing ?? disk),
    ...disk,
    id,
    origin: "custom",
    install_source: installSource ?? existing?.install_source ?? null,
    created_at: existing?.created_at,
  });
  const plugin = getPlugin(id);
  if (!plugin) return { error: "Import failed — the plugin could not be read back." };
  if (hadSkills && plugin.skill_count === 0) {
    // overwritten with something that has no skills — still fine, but say it
    return { plugin, error: "Imported, but no skills with SKILL.md were found." };
  }
  return { plugin };
}

const GITHUB_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

/** Import from a GitHub repo URL (git clone --depth 1 into a temp dir). */
export async function importPluginFromUrl(url: string): Promise<ImportResult> {
  const match = url.trim().match(GITHUB_URL);
  if (!match) return { error: "Only GitHub repository URLs are supported (https://github.com/owner/repo)." };
  const tmp = mkdtempSync(join(tmpdir(), "plugin-import-"));
  try {
    await execFileAsync("git", ["clone", "--depth", "1", "--quiet", url.trim()], { timeout: 60_000, cwd: tmp });
    const repoDir = join(tmp, match[2].replace(/\.git$/, ""));
    return await importPluginFromDir(existsSync(repoDir) ? repoDir : tmp, url.trim());
  } catch (e: any) {
    return { error: `Clone failed: ${e?.message || e}` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Extract an uploaded zip (system unzip) and import from it. */
export async function importPluginFromZip(buffer: Buffer): Promise<ImportResult> {
  const tmp = mkdtempSync(join(tmpdir(), "plugin-zip-"));
  const zip = join(tmp, "plugin.zip");
  try {
    writeFileSync(zip, buffer);
    // unzip refuses ".." entries by default — no zip-slip out of tmp.
    await execFileAsync("unzip", ["-o", "-q", zip, "-d", join(tmp, "x")], { timeout: 30_000 });
    return await importPluginFromDir(join(tmp, "x"), "upload");
  } catch (e: any) {
    return { error: `Could not read that zip: ${e?.message || e}` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── Boot tasks (idempotent, cheap after the first run) ──────────────────────

/** Ensure every plugin dir has a metadata row (seeded Relativity defaults). */
export async function seedPluginMeta(): Promise<void> {
  const rows = new Map((await listPluginRows()).map((r) => [r.id, r]));
  for (const p of listPlugins()) {
    if (rows.has(p.id)) continue;
    const disk = metaFromDisk(p.id, p.dir, p.origin);
    // agent_category is manifest-only, never persisted (matches updatePluginMeta).
    const { agent_category: _ac, ...meta } = disk;
    await upsertPluginRow({ ...meta, id: p.id, origin: p.origin, install_source: p.origin === "relativity" ? "seed" : null });
  }
}

/** Move legacy data/skills/<user>/<skill>/ trees into the my-skills plugin. */
export function migrateLegacyCustomSkills(): void {
  const legacyRoot = join(process.cwd(), "data", "skills");
  if (!isDir(legacyRoot)) return;
  const destRoot = join(customPluginsDir(), MY_SKILLS_PLUGIN_ID, "skills");
  for (const user of readdirSync(legacyRoot)) {
    const userDir = join(legacyRoot, user);
    if (!isDir(userDir)) continue;
    for (const skill of readdirSync(userDir)) {
      const src = join(userDir, skill);
      if (!isDir(src) || !existsSync(join(src, "SKILL.md"))) continue;
      const dest = join(destRoot, skill);
      if (existsSync(dest)) continue;
      mkdirSync(destRoot, { recursive: true });
      try {
        renameSync(src, dest);
      } catch {
        cpSync(src, dest, { recursive: true });
      }
    }
  }
}

/**
 * Backfill plugin_ids for runs / alert rules created before plugins existed.
 * Maps each row's skill_ids (and a legacy agent's skill list) through the
 * skill→plugin index. Rows stay NULL only when nothing maps — the UI then
 * falls back to the stored agent_name with a "Legacy" chip. Re-runs each boot
 * but only ever sees the shrinking NULL set.
 */
export function backfillPluginRefs(): void {
  try {
    const index = skillToPluginIndex();
    // Legacy agent files → their skill ids → plugins. Keyed by BOTH name and
    // id: runs stored the name, alert rules stored the agent id.
    const agentSkills = new Map<string, string[]>();
    try {
      for (const userId of readdirSync(join(process.cwd(), "data", "agents"))) {
        for (const a of listAgents(userId)) {
          agentSkills.set(a.name, a.skillIds);
          agentSkills.set(a.id, a.skillIds);
        }
      }
    } catch {
      // no legacy agent files — skills-only mapping
    }
    const mapRow = (skillIds: string[] | null, ...agentKeys: (string | null | undefined)[]): string[] => {
      const ids = [...(skillIds ?? [])];
      for (const key of agentKeys) {
        if (key && agentSkills.has(key)) ids.push(...(agentSkills.get(key) ?? []));
      }
      const plugins = new Set<string>();
      for (const s of ids) {
        const p = index.get(s);
        if (p) plugins.add(p);
      }
      return [...plugins];
    };

    for (const run of listRunsMissingPlugins()) {
      setRunPluginIds(run.id, mapRow(run.skill_ids, run.agent_name));
    }
  } catch (e: any) {
    console.warn(`[plugins] backfill failed: ${e?.message || e}`);
  }
}

/** One call at server boot: legacy moves, seeded rows, run backfill. */
export async function initPlugins(): Promise<void> {
  try {
    migrateLegacyCustomSkills();
    await seedPluginMeta();
    backfillPluginRefs();
  } catch (e: any) {
    console.warn(`[plugins] init failed: ${e?.message || e}`);
  }
}
