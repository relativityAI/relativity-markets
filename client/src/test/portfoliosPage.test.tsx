/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory service doubles */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
// Same module instance the app's hooks come from — react-router-dom and
// react-router v7 keep separate contexts.
import { MemoryRouter } from "react-router";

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

// In-memory portfolio store behind the mocked service.
const state = vi.hoisted(() => ({
  rows: [] as any[],
  nextId: 1,
}));

vi.mock("@/db", async (importOriginal) => {
  // Partial mock: the real helpers (scheduleLabel, labels, types) stay;
  // only the services the page talks to are replaced.
  const actual = await importOriginal<typeof import("@/db")>();
  return {
    ...actual,
    API_BASE: "/api",
    PortfolioService: {
    list: vi.fn(async () => state.rows.map((r) => ({ ...r }))),
    create: vi.fn(async (name: string, data: any) => {
      const row = {
        id: `p${state.nextId++}`, user_id: "u1", name, data,
        created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
      };
      state.rows.push(row);
      return row;
    }),
    update: vi.fn(async (id: string, patch: any) => {
      const row = state.rows.find((r) => r.id === id);
      Object.assign(row, patch, { updated_at: "2026-01-02T00:00:00Z" });
      return { ...row };
    }),
    delete: vi.fn(async (id: string) => {
      state.rows = state.rows.filter((r) => r.id !== id);
    }),
  },
  // The portfolio manager section reads agent cards and schedules from here.
  AgentService: {
    list: vi.fn(async () => [
      { id: "portfolio-review-agent", name: "Portfolio Review Agent", type: "portfolio-manager", icon: "", built_in: true },
      { id: "position-sizing-agent", name: "Position Sizing", type: "portfolio-manager", icon: "", built_in: true },
      { id: "buffett-agent", name: "Buffett Agent", type: "investor-clone", icon: "", built_in: true },
    ]),
  },
  AnalysisService: {
    listAnalyses: vi.fn(async () => []),
    runAnalysis: vi.fn(async () => ({ id: "run42", status: "RUNNING" })),
    listCronJobs: vi.fn(async () => []),
    getAvailableModels: vi.fn(async () => []),
    createCronJob: vi.fn(async (cfg: any) => ({ id: "job1", enabled: true, ...cfg, state: {}, created_at: "2026-01-01T00:00:00Z" })),
    updateCronJob: vi.fn(async (id: string, patch: any) => ({ id, enabled: true, ...patch, state: {}, created_at: "2026-01-01T00:00:00Z" })),
    deleteCronJob: vi.fn(async () => ({ ok: true })),
  },
  };
});

import Portfolios from "@/pages/Portfolios";
import { setMarketRegion } from "@/lib/marketRegion";

const seedRow = () => ({
  id: "p1",
  user_id: "u1",
  name: "My Portfolio",
  data: {
    trades: [
      { id: "t1", date: "2024-04-10", side: "buy", symbol: "AAA", name: "Alpha Corp", kind: "stock", source: "manual", qty: 10, price: 100, industry: "IT" },
      { id: "t2", date: "2024-05-10", side: "buy", symbol: "BBB", name: "Beta Fund", kind: "mutual_fund", source: "manual", qty: 5, price: 200 },
    ],
    dividends: [],
    benchmarks: [{ symbol: "^NSEI", label: "Nifty 50" }],
    interviews: [],
    navSeries: {},
  },
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

// Daily closes for both symbols: flat-ish with a small rise.
const fakeCloses = (from: number) =>
  Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.UTC(2024, 3, 10 + i)).toISOString().slice(0, 10),
    close: from + i * 0.5,
  }));

const wrap = (n: React.ReactNode) => <MemoryRouter initialEntries={["/portfolios"]}>{n}</MemoryRouter>;

beforeEach(() => {
  vi.clearAllMocks();
  state.rows = [seedRow()];
  state.nextId = 1;
  localStorage.clear();
  // The workspace renders ₹ and skips the "Loading exchange rates…" gate only
  // when the app's market is India; the module reads its default ("us") at
  // import time, and the blanket fetch stub below can't satisfy frankfurter —
  // so pin the region the assertions below assume.
  setMarketRegion("in");
  globalThis.fetch = vi.fn(async (url: string) => {
    const from = url.includes("BBB") ? 200 : 100;
    return { ok: true, json: async () => ({ symbol: "X", candles: fakeCloses(from) }) } as any;
  }) as any;
});

