/**
 * Opportunities — the workflow-fed feed: header + coming-soon mark, the
 * three drawers (portfolios disabled), an empty state whose Run now fires
 * the workflow directly (blocked while its nodes are unfilled), and real
 * cards that open their popup — rating, reasoning, actions — instead of
 * navigating away.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";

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
});

const state = vi.hoisted(() => ({
  agents: [] as any[],
  cards: [] as any[],
  watchlists: [] as any[],
  run: vi.fn(async () => ({ id: "wr1", status: "QUEUED" })),
}));

vi.mock("@/db", () => ({
  API_BASE: "/api",
  AgentService: { list: vi.fn(async () => state.agents) },
  WatchlistService: { list: vi.fn(async () => state.watchlists) },
  OpportunityService: {
    list: vi.fn(async () => state.cards),
    status: vi.fn(async () => ({ cloud: { configured: false, kill_switch: false, last_published_at: null, stale: false, cards: 0 } })),
  },
  WorkflowService: {
    run: state.run,
    runs: vi.fn(async () => []),
    // The stocks workflow with its group already set in the nodes → ready.
    get: vi.fn(async (slug: string) => ({
      slug,
      name: "Find awesome stocks",
      schedule: null,
      nodes: [{ id: "universe", kind: "input", label: "Pick a group", config: { group: "IN:SECTOR:PHARMA" } }],
    })),
    read: vi.fn(),
    abort: vi.fn(),
  },
  TaxonomyService: { browse: vi.fn(async () => []) },
  AnalysisService: { startRun: vi.fn(async () => ({ id: "r1", status: "RUNNING" })) },
}));

vi.mock("@/components/ui/toaster", () => ({
  toaster: { create: vi.fn() },
}));

import Opportunities from "@/pages/Opportunities";

function PathProbe() {
  const loc = useLocation();
  return <div data-testid="path">{loc.pathname + loc.search}</div>;
}

const renderOpportunities = (entry = "/opportunities") =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/opportunities" element={<><Opportunities /><PathProbe /></>} />
        <Route path="*" element={<PathProbe />} />
      </Routes>
    </MemoryRouter>,
  );

describe("opportunities page", () => {
  beforeEach(() => {
    state.agents = [];
    state.cards = [];
    state.watchlists = [];
    state.run.mockClear();
  });

  it("carries the three drawers", async () => {
    renderOpportunities();
    expect(await screen.findByRole("heading", { name: "Opportunities" })).toBeTruthy();
    expect(screen.queryByTestId("coming-soon-badge")).toBeNull();
    expect(screen.getByText("Market opportunities, surfaced weekly by your agents.")).toBeTruthy();
    expect(screen.getByTestId("opportunities-tab-sectors")).toBeTruthy();
    expect(screen.getByTestId("opportunities-tab-stocks")).toBeTruthy();
    expect(screen.getByTestId("opportunities-tab-portfolios")).toBeTruthy();
    // The portfolios drawer is disabled — it says so, it does not open.
    expect(screen.getByTestId("opportunities-tab-portfolios").getAttribute("aria-disabled")).toBe("true");
    // The sectors drawer has no workflow since the group-screening rewrite.
    expect(screen.queryByTestId("opportunities-run")).toBeNull();
  });

  it("lands on the drawer the URL asks for", async () => {
    renderOpportunities("/opportunities?tab=stocks");
    expect(await screen.findByTestId("opportunities-tab-stocks")).toBeTruthy();
    // No cards yet → the empty state offers the workflow.
    expect(await screen.findByText("No stock opportunities yet")).toBeTruthy();
  });

  it("fires the stocks workflow from the empty state", async () => {
    renderOpportunities("/opportunities?tab=stocks");
    // No cards yet → the empty state offers the workflow.
    expect(await screen.findByText("No stock opportunities yet")).toBeTruthy();
    const user = (await import("@testing-library/user-event")).default.setup();
    const btn = await screen.findByTestId("opportunities-run");
    await waitFor(() => expect(btn).toHaveProperty("disabled", false)); // readiness resolved
    await user.click(btn);
    expect(state.run).toHaveBeenCalledWith("find-awesome-stocks-market");
  });

  const sectorCard = {
    id: "c1",
    kind: "sector",
    workflow_run_id: "wr1",
    analysis_run_id: "run-42",
    title: "Pharma looks ready for a second leg higher",
    one_liner: "Volumes recovered while valuations sit below the five-year average.",
    payload: {
      entity: "IN:SECTOR:PHARMA",
      name: "Pharmaceuticals",
      source: "NSE",
      score: 7.5,
      rationale: "Valuations reset while volumes recovered.",
    },
    created_at: new Date().toISOString(),
    verdict: null,
    agent_name: "Sector Rotation Agent",
    agent_id: null,
    symbol: null,
    share_name: "Pharmaceuticals",
    source: "NSE",
  };

  it("opens a card's popup with its rating and reasoning instead of navigating", async () => {
    state.cards = [sectorCard];
    renderOpportunities();
    const card = await screen.findByTestId(/opportunity-/);
    expect(card).toBeTruthy();
    expect(screen.getByText("Pharma looks ready for a second leg higher")).toBeTruthy();
    expect(screen.getByText("Sector Rotation Agent")).toBeTruthy();
    // The market's flag rides the byline — an India card says India.
    expect(screen.getAllByTitle("India").length).toBeGreaterThan(0);
    // The stars come from the 0–10 score, not a word.
    expect(screen.getByLabelText("7.5 of 10 — 4 of 5 stars")).toBeTruthy();
    // The card is a button now — it opens the popup, it never navigates.
    expect(card.querySelector("a")).toBeNull();

    const user = (await import("@testing-library/user-event")).default.setup();
    await user.click(card.querySelector("button")!);
    expect(await screen.findByText("Why this rating")).toBeTruthy();
    expect(screen.getByText("Valuations reset while volumes recovered.")).toBeTruthy();
    expect(screen.getByTitle("7.5/10")).toBeTruthy();
    // The industry's own action lives in the popup.
    expect(screen.getByRole("button", { name: /Find awesome stocks/ })).toBeTruthy();
  });

  it("opens that popup straight from ?focus=<card id> — the deep link", async () => {
    state.cards = [sectorCard];
    renderOpportunities("/opportunities?focus=c1");
    expect(await screen.findByText("Why this rating")).toBeTruthy();
    expect(screen.getByTitle("7.5/10")).toBeTruthy();
  });

  it("marks cloud feed cards and never links them to a local run", async () => {
    state.cards = [
      {
        id: "cloud:market-funnel:india:2026-12-27:sector:it",
        kind: "sector",
        workflow_run_id: null,
        analysis_run_id: null,
        title: "Information Technology",
        one_liner: "#1 of 5 in the india sector screen · score: 8.4",
        payload: { entity: "it", name: "Information Technology", source: "NSE", cloud: true },
        created_at: new Date().toISOString(),
        verdict: null,
        agent_name: null,
        agent_id: null,
        symbol: null,
        share_name: "Information Technology",
        source: "NSE",
      },
    ];
    renderOpportunities();
    const card = await screen.findByTestId(/opportunity-/);
    // No agent behind a cloud card — the market flag leads its row instead
    // (the slot and the art both carry the title, hence AllBy).
    expect((await screen.findAllByTitle("India")).length).toBeGreaterThan(0);
    expect(card.querySelector("a")).toBeNull(); // no local run behind a cloud card
  });
});
