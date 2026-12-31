/**
 * Hub — boot-time sync of relativity-hub (github.com/relativityAI/relativity-hub),
 * the curated marketplace of third-party skill repos.
 *
 * Cache-first contract: data/hub-cache/ is the serving truth. Every sync is a
 * whole-tree swap (build beside → rename over), so readers see either the
 * previous complete cache or the new one — never a half-extracted library, and
 * a failed fetch NEVER empties what was already there (the empty-library bug
 * class this replaces).
 *
 * Freshness probe = index.json (~120KB for 239 skills, one raw.githubusercontent
 * GET). Only when its generatedAt moved do we pull the tarball, re-flatten, and
 * rebuild mirrors. Upstream repos are NEVER fetched here — the hub's CI mirrors
 * them; we consume the hub and nothing else.
 *
 * Flatten layout (one plugin dir per upstream source, scanRoot-compatible):
 *
 *   data/hub-cache/<sourceId>/
 *     plugin.json                    label/description/source URL/license (from sources.json)
 *     skills/<skillName>/…           verbatim skill dirs, category nesting flattened
 *     <closurePath>/…                declared closures at upstream-relative paths
 *                                    (tools/, tests/fixtures/…, opencli-plugins/…)
 *
 * Run staging reads those closures beside skills/ (stagePluginTools), so a
 * skill that shells out to `python3 tools/x.py` finds it at workspace cwd.
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HUB_PLUGINS_DIR, PLUGIN_MIRROR_ROOT, buildPluginMirror, invalidateBuiltinCache } from "./skills.js";
import { pluginOrigin, seedPluginMeta } from "./plugins.js";
import type { HarnessStore, MetaStore } from "./ports.js";

/** The hub itself — metadata comes from raw, content from codeload (one GET each). */
const HUB_RAW = "https://raw.githubusercontent.com/relativityAI/relativity-hub/main";
const HUB_TARBALL = "https://codeload.github.com/relativityAI/relativity-hub/tar.gz/main";
const STATE_KEY = "hub_state";

// ── Hub repo shapes (index.json v1 / sources.json v1) ───────────────────────

interface HubSkillEntry {
  id: string;
  name: string;
  description: string;
  category?: string;
  official?: boolean;
  language?: string;
  license?: string;
  source: { repo: string; commit: string; subpath: string; syncedAt: string };
  path: string;
  digest?: string;
  closure?: string[];
  removed?: boolean;
}

interface HubIndex {
  version: number;
  generatedAt: string;
  counts?: { skills: number; sources: number };
  skills: HubSkillEntry[];
}

interface HubSource {
  id: string;
  repo: string;
  branch?: string;
  subpath?: string;
  label?: string;
  description?: string;
  category?: string;
  enabled?: boolean;
  mirrorTools?: boolean;
  extraPaths?: string[];
}

export interface HubState {
  generatedAt: string | null;
  syncedAt: string | null;
  skills: number;
  error: string | null;
}

// ── State (app_meta) ────────────────────────────────────────────────────────

function readState(store: MetaStore): HubState {
  try {
    const raw = store.getMeta(STATE_KEY);
    if (raw) return JSON.parse(raw) as HubState;
  } catch {
    // corrupt state — fall through to a fresh one
  }
  return { generatedAt: null, syncedAt: null, skills: 0, error: null };
}

function writeState(store: MetaStore, state: HubState): void {
  try {
    store.setMeta(STATE_KEY, JSON.stringify(state));
  } catch (e: any) {
    console.warn(`[hub] state write failed: ${e?.message || e}`);
  }
}

/** Last sync outcome for the UI's staleness badge (GET /hub). */
export function readHubState(store: MetaStore): HubState {
  return readState(store);
}

// ── Sync ────────────────────────────────────────────────────────────────────

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * Refresh the hub cache if index.json moved. Non-fatal on failure: the
 * previous cache and state survive, the error lands in state for the UI.
 * Returns whether content actually changed this call.
 */
