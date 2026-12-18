/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory service doubles */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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

vi.mock("@/db", () => ({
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
}));

import Portfolios from "@/pages/Portfolios";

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
  state.rows = [seedRow()];
  state.nextId = 1;
  localStorage.clear();
  globalThis.fetch = vi.fn(async (url: string) => {
    const from = url.includes("BBB") ? 200 : 100;
    return { ok: true, json: async () => ({ symbol: "X", candles: fakeCloses(from) }) } as any;
  }) as any;
});

describe("Portfolios workspace shell", () => {
  it("shows the switcher, KPI summary and all nine tabs", async () => {
    render(wrap(<Portfolios />));

    // Switcher carries the active portfolio's name.
    expect(await screen.findByRole("button", { name: /switch portfolio/i })).toHaveTextContent("My Portfolio");

    // KPI summary bar.
    const kpis = await screen.findByRole("region", { name: /portfolio summary/i });
    expect(kpis).toHaveTextContent("Current value");
    expect(kpis).toHaveTextContent("Invested");
    expect(kpis).toHaveTextContent("Total P&L");
    expect(kpis).toHaveTextContent(/Booked FY \d{4}-\d{2}/);
    // Values render in rupees.
    expect(kpis.textContent).toMatch(/₹/);

    // Nine tabs, Overview selected by default.
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "Overview", "Holdings", "Analytics", "Fundamentals", "Technical", "Interviews", "P&L", "Dividends", "Trades",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  });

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
});
