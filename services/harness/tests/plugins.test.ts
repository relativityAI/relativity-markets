import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getPlugin,
  listPlugins,
  normalizePluginFiles,
  pluginSkillIds,
  pluginSkills,
  pluginsForSkills,
  readPluginFiles,
  selectRunSkills,
  skillSourceUrl,
  skillToPluginIndex,
  stagePluginTools,
  updatePluginMeta,
  writePluginFiles,
} from "../plugins.js";
import { harnessStore } from "../../db/harness-store.js";

describe("plugins store", () => {
  it("ships the ai-berkshire plugin with every upstream skill", () => {
    const p = getPlugin("ai-berkshire", harnessStore)!;
    expect(listPlugins(harnessStore).map((x) => x.id)).toContain("ai-berkshire");
    expect(p.origin).toBe("relativity");
    expect(p.verified).toBe(1);
    expect(p.safety).toMatch(/Relativity scans every plugin/);
    expect(p.version).toMatch(/main@[0-9a-f]{7,}/);
    // Upstream grows its catalog over time — assert a floor, not a pin.
    expect(p.skill_count).toBeGreaterThanOrEqual(23);
    // Ships without a country (all countries) and without a custom image.
    expect(p.country ?? "").toBe("");
    expect(p.avatar ?? "").toBe("");
    expect(p.sources[0]?.url).toBe("https://github.com/xbtlin/ai-berkshire");

    const skills = pluginSkills("ai-berkshire");
    expect(skills.length).toBe(p.skill_count);
    for (const s of skills) {
      expect(s.id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
      expect(s.description.length).toBeGreaterThan(0);
      expect(s.description.length).toBeLessThanOrEqual(1024);
      expect(s.body.length).toBeGreaterThan(0);
    }
    const index = skillToPluginIndex();
    for (const id of pluginSkillIds("ai-berkshire")) expect(index.get(id)).toBe("ai-berkshire");
    expect(pluginsForSkills(["no-such-skill"])).toEqual([]);
  });

  it("serves canonical skills/<id>/SKILL.md keys for non-canonical upstream layouts", () => {
    // The UI (SkillInPlace, PluginDetail's Files focus) addresses every skill
    // at skills/<skillId>/SKILL.md — the mirror's normalized form. Vendored
    // ai-berkshire ships loose skills/<id>.md + codex-skills/<id>/ only, so
    // readPluginFiles must overlay the mirror's canonical keys (raw wins when
    // it already has them, keeping custom editors on disk truth).
    const { files } = readPluginFiles("ai-berkshire");
    expect(files["skills/bottleneck-hunter/SKILL.md"]).toContain("name: bottleneck-hunter");
    // The raw loose form survives alongside — nothing is hidden or rewritten.
    expect(files["skills/bottleneck-hunter.md"]).toBeDefined();
    expect(files["codex-skills/bottleneck-hunter/SKILL.md"]).toBeDefined();

    // A canonical-layout plugin (skills/<id>/SKILL.md on disk) is untouched:
    // raw wins, so the overlay adds no duplicate or divergent copy.
    const trading = readPluginFiles("claude-trading-skills");
    const canonicalKeys = Object.keys(trading.files).filter((k) => /^skills\/[^/]+\/SKILL\.md$/.test(k));
    expect(canonicalKeys.length).toBeGreaterThan(0);
    for (const key of canonicalKeys) {
      expect(trading.files[key]).toContain("name:");
    }
  });

  it("links each skill to its upstream file", () => {
    // manifest skillSources holds the real path — dyp-ask ships as skills/dyp-ask.md.
    expect(skillSourceUrl("ai-berkshire", "dyp-ask", harnessStore)).toBe(
      "https://github.com/xbtlin/ai-berkshire/blob/main/skills/dyp-ask.md",
    );
    expect(skillSourceUrl("ai-berkshire", "no-such-skill", harnessStore)).toMatch(/\/skills\/no-such-skill\.md$/);
    expect(skillSourceUrl("no-such-plugin", "x", harnessStore)).toBeNull();
  });

  it("stages a plugin's tools into the run workspace", () => {
    const ws = mkdtempSync(join(tmpdir(), "run-ws-"));
    try {
      stagePluginTools(ws, ["ai-berkshire"]);
      expect(existsSync(join(ws, "tools", "financial_rigor.py"))).toBe(true);
      // A hydrated workspace keeps its own tools/ — staging never overwrites.
      writeFileSync(join(ws, "tools", "keep.txt"), "x");
      stagePluginTools(ws, ["ai-berkshire"]);
      expect(existsSync(join(ws, "tools", "keep.txt"))).toBe(true);
      expect(existsSync(join(ws, "tools", "financial_rigor.py"))).toBe(true);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("rejects metadata edits on Relativity plugins", async () => {
    const updated = await updatePluginMeta("ai-berkshire", { display_name: "Hacked" }, harnessStore);
    expect(updated).toBeNull();
    expect(getPlugin("ai-berkshire", harnessStore)?.display_name).not.toBe("Hacked");
  });

  it("runs an explicit skill subset, else every plugin skill", () => {
    const all = pluginSkillIds("ai-berkshire");
    // No request → everything the plugins contain.
    expect(selectRunSkills(["ai-berkshire"])).toEqual(all);
    // An explicit choice wins — exactly those skills, in the requested order.
    expect(selectRunSkills(["ai-berkshire"], [all[1], all[0]])).toEqual([all[1], all[0]]);
    // Ids outside the selected plugins are filtered out…
    expect(selectRunSkills(["ai-berkshire"], ["no-such-skill"])).toEqual(all);
    // Legacy rows with no plugins keep their raw skill ids.
    expect(selectRunSkills([], [all[0]])).toEqual([all[0]]);
  });

  it("normalizes file maps and refuses traversal", () => {
    expect(normalizePluginFiles({ "skills/a/SKILL.md": "x", "plugin.json": "{}" })).toEqual({
      "skills/a/SKILL.md": "x",
      "plugin.json": "{}",
    });
    expect(normalizePluginFiles({ "../escape.md": "x" })).toBeNull();
    expect(normalizePluginFiles({ "/abs.md": "x" })).toBeNull();
    expect(normalizePluginFiles({ "a.md": 42 })).toBeNull();
    expect(normalizePluginFiles({})).toBeNull();
  });

  describe("custom plugin files", () => {
    let workdir: string;
    let original: string;
    beforeEach(() => {
      original = process.cwd();
      workdir = mkdtempSync(join(tmpdir(), "plugin-files-"));
      process.chdir(workdir); // customPluginsDir() resolves against cwd at call time
      mkdirSync("data/plugins/demo/skills/demo-skill", { recursive: true });
      writeFileSync("data/plugins/demo/skills/demo-skill/SKILL.md", "---\nname: demo-skill\ndescription: demo\n---\n\nBody.");
      writeFileSync("data/plugins/demo/plugin.json", JSON.stringify({ name: "demo" }));
    });
    afterEach(() => {
      process.chdir(original);
      rmSync(workdir, { recursive: true, force: true });
    });

    it("reads and writes custom plugin files (merge + delete)", () => {
      expect(getPlugin("demo", harnessStore)?.skill_count).toBe(1);
      expect(writePluginFiles("demo", { "notes.md": "hello" }, [])).toBe(true);

      const { files } = readPluginFiles("demo");
      expect(files["notes.md"]).toBe("hello");
      expect(files["skills/demo-skill/SKILL.md"]).toContain("name: demo-skill");

      writePluginFiles("demo", {}, ["notes.md"]);
      expect(existsSync(join(workdir, "data/plugins/demo/notes.md"))).toBe(false);
      // Relativity plugins refuse writes.
      expect(writePluginFiles("ai-berkshire", { "x.md": "y" }, [])).toBe(false);
    });

    it("selects skills across both plugins", () => {
      // demo (custom, workdir) and ai-berkshire (built-in) are both visible here.
      const both = [...pluginSkillIds("demo"), ...pluginSkillIds("ai-berkshire")];
      expect(both.length).toBeGreaterThan(1);
      // A subset keeps the requested order and drops ids from unselected plugins.
      expect(selectRunSkills(["demo", "ai-berkshire"], [both[1], both[0]])).toEqual([both[1], both[0]]);
      expect(selectRunSkills(["ai-berkshire"], ["demo-skill"])).toEqual(pluginSkillIds("ai-berkshire"));
      expect(pluginsForSkills(["demo-skill"])).toEqual(["demo"]);
    });

    it("normalizes country and custom image on a custom plugin", async () => {
      // Not a 2-letter code / not an http(s) URL → both clear to "" (any/generated).
      const bad = await updatePluginMeta("demo", { country: "India", avatar: "javascript:alert(1)" }, harnessStore);
      expect(bad?.country).toBe("");
      expect(bad?.avatar).toBe("");

      const ok = await updatePluginMeta("demo", { country: "in", avatar: " https://example.com/icon.png " }, harnessStore);
      expect(ok?.country).toBe("IN");
      expect(ok?.avatar).toBe("https://example.com/icon.png");

      // Clearing wins over anything plugin.json declares.
      const cleared = await updatePluginMeta("demo", { country: null, avatar: null }, harnessStore);
      expect(cleared?.country).toBe("");
      expect(cleared?.avatar).toBe("");
    });
  });
});
