import { describe, it, expect, beforeAll, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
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
  if (!globalThis.ResizeObserver) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

const state = vi.hoisted(() => ({ runs: [] as any[] }));

vi.mock("@/db", () => ({
  API_BASE: "/api",
  AnalysisService: {
    listAnalyses: vi.fn(async () => state.runs),
    deleteAnalysis: vi.fn(async () => {}),
    cancelAnalysis: vi.fn(async () => {}),
  },
  SettingsService: {
    getSettings: vi.fn(async () => ({ llm_keys: { openai: "sk-test" }, prefs: {} })),
    getWebProviders: vi.fn(async () => ({
      provider: "", ready: true, autoDetect: ["tavily"], providers: [],
    })),
  },
  PluginService: { list: vi.fn(async () => []),
  },
  AgentService: { list: vi.fn(async () => []) },
  SkillService: { listSkills: vi.fn(async () => []) },
  WorkflowService: { runs: vi.fn(async () => []) },
  TaxonomyService: {
    search: vi.fn(async () => []),
    group: vi.fn(),
    sectors: vi.fn(async () => []),
    // The universe picker browses every group on mount.
    browse: vi.fn(async () => []),
  },
  fetchQuoteChanges: vi.fn(async () => ({})),
  runPluginLabel: (ids: string[] | null | undefined, _p: unknown, fallback?: string | null) =>
    ids?.length ? ids.join(", ") : fallback || "",
}));
vi.mock("@/lib/systemPrompts", () => ({ listSystemPrompts: vi.fn(async () => []) }));
vi.mock("@/components/ui/toaster", () => ({ toaster: { create: vi.fn() } }));
vi.mock("@/components/ui/color-mode", () => ({
  useColorMode: () => ({ colorMode: "light", toggleColorMode: vi.fn() }),
}));

import NavBar from "@/components/NavBar";
import AnalysisList from "@/pages/AnalysisList";

function PathProbe() {
  const loc = useLocation();
  return <div data-testid="path">{loc.pathname + loc.search}</div>;
}

const RUNNING = {
  id: "r1",
  symbol: "NVDA",
  share_name: "NVIDIA Corporation",
  status: "RUNNING",
  created_at: "2026-11-30T09:00:00Z",
};
const DONE = {
  id: "r2",
  symbol: "EXIDEIND",
  share_name: "Exide Industries Limited",
  status: "COMPLETED",
  verdict: "Good",
  total_score: 80,
  created_at: "2026-11-17T09:00:00Z",
};

describe("navbar ongoing badge", () => {
  it("stays hidden with nothing in flight", async () => {
    state.runs = [DONE];
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes><Route path="*" element={<><NavBar /><PathProbe /></>} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByRole("link", { name: /Relativity\./ });
    expect(screen.queryByRole("button", { name: /ongoing/i })).toBeNull();
  });

  it("counts in-flight runs, links to the filtered runs list", async () => {
    state.runs = [RUNNING, DONE];
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes><Route path="*" element={<><NavBar /><PathProbe /></>} /></Routes>
      </MemoryRouter>,
    );
    const badge = await screen.findByRole("button", { name: /1 research ongoing — open research/i });
    expect(badge.querySelector(".animate-spin")).toBeTruthy();
    // Below sm the pill has no room in the bar, so the burger carries the
    // count in its own accessible name instead.
    expect(screen.getByRole("button", { name: /Menu — 1 research ongoing/i })).toBeTruthy();

    fireEvent.click(badge);
    expect(screen.getByTestId("path").textContent).toBe("/research?ongoing=1");
  });
});

describe("runs list ?ongoing=1", () => {
  it("shows only unfinished runs, with the status badge where the verdict went", async () => {
    state.runs = [RUNNING, DONE];
    render(
      <MemoryRouter initialEntries={["/research?ongoing=1"]}>
        <Routes><Route path="/research" element={<AnalysisList />} /></Routes>
      </MemoryRouter>,
    );

    const row = (await screen.findByText("NVIDIA Corporation")).closest("tr")!;
    // The status is the mini-card badge (shared StatusTag), not a glyph.
    expect(within(row).getByText("Running")).toBeTruthy();
    // The verdict column left with the one-row-per-run redesign: the status
    // badge carries the state, and no verdict chip rides the row.
    expect(within(row).queryByText("Good")).toBeNull();

    // The finished run is filtered out entirely.
    expect(screen.queryByText("Exide Industries Limited")).toBeNull();
    expect(screen.getAllByText("1 run").length).toBeGreaterThan(0);
  });
});
