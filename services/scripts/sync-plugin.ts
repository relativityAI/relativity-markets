/**
 * Ship / refresh a plugin straight from a GitHub repo.
 *
 *   npx tsx scripts/sync-plugin.ts <github-url> [ref] [--id <slug>]
 *   npm run plugin:sync -- https://github.com/owner/repo [main]
 *   npm run plugin:sync -- --all          # pull every pack that isn't on disk yet
 *
 * Only plugin.json (the pointer: repo URL + a link per skill) is committed —
 * the skill bodies stay in their own repos. `--all` fills in whatever is
 * missing from the commit recorded in plugin.json, so a fresh checkout, the
 * test run and the Docker build all end up with the same skills without
 * carrying 400k lines of upstream writing in this repo. Re-run with a URL to
 * move a pack to a newer upstream commit.
 *
 * Layouts detected in the clone (shallow, blobless):
 *   1. plugins/<p>/plugin.json + plugins/<p>/skills/<slug>/SKILL.md
 *      → one plugin, skills flattened (collisions get a <plugin>- prefix)
 *   2. skills/<slug>/SKILL.md                       → one plugin, copied as-is
 *   3. skills/<slug>.md (Claude commands; codex-skills/ supplies frontmatter)
 *
 * Writes config/plugins/<id>/ (Relativity layout), records every skill's
 * upstream path in plugin.json `skillSources` so per-skill Source links hit
 * the real file, then reseeds the metadata row (row wins on read → version
 * stays current). Re-run to update; commit the diff.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { deletePluginRow } from "../db/repo.js";
import { seedPluginMeta } from "../harness/plugins.js";

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const GITHUB_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

const args = process.argv.slice(2);
const allMode = args.includes("--all");
const url = args.find((a) => a.startsWith("http"));
const ref = args.find((a) => !a.startsWith("http") && !a.startsWith("--") && !args[args.indexOf(a) - 1]?.startsWith("--id")) || "main";
const idArgIdx = args.indexOf("--id");
const configRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "config", "plugins");
const dest = (id: string) => join(configRoot, id);

function humanize(id: string): string {
  return id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Frontmatter block between --- fences, else null. */
function frontmatter(src: string): string | null {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m && m[1] ? m[1] : null;
}

interface SkillSource {
  slug: string;
  /** Clone-relative path of the upstream file (Source column link). */
  rel: string;
  dir: string;
  /** Frontmatter to use instead of the file's own (flat Claude commands). */
  fm?: string;
}

/** Make a SKILL.md parse as this slug: name rewritten, description present & ≤1024.
 *  YAML round-trip (not line surgery) — block scalars (`description: >`) survive. */
