/**
 * Engine smoke test — the run loop end to end with a scripted model:
 * one write_file round (the report file), then a plain final answer.
 * Fails if the harness can't drive the loop or can't read report.md back.
 */
import { describe, it, expect } from "vitest";
import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { runAgent, runWorkspaceDir, REPORT_FILE, readReport, backendFor, toolDupGuard } from "../engine.js";
import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

describe("engine — file-report run", () => {
  it("stages attached skills into the run workspace so the shell can run their scripts", () => {
    const runId = `stage-${Date.now()}`;
    const ws = runWorkspaceDir(runId);
    rmSync(ws, { recursive: true, force: true });
    mkdirSync(ws, { recursive: true });
    // A machine-local skill with scripts, the shape /plugins skills share.
    const localDir = join(ws, "..", `localskill-${Date.now()}`);
    mkdirSync(join(localDir, "scripts"), { recursive: true });
    writeFileSync(join(localDir, "SKILL.md"), "---\nname: stage-test\n---\nhi");
    writeFileSync(join(localDir, "scripts", "run.sh"), "echo ok");
    const minimal = { name: "", description: "", category: "", version: 1, allowedTools: [], tags: [], body: "", references: [] };
    backendFor(ws, ["claude-trading-skills"], [
      { ...minimal, id: "uptrend-analyzer", source: "builtin", dir: null },
      { ...minimal, id: "stage-test", source: "local", dir: localDir },
    ] as never);
    // Plugin skill staged whole — SKILL.md plus its scripts, at the exact
    // path the system prompt and the file-tool routes advertise.
    expect(existsSync(join(ws, "plugins", "claude-trading-skills", "skills", "uptrend-analyzer", "SKILL.md"))).toBe(true);
    expect(existsSync(join(ws, "plugins", "claude-trading-skills", "skills", "uptrend-analyzer", "scripts", "uptrend_analyzer.py"))).toBe(true);
    expect(existsSync(join(ws, "local", "stage-test", "scripts", "run.sh"))).toBe(true);
    rmSync(ws, { recursive: true, force: true });
    rmSync(localDir, { recursive: true, force: true });
    // Staging two skill packs onto the runner's disk runs past the 5s
    // default on a loaded CI box — the same bump toolSources.test.ts uses.
  }, 20_000);

  it("serves an exact-repeat data-tool call from cache instead of executing it", async () => {
    const mw = toolDupGuard(new Map()) as { wrapToolCall: (r: never, h: never) => Promise<unknown> };
    let executions = 0;
    const handler = async () => {
      executions += 1;
      return new ToolMessage({ content: "price 100", tool_call_id: "t1", name: "quote" });
    };
    const req = (id: string) => ({ toolCall: { name: "quote", args: { symbol: "X" }, id } }) as never;
    await mw.wrapToolCall(req("t1"), handler as never);
    const second = (await mw.wrapToolCall(req("t2"), handler as never)) as ToolMessage;
    // One execution; the byte-identical second call rode the cache.
    expect(executions).toBe(1);
    expect(second.content).toContain("price 100");
    expect(second.tool_call_id).toBe("t2");
    // Non-guarded tools always execute.
    let shell = 0;
    const shellHandler = async () => {
      shell += 1;
      return new ToolMessage({ content: "ok", tool_call_id: "s1", name: "execute" });
    };
    await mw.wrapToolCall({ toolCall: { name: "execute", args: {}, id: "s1" } } as never, shellHandler as never);
    expect(shell).toBe(1);
  });

  it("writes report.md via the agent's own file tools and reads it back", async () => {
    const runId = `smoke-${Date.now()}`;
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
    mkdirSync(runWorkspaceDir(runId), { recursive: true });
    const model = new FakeListChatModel({
      responses: [
        new AIMessage({
          content: "",
          tool_calls: [{ name: "write_file", args: { file_path: "report.md", content: "# Smoke\n\nIt works." }, id: "c1", type: "tool_call" }],
        }),
        new AIMessage({ content: "Done." }),
      ],
    } as any);
    const reports: string[] = [];
    const result = await runAgent({
      runId,
      userId: "smoke",
      model: model as never,
      agent: { name: "Smoke" },
      pluginIds: [],
      skills: [],
      allowedTools: [],
      tools: [],
      template: null,
      symbol: "SMOKE",
      source: "TEST",
      prompt: "write the report",
      budget: { maxSteps: 5, cbSessions: 1, cbSessionSteps: 1 },
      onReport: (md) => reports.push(md),
      reportEveryMs: 0,
    });
    expect(result.status).toBe("completed");
    expect(result.report).toContain("It works.");
    expect(readReport(runWorkspaceDir(runId))).toContain("It works.");
    // The live preview fired at least once with the file's content.
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.at(-1)).toContain("It works.");
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
  });

  it("the round budget stops a runaway at exactly maxSteps model rounds", async () => {
    const runId = `smoke-budget-${Date.now()}`;
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
    mkdirSync(runWorkspaceDir(runId), { recursive: true });
    // A model that never stops — only the round budget can end this run.
    const model = new FakeListChatModel({
      responses: [
        new AIMessage({
          content: "",
          tool_calls: [{ name: "write_file", args: { file_path: "report.md", content: "# Budget\n\nKept." }, id: "c1", type: "tool_call" }],
        }),
      ],
    } as any);
    const result = await runAgent({
      runId,
      userId: "smoke",
      model: model as never,
      agent: { name: "Smoke" },
      pluginIds: [],
      skills: [],
      allowedTools: [],
      tools: [],
      template: null,
      symbol: "SMOKE",
      source: "TEST",
      prompt: "loop forever",
      budget: { maxSteps: 2, cbSessions: 1, cbSessionSteps: 1 },
    });
    // Exactly maxSteps model invocations — no graph-step estimate involved.
    expect(result.budgetUsed.steps).toBe(2);
    expect(result.status).toBe("partial");
    expect(result.errors.join(" ")).toMatch(/round budget/);
    // What was written before the stop ships as the report.
    expect(result.report).toContain("Kept.");
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
  });

  it("a run that answers without writing report.md ships that answer", async () => {
    const runId = `smoke2-${Date.now()}`;
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
    mkdirSync(runWorkspaceDir(runId), { recursive: true });
    const model = new FakeListChatModel({ responses: [new AIMessage({ content: "no report" })] } as any);
    const result = await runAgent({
      runId,
      userId: "smoke",
      model: model as never,
      agent: { name: "Smoke" },
      pluginIds: [],
      skills: [],
      allowedTools: [],
      tools: [],
      template: null,
      symbol: "SMOKE",
      source: "TEST",
      prompt: "do nothing",
      budget: { maxSteps: 3, cbSessions: 1, cbSessionSteps: 1 },
    });
    // The report is never lost to a missing file: the answer IS the report.
    expect(result.status).toBe("completed");
    expect(result.report).toBe("no report");
    expect(result.errors).toEqual([]);
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
  });

  it("a run that neither answers nor writes report.md is failed", async () => {
    const runId = `smoke2b-${Date.now()}`;
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
    mkdirSync(runWorkspaceDir(runId), { recursive: true });
    // Narration with tool calls, cut off by the round budget: no answer, no
    // report.md — the honest failure (narration is not a report).
    const model = new FakeListChatModel({
      responses: [
        new AIMessage({
          content: "still gathering evidence",
          tool_calls: [{ name: "write_file", args: { file_path: "notes.md", content: "scratch" }, id: "c1", type: "tool_call" }],
        }),
      ],
    } as any);
    const result = await runAgent({
      runId,
      userId: "smoke",
      model: model as never,
      agent: { name: "Smoke" },
      pluginIds: [],
      skills: [],
      allowedTools: [],
      tools: [],
      template: null,
      symbol: "SMOKE",
      source: "TEST",
      prompt: "loop",
      budget: { maxSteps: 2, cbSessions: 1, cbSessionSteps: 1 },
    });
    expect(result.status).toBe("failed");
    expect(result.report).toBe("");
    expect(result.errors.join(" ")).toMatch(/report\.md/);
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
  });

  it("a reasoning-only empty reply ends the run with the honest reason", async () => {
    const runId = `smoke3-${Date.now()}`;
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
    mkdirSync(runWorkspaceDir(runId), { recursive: true });
    // The death the PVRINOX run taught us: content "", no tool calls, only
    // hidden reasoning that was truncated mid-thought.
    const model = new FakeListChatModel({
      responses: [
        new AIMessage({
          content: "",
          additional_kwargs: { reasoning_content: "Let me compute key levels…" },
        }),
      ],
    } as any);
    const result = await runAgent({
      runId,
      userId: "smoke",
      model: model as never,
      agent: { name: "Smoke" },
      pluginIds: [],
      skills: [],
      allowedTools: [],
      tools: [],
      template: null,
      symbol: "SMOKE",
      source: "TEST",
      prompt: "do nothing",
      budget: { maxSteps: 3, cbSessions: 1, cbSessionSteps: 1 },
    });
    expect(result.status).toBe("failed");
    expect(result.errors.join(" ")).toMatch(/empty reply/);
    // The truncated reasoning is visible in the timeline, not swallowed.
    expect(result.trace.some((e) => e.type === "thought" && /compute key levels/.test(e.text))).toBe(true);
    rmSync(runWorkspaceDir(runId), { recursive: true, force: true });
  });

});
