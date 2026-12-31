/**
 * Refresh the vendored plugin packs from GitHub.
 *
 *   npm run plugin:pull
 *
 * Reads harness/plugins/repos.json (id → GitHub URL), downloads each repo as
 * a tarball over plain HTTPS (no git required), overwrites the full vendored
 * tree at harness/plugins/<id>, writes a generated plugin.json (metadata +
 * version = the pulled commit), and rebuilds the derived skill mirror.
 * Vendored trees are COMMITTED — diff the output and commit what you like.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPluginMirror } from "../harness/skills.js";
import { deletePluginRow } from "../db/repo.js";
import { seedPluginMeta } from "../harness/plugins.js";
import { harnessStore } from "../db/harness-store.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGINS = resolve(HERE, "..", "harness", "plugins");
const GITHUB_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

const repos = JSON.parse(readFileSync(join(PLUGINS, "repos.json"), "utf8")) as Record<string, string>;
if (!Object.keys(repos).length) throw new Error(`no repos listed in ${join("harness/plugins/repos.json")}`);

/** Top-level upstream dirs that are the AUTHOR'S OWN output, not plugin
 *  functionality (ai-berkshire's reports/ alone is 150MB of their past
 *  reports). Our agent writes its own report.md — these never get read. */
const EXCLUDE_TOP = new Set(["reports"]);

const GITHUB_HEADERS = () => ({
  accept: "application/vnd.github+json",
  ...(process.env.GITHUB_TOKEN || process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN || process.env.GH_TOKEN}` } : {}),
});

for (const [id, url] of Object.entries(repos)) {
  const match = url.match(GITHUB_URL);
  if (!match) {
    console.error(`${id}: not a GitHub URL (${url}) — skipped`);
    process.exitCode = 1;
    continue;
  }
  const [owner, repo] = [match[1], match[2].replace(/\.git$/, "")];
  const tmp = mkdtempSync(join(tmpdir(), "plugin-pull-"));
  try {
    // Repo description/license and HEAD commit — best effort; a previous
    // plugin.json keeps us from blanking metadata when offline.
    let description = "";
    let license: string | undefined;
    let sha: string | undefined;
    let commitDate: string | undefined;
    try {
      const [repoRes, headRes] = await Promise.all([
        fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers: GITHUB_HEADERS(), signal: AbortSignal.timeout(8000) }),
        fetch(`https://api.github.com/repos/${owner}/${repo}/commits/HEAD`, { headers: GITHUB_HEADERS(), signal: AbortSignal.timeout(8000) }),
      ]);
      const meta = (await repoRes.json()) as { description?: string; license?: { spdx_id?: string } };
      const head = (await headRes.json()) as { sha?: string; commit?: { committer?: { date?: string } } };
      if (typeof meta.description === "string") description = meta.description;
      if (meta.license?.spdx_id && meta.license.spdx_id !== "NOASSERTION") license = meta.license.spdx_id;
      if (head.sha) {
        sha = head.sha;
        commitDate = head.commit?.committer?.date?.slice(0, 10);
      }
    } catch {
      // offline / rate-limited — fall back to the previous manifest below
    }

    const tgz = join(tmp, "repo.tgz");
    const res = await fetch(`https://codeload.github.com/${owner}/${repo}/tar.gz/HEAD`, {
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
    const tree = join(tmp, "tree");
    mkdirSync(tree, { recursive: true });
    execFileSync("tar", ["-xzf", tgz, "-C", tree, "--strip-components", "1"], { timeout: 120_000 });

    const dest = join(PLUGINS, id);
    // Previous manifest first — it survives a failed metadata fetch.
    let prevDescription = "";
    try {
      prevDescription = JSON.parse(readFileSync(join(dest, "plugin.json"), "utf8")).description ?? "";
    } catch {
      // no previous manifest
    }
    rmSync(dest, { recursive: true, force: true });
    cpSync(tree, dest, { recursive: true });
    for (const top of readdirSync(dest)) {
      if (EXCLUDE_TOP.has(top)) rmSync(join(dest, top), { recursive: true, force: true });
    }

    const version = sha ? `main@${sha.slice(0, 7)}` : `main@${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
    writeFileSync(
      join(dest, "plugin.json"),
      JSON.stringify(
        {
          name: id,
          displayName: id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
          description: description || prevDescription,
          version,
          ...(commitDate ? { versionDate: commitDate } : {}),
          ...(license ? { license } : {}),
          sources: [{ label: `github.com/${owner}/${repo}`, url: `https://github.com/${owner}/${repo}` }],
          sourceBranch: "main",
        },
        null,
        2,
      ) + "\n",
    );
    const skills = buildPluginMirror(id);
    // The DB row wins on read — drop it so boot seeds the fresh version
    // (same behavior sync-plugin had).
    try {
      await deletePluginRow(id);
      await seedPluginMeta(harnessStore);
    } catch (e: any) {
      console.warn(`${id}: metadata reseed skipped (${e?.message || e})`);
    }
    console.log(`${id} ${version} — ${skills} skills → ${dest}`);
  } catch (e: any) {
    console.error(`${id}: ${e?.message || e}`);
    process.exitCode = 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (!existsSync(join(PLUGINS, "repos.json"))) {
  console.error(`missing ${join(PLUGINS, "repos.json")}`);
  process.exit(1);
}
