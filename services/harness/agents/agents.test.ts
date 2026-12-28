import { describe, expect, it, vi } from "vitest";
import { AgentCardSchema, DEFAULT_LLM, getAgentTypes, isValidAgentType } from "./schema.js";
import { promptFile } from "./promptFiles.js";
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
    expect(card.type).toBe("equity-analyst");
    expect(card.llm).toBe(DEFAULT_LLM);
    expect(card.instructions).toBe("");
    expect(card.skills).toEqual(["i-have-adhd", "uptrend-analyzer"]); // the default agent's skills
    // The default card names every tool the catalog knows.
    expect(card.tools).toContain("web_search");
    expect(card.tools).toContain("list_constituents");
    expect(card.max_rpm).toBe(60); // default rate limit
    expect(card.max_retry_limit).toBe(3); // default retries
    expect(card.allow_code_execution).toBe(true); // the default agent's value
    expect(card.permissions).toEqual([]);
  });

  it("rejects an unknown type and a nameless card", () => {
    expect(AgentCardSchema.safeParse({ id: "x", name: "X", type: "crypto" }).success).toBe(false);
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

  it("the ten investor built-in cards ship ready as investor clones", () => {
    const expected: Record<string, { name: string; skills: string[] }> = {
      "buffett-agent": {
        name: "Buffett Agent",
        skills: ["buffett", "investment-checklist"],
      },
      "burry-agent": {
        name: "Burry Agent",
        skills: ["burry-asymmetric-contrarian"],
      },
      "dalio-agent": {
        name: "Dalio Agent",
        skills: ["dalio-principles-allweather"],
      },
      "druckenmiller-agent": {
        name: "Druckenmiller Agent",
        skills: ["druckenmiller", "stanley-druckenmiller-investment"],
      },
      "graham-agent": {
        name: "Graham Agent",
        skills: ["graham-net-net"],
      },
      "klarman-agent": {
        name: "Klarman Agent",
        skills: ["klarman-deep-value"],
      },
      "lynch-agent": {
        name: "Lynch Agent",
        skills: ["lynch-growth", "us-undervalued-growth-screener"],
      },
      "minervini-agent": {
        name: "Minervini Agent",
        skills: ["minervini-vcp", "sepa-strategy", "vcp-screener"],
      },
      "munger-agent": {
        name: "Munger Agent",
        skills: ["munger"],
      },
      "soros-agent": {
        name: "Soros Agent",
        skills: ["soros-reflexivity"],
      },
    };
    const cards = builtinAgentCards().filter((c) => c.type === "investor-clone");
    expect(cards.map((c) => c.id)).toEqual(Object.keys(expected));
    for (const [id, want] of Object.entries(expected)) {
      const card = cards.find((c) => c.id === id)!;
      expect(card.name).toBe(want.name);
      expect(card.type).toBe("investor-clone"); // every built-in is a famous investor
      expect(card.skills).toEqual(want.skills);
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

  it("the seventeen screener built-ins each carry their skill", () => {
    // Real people/brand images, sourced from the authority behind each method
    // or tool — never generic glyph badges.
    const expected: Record<string, { name: string; description: string; skill: string; icon: string }> = {
      "canslim-screener-agent": { name: "CANSLIM Screener", description: "US stocks via O'Neil's CANSLIM growth methodology", skill: "canslim-screener", icon: "https://upload.wikimedia.org/wikipedia/en/b/b3/William_J._O%27Neil_%281933-2023%29_in_2018.jpg" },
      "vcp-screener-agent": { name: "VCP Screener", description: "S&P 500 / all US-listed for Minervini Volatility Contraction Pattern, Focus List + breakouts-today", skill: "vcp-screener", icon: "https://cdn.prod.website-files.com/685b82c3380282133dbbe345/695bc4292d0a2b5160efa90b_mark_career.jpg" },
      "finviz-screener-agent": { name: "FinViz Screener", description: "Builds/opens FinViz screener URLs from natural language (EN + JP)", skill: "finviz-screener", icon: "https://finviz.com/favicon_2x.png" },
      "pead-screener-agent": { name: "PEAD Screener", description: "Post-earnings gap-up stocks for PEAD drift patterns", skill: "pead-screener", icon: "https://www.google.com/s2/favicons?domain=investors.com&sz=128" },
      "pair-trade-screener-agent": { name: "Pair Trade Screener", description: "Cointegrated stock pairs for stat-arb / market-neutral", skill: "pair-trade-screener", icon: "https://upload.wikimedia.org/wikipedia/commons/thumb/7/7f/Jim_Simons_at_MSRI.jpg/500px-Jim_Simons_at_MSRI.jpg" },
      "value-dividend-screener-agent": { name: "Value Dividend Screener", description: "P/E <20, P/B <2, yield ≥3%, 3-yr growth; two-stage FINVIZ Elite screening", skill: "value-dividend-screener", icon: "https://www.google.com/s2/favicons?domain=financialmodelingprep.com&sz=128" },
      "dividend-growth-ranker-agent": { name: "Dividend Growth Ranker", description: "G1-rule US dividend growers (4 yrs paid, ≥5% DPS growth, no cuts)", skill: "dividend-growth-ranker", icon: "https://www.google.com/s2/favicons?domain=marketwatch.com&sz=128" },
      "dividend-growth-pullback-screener-agent": { name: "Dividend Growth Pullback Screener", description: "Dividend growers (≥12% growth, ≥1.5% yield) at RSI ≤40 pullbacks", skill: "dividend-growth-pullback-screener", icon: "https://images.squarespace-cdn.com/content/v1/677c19a116d70c308da04022/636f05ef-bef9-434e-befe-0c788f540407/Peter-Lynch-Headshot-Who-We-Are-Bio.jpg?format=1500w" },
      "us-undervalued-growth-screener-agent": { name: "US Undervalued Growth Screener", description: "NYSE/Nasdaq/NYSE American for undervalued-growth/GARP, auditable candidate reports", skill: "us-undervalued-growth-screener", icon: "https://upload.wikimedia.org/wikipedia/commons/2/2a/Benjamin_Graham_%281894-1976%29_portrait_on_23_March_1950.jpg" },
      "stockbee-exhaustion-hammer-screener-agent": { name: "Stockbee Exhaustion Hammer Screener", description: "Stockbee selling-exhaustion hammer setups", skill: "stockbee-exhaustion-hammer-screener", icon: "https://stockbee.biz/static/images/layout/logo-stockbee.biz.png" },
      "stockbee-momentum-burst-screener-agent": { name: "Stockbee Momentum Burst Screener", description: "Stockbee 4% breakout / momentum-burst setups", skill: "stockbee-momentum-burst-screener", icon: "https://stockbee.biz/static/images/layout/logo-stockbee.biz.png" },
      "parabolic-short-trade-planner-agent": { name: "Parabolic Short Trade Planner", description: "US equities for parabolic exhaustion patterns (5-factor pre-market scorer)", skill: "parabolic-short-trade-planner", icon: "https://qullamaggie.com/wp-content/uploads/2021/04/qullamaggie.jpg" },
      "earnings-trade-analyzer-agent": { name: "Earnings Trade Analyzer", description: "Post-earnings stocks scored 0–100 (gap, trend, volume, MA200/MA50)", skill: "earnings-trade-analyzer", icon: "https://www.google.com/s2/favicons?domain=nasdaq.com&sz=128" },
      "cot-contrarian-detector-agent": { name: "COT Contrarian Detector", description: "Screens 65 CFTC futures markets for crowded positioning", skill: "cot-contrarian-detector", icon: "https://www.crowdedmarketreport.com/wp-content/uploads/2025/10/Jason_Shapiro_sm.jpg" },
      "trader-scanner-agent": { name: "Trader Scanner", description: "Scans thousands of US charts: opening-range breakouts, flags, oversold bounces", skill: "trader-scanner", icon: "https://www.google.com/s2/favicons?domain=finviz.com&sz=128" },
      "quality-screen-agent": { name: "Quality Screen", description: '7-metric "eliminate the mediocre" quality filter (去劣筛选)', skill: "quality-screen", icon: "https://upload.wikimedia.org/wikipedia/commons/thumb/d/d4/Warren_Buffett_at_the_2015_SelectUSA_Investment_Summit_%28cropped%29.jpg/500px-Warren_Buffett_at_the_2015_SelectUSA_Investment_Summit_%28cropped%29.jpg" },
      "greenblatt-special-situations-agent": { name: "Greenblatt Special Situations", description: "Greenblatt magic-formula quality/value screens + special situations", skill: "greenblatt-special-situations", icon: "https://images2.penguinrandomhouse.com/author/80350" },
    };
    const cards = builtinAgentCards().filter((c) => c.type === "screener");
    expect(cards.map((c) => c.id).sort()).toEqual(Object.keys(expected).sort());
    for (const [id, want] of Object.entries(expected)) {
      const card = cards.find((c) => c.id === id)!;
      expect(card.name).toBe(want.name);
      expect(card.description).toBe(want.description);
      expect(card.skills).toEqual([want.skill]);
      expect(card.icon).toBe(want.icon);
      expect(card.llm).toBe(DEFAULT_LLM);
      expect(isBuiltinAgentId(id)).toBe(true);
    }
  });

  it("the sixteen core built-ins for the remaining types ship one skill each", () => {
    // One goal per card; no screening skills in the equity-analyst lane.
    const expected: Record<string, { type: string; skill: string; icon: string }> = {
      "company-valuation-agent": { type: "equity-analyst", skill: "company-valuation", icon: "https://www.stern.nyu.edu/sites/default/files/media/adamodar.jpg" },
      "earnings-recap-agent": { type: "equity-analyst", skill: "earnings-recap", icon: "https://www.google.com/s2/favicons?domain=finance.yahoo.com&sz=128" },
      "management-deep-dive-agent": { type: "equity-analyst", skill: "management-deep-dive", icon: "https://upload.wikimedia.org/wikipedia/commons/5/56/Charlie_Munger_%28cropped%29.jpg" },
      "investment-checklist-agent": { type: "equity-analyst", skill: "investment-checklist", icon: "https://upload.wikimedia.org/wikipedia/commons/b/b8/Berkshire.png" },
      "macro-regime-agent": { type: "macro-analyst", skill: "macro-regime-detector", icon: "https://www.google.com/s2/favicons?domain=fred.stlouisfed.org&sz=128" },
      "rates-credit-agent": { type: "macro-analyst", skill: "gundlach-bonds", icon: "https://doubleline.com/wp-content/uploads/Gundlach.png" },
      "economic-calendar-agent": { type: "macro-analyst", skill: "economic-calendar-fetcher", icon: "https://www.google.com/s2/favicons?domain=financialmodelingprep.com&sz=128" },
      "market-breadth-agent": { type: "macro-analyst", skill: "market-breadth-analyzer", icon: "https://www.google.com/s2/favicons?domain=stockcharts.com&sz=128" },
      "sector-rotation-agent": { type: "sector-analyst", skill: "sector-analyst", icon: "https://www.google.com/s2/favicons?domain=invesco.com&sz=128" },
      "industry-research-agent": { type: "sector-analyst", skill: "industry-research", icon: "https://www.google.com/s2/favicons?domain=statista.com&sz=128" },
      "bottleneck-hunter-agent": { type: "sector-analyst", skill: "bottleneck-hunter", icon: "https://www.google.com/s2/favicons?domain=supplychaindive.com&sz=128" },
      "theme-detector-agent": { type: "sector-analyst", skill: "theme-detector", icon: "https://www.google.com/s2/favicons?domain=seekingalpha.com&sz=128" },
      "portfolio-review-agent": { type: "portfolio-manager", skill: "portfolio-manager", icon: "https://alpaca.markets/favicon.ico" },
      "position-sizing-agent": { type: "portfolio-manager", skill: "position-sizer", icon: "https://www.google.com/s2/favicons?domain=interactivebrokers.com&sz=128" },
      "drawdown-circuit-breaker-agent": { type: "portfolio-manager", skill: "drawdown-circuit-breaker", icon: "https://upload.wikimedia.org/wikipedia/commons/1/14/NYSE_logo_med_250x130.png" },
      "thesis-tracker-agent": { type: "portfolio-manager", skill: "thesis-tracker", icon: "https://www.google.com/s2/favicons?domain=notion.so&sz=128" },
    };
    const cards = builtinAgentCards().filter((c) => expected[c.id]);
    expect(cards.map((c) => c.id).sort()).toEqual(Object.keys(expected).sort());
    for (const [id, want] of Object.entries(expected)) {
      const card = cards.find((c) => c.id === id)!;
      expect(card.type).toBe(want.type);
      expect(card.skills).toEqual([want.skill]);
      expect(card.icon).toBe(want.icon);
      expect(card.llm).toBe(DEFAULT_LLM);
      expect(isBuiltinAgentId(id)).toBe(true);
    }
    expect(cards.filter((c) => c.type === "equity-analyst").length).toBe(4);
    expect(cards.filter((c) => c.type === "macro-analyst").length).toBe(4);
    expect(cards.filter((c) => c.type === "sector-analyst").length).toBe(4);
    expect(cards.filter((c) => c.type === "portfolio-manager").length).toBe(4);
  });

  it("built-in skills that live in the repo resolve to their plugins", () => {
    // The investorskills cards' own lenses come from the hub; the repo-shipped
    // companions below must still resolve without a network sync.
    expect(pluginsForSkills(["investment-checklist", "us-undervalued-growth-screener", "stanley-druckenmiller-investment", "vcp-screener", "sepa-strategy", "stop-slop"])).toEqual(
      expect.arrayContaining(["ai-berkshire", "claude-trading-skills", "finance-skills", "stop-slop"]),
    );
  });

  it("types are the six named classes", () => {
    expect(getAgentTypes().map((t) => t.id)).toEqual([
      "screener",
      "equity-analyst",
      "macro-analyst",
      "sector-analyst",
      "portfolio-manager",
      "investor-clone",
    ]);
    expect(isValidAgentType("investor-clone")).toBe(true);
    expect(isValidAgentType("commodities")).toBe(false);
  });

  // composeAssignment renders agents/prompts/<type>.md — a type added without
  // its doc would silently open a run with no assignment at all.
  it("every type has its own prompt doc", () => {
    for (const t of getAgentTypes()) expect(promptFile(t.id).trim(), `prompts/${t.id}.md`).not.toBe("");
  });
});
