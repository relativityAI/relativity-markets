/**
 * Round budget — the decision table that keeps the agent loop from dying on
 * the graph's recursion limit (run 5cde77d5: 96 super-steps, zero sections).
 */
import { describe, expect, it } from "vitest";
import { ToolMessage } from "@langchain/core/messages";
import { createRoundBudgetMiddleware, WRITE_PHASE_TOOLS, type RoundBudgetState } from "../round-budget.js";
import { ReportCanvas } from "../report/canvas.js";

type Logs = string[];

function setup(over: Partial<RoundBudgetState> = {}, sections = 0) {
  const state: RoundBudgetState = { rounds: 0, writeFrom: 4, ceilingAt: 7, ...over };
  const canvas = new ReportCanvas("TEST");
  for (let i = 0; i < sections; i++) canvas.appendSections("Report", [{ heading: { level: 2, text: `S${i}` }, body: [{ type: "paragraph", text: "x" }] }] as never);
  const logs: Logs = [];
  const mw = createRoundBudgetMiddleware(state, canvas, (e) => {
    if (e.type === "log") logs.push(e.text);
  });
  const call = (name: string) =>
    mw.wrapToolCall!(
      { toolCall: { name, id: "c1", args: {} } } as never,
      async () => "ran" as never,
    );
  const beforeHook = typeof mw.beforeModel === "function" ? mw.beforeModel : mw.beforeModel?.hook;
  const modelRound = () => beforeHook!(undefined as never, undefined as never);
  return { state, mw, call, modelRound, logs };
}

describe("round budget middleware", () => {
  it("lets every tool through before the write phase", async () => {
    const { call } = setup();
    await expect(call("chart")).resolves.toBe("ran");
    await expect(call("quoteSummary")).resolves.toBe("ran");
    await expect(call("web_search")).resolves.toBe("ran");
  });

  it("counts one round per model call", () => {
    const { state, modelRound } = setup();
    modelRound();
    modelRound();
    expect(state.rounds).toBe(2);
  });

  it("switches to write mode at writeFrom: research tools refused, write helpers kept", async () => {
    const { call, modelRound, logs } = setup();
    for (let i = 0; i < 4; i++) modelRound();
    // research tools now refused with a pointer at report_write
    const refused = (await call("chart")) as ToolMessage;
    expect(refused).toBeInstanceOf(ToolMessage);
    expect(refused.status).toBe("error");
    expect(String(refused.content)).toMatch(/report_write/);
    await expect(call("fundamentalsTimeSeries")).resolves.toBeInstanceOf(ToolMessage);
    // write helpers still run
    await expect(call("report_write")).resolves.toBe("ran");
    await expect(call("read_file")).resolves.toBe("ran");
    await expect(call("execute")).resolves.toBe("ran");
    // the switch was announced exactly once
    expect(logs.filter((l) => l.includes("write mode"))).toHaveLength(1);
  });

  it("at the ceiling only report_write and write_todos survive", async () => {
    const { call, modelRound } = setup();
    for (let i = 0; i < 7; i++) modelRound();
    await expect(call("report_write")).resolves.toBe("ran");
    await expect(call("write_todos")).resolves.toBe("ran");
    await expect(call("read_file")).resolves.toBeInstanceOf(ToolMessage);
    await expect(call("execute")).resolves.toBeInstanceOf(ToolMessage);
  });

  it("injects the final-call message at the ceiling when nothing is written", () => {
    const { modelRound } = setup({}, 0);
    for (let i = 0; i < 6; i++) modelRound();
    expect(modelRound()).toMatchObject({ messages: [expect.objectContaining({})] });
    const msg = (modelRound() as { messages: { content: string }[] }).messages[0];
    expect(String(msg.content)).toMatch(/FINAL CALL/);
  });

  it("keeps steering past the ceiling once sections exist (nudged once, then silence)", () => {
    const { modelRound } = setup({}, 3);
    for (let i = 0; i < 6; i++) modelRound();
    // first ceiling round with sections: one wrap-up nudge so the model stops
    const nudge = modelRound() as { messages: { content: string }[] };
    expect(String(nudge.messages[0].content)).toMatch(/Write ceiling/);
    expect(modelRound()).toBeUndefined();
  });

  it("forced write mode (resume, writeFrom=1) announces nothing and never says BUDGET SPENT", () => {
    const { call, modelRound, logs } = setup({ writeFrom: 1, ceilingAt: 10 });
    const msg = modelRound() as { messages: { content: string }[] };
    expect(String(msg.messages[0].content)).toMatch(/Write the report now/);
    expect(String(msg.messages[0].content)).not.toMatch(/BUDGET SPENT/);
    expect(logs.filter((l) => l.includes("budget spent"))).toHaveLength(0);
    // gather tools still refused from round 1
    void (async () => expect(await call("chart")).toBeInstanceOf(ToolMessage))();
  });

  it("write phase keeps exactly the helpers a writer needs", () => {
    // report surface + plan + evidence re-reads + workspace work — anything
    // else (domain/MCP gather tools) must be refused in write mode.
    for (const t of ["report_write", "write_todos", "read_file", "ls", "execute"]) {
      expect(WRITE_PHASE_TOOLS.has(t)).toBe(true);
    }
    for (const t of ["chart", "quoteSummary", "historical", "web_search", "financial_news"]) {
      expect(WRITE_PHASE_TOOLS.has(t)).toBe(false);
    }
  });

  it("the token budget flips the write phase before writeFrom is reached", async () => {
    const { state, call, modelRound, logs } = setup();
    // Spent tokens at round 1 — well below writeFrom (4): the run still stops
    // gathering (the budget dimension that spends first wins).
    state.tokens = { max: 10, used: () => 100 };
    modelRound();
    const refused = (await call("chart")) as ToolMessage;
    expect(refused).toBeInstanceOf(ToolMessage);
    expect(String(refused.content)).toMatch(/budget is spent/);
    await expect(call("report_write")).resolves.toBe("ran");
    await expect(call("read_file")).resolves.toBe("ran");
    // announced once, under the token voice — and the engine can see the flag
    expect(logs.filter((l) => l.includes("Token budget spent"))).toHaveLength(1);
    expect(logs.filter((l) => l.includes("Step budget spent"))).toHaveLength(0);
    expect(state.tokenSpent).toBe(true);
  });

  it("a token budget under the cap leaves the normal path untouched", async () => {
    const { state, call, modelRound } = setup();
    state.tokens = { max: 5_000_000, used: () => 625_000 };
    modelRound();
    await expect(call("chart")).resolves.toBe("ran");
    expect(state.tokenSpent).toBeUndefined();
  });
});
