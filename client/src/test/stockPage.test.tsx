import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router-dom";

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
  if (!globalThis.ResizeObserver) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

const state = vi.hoisted(() => ({
  runs: [] as any[],
  groups: [] as any[],
  members: {} as Record<string, any>,
}));

vi.mock("@/db", () => ({
  API_BASE: "/api",
  AnalysisService: {
    listAnalyses: vi.fn(async () => state.runs),
    getAvailableModels: vi.fn(async () => ["opencode/deepseek-v4.1-flash"]),
    validateModel: vi.fn(async () => ({ valid: true })),
    runAnalysis: vi.fn(async () => ({ id: "run-new" })),
  },
  AgentService: { list: vi.fn(async () => []) },
  PluginService: { mcpSources: vi.fn(async () => ({ servers: [] })) },
  // The new-run form's web-search provider dropdown reads the registry.
  SettingsService: {
    getWebProviders: vi.fn(async () => ({
      provider: "",
      ready: true,
      autoDetect: ["tavily"],
      providers: [{ id: "tavily", label: "Tavily", hint: "Search", keyName: "TAVILY_API_KEY", requiresCredential: true, autoDetectOrder: 1, envVars: [], configured: true }],
    })),
  },
  PortfolioService: { list: vi.fn(async () => []) },
  TaxonomyService: {
    groupsFor: vi.fn(async () => state.groups),
    group: vi.fn(async (key: string) => state.members[key]),
    // The new-run form's universe picker browses every group on mount.
    browse: vi.fn(async () => []),
  },
  listAgentTypes: vi.fn(async () => []),
  AGENT_TYPE_IDS: [],
  agentTypeLabel: (id: string) => id,
  // The new-run form reads the flow's definition on mount (the static node
  // preview) and fires the workflow on submit.
  WorkflowService: {
    get: vi.fn(async () => ({
      slug: "analyst-report",
      name: "Analyst Report",
      description: "Generate a research report",
      schedule: null,
      nodes: [
        { id: "input", kind: "input", label: "Input", config: {} },
        { id: "run", kind: "agent", label: "Analyst", after: ["input"], config: {} },
        { id: "out", kind: "output", label: "Report", after: ["run"], config: { format: "report" } },
      ],
    })),
    run: vi.fn(async () => ({ id: "wf1", status: "QUEUED" })),
  },
}));

import Stock from "@/pages/Stock";

const renderStock = () => render(
  <>
    <MemoryRouter initialEntries={["/stock/EXIDEIND?source=NSE"]}>
      <Routes><Route path="/stock/:symbol" element={<Stock />} /></Routes>
    </MemoryRouter>
  </>
);

/** Every TradingView embed src currently on the page. */
const embedSrcs = () =>
  [...document.querySelectorAll("script[src*='embed-widget']")].map((s) => s.getAttribute("src") || "");

