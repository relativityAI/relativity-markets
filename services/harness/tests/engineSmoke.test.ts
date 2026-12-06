/**
 * Engine smoke test — the run loop end to end with a scripted model:
 * one write_file round (the report file), then a plain final answer.
 * Fails if the harness can't drive the loop or can't read report.md back.
 */
import { describe, it, expect } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { runAgent, runWorkspaceDir, REPORT_FILE, readReport } from "../engine.js";
import { mkdirSync, rmSync } from "node:fs";

describe("engine — file-report run", () => {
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

  it("a run whose agent never writes report.md is failed", async () => {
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
