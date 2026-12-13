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
    expect(card.instructions).toBe("");
    expect(card.skills).toEqual(["i-have-adhd", "uptrend-analyzer"]); // the default agent's skills
    // The default card names every tool the catalog knows.
    expect(card.tools).toContain("web_search");
    expect(card.tools).toContain("resolve_group");
    expect(card.max_rpm).toBe(60); // default rate limit
    expect(card.max_retry_limit).toBe(3); // default retries
    expect(card.allow_code_execution).toBe(true); // the default agent's value
    expect(card.permissions).toEqual([]);
  });

  it("rejects an unknown category and a nameless card", () => {
    expect(AgentCardSchema.safeParse({ id: "x", name: "X", category: "crypto" }).success).toBe(false);
    expect(AgentCardSchema.safeParse({ id: "x", name: "" }).success).toBe(false);
  });

  it("the built-in default card is real and run-ready (legacy runs only)", () => {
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
    expect(inputs.maxRpm).toBe(60); // the default card's rate limit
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

  it("the ten investor built-in cards ship ready, equity by default", () => {
    const expected: Record<string, { name: string; skills: string[] }> = {
      "buffett-agent": {
        name: "Buffett Agent",
        skills: ["buffett", "investment-checklist", "stop-slop"],
      },
      "burry-agent": {
        name: "Burry Agent",
        skills: ["burry-asymmetric-contrarian", "stop-slop"],
      },
      "dalio-agent": {
        name: "Dalio Agent",
        skills: ["dalio-principles-allweather", "stop-slop"],
      },
      "druckenmiller-agent": {
        name: "Druckenmiller Agent",
        skills: ["druckenmiller", "stanley-druckenmiller-investment", "stop-slop"],
      },
      "graham-agent": {
        name: "Graham Agent",
        skills: ["graham-net-net", "stop-slop"],
      },
      "klarman-agent": {
        name: "Klarman Agent",
        skills: ["klarman-deep-value", "stop-slop"],
      },
      "lynch-agent": {
        name: "Lynch Agent",
        skills: ["lynch-growth", "us-undervalued-growth-screener", "stop-slop"],
      },
      "minervini-agent": {
        name: "Minervini Agent",
        skills: ["minervini-vcp", "sepa-strategy", "vcp-screener", "stop-slop"],
      },
      "munger-agent": {
        name: "Munger Agent",
        skills: ["munger", "stop-slop"],
      },
      "soros-agent": {
        name: "Soros Agent",
        skills: ["soros-reflexivity", "stop-slop"],
      },
    };
    const cards = builtinAgentCards();
    expect(cards.map((c) => c.id)).toEqual(Object.keys(expected));
    for (const [id, want] of Object.entries(expected)) {
      const card = cards.find((c) => c.id === id)!;
      expect(card.name).toBe(want.name);
      expect(card.category).toBe("equity"); // the default for every card
      expect(card.skills).toEqual(want.skills);
      expect(card.skills).toContain("stop-slop"); // every card writes clean prose
      expect(card.icon).toMatch(/^https:\/\//); // face photo URL, not a monogram
      expect(card.llm).toBe(DEFAULT_LLM);
      expect(card.instructions ?? "").toBe(""); // AGENTS.md stays the base
      expect(card.max_rpm).toBe(60);
      expect(card.max_retry_limit).toBe(3);
      expect(isBuiltinAgentId(id)).toBe(true);
    }
    // The old built-ins and the removed "default" card are not shipped.
    expect(cards.some((c) => ["warren-buffett", "canslim-screener", "default"].includes(c.id))).toBe(false);
  });

  it("built-in skills that live in the repo resolve to their plugins", () => {
    // The investorskills cards' own lenses come from the hub; the repo-shipped
    // companions below must still resolve without a network sync.
    expect(pluginsForSkills(["investment-checklist", "us-undervalued-growth-screener", "stanley-druckenmiller-investment", "vcp-screener", "sepa-strategy", "stop-slop"])).toEqual(
      expect.arrayContaining(["ai-berkshire", "claude-trading-skills", "finance-skills", "stop-slop"]),
    );
  });

  it("categories are equity + macro", () => {
    expect(getAgentCategories()).toEqual(["equity", "macro"]);
    expect(isValidAgentCategory("macro")).toBe(true);
    expect(isValidAgentCategory("commodities")).toBe(false);
  });
});
