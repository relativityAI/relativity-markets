/**
 * New Run form: the skill bar is gone, so one searchable Agent dropdown over
 * GET /agents carries the pick in its bar (the card's config lives on the
 * agents page). The run payload carries agent_id (the server derives
 * skills/tools/prompt from the card); the entity still rides as the symbol.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

beforeAll(() => {
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (q: string) => ({
        matches: false, media: q, onchange: null,
        addListener: () => {}, removeListener: () => {},
        addEventListener: () => {}, removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

const GROUP = {
  key: "IN:SECTOR:IN08",
  market: "NSE",
  level: "sector",
  code: "IN08",
  name: "Information Technology",
  path: ["Information Technology"],
  count: 2,
  constituents: [],
};

/** The first shipped card — same field values builtin/buffett-agent.json carries; first in the list, so it is what the form's fallback picks. */
const DEFAULT_CARD = {
  id: "buffett-agent",
  name: "Buffett Agent",
  type: "investor-clone",
  icon: "",
  skills: ["buffett", "investment-checklist", "stop-slop"],
  llm: "default_llm",
  instructions: "",
  tools: [
    "web_search", "web_read", "search", "quote", "quoteSummary", "chart", "historical",
    "options", "screener", "trendingSymbols", "recommendationsBySymbol", "insights",
    "fundamentalsTimeSeries", "resolve_group",
  ],
  max_rpm: 60,
  max_retry_limit: 3,
  subagents: [],
  allow_code_execution: true,
  permissions: [],
  todo_list: false,
  built_in: true,
};

const USER_CARD = {
  ...DEFAULT_CARD,
  id: "value-investor",
  name: "Value Investor",
  skills: [],
  llm: "opencode/deepseek-v4.1-flash",
  tools: ["web_search"],
  max_rpm: 30,
  max_retry_limit: 3,
  allow_code_execution: false,
  built_in: false,
};

/** Two more cards, each a different type — the form shows that type's own
 *  inputs, not the entity picker. */
const MACRO_CARD = { ...DEFAULT_CARD, id: "macro-scout", name: "Macro Scout", type: "macro-analyst", built_in: false };
const SCREENER_CARD = {
  ...DEFAULT_CARD,
  id: "market-screener",
  name: "Market Screener",
  type: "screener",
  built_in: false,
};

vi.mock("@/db", () => ({
  API_BASE: "/api",
  // The type lanes group by — the same six the real db.ts exports.
  AGENT_TYPE_IDS: ["screener", "equity-analyst", "macro-analyst", "sector-analyst", "portfolio-manager", "investor-clone"],
  agentTypeLabel: (id: string) =>
    id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" "),
  TaxonomyService: {
    search: vi.fn(async () => []),
    group: vi.fn(async () => GROUP),
    sectors: vi.fn(async () => []),
    browse: vi.fn(async () => [GROUP]),
  },
  fetchQuoteChanges: vi.fn(async () => ({})),
  AgentService: {
    list: vi.fn(async () => [DEFAULT_CARD, USER_CARD, MACRO_CARD, SCREENER_CARD]),
  },
  // GET /agent-types: the six types' own inputs — the same specs the agent
  // schema declares. The form renders whichever the picked card's type names.
  listAgentTypes: vi.fn(async () => [
    {
      id: "screener",
      description: "Screen / filter stocks",
      inputs: [
        { key: "entity", kind: "entity", label: "Universe", hint: "index, sector or industry", required: true },
        { key: "criteria", kind: "text", label: "Screen criteria" },
      ],
    },
    {
      id: "equity-analyst",
      description: "Analyses publicly traded companies",
      inputs: [
        { key: "entity", kind: "entity", label: "Company", required: true },
        { key: "focus", kind: "text", label: "Focus" },
      ],
    },
    {
      id: "macro-analyst",
      description: "Studies economies, interest rates and global markets",
      inputs: [
        { key: "region", kind: "text", label: "Country / region" },
        { key: "topic", kind: "text", label: "Topic" },
      ],
    },
    {
      id: "sector-analyst",
      description: "Specialises in a particular industry",
      inputs: [
        { key: "entity", kind: "entity", label: "Sector / industry", required: true },
        { key: "focus", kind: "text", label: "Focus" },
      ],
    },
    {
      id: "portfolio-manager",
      description: "Portfolio constructions, allocation, rebalancing",
      inputs: [
        { key: "portfolio", kind: "portfolio", label: "Portfolio", required: true },
        { key: "objective", kind: "text", label: "Objective" },
      ],
    },
    {
      id: "investor-clone",
      description: "Modelled after famous investors",
      inputs: [
        { key: "investor", kind: "text", label: "Investor" },
        { key: "entity", kind: "entity", label: "Company", required: true },
      ],
    },
  ]),
  PortfolioService: {
    list: vi.fn(async () => [{ id: "p1", name: "Growth Portfolio", data: {} }]),
  },
  PluginService: {
    list: vi.fn(async () => []),
    read: vi.fn(async () => ({ skills: [] })),
    mcpSources: vi.fn(async () => ({ servers: [] })),
  },
  AnalysisService: {
    listAnalyses: vi.fn(async () => []),
    getAvailableModels: vi.fn(async () => []),
    validateModel: vi.fn(async () => ({ valid: true })),
    runAnalysis: vi.fn(async () => ({ id: "run1" })),
    listCronJobs: vi.fn(async () => []),
    listCronOccurrences: vi.fn(async () => []),
  },
  runPluginLabel: () => "",
  scheduleLabel: (s: { kind: string; expression?: string }) =>
    s.kind === "cron" ? s.expression || "" : s.kind === "every" ? "Every" : "Once",
}));
vi.mock("@/auth/useAuth", () => ({ useAuth: () => ({ user: null, signOut: vi.fn() }) }));
vi.mock("@/auth/AuthContext", () => ({ LOCAL_AUTH: true }));
vi.mock("@/components/ui/color-mode", () => ({ useColorMode: () => ({ colorMode: "light", toggleColorMode: vi.fn() }) }));