describe("stock page", () => {
  beforeEach(() => {
    state.runs = [];
    state.groups = [];
    state.members = {};
  });

  it("shows no placeholder agents when there are no saved runs", async () => {
    renderStock();
    expect(await screen.findByText("No runs for EXIDEIND yet.")).toBeTruthy();
    expect(screen.queryByText(/Value Agent/)).toBeNull();
    expect(screen.queryByText(/Momentum Agent/)).toBeNull();
    // No taxonomy row → no peers card, not even an empty one.
    expect(screen.queryByTestId("peers")).toBeNull();
  });

  it("sends View all runs to the results list filtered to this stock", async () => {
    renderStock();
    await screen.findByText("No runs for EXIDEIND yet.");
    expect(screen.getByRole("link", { name: /view all runs/i }).getAttribute("href"))
      .toBe("/research?q=EXIDEIND");
  });

  it("lists only saved runs vertically beside the stock block", async () => {
    const user = userEvent.setup();
    state.runs = [
      { id: "run-1", symbol: "EXIDEIND", source: "NSE", agent_name: "Chartist Analyst", verdict: "Good", created_at: "2026-11-17T09:00:00Z" },
      { id: "run-2", symbol: "EXIDEIND", source: "NSE", agent_name: "Risk Agent", verdict: "Poor", created_at: "2026-11-16T09:00:00Z" },
      { id: "run-3", symbol: "OTHER", source: "NSE", agent_name: "Other Agent", verdict: "Good", created_at: "2026-11-17T09:00:00Z" },
    ];
    renderStock();
    // Radar first — the runs list is one pick away.
    expect((await screen.findByRole("button", { name: /^radar$/i })).getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: /^table$/i }));

    expect(await screen.findByText("Chartist Analyst")).toBeTruthy();
    expect(screen.getByText("Risk Agent")).toBeTruthy();
    expect(screen.queryByText("Other Agent")).toBeNull();
    expect(screen.getByRole("link", { name: /Chartist Analyst/i }).getAttribute("href")).toBe("/research/run-1");

    // One card per agent in the runs list — the name is each card's own
    // link into its run, not a multi-column grid.
    const list = screen.getByRole("list", { name: "Agent runs" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);

    // Title stays as a heading, and the stock's own widgets mount: the
    // symbol overview over the fundamentals table.
    expect(screen.getByRole("heading", { name: "EXIDEIND" })).toBeTruthy();
    const srcs = embedSrcs();
    expect(srcs.some((s) => s.includes("symbol-overview"))).toBe(true);
    expect(srcs.some((s) => s.includes("financials"))).toBe(true);
  });

  it("switches the agent runs between the table and the radar view", async () => {
    const user = userEvent.setup();
    state.runs = [
      { id: "run-1", symbol: "EXIDEIND", source: "NSE", agent_name: "Chartist Analyst", verdict: "Strong", created_at: "2026-11-17T09:00:00Z" },
      { id: "run-2", symbol: "EXIDEIND", source: "NSE", agent_name: "Risk Agent", verdict: "Poor", created_at: "2026-11-16T09:00:00Z" },
    ];
    renderStock();
    // Radar is the default — the consensus read is the headline, so the
    // runs read as a chart until picked away.
    expect((await screen.findByRole("button", { name: /^radar$/i })).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => {
      expect(document.querySelector('svg[aria-label^="Radar of agent"]')).toBeTruthy();
    });
    const chart = document.querySelector('svg[aria-label^="Radar of agent"]') as SVGElement;
    expect(chart.getAttribute("role")).toBe("img");
    expect(chart.getAttribute("aria-label")).toContain("Chartist Analyst: Strong");
    expect(chart.getAttribute("aria-label")).toContain("Risk Agent: Poor");
    expect(screen.queryByRole("list", { name: "Agent runs" })).toBeNull();

    // …the card list when Table is picked…
    await user.click(screen.getByRole("button", { name: /^table$/i }));
    expect(screen.getByRole("button", { name: /^table$/i }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("list", { name: "Agent runs" })).toBeTruthy();
    expect(document.querySelector('svg[aria-label^="Radar of agent"]')).toBeNull();

    // …and the radar when Radar is picked again.
    await user.click(screen.getByRole("button", { name: /^radar$/i }));
    await waitFor(() => {
      expect(document.querySelector('svg[aria-label^="Radar of agent"]')).toBeTruthy();
    });
  });

  it("opens the new-run form over the ticker instead of leaving the page", async () => {
    const user = userEvent.setup();
    renderStock();
    await screen.findByText("No runs for EXIDEIND yet.");

    await user.click(screen.getByRole("button", { name: "New run" }));

    // The Runs page's own form, titled with the stock it will run on.
    expect(await screen.findByRole("heading", { name: "New run · EXIDEIND" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /start run/i })).toBeTruthy();
  });

  it("lists a run still in flight as Running, over a spinner", async () => {
    const user = userEvent.setup();
    state.runs = [
      { id: "run-live", symbol: "EXIDEIND", source: "NSE", agent_name: "Chartist Analyst", status: "RUNNING", created_at: "2026-11-17T09:00:00Z" },
    ];
    renderStock();
    // The card list carries the status — the radar only plots verdicts.
    await user.click(await screen.findByRole("button", { name: /^table$/i }));
    expect(await screen.findByText("Running")).toBeTruthy();
    expect(document.querySelector(".animate-spin")).toBeTruthy();
    // No verdict invented for a run that has not produced one.
    expect(screen.queryByRole("img", { name: /^verdict:/i })).toBeNull();
  });

  it("opens peers on the deepest group and switches level on the pill bar", async () => {
    const user = userEvent.setup();
    state.groups = [
      { key: "IN:SECTOR:IN04", market: "NSE", level: "sector", code: "IN04", name: "Financials", path: ["Financials"], count: 2 },
      { key: "IN:INDUSTRY:IN0401", market: "NSE", level: "industry", code: "IN0401", name: "Banks", path: ["Financials", "Banks"], count: 2 },
    ];
    state.members = {
      "IN:INDUSTRY:IN0401": {
        key: "IN:INDUSTRY:IN0401", market: "NSE", level: "industry", code: "IN0401",
        name: "Banks", path: ["Financials", "Banks"], count: 2,
        constituents: [
          { symbol: "HDFCBANK", name: "HDFC Bank Limited", source: "NSE" },
          { symbol: "ICICIBANK", name: "ICICI Bank Limited", source: "NSE" },
        ],
      },
      "IN:SECTOR:IN04": {
        key: "IN:SECTOR:IN04", market: "NSE", level: "sector", code: "IN04",
        name: "Financials", path: ["Financials"], count: 2,
        constituents: [
          { symbol: "HDFCBANK", name: "HDFC Bank Limited", source: "NSE" },
          { symbol: "SBIN", name: "State Bank of India", source: "NSE" },
        ],
      },
    };

    renderStock();

    // Deepest level first — that's where peers actually compete.
    expect(await screen.findByText("Banks", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("peer-level-sector")).toBeTruthy();
    expect(screen.getByRole("link", { name: /open group/i }).getAttribute("href"))
      .toBe("/group/IN%3AINDUSTRY%3AIN0401");
    // One cell per constituent of the level in view, each a link into this
    // app's own stock page — no third-party embeds in the grid. The cells
    // land with the group's own fetch, so wait for them rather than the
    // level bar that renders first.
    expect((await screen.findByTestId("peer-HDFCBANK")).getAttribute("href"))
      .toBe("/stock/HDFCBANK?source=NSE");
    expect(screen.getByTestId("peer-ICICIBANK")).toBeInTheDocument();

    await user.click(screen.getByTestId("peer-level-sector"));
    expect(await screen.findByText("Financials", { exact: true })).toBeTruthy();
    // The sector's own members, not the industry's.
    expect(screen.getByRole("link", { name: /open group/i }).getAttribute("href"))
      .toBe("/group/IN%3ASECTOR%3AIN04");
    expect(await screen.findByTestId("peer-SBIN")).toBeInTheDocument();
    expect(screen.queryByTestId("peer-ICICIBANK")).toBeNull();
  });
});