describe("Portfolios workspace shell", () => {
  it("shows the switcher, KPI summary and all nine tabs", async () => {
    render(wrap(<Portfolios />));

    // Switcher carries the active portfolio's name.
    expect(await screen.findByRole("button", { name: /switch portfolio/i }, { timeout: 15000 })).toHaveTextContent("My Portfolio");

    // KPI summary bar.
    const kpis = await screen.findByRole("region", { name: /portfolio summary/i }, { timeout: 15000 });
    expect(kpis).toHaveTextContent("Current value");
    expect(kpis).toHaveTextContent("Invested");
    expect(kpis).toHaveTextContent("Total P&L");
    expect(kpis).toHaveTextContent("Cash");
    // Values render in rupees.
    expect(kpis.textContent).toMatch(/₹/);

    // Nine tabs, Overview selected by default.
    const tabs = await screen.findAllByRole("tab", {}, { timeout: 15000 });
    expect(tabs.map((t) => t.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "Overview", "Holdings", "Analytics", "Fundamentals", "Technical", "Manager runs", "P&L", "Dividends", "Trades",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  }, 45000);

  // The whole test gets a generous ceiling: the per-call timeouts below are
  // each 5s, and a full-suite worker importing the lazy tab chunks (echarts,
  // nivo) can burn the default 5s test budget before they elapse.
  it("switches tabs through the query string", async () => {
    render(wrap(<Portfolios />));
    const holdings = await screen.findByRole("tab", { name: /holdings/i }, { timeout: 15000 });
    fireEvent.click(holdings);
    // Lazy tab chunk + full-suite worker load can exceed the 1s default.
    await waitFor(() => expect(holdings).toHaveAttribute("aria-selected", "true"), { timeout: 15000 });
    // The holdings panel takes over (search input lives there).
    expect(await screen.findByPlaceholderText(/search holdings/i, {}, { timeout: 15000 })).toBeInTheDocument();
  }, 45000);

  it("offers to create a portfolio when the server returned none", async () => {
    state.rows = [];
    render(wrap(<Portfolios />));
    // The server seeds on first list in production; with an empty list the
    // client falls back to the create prompt.
    expect(await screen.findByRole("button", { name: /new portfolio/i })).toBeInTheDocument();
    expect(screen.getByText(/create your first portfolio/i)).toBeInTheDocument();
  });

  it("runs the picked portfolio manager with this portfolio as input", async () => {
    const { AnalysisService } = await import("@/db");
    const user = userEvent.setup();
    render(wrap(<Portfolios />));

    // The section names the agent, defaults the pick to the first
    // Portfolio Manager card, and offers one Health Check action.
    await screen.findByRole("region", { name: /portfolio assistant/i }, { timeout: 15000 });
    const pick = await screen.findByRole("button", { name: /change portfolio manager/i }, { timeout: 15000 });
    await vi.waitFor(() => expect(pick).toHaveTextContent("Portfolio Review Agent"));

    const health = await screen.findByRole("button", { name: /run a health check/i }, { timeout: 15000 });
    await vi.waitFor(() => expect(health).toBeEnabled());
    await user.click(health);
    // Run opens its own popup — model, rounds, toolbox — and Start runs it.
    await screen.findByTestId("health-run-dialog", {}, { timeout: 15000 });
    await user.click(await screen.findByTestId("health-run-start"));
    await waitFor(() => expect(AnalysisService.runAnalysis).toHaveBeenCalledTimes(1), { timeout: 15000 });

    const payload = (AnalysisService.runAnalysis as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(payload.agent_id).toBe("portfolio-review-agent");
    expect(payload.symbol).toBe("PORTFOLIO-MANAGER:my-portfolio");
    expect(payload.share_name).toBe("My Portfolio");
    // No objective any more — the portfolio id is the whole ask.
    expect(payload.inputs).toEqual({ portfolio: "p1" });
    // The server appends the full portfolio context — nothing ships here.
    expect(payload.prompt).toBeUndefined();
  }, 45000);

  it("schedules the manager's runs daily", async () => {
    const { AnalysisService } = await import("@/db");
    const user = userEvent.setup();
    render(wrap(<Portfolios />));

    const sched = await screen.findByRole("button", { name: /schedule portfolio runs/i }, { timeout: 15000 });
    await vi.waitFor(() => expect(sched).toBeEnabled());
    await user.click(sched);

    // The shared schedule popup, pinned to this portfolio.
    await screen.findByTestId("schedule-dialog", {}, { timeout: 15000 });
    expect(await screen.findByTestId("schedule-portfolio")).toHaveTextContent("My Portfolio");
    await user.click(await screen.findByRole("button", { name: /^Daily$/ }, { timeout: 15000 }));
    await user.click(screen.getByTestId("schedule-save"));

    await vi.waitFor(() => expect(AnalysisService.createCronJob).toHaveBeenCalledTimes(1), { timeout: 15000 });
    const cfg = (AnalysisService.createCronJob as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(cfg.schedule.kind).toBe("cron");
    expect(cfg.schedule.expression).toBe("0 9 * * *");
    expect(cfg.payload.kind).toBe("agentTurn");
    expect(cfg.payload.agent_id).toBe("portfolio-review-agent");
    expect(cfg.payload.inputs).toEqual({ portfolio: "p1" });
  }, 45000);

  it("lists this portfolio's manager runs in its own tab", async () => {
    const { AnalysisService } = await import("@/db");
    (AnalysisService.listAnalyses as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "r1", symbol: "PORTFOLIO-MANAGER:my-portfolio", share_name: "My Portfolio", agent_name: "Portfolio Review Agent", status: "COMPLETE", inputs: { portfolio: "p1", objective: "Overall health" }, created_at: "2026-12-01T09:00:00Z" },
      { id: "r2", symbol: "RELIANCE", share_name: "Reliance", agent_name: "Buffett Agent", status: "RUNNING", inputs: null, created_at: "2026-12-02T09:00:00Z" },
    ]);
    render(wrap(<Portfolios />));

    fireEvent.click(await screen.findByRole("tab", { name: /manager runs/i }, { timeout: 15000 }));
    expect(
      await screen.findByRole("rowheader", { name: "Portfolio Review Agent" }, { timeout: 15000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("Overall health")).toBeInTheDocument();
    // A stock run never lands in this portfolio's tab.
    expect(screen.queryByText("Buffett Agent")).not.toBeInTheDocument();
  }, 45000);
});
