/**
 * Chat turn vs research run — the two seams that must never bleed into each
 * other: the trace (a chat's answer is rendered by the caller, so it is not
 * also a reasoning row) and the system prompt (chat gets the conversational
 * role, never the report contract).
 */
import { describe, it, expect } from "vitest";
import { AIMessage } from "@langchain/core/messages";
import { TraceMapper, type TraceEvent } from "../trace.js";
import { buildSystemPrompt } from "../engine.js";

/** Feed one mid-turn message (text + tool call) and the final answer. */
function feed(mapper: TraceMapper): void {
  mapper.feed({
    agent: {
      messages: [
        new AIMessage({
          content: "Let me check the price.",
          tool_calls: [{ id: "c1", name: "quote", args: { symbol: "RELIANCE" }, type: "tool_call" }],
        } as never),
        new AIMessage({ content: "Cash is ₹50,000 across 5 holdings." }),
      ],
    },
  });
}

const thoughtsOf = (events: TraceEvent[]) =>
  events.filter((e) => e.type === "thought").map((e) => e.text ?? "");

describe("chat trace", () => {
  it("keeps the answer out of the reasoning feed but returns it as the reply", () => {
    const events: TraceEvent[] = [];
    const mapper = new TraceMapper((e) => events.push(e), { answersAsThoughts: false });
    feed(mapper);

    // The reply is what the caller renders…
    expect(mapper.finalAnswer()).toBe("Cash is ₹50,000 across 5 holdings.");
    // …and it is NOT duplicated as a reasoning row, while the mid-turn
    // thinking that rode along with a tool call still is.
    const thoughts = thoughtsOf(events);
    expect(thoughts).toContain("Let me check the price.");
    expect(thoughts).not.toContain("Cash is ₹50,000 across 5 holdings.");
  });

  it("research runs keep every line of model text (unchanged default)", () => {
    const events: TraceEvent[] = [];
    const mapper = new TraceMapper((e) => events.push(e));
    feed(mapper);

    expect(thoughtsOf(events)).toEqual([
      "Let me check the price.",
      "Cash is ₹50,000 across 5 holdings.",
    ]);
    expect(mapper.finalAnswer()).toBe("Cash is ₹50,000 across 5 holdings.");
  });
});

describe("chat system prompt", () => {
  const skills = [{ id: "fundamentals" }] as never[];

  it("is the conversational role — no AGENTS.md contract, no task, no plan", () => {
    const prompt = buildSystemPrompt({
      template: null,
      skills,
      instructions: "Always answer in rupees.",
      mode: "chat",
      agentName: "Portfolio Review Agent",
    });

    expect(prompt).toContain("Portfolio Review Agent");
    expect(prompt).toContain("Always answer in rupees.");
    // Skills are NOT ours to announce: deepagents' SkillsMiddleware appends its
    // own section with every skill's name and exact SKILL.md path.
    expect(prompt).not.toContain("## Skills");
    expect(prompt).not.toContain("fundamentals");
    // What a chat must never be told: the report contract.
    expect(prompt).not.toContain("report.md");
    expect(prompt).not.toContain("## Task");
    expect(prompt).not.toContain("## Plan");
    expect(prompt).not.toContain("write_todos");
  });

  it("research runs still get the task and the plan", () => {
    const prompt = buildSystemPrompt({
      template: null,
      skills: [],
      task: "Analyze RELIANCE (NSE).",
      todoList: true,
    });

    expect(prompt).toContain("## Task");
    expect(prompt).toContain("## Plan");
    expect(prompt).toContain("report.md");
  });
});
