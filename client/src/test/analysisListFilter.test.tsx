import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, act } from "@testing-library/react";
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

const state = vi.hoisted(() => ({ runs: [] as any[] }));
const toastCreate = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui/toaster", () => ({
  toaster: { create: (input: unknown) => toastCreate(input) },
}));
vi.mock("@/db", () => ({
  API_BASE: "/api",
  AnalysisService: {
    listAnalyses: vi.fn(async () => state.runs),
    deleteAnalysis: vi.fn(async () => {}),
  },
  PluginService: { list: vi.fn(async () => []),
  },
  AgentService: { list: vi.fn(async () => []) },
  SkillService: { listSkills: vi.fn(async () => []) },
  WorkflowService: { runs: vi.fn(async () => []) },
  runPluginLabel: (ids: string[] | null | undefined, plugins: { id: string; display_name: string }[], fallback?: string | null) =>
    ids?.length ? ids.map((i) => plugins?.find((p) => p.id === i)?.display_name ?? i).join(", ") : fallback || "",
}));
vi.mock("@/lib/systemPrompts", () => ({
  listSystemPrompts: vi.fn(async () => []),
}));

import AnalysisList from "@/pages/AnalysisList";
import { AnalysisService } from "@/db";

const renderList = (entry: string) => render(
  <>
    <MemoryRouter initialEntries={[entry]}>
      <Routes><Route path="/analysis-list" element={<AnalysisList />} /></Routes>
    </MemoryRouter>
  </>
);

describe("analysis list stock deep link", () => {
  beforeEach(() => {
    toastCreate.mockClear();
    vi.mocked(AnalysisService.deleteAnalysis).mockClear();
    state.runs = [
      { id: "r1", symbol: "EXIDEIND", share_name: "Exide Industries Limited", agent_name: "chartist", verdict: "Good", created_at: "2026-11-17T09:00:00Z", total_score: 80, status: "completed" },
      { id: "r2", symbol: "OTHER", share_name: "Other Corp", agent_name: "chartist", verdict: "Good", created_at: "2026-11-16T09:00:00Z", total_score: 70, status: "completed" },
    ];
  });

  afterEach(() => vi.useRealTimers());

  it("pre-fills the search box from ?q= and filters runs with the normal search logic", async () => {
    renderList("/analysis-list?q=EXIDEIND");

    const box = await screen.findByRole("textbox", { name: /search runs/i });
    expect((box as HTMLInputElement).value).toBe("EXIDEIND");
    expect(await screen.findByText("Exide Industries Limited")).toBeTruthy();
    expect(screen.queryByText("Other Corp")).toBeNull();
  });

  it("shows all runs when there is no q param", async () => {
    renderList("/analysis-list");

    const box = await screen.findByRole("textbox", { name: /search runs/i });
    expect((box as HTMLInputElement).value).toBe("");
    expect(await screen.findByText("Exide Industries Limited")).toBeTruthy();
    expect(await screen.findByText("Other Corp")).toBeTruthy();
  });

  it("deletes immediately on confirm: deleteAnalysis fires now, no Undo toast", async () => {
    renderList("/analysis-list");
    const link = await screen.findByRole("link", { name: "Exide Industries Limited" });
    // The row's delete lives in its kebab now (Radix opens on pointerdown).
    const kebab = within(link.closest("tr")!).getByRole("button", { name: "Run actions" });
    fireEvent.pointerDown(kebab, { button: 0 });
    fireEvent.click(kebab);
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /delete/i }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Delete run" })); // confirm
    await act(async () => {}); // flush the async delete

    // The request goes out right away — the old 30s client-side deferral lost
    // the timer on reload, so the row came back and nothing was deleted.
    expect(vi.mocked(AnalysisService.deleteAnalysis)).toHaveBeenCalledWith("r1");
    expect(toastCreate).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Run deleted", type: "info" })
    );
    // No Undo action on the toast — the run is gone server-side for real.
    const toast = toastCreate.mock.calls.find(
      (c) => (c[0] as { title?: string }).title === "Run deleted",
    )![0] as { action?: unknown };
    expect(toast.action).toBeUndefined();
  });
});