function rewriteSkill(file: string, slug: string, fmOverride?: string): void {
  const src = readFileSync(file, "utf8");
  const ownFm = fmOverride ? null : frontmatter(src);
  const fmText = fmOverride ?? ownFm;
  const body = fmOverride ? src : ownFm ? src.slice(src.indexOf("---", 3) + 3) : src;
  let data: Record<string, unknown> = {};
  if (fmText) {
    try {
      data = (parseYaml(fmText) as Record<string, unknown>) ?? {};
    } catch {
      data = {};
    }
  }
  data.name = slug;
  const heading = src.match(/^#\s+(.+)$/m)?.[1] ?? slug;
  let desc = typeof data.description === "string" && data.description.trim()
    ? data.description
    : `AI plugin skill: ${heading}.`;
  if (desc.length > 1000) desc = desc.slice(0, 1000) + "…";
  data.description = desc;
  writeFileSync(file, `---\n${stringifyYaml(data)}---\n${body.startsWith("\n") ? body : `\n${body}`}`);
}

/** Shallow-fetch one ref (branch tip or pinned commit) and check it out. */
function fetchRef(dir: string, want: string): void {
  execFileSync("git", ["-C", dir, "fetch", "--quiet", "--depth", "1", "origin", want], { timeout: 180_000 });
  execFileSync("git", ["-C", dir, "checkout", "--quiet", "FETCH_HEAD"], { timeout: 60_000 });
}

/** A pack is on disk when at least one skill directory has a SKILL.md. */
function hasSkills(dir: string): boolean {
  try {
    return readdirSync(dir).some((e) => existsSync(join(dir, e, "SKILL.md")));
  } catch {
    return false;
  }
}

/** Pull one pack from GitHub into config/plugins/<id>. */
async function syncOne(
  url: string,
  branch: string,
  id: string,
  opts: { commit?: string; seed?: boolean } = {},
): Promise<void> {
  const match = url.match(GITHUB_URL);
  if (!match) throw new Error("only GitHub repository URLs are supported");
  const repoSlug = match[2].replace(/\.git$/, "");

  const tmp = mkdtempSync(join(tmpdir(), "plugin-sync-"));
  try {
    execFileSync("git", ["init", "--quiet", "."], { cwd: tmp });
    try {
      execFileSync("git", ["-C", tmp, "remote", "add", "origin", url]);
    } catch {
      // remote already set (retry after a failed fetch)
    }
    // Prefer the commit the pack is pinned to, so upstream movement never
    // changes what a green build/test just ran against.
    const want = opts.commit ?? branch;
    try {
      fetchRef(tmp, want);
    } catch (e) {
      if (!opts.commit) throw e;
      console.warn(`sync-plugin: ${id} ${opts.commit} is unreachable — taking ${branch} instead`);
      fetchRef(tmp, branch);
    }
    const sha = execFileSync("git", ["-C", tmp, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const fullSha = execFileSync("git", ["-C", tmp, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const commitDate = execFileSync("git", ["-C", tmp, "log", "-1", "--format=%cd", "--date=short"], { encoding: "utf8" }).trim();

    // ── Layout 1: multi-plugin repo (plugins/<p>/plugin.json + skills) ──
    // ── Layout 2/3: skills/<slug>/SKILL.md or flat skills/<slug>.md ──
    const skills: SkillSource[] = [];
    const multiRoot = join(tmp, "plugins");
    const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
    if (isDir(multiRoot)) {
      for (const plugin of readdirSync(multiRoot).sort()) {
        const src = join(multiRoot, plugin, "skills");
        if (!isDir(src)) continue;
        for (const entry of readdirSync(src).sort()) {
          if (!isDir(join(src, entry)) || !existsSync(join(src, entry, "SKILL.md"))) continue;
          const slug = skills.some((s) => s.slug === entry) ? `${plugin}-${entry}` : entry;
          skills.push({ slug, rel: `plugins/${plugin}/skills/${entry}/SKILL.md`, dir: join(src, entry) });
        }
      }
    }
    const flatRoot = join(tmp, "skills");
    if (!skills.length && isDir(flatRoot)) {
      const entries = readdirSync(flatRoot).sort();
      if (entries.some((e) => isDir(join(flatRoot, e)) && existsSync(join(flatRoot, e, "SKILL.md")))) {
        for (const entry of entries) {
          if (!isDir(join(flatRoot, entry)) || !existsSync(join(flatRoot, entry, "SKILL.md"))) continue;
          skills.push({ slug: entry, rel: `skills/${entry}/SKILL.md`, dir: join(flatRoot, entry) });
        }
      } else {
        // Flat Claude commands — canonical body; codex-skills supplies the
        // frontmatter when the repo ships it, else it's synthesized from the H1.
        // Codex-only skills (no canonical .md) ship as their own SKILL.md.
        const codex = join(tmp, "codex-skills");
        const seen = new Set<string>();
        for (const file of entries.filter((e) => e.endsWith(".md"))) {
          const slug = file.replace(/\.md$/, "");
          if (!SLUG_RE.test(slug)) continue;
          const codexFile = join(codex, slug, "SKILL.md");
          const fm = existsSync(codexFile) ? frontmatter(readFileSync(codexFile, "utf8")) ?? undefined : undefined;
          skills.push({ slug, rel: `skills/${file}`, dir: join(flatRoot, file), fm });
          seen.add(slug);
        }
        if (isDir(codex)) {
          for (const slug of readdirSync(codex).sort()) {
            const codexFile = join(codex, slug, "SKILL.md");
            if (seen.has(slug) || !SLUG_RE.test(slug) || !existsSync(codexFile)) continue;
            skills.push({ slug, rel: `codex-skills/${slug}/SKILL.md`, dir: codexFile });
            seen.add(slug);
          }
        }
      }
    }
    if (!skills.length) throw new Error("no skills found (skills/ or plugins/*/skills/)");

    // ── Assemble config/plugins/<id> ──
    const out = dest(id);
    // The manifest we're replacing: its description/license are the fallback
    // when the GitHub API can't be reached (read before the directory resets).
    let prev: { description?: string; license?: string } = {};
    if (existsSync(join(out, "plugin.json"))) {
      try {
        prev = JSON.parse(readFileSync(join(out, "plugin.json"), "utf8")) as { description?: string; license?: string };
      } catch {
        // unreadable manifest — start fresh
      }
    }
    rmSync(out, { recursive: true, force: true });
    mkdirSync(join(out, "skills"), { recursive: true });
    const skillSources: Record<string, string> = {};
    for (const s of skills) {
      const target = join(out, "skills", s.slug);
      mkdirSync(target, { recursive: true });
      if (statSync(s.dir).isDirectory()) {
        cpSync(s.dir, target, { recursive: true });
      } else {
        cpSync(s.dir, join(target, "SKILL.md"));
      }
      rewriteSkill(join(target, "SKILL.md"), s.slug, s.fm);
      skillSources[s.slug] = s.rel;
    }
    if (isDir(join(tmp, "tools"))) cpSync(join(tmp, "tools"), join(out, "tools"), { recursive: true });

    // Repo description/license from the GitHub API (best effort, 5s). The
    // manifest's own values are the fallback, so an offline or rate-limited
    // call never blanks a description we already had.
    let description = typeof prev.description === "string" ? prev.description : "";
    let license: string | undefined = typeof prev.license === "string" ? prev.license : undefined;
    try {
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
      const res = await fetch(`https://api.github.com/repos/${match[1]}/${repoSlug}`, {
        headers: {
          accept: "application/vnd.github+json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json()) as { description?: string; license?: { spdx_id?: string } };
      if (data.description) description = data.description;
      if (data.license?.spdx_id && data.license.spdx_id !== "NOASSERTION") license = data.license.spdx_id;
    } catch {
      // offline / rate-limited — the plugin still ships with what we had
    }

    writeFileSync(
      join(out, "plugin.json"),
      JSON.stringify(
        {
          name: id,
          displayName: humanize(repoSlug),
          description,
          version: `${branch}@${sha}`,
          versionDate: commitDate,
          ...(license ? { license } : {}),
          sources: [{ label: `github.com/${match[1]}/${repoSlug}`, url: `https://github.com/${match[1]}/${repoSlug}` }],
          sourceBranch: branch,
          sourceCommit: fullSha,
          skillSources,
        },
        null,
        2,
      ) + "\n",
    );

    // Row wins over the manifest on read → drop it so seed picks up the new
    // version (built-ins are read-only in the UI; nothing else lives there).
    // The install-time fetch skips this: the server seeds on boot.
    if (opts.seed !== false) {
      await deletePluginRow(id);
      await seedPluginMeta();
    }
    console.log(`${id} ${branch}@${sha} (${commitDate}) — ${skills.length} skills → ${out}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Pull every pack whose skill files are not on disk yet (install / test / build). */
async function syncAll(): Promise<void> {
  let packs: string[];
  try {
    packs = readdirSync(configRoot).filter((p) => existsSync(join(configRoot, p, "plugin.json"))).sort();
  } catch {
    return; // no plugins dir — nothing to pull
  }
  for (const id of packs) {
    if (hasSkills(join(configRoot, id, "skills"))) continue; // already here
    const manifest = JSON.parse(readFileSync(join(configRoot, id, "plugin.json"), "utf8")) as {
      sources?: { url?: string }[];
      sourceBranch?: string;
      sourceCommit?: string;
    };
    const src = manifest.sources?.[0]?.url;
    if (!src) {
      console.warn(`sync-plugin: ${id} has no source URL — skipped`);
      continue;
    }
    await syncOne(src, manifest.sourceBranch || "main", id, { commit: manifest.sourceCommit, seed: false });
  }
}

async function main(): Promise<void> {
  if (allMode) return syncAll();
  if (!url) throw new Error("usage: sync-plugin.ts <github-url> [ref] [--id slug] | --all");
  const id = idArgIdx >= 0 ? args[idArgIdx + 1] : url.match(GITHUB_URL)![2].replace(/\.git$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  await syncOne(url, ref, id);
}

main().catch((e) => {
  console.error(`sync-plugin failed: ${e?.message || e}`);
  process.exit(1);
});
