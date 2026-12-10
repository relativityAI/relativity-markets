import { describe, expect, it, vi } from "vitest";
import { AgentCardSchema, DEFAULT_LLM, getAgentCategories, isValidAgentCategory } from "./schema.js";
import { builtinAgentCards, cardToRunInputs, defaultAgentCard, DEFAULT_AGENT_ID, isBuiltinAgentId } from "./store.js";
import { pluginsForSkills, selectRunSkills } from "../plugins.js";
import type { HarnessSkill } from "../skills.js";

// The mixed-card case rides a machine-local skill ("ponytail") through
// selectRunSkills — a CI runner has no skills installed, so the assertion
// meant one thing on a dev machine and another in CI. Freeze discovery to
// exactly that one skill: the behavior under test is the ride-along, not
// this machine's skill dirs.
vi.mock("./skill-paths.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./skill-paths.js")>()),
  discoverLocalSkills: (): HarnessSkill[] => [
    { id: "ponytail", name: "ponytail", description: "", category: "", version: 1, source: "local", allowedTools: [], tags: [], body: "", dir: null, references: [] },
  ],
}));

describe("agent cards", () => {
  it("defaults fill in from the default agent (default-agent.json)", () => {
    const card = AgentCardSchema.parse({ id: "x", name: "X" });
    expect(card.category).toBe("equity");
    expect(card.llm).toBe(DEFAULT_LLM);
    expect(card.system_prompt).toBe("");
    expect(card.skills).toEqual(["i-have-adhd", "uptrend-analyzer"]); // the default agent's skills
    // The default card names every tool the catalog knows.
    expect(card.tools).toContain("web_search");
    expect(card.tools).toContain("resolve_group");
    expect(card.max_rpm).toBeNull();
    expect(card.max_retry_limit).toBeNull();
    expect(card.allow_code_execution).toBe(true); // the default agent's value
    expect(card.permissions).toEqual([]);
    expect(card.description).toBe(""); // identity input — not inherited
  });

  it("rejects an unknown category and a nameless card", () => {
    expect(AgentCardSchema.safeParse({ id: "x", name: "X", category: "crypto" }).success).toBe(false);
    expect(AgentCardSchema.safeParse({ id: "x", name: "" }).success).toBe(false);
  });

  it("the built-in default card is real and run-ready", () => {
    const card = defaultAgentCard();
    expect(card.id).toBe(DEFAULT_AGENT_ID);
    expect(card.name).toBe("Default");
    expect(card.skills).toContain("i-have-adhd");
    expect(card.llm).toBe(DEFAULT_LLM);
    // Current harness behavior: shell/execute stays on for the default agent.
    expect(card.allow_code_execution).toBe(true);
    const inputs = cardToRunInputs(card);
    expect(inputs.model).toBeUndefined(); // "default_llm" → the run's key chain
    expect(inputs.skillIds).toEqual(["i-have-adhd", "uptrend-analyzer"]);
    expect(inputs.maxRpm).toBeUndefined();
  });

  it("a card's skills may be machine-local or from our list", () => {
    // From our list: the skill's owning plugin loads with it.
    expect(pluginsForSkills(["uptrend-analyzer"])).toContain("claude-trading-skills");
    // Machine-local: no plugin owns it, so it rides through untouched.
    expect(selectRunSkills([], ["ponytail"])).toEqual(["ponytail"]);
    // Mixed card: the library skill filters to its plugin, the local one rides.
    const picked = selectRunSkills(pluginsForSkills(["uptrend-analyzer"]), ["uptrend-analyzer", "ponytail"]);
    expect(picked).toContain("uptrend-analyzer");
    expect(picked).toContain("ponytail");
  });

  it("a concrete llm and limits map into run inputs", () => {
    const card = AgentCardSchema.parse({
      id: "x",
      name: "X",
      llm: "opencode/deepseek-v4.1-flash",
      max_rpm: 30,
      max_retry_limit: 5,
      tools: ["web_search"],
    });
    const inputs = cardToRunInputs(card);
    expect(inputs.model).toBe("opencode/deepseek-v4.1-flash");
    expect(inputs.maxRpm).toBe(30);
    expect(inputs.maxRetryLimit).toBe(5);
    expect(inputs.tools).toEqual(["web_search"]);
  });

  it("builtin recommended cards load read-only; Warren Buffett ships ready", () => {
    const warren = builtinAgentCards().find((c) => c.id === "warren-buffett");
    expect(warren).toBeDefined();
    expect(warren!.name).toBe("Warren Buffett");
    expect(warren!.skills).toEqual(["investment-team", "simple-english"]);
    expect(warren!.icon).toBe("/agents/warren-buffett.jpg");
    expect(warren!.llm).toBe(DEFAULT_LLM);
    // Warren uses the shared AGENTS.md — no own system prompt by design.
    expect(warren!.system_prompt ?? "").toBe("");
    // Both skills resolve to shipped config plugins.
    expect(pluginsForSkills(["investment-team", "simple-english"])).toEqual(
      expect.arrayContaining(["ai-berkshire", "simple-english"]),
    );
    // Read-only guards cover built-ins, not just the default.
    expect(isBuiltinAgentId(DEFAULT_AGENT_ID)).toBe(true);
    expect(isBuiltinAgentId("warren-buffett")).toBe(true);
    expect(isBuiltinAgentId("made-up")).toBe(false);
  });

  it("categories are equity + macro", () => {
    expect(getAgentCategories()).toEqual(["equity", "macro"]);
    expect(isValidAgentCategory("macro")).toBe(true);
    expect(isValidAgentCategory("commodities")).toBe(false);
  });
});