import Analysis from "@/pages/Analysis";

const renderForm = (entry = "/new-run") =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/new-run" element={<Analysis />} />
        <Route path="/research/:id" element={<div />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

// The whole suite runs on a shared worker that is also importing the lazy
// form chunks; the default 5s per test is not enough under full-suite load.
describe("new run form", { timeout: 30000 }, () => {
  it("no skill picker: the agent bar defaults to the built-in card", async () => {
    renderForm();
    expect(screen.queryByTestId("skill-picker")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Search skills")).not.toBeInTheDocument();
    // The config panel is gone: the card's details live on the agents page.
    expect(screen.queryByTestId("agent-config")).not.toBeInTheDocument();

    // The search field leads the pane; the pick lands with the agent list
    // (the form falls back to the first card once it arrives) and shows as
    // the cell's own pressed state. A card can be listed twice — Frequently
    // used and its own type lane — so every lookup takes the first match.
    await screen.findByPlaceholderText("Search agents…");
    await vi.waitFor(() =>
      expect(screen.getAllByTestId("agent-cell-buffett-agent")[0]).toHaveAttribute("aria-pressed", "true"),
    );

    // More agents opens the agents page in a new tab.
    const more = screen.getByTestId("more-agents-link");
    expect(more).toHaveAttribute("href", "/workspace/agents");
    expect(more).toHaveAttribute("target", "_blank");
  });

  it("picks a card from the searchable list", async () => {
    const user = userEvent.setup();
    renderForm();

    const search = await screen.findByPlaceholderText("Search agents…");
    // Both cards are listed as cells — icon and name, nothing else.
    expect(screen.getAllByTestId("agent-cell-buffett-agent").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("agent-cell-value-investor").length).toBeGreaterThan(0);

    // Typing filters every lane; clicking the cell takes the pick, marked
    // by the cell's own border and tick (its pressed state).
    await user.type(search, "value");
    expect(screen.queryAllByTestId("agent-cell-buffett-agent")).toHaveLength(0);
    await user.click(screen.getAllByTestId("agent-cell-value-investor")[0]);
    await vi.waitFor(
      () => {
        for (const cell of screen.getAllByTestId("agent-cell-value-investor")) {
          expect(cell).toHaveAttribute("aria-pressed", "true");
        }
        expect(screen.queryAllByTestId("agent-cell-buffett-agent")).toHaveLength(0);
      },
      { timeout: 3000 },
    );
  });

  it("preselects a group from ?group=", async () => {
    renderForm("/new-run?group=IN:SECTOR:IN08");
    expect(await screen.findByText("Information Technology")).toBeInTheDocument();
  });

  it("runs a group with the taxonomy key as the symbol and the agent's id", async () => {
    const { AnalysisService } = await import("@/db");
    const user = userEvent.setup();
    renderForm("/new-run?group=IN:SECTOR:IN08");

    await screen.findByText("Information Technology");

    // The default card is an investor clone: its own required input first.
    await user.type(await screen.findByLabelText("Investor"), "Warren Buffett");

    // Pick the model (required before the run button enables).
    await user.click(document.querySelector('[data-testid="run-model"] [role="button"]') as HTMLElement);
    await user.click(await screen.findByRole("option", { name: /deepseek/i }));

    await user.click(await screen.findByRole("button", { name: /Start run/i }));
    await vi.waitFor(() => {
      expect(AnalysisService.runAnalysis).toHaveBeenCalled();
    });
    const payload = (AnalysisService.runAnalysis as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(payload.symbol).toBe("IN:SECTOR:IN08");
    expect(payload.share_name).toBe("Information Technology");
    expect(payload.source).toBe("NSE");
    expect(payload.agent_id).toBe("buffett-agent");
    // The card owns the skills/tools — the form no longer sends them.
    expect(payload.skills).toBeUndefined();
    expect(payload.plugin_ids).toBeUndefined();
    // The type's own inputs ride the payload, keyed by the spec.
    expect(payload.inputs).toEqual({ investor: "Warren Buffett" });
  });

  /** The model pick every run needs — the button stays disabled without it. */
  const pickModel = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(document.querySelector('[data-testid="run-model"] [role="button"]') as HTMLElement);
    await user.click(await screen.findByRole("option", { name: /deepseek/i }));
  };

  it("renders the picked type's own inputs instead of the entity picker", async () => {
    const { AnalysisService } = await import("@/db");
    const user = userEvent.setup();
    renderForm();

    const bar = await screen.findByPlaceholderText("Search agents…");
    expect(bar).toBeInTheDocument();
    await user.click(screen.getAllByTestId("agent-cell-macro-scout")[0]);

    // A macro run asks for a country, never a company.
    expect(await screen.findByLabelText("Country / region")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Search company, sector, industry…")).not.toBeInTheDocument();
    // Nothing in a macro run is required — the country is optional.
    expect(await screen.findByText("Choose a model")).toBeInTheDocument();
    expect(screen.queryByText(/is required/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Country / region"), "India");
    await pickModel(user);
    await user.click(await screen.findByRole("button", { name: /Start run/i }));
    await vi.waitFor(() => expect(AnalysisService.runAnalysis).toHaveBeenCalled());

    const payload = (AnalysisService.runAnalysis as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(payload.inputs).toEqual({ region: "India" });
    // No entity to carry the run's symbol: the type's own value does.
    expect(payload.symbol).toBe("MACRO-ANALYST:india");
    expect(payload.share_name).toBe("India");
  });

  it("gives a screen a market and criteria, and no entity picker", async () => {
    const { AnalysisService } = await import("@/db");
    const user = userEvent.setup();
    renderForm();

    const bar = await screen.findByPlaceholderText("Search agents…");
    expect(bar).toBeInTheDocument();
    await user.click(screen.getAllByTestId("agent-cell-market-screener")[0]);

    // The screener now asks for a universe (index/sector/industry), not a market.
    const picker = await screen.findByPlaceholderText(/Search universe/i);
    expect(picker).toBeInTheDocument();
    // Required — Start stays disabled until a universe is picked, and the
    // hint names the entity first (agent → inputs → entity → model).
    expect(await screen.findByText("Pick a company, sector or industry first")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Start run/i })).toBeDisabled();

    const { TaxonomyService } = await import("@/db");
    (TaxonomyService.search as ReturnType<typeof vi.fn>).mockResolvedValue([
      { type: "group", key: GROUP.key, name: GROUP.name, source: "NSE", level: "sector", count: GROUP.count },
    ]);
    await user.click(picker);
    await user.click(await screen.findByTestId(`entity-row-group-${GROUP.key}`));

    await user.type(await screen.findByLabelText("Screen criteria"), "ROE > 15%");
    await pickModel(user);
    await user.click(await screen.findByRole("button", { name: /Start run/i }));
    await vi.waitFor(() => expect(AnalysisService.runAnalysis).toHaveBeenCalled());

    const payload = (AnalysisService.runAnalysis as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(payload.inputs).toEqual({ criteria: "ROE > 15%" });
    // The picked group carries the symbol; its market is the run's source.
    expect(payload.symbol).toBe(GROUP.key);
    expect(payload.share_name).toBe(GROUP.name);
    expect(payload.source).toBe("NSE");
  });
});
