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

vi.mock("@/db", () => ({
  API_BASE: "/api",
  TaxonomyService: {
    search: vi.fn(async () => []),
    group: vi.fn(async () => GROUP),
    sectors: vi.fn(async () => []),
  },
  fetchQuoteChanges: vi.fn(async () => ({})),
  AgentService: {
    list: vi.fn(async () => [DEFAULT_CARD, USER_CARD]),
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
        <Route path="/runs/:id" element={<div />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("new run form", () => {
  it("no skill picker: the agent bar defaults to the built-in card", async () => {
    renderForm();
    expect(screen.queryByTestId("skill-picker")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Search skills")).not.toBeInTheDocument();
    // The config panel is gone: the card's details live on the agents page.
    expect(screen.queryByTestId("agent-config")).not.toBeInTheDocument();

    // The closed bar shows the picked card's name — the pick lands with the
    // agent list (the form falls back to the first card once it arrives).
    const input = await screen.findByPlaceholderText("Search agents…");
    await vi.waitFor(() => expect(input).toHaveValue("Buffett Agent"));

    // More agents opens the agents page in a new tab.
    const more = screen.getByTestId("more-agents-link");
    expect(more).toHaveAttribute("href", "/workspace/agents");
    expect(more).toHaveAttribute("target", "_blank");
  });

  it("picks a card from the searchable dropdown", async () => {
    const user = userEvent.setup();
    renderForm();

    const input = await screen.findByPlaceholderText("Search agents…");
    await user.click(input);
    // In place: the bar becomes the search box, both cards are listed.
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Buffett/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Value Investor/ })).toBeInTheDocument();

    // Typing filters the list; picking swaps the bar to that card.
    await user.type(input, "value");
    expect(screen.queryByRole("option", { name: /Buffett/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /Value Investor/ }));
    await vi.waitFor(
      () => {
        expect(input).toHaveValue("Value Investor");
        expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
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
  });
});