export async function syncHub(store: HarnessStore): Promise<boolean> {
  const prev = readState(store);
  const save = (state: HubState): void => writeState(store, state);
  try {
    const index = await fetchJson<HubIndex>(`${HUB_RAW}/index.json`);
    if (!index?.generatedAt || !Array.isArray(index.skills)) throw new Error("index.json missing generatedAt/skills");

    const cacheReady = isDir(HUB_PLUGINS_DIR) && readdirSync(HUB_PLUGINS_DIR).some((e) => isDir(join(HUB_PLUGINS_DIR, e)));
    if (prev.generatedAt === index.generatedAt && cacheReady) {
      if (prev.error) save({ ...prev, error: null }); // probe succeeded, cache fine
      return false;
    }

    const { sources } = await fetchJson<{ version: number; sources: HubSource[] }>(`${HUB_RAW}/sources.json`);
    if (!Array.isArray(sources)) throw new Error("sources.json missing sources[]");

    const tmp = mkdtempSync(join(tmpdir(), "hub-"));
    try {
      // One tarball = the whole hub (index + mirrors + closures), stateless.
      const res = await fetch(HUB_TARBALL, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`tarball → HTTP ${res.status}`);
      const tgz = join(tmp, "hub.tgz");
      writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
      const tree = join(tmp, "tree");
      mkdirSync(tree, { recursive: true });
      execFileSync("tar", ["-xzf", tgz, "-C", tree, "--strip-components", "1"], { timeout: 120_000 });

      // Flatten into a staging tree, then swap it over the live cache.
      const stage = `${HUB_PLUGINS_DIR}.tmp-${process.pid}`;
      rmSync(stage, { recursive: true, force: true });
      const pluginIds = flattenHub(index, sources, tree, stage);

      const old = `${HUB_PLUGINS_DIR}.old-${process.pid}`;
      rmSync(old, { recursive: true, force: true });
      if (isDir(HUB_PLUGINS_DIR)) renameSync(HUB_PLUGINS_DIR, old);
      try {
        renameSync(stage, HUB_PLUGINS_DIR);
      } catch (e) {
        // Another sync won the swap with the same content — keep theirs.
        rmSync(stage, { recursive: true, force: true });
        if (!isDir(HUB_PLUGINS_DIR) && isDir(old)) renameSync(old, HUB_PLUGINS_DIR);
        throw e;
      }
      rmSync(old, { recursive: true, force: true });

      // Mirrors + rows + caches for the new tree. Only ids whose WINNING dir
      // is the hub's get rebuilt here — a vendored/custom dir that shadows a
      // hub id keeps its own mirror (pluginDir resolves first-root-wins).
      for (const id of pluginIds) {
        if (pluginOrigin(id) !== "hub") continue;
        const n = buildPluginMirror(id, join(HUB_PLUGINS_DIR, id));
        if (n === 0) console.warn(`[hub] ${id}: 0 skills discovered after flatten`);
        writeUpstreamSources(id, index, sources);
      }
      invalidateBuiltinCache();
      await seedPluginMeta(store);
      // Authoritative count from the index (covers ids shadowed by vendored).
      const enabledRepos = new Set(sources.filter((s) => s.enabled !== false).map((s) => s.repo));
      const total = index.skills.filter((s) => !s.removed && enabledRepos.has(s.source?.repo)).length;

      save({ generatedAt: index.generatedAt, syncedAt: new Date().toISOString(), skills: total, error: null });
      console.log(`[hub] synced ${total} skills across ${pluginIds.length} sources @ ${index.generatedAt}`);
      return true;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } catch (e: any) {
    // Cache-first: keep serving the previous library, surface the failure.
    const msg = `${new Date().toISOString()}: ${e?.message || e}`;
    save({ ...prev, error: msg });
    console.warn(`[hub] sync failed — serving previous cache: ${e?.message || e}`);
    return false;
  }
}

// ── Flatten ─────────────────────────────────────────────────────────────────

/**
 * Build the per-source plugin dirs under `stage`. Pure filesystem work on the
 * extracted tarball — no network, no DB. Returns the plugin ids written.
 *
 * - skill dirs copy verbatim (name from index, nesting flattened)
 * - declared closures (extraPaths ∪ per-skill closure[]) copy once per source
 *   at their upstream-relative path, so relative references resolve in runs
 * - plugin.json carries the human metadata (label, description, source URL)
 * - per-skill upstream SKILL.md paths go to a side map (written after the
 *   mirror build) so the Source column links to the real upstream file
 */
function flattenHub(index: HubIndex, sources: HubSource[], tree: string, stage: string): string[] {
  const built: string[] = [];
  for (const source of sources) {
    if (source.enabled === false) continue;
    const skills = index.skills.filter((s) => s.source?.repo === source.repo && !s.removed);
    if (!skills.length) {
      console.warn(`[hub] ${source.id}: no active skills in index — skipped`);
      continue;
    }
    const dest = join(stage, source.id);
    mkdirSync(join(dest, "skills"), { recursive: true });

    // Closures: the source's declared extras union everything its skills list.
    const closures = new Set<string>(source.extraPaths ?? []);
    if (source.mirrorTools) closures.add("tools");
    for (const s of skills) for (const c of s.closure ?? []) closures.add(c);
    const nsRoot = join(tree, "skills", ...source.repo.split("/"));
    for (const closure of closures) {
      const src = join(nsRoot, closure);
      if (!isDir(src)) {
        console.warn(`[hub] ${source.id}: closure ${closure} missing from hub tree — skipped`);
        continue;
      }
      const target = join(dest, closure);
      mkdirSync(join(target, ".."), { recursive: true });
      cp(src, target);
    }

    // Skill dirs, flattened to their canonical name.
    for (const s of skills) {
      const src = join(tree, s.path);
      if (!isDir(src)) {
        console.warn(`[hub] ${source.id}/${s.name}: ${s.path} missing from hub tree — skipped`);
        continue;
      }
      cp(src, join(dest, "skills", s.name));
    }

    writeFileSync(join(dest, "plugin.json"), JSON.stringify(manifestFor(source, skills), null, 2) + "\n");
    built.push(source.id);
  }
  if (!built.length) throw new Error("flatten produced no plugin dirs");
  return built;
}

/** Human metadata for the plugin detail page + skill Source links. */
function manifestFor(source: HubSource, skills: HubSkillEntry[]): Record<string, unknown> {
  const [owner, repo] = source.repo.split("/");
  const commit = skills[0]?.source?.commit ?? "";
  const synced = skills[0]?.source?.syncedAt ?? "";
  const licenses = new Map<string, number>();
  for (const s of skills) if (s.license) licenses.set(s.license, (licenses.get(s.license) ?? 0) + 1);
  const license = [...licenses.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    name: source.id,
    displayName: source.label ?? source.id,
    description: source.description ?? "",
    ...(commit ? { version: `main@${commit.slice(0, 7)}` } : {}),
    ...(synced ? { versionDate: synced.slice(0, 10) } : {}),
    ...(license ? { license } : {}),
    // Curated by the hub's CI (frontmatter validated, size-capped) — verified.
    verified: true,
    sources: [{ label: `github.com/${source.repo}`, url: `https://github.com/${source.repo}` }],
    ...(source.branch ? { sourceBranch: source.branch } : {}),
    ...(source.category ? { categories: [source.category] } : {}),
    developerUrl: `https://github.com/${owner}/${repo}`,
  };
}

/**
 * Rewrite the mirror's sources.json to upstream paths. buildPluginMirror writes
 * hub-relative paths (skills/<name>/SKILL.md); skillSourceUrl needs the path in
 * the UPSTREAM repo (subpath + nested remainder), or the Source column would
 * 404 on github.com. Runs after every mirror build for a hub plugin.
 */
function writeUpstreamSources(pluginId: string, index: HubIndex, sources: HubSource[]): void {
  const source = sources.find((s) => s.id === pluginId);
  if (!source) return;
  const subpath = source.subpath && source.subpath !== "." ? source.subpath : "";
  const map: Record<string, string> = {};
  for (const s of index.skills) {
    if (s.source?.repo !== source.repo || s.removed) continue;
    // index path = skills/<owner>/<repo>/<remainder under subpath>
    const remainder = s.path.split("/").slice(3).join("/");
    const upstream = subpath ? `${subpath}/${remainder}` : remainder;
    map[s.name] = `${upstream}/SKILL.md`;
  }
  try {
    mkdirSync(join(PLUGIN_MIRROR_ROOT, pluginId), { recursive: true });
    writeFileSync(join(PLUGIN_MIRROR_ROOT, pluginId, "sources.json"), JSON.stringify(map, null, 2) + "\n");
  } catch (e: any) {
    console.warn(`[hub] ${pluginId}: upstream sources map failed: ${e?.message || e}`);
  }
}

/** Recursive copy (hub CI rejects symlinks; dereference as a belt). */
function cp(src: string, dest: string): void {
  cpSync(src, dest, { recursive: true, dereference: true });
}
