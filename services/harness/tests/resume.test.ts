/**
 * Resume continuity — the Resume button has to put the agent back on the SAME
 * thread with the conversation it already had. A resume that loads nothing
 * looks alive (it streams, it writes) but silently re-does the whole run, which
 * is the failure mode users report as "it starts from scratch".
 *
 * The assertion is on the model's own input: the resumed call must still carry
 * what the run gathered before it died.
 *
 * FakeListChatModel is patched at the prototype for two reasons the instance
 * API can't give us:
 * - `new AIMessage(text)` (its `_formatGeneration`) makes the message
 *   non-serializable — a string `lc_kwargs` stores a `not_implemented` stub in
 *   the checkpoint, and the resume then dies deserializing it. Real models pass
 *   a fields object.
 * - `bindTools` builds a fresh fake per binding, so a per-instance response
 *   cursor resets and every round re-reads `responses[0]`. One shared cursor
 *   keeps the scripted replies advancing.
 */
import { describe, it, expect } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { runAgent, resumeAgent, runWorkspaceDir, readReport } from "../engine.js";
import { mkdirSync, rmSync } from "node:fs";

/** Every model call's message list, in order, across both phases of a test. */
let log: string[][] = [];
/** Shared response cursor — survives the per-binding fresh fake. */
let cursor = 0;

const proto = FakeListChatModel.prototype as any;
if (!proto.__resumeTestPatched) {
  const generate = proto._generate;
  const stream = proto._streamResponseChunks;
  proto._generate = async function (messages: any, options: any, runManager: any) {
    log.push(messages.map((m: any) => String(m?.content ?? m)));
    return generate.call(this, messages, options, runManager);
  };
  proto._streamResponseChunks = async function* (messages: any, options: any, runManager: any) {
    log.push(messages.map((m: any) => String(m?.content ?? m)));
    yield* stream.call(this, messages, options, runManager);
  };
  proto._formatGeneration = function (response: any) {
    if (typeof response === "string") return { message: new AIMessage({ content: response }), text: response };
    return { message: response, text: typeof response?.content === "string" ? response.content : "" };
  };
  proto._currentResponse = function () {
    return this.responses[Math.min(cursor++, this.responses.length - 1)];
  };
  proto.__resumeTestPatched = true;
}

const budget = { maxSteps: 4, cbSessions: 1, cbSessionSteps: 1 };

function agentOptions(runId: string, model: unknown, prompt: string) {
  return {
    runId,
    userId: "resume-test",
    model: model as never,
    agent: { name: "Resume" },
    pluginIds: [] as string[],
    skills: [] as never[],
    allowedTools: [] as string[],
    tools: [] as never[],
    template: null,
    symbol: "ACME",
    source: "TEST",
    prompt,
    budget,
  };
}

function scripted(responses: any[]) {
  return new FakeListChatModel({ responses } as any);
}

describe("resume — continues the thread it left", () => {
  it("the resumed model still sees the conversation the run began with", async () => {
    const runId = `resume-${Date.now()}`;
    const ws = runWorkspaceDir(runId);
    rmSync(ws, { recursive: true, force: true });
    mkdirSync(ws, { recursive: true });
    log = [];
    cursor = 0;

    // A run that answers but never writes report.md: the answer ships as the
    // report (never lost to a missing file) — and the thread it left is what
    // the resume below continues.
    const run = await runAgent(agentOptions(runId, scripted(["stopping here"]), "gather the evidence for ACME"));
    expect(run.status).toBe("completed");
    expect(readReport(ws)).toBe("");
    const afterRun = log.length;

    const resumedResult = await resumeAgent(
      agentOptions(runId, scripted(["# Report\n\nfinished"]), ""),
      undefined,
    );

    const resumedCalls = log.slice(afterRun);
    expect(resumedCalls.length).toBeGreaterThan(0);
    const firstCall = resumedCalls[0].join("\n");
    // The run's opening message is on the thread — not thrown away for a
    // fresh "wrap up the report" nudge with no history behind it.
    expect(firstCall).toContain("gather the evidence for ACME");
    // …and the assistant's own earlier turn rode along with it.
    expect(firstCall).toContain("stopping here");
    expect(resumedResult.trace.filter((e) => e.type === "log" && /crashed/.test(e.text))).toEqual([]);

    rmSync(ws, { recursive: true, force: true });
  }, 30_000);

  it("evidence gathered early in a long run is still on the thread after resume", async () => {
    const runId = `resume-long-${Date.now()}`;
    const ws = runWorkspaceDir(runId);
    rmSync(ws, { recursive: true, force: true });
    mkdirSync(ws, { recursive: true });
    log = [];
    cursor = 0;

    // 15 tool rounds, then a silent final reply (no text, no tool call) and
    // no report.md → the loop ends normally in the failed state Resume
    // exists for. (Ending on the round budget aborts mid-superstep and leaves
    // pending writes, which resume replays — a different path than the one
    // users hit.)
    const rounds = 15;
    const replies = [
      ...Array.from({ length: rounds }, (_, i) =>
        new AIMessage({
          content: "",
          tool_calls: [
            { name: "write_file", args: { file_path: `evidence-${i}.md`, content: `MARKER-${i}` }, id: `c${i}`, type: "tool_call" },
          ],
        }),
      ),
      new AIMessage({ content: "" }),
    ];
    const run = await runAgent({
      ...agentOptions(runId, scripted(replies), "gather the evidence for ACME"),
      budget: { ...budget, maxSteps: rounds + 5 },
    });
    // Guard: the run really did all 15 rounds before we resume it — and it
    // died without a report, which is the state Resume exists for.
    expect(log.length).toBe(rounds + 1);
    expect(run.status).toBe("failed");
    const afterRun = log.length;

    const resumedResult = await resumeAgent(agentOptions(runId, scripted([new AIMessage({ content: "# Report\n\nfinished" })]), ""), undefined);

    const resumedCalls = log.slice(afterRun);
    expect(resumedCalls.length).toBeGreaterThan(0);
    const firstCall = resumedCalls[0].join("\n");
    // Every round's tool result is on the thread, first one included — the
    // run's own evidence, not a fresh start.
    expect(firstCall).toContain("evidence-0.md");
    expect(firstCall).toContain("evidence-14.md");
    expect(resumedResult.trace.filter((e) => e.type === "log" && /crashed/.test(e.text))).toEqual([]);

    rmSync(ws, { recursive: true, force: true });
  }, 60_000);

  it("a resume with nothing saved on the thread says so instead of pretending", async () => {
    const runId = `resume-nostate-${Date.now()}`;
    const ws = runWorkspaceDir(runId);
    rmSync(ws, { recursive: true, force: true });
    mkdirSync(ws, { recursive: true });

    // This run never wrote a checkpoint — there is nothing to continue, and
    // the timeline has to say that out loud rather than look like a resume.
    const result = await resumeAgent(agentOptions(runId, scripted(["# Report\n\ndone"]), ""), undefined);

    expect(result.trace.some((e) => e.type === "log" && /no saved state/.test(e.text))).toBe(true);
    expect(result.trace.some((e) => e.type === "phase" && /starting over/.test(String(e.detail)))).toBe(true);

    rmSync(ws, { recursive: true, force: true });
  }, 30_000);
});
