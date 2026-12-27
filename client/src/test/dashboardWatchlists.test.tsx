import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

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
    // nivo's ResponsiveRadar measures its box; jsdom reports 0×0, so hand
    // it a box the chart can actually lay out in.
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      private cb: any;
      constructor(cb: any) { this.cb = cb; }
      observe(el: any) {
        const box = el?.getBoundingClientRect?.();
        const width = box?.width || 800;
        const height = box?.height || 300;
        this.cb([{ target: el, contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 } }], this);
      }
      unobserve() {}
      disconnect() {}
    };
  }
});

// Shared in-memory "DB" behind the mocked WatchlistService.
const state = vi.hoisted(() => ({
  lists: [] as any[],
  nextId: 1,
}));

vi.mock("@/db", () => ({
  API_BASE: "/api",
  AnalysisService: {
    listCronJobs: vi.fn(async () => []),
    listAnalyses: vi.fn(async () => []),
    listCronOccurrences: vi.fn(async () => []),
    runAnalysis: vi.fn(async () => ({ id: "r9", status: "RUNNING" })),
    createCronJob: vi.fn(async (c: { schedule: unknown; payload: unknown }) => ({
      id: "job1",
      user_id: "u1",
      enabled: true,
      schedule: c.schedule,
      payload: c.payload,
      state: {
        nextRunAtMs: null,
        runningAtMs: null,
        lastRunAtMs: null,
        lastRunId: null,
        lastStatus: null,
        lastError: null,
        lastDurationMs: null,
        consecutiveErrors: 0,
      },
      created_at: "2026-01-01T00:00:00Z",
    })),
  },
  PluginService: { list: vi.fn(async () => []) },
  AgentService: { list: vi.fn(async () => []) },
  // The dashboard's Opportunities card fetches its own list — empty here.
  OpportunityService: { list: vi.fn(async () => []) },
  // The dashboard market board — empty baskets keep these tests off Yahoo.
  MarketService: {
    movements: vi.fn(async () => []),
    movers: vi.fn(async () => ({ region: "us", gainers: [], losers: [], actives: [], fetched_at: "" })),
  },
  TaxonomyService: {
    search: vi.fn(async () => []),
    group: vi.fn(async () => null),
    fundamentals: vi.fn(async () => []),
    sectors: vi.fn(async () => []),
    browse: vi.fn(async () => []),
    groupsFor: vi.fn(async () => []),
  },
  runPluginLabel: (ids: string[] | null | undefined, plugins: { id: string; display_name: string }[], fallback?: string | null) =>
    ids?.length ? ids.map((i) => plugins?.find((p) => p.id === i)?.display_name ?? i).join(", ") : fallback || "",
  scheduleLabel: (s: { kind: string; expression?: string }) =>
    s.kind === "cron" ? s.expression || "" : s.kind === "every" ? "Every" : "Once",

  WatchlistService: {
    list: vi.fn(async () => state.lists.map((l) => ({ ...l }))),
    create: vi.fn(async (name: string, items: any[] = []) => {
      const row = {
        id: `w${state.nextId++}`, user_id: "u1", name, items: [...items],
        created_at: "2026-01-01", updated_at: "2026-01-01",
      };
      state.lists.push(row);
      return row;
    }),
    update: vi.fn(async (id: string, patch: Record<string, unknown>) => {
      const row = state.lists.find((l) => l.id === id);
      Object.assign(row, patch);
      return { ...row };
    }),
    delete: vi.fn(async (id: string) => {
      state.lists = state.lists.filter((l) => l.id !== id);
    }),
  },
  // Batch runs: no list has linked agents in these tests, so the panel's
  // agent row and Run-all stay unrendered behind these nulls.
  WatchlistBatchService: {
    agents: vi.fn(async () => []),
    linkAgent: vi.fn(async () => ({ ok: true })),
    unlinkAgent: vi.fn(async () => ({ ok: true })),
    start: vi.fn(async () => ({ id: "b1", total: 0 })),
  },
}));

import DashboardPage from "@/pages/DashboardPage";
import WatchlistPanel from "@/components/WatchlistPanel";
import { badgeAge, badgeFill, badgeIcons } from "@/lib/analysisFormat";
import { AnalysisService, PluginService, WatchlistService } from "@/db";
import { FaceNeutral, ThumbsDown, ThumbsUp } from "lucide-react";

const wrap = (n: React.ReactNode) => (
  <>
    <MemoryRouter>{n}</MemoryRouter>
  </>
);

/** The panel: title switcher on the left, add / open-full / options on the right. */
const panel = () => within(screen.getByRole("region", { name: "Watchlist" }));
const press = (el: HTMLElement) => {
  // Radix menus open on pointerdown, not click.
  fireEvent.pointerDown(el, { button: 0 });
  fireEvent.click(el);
};
const openSwitcher = async () => {
  press(await screen.findByRole("button", { name: /switch watchlist/i }));
  return await screen.findByRole("menu");
};
/** Radar is the default view; the table tests pick it first. The toggle
 *  only renders once a list has rows to show. */
const toTable = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /^table$/i }));
};

describe("dashboard watchlists", () => {
  it("lays the dashboard out as the inbox, the opportunities bar and the watchlist", async () => {
    render(wrap(<DashboardPage />));
    // The surfaces of the new dashboard: the scheduled-agents inbox, the
    // opportunities bar riding with the run actions, and the watchlist.
    expect(screen.getByRole("region", { name: "Scheduled agents" })).toBeTruthy();
    expect(screen.getByTestId("opportunities")).toBeTruthy();
    expect(screen.getByRole("link", { name: /my research/i })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Watchlist" })).toBeTruthy();

    // The watchlist/portfolio switch is gone — one section, no dead toggle.
    expect(screen.queryByRole("button", { name: "Portfolios" })).toBeNull();
  });

  beforeEach(() => {
    state.lists = [];
    state.nextId = 1;
    localStorage.removeItem("relativity.watchlist");
    localStorage.removeItem("relativity.watchlist.active");
    // The dashboard's mount reads ride the market cache (sessionStorage) —
    // without this, one test's mocked lists leak into the next.
    sessionStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/stocks/search")) {
        return { ok: true, json: async () => [{ ticker: "AAPL", name: "Apple Inc.", source: "SEC" }] };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    }));
  });

  it("shows a spinner while lists load, then the default list behind the switcher", async () => {
    render(wrap(<DashboardPage />));
    expect(screen.getByRole("status", { name: /loading watchlists/i })).toBeTruthy();

    const switcher = await screen.findByRole("button", { name: /switch watchlist/i });
    expect(switcher.textContent).toContain("My Watchlist");
    expect(switcher.querySelector("svg")).toBeTruthy(); // chevron
    expect(screen.queryByRole("status", { name: /loading watchlists/i })).toBeNull();
  });

  it("creates a list from the switcher and renames it from the options menu", async () => {
    render(wrap(<DashboardPage />));
    await screen.findByRole("button", { name: /switch watchlist/i });

    const menu = await openSwitcher();
    fireEvent.click(within(menu as HTMLElement).getByRole("menuitem", { name: /new watchlist/i }));
    fireEvent.change(screen.getByLabelText("Watchlist name"), { target: { value: "Tech" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    const switcher = await screen.findByRole("button", { name: /switch watchlist/i });
    expect(switcher.textContent).toContain("Tech");
    expect(WatchlistService.create).toHaveBeenCalledWith("Tech");

    press(await screen.findByRole("button", { name: /more options/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /rename/i }));
    fireEvent.change(screen.getByLabelText("Watchlist name"), { target: { value: "Equities" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect((await screen.findByRole("button", { name: /switch watchlist/i })).textContent).toContain("Equities");
    expect(WatchlistService.update).toHaveBeenCalledWith(expect.any(String), { name: "Equities" });
  }, 30000);

  it("persists added stocks to the DB and counts them in the switcher", async () => {
    // A brand-new list ships seeded (DEFAULT_ITEMS, AAPL among them), so the
    // panel rightly skips the write for a symbol it already holds — add one
    // it doesn't.
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/stocks/search")) {
        return { ok: true, json: async () => [{ ticker: "TSLA", name: "Tesla Inc.", source: "SEC" }] };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    }));
    render(wrap(<DashboardPage />));
    await screen.findByRole("button", { name: /switch watchlist/i });

    fireEvent.click(screen.getByRole("button", { name: /add stock/i }));
    fireEvent.change(screen.getByLabelText("Search stocks to add"), { target: { value: "tsla" } });
    fireEvent.click(await screen.findByRole("option", { name: /TSLA/i }));

    await toTable();
    expect(await panel().findByRole("rowheader", { name: /TSLA/ })).toBeTruthy();
    const menu = await openSwitcher();
    // Five seeded names plus the one just added.
    expect(within(menu as HTMLElement).getByRole("menuitem", { name: /my watchlist/i })).toHaveTextContent("6");
    const call = (WatchlistService.update as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toEqual(expect.any(String));
    expect(call[1].items).toHaveLength(6);
    expect(call[1].items.at(-1)).toEqual({ symbol: "TSLA", source: "SEC", name: "Tesla Inc." });
  });

  it("picks a search result with the keyboard (arrows + Enter)", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/stocks/search")) {
        return { ok: true, json: async () => [
          { ticker: "AAPL", name: "Apple Inc.", source: "SEC" },
          { ticker: "MSFT", name: "Microsoft Corp.", source: "SEC" },
        ] };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    }));
    render(wrap(<DashboardPage />));
    await screen.findByRole("button", { name: /switch watchlist/i });

    fireEvent.click(screen.getByRole("button", { name: /add stock/i }));
    const input = screen.getByLabelText("Search stocks to add");
    fireEvent.change(input, { target: { value: "app" } });

    const first = await screen.findByRole("option", { name: /Apple/i });
    expect(first.getAttribute("aria-selected")).toBe("true"); // cursor starts on row 1

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /Microsoft/i }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByRole("option", { name: /Apple/i }).getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(input, { key: "Enter" });
    await toTable();
    expect(await panel().findByRole("rowheader", { name: /AAPL/ })).toBeTruthy();
    // Enter added it without a single click; the picker closed behind it.
    expect(screen.queryByLabelText("Search stocks to add")).toBeNull();
  });

  it("nudges a fresh, empty list toward the + and stops once a stock lands", async () => {
    // New accounts are seeded with DEFAULT_ITEMS now, so the nudge's premise
    // is a list the user has emptied — seed that state directly.
    state.lists = [
      { id: "w0", user_id: "u1", name: "My Watchlist", items: [], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" },
    ];
    render(wrap(<DashboardPage />));
    await screen.findByRole("button", { name: /switch watchlist/i });

    expect(await screen.findByText("add stocks to watchlist")).toBeTruthy();
    expect(screen.getByRole("button", { name: /more options/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /add stock/i }));
    fireEvent.change(screen.getByLabelText("Search stocks to add"), { target: { value: "app" } });
    fireEvent.click(await screen.findByRole("option", { name: /AAPL/i }));

    await toTable();
    await screen.findByRole("rowheader", { name: /AAPL/ });
    expect(screen.queryByText("add stocks to watchlist")).toBeNull();
  });

  it("confirms through the app's dialog before deleting a watchlist", async () => {
    render(wrap(<DashboardPage />));
    await screen.findByRole("button", { name: /switch watchlist/i });

    press(await screen.findByRole("button", { name: /more options/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /delete/i }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/will be permanently removed/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: /switch watchlist/i })).toBeTruthy();
    expect(WatchlistService.delete).not.toHaveBeenCalled();

    press(await screen.findByRole("button", { name: /more options/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /delete/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete watchlist" }));
    await waitFor(() => expect(WatchlistService.delete).toHaveBeenCalled());
    await waitFor(() =>
      expect((screen.getByRole("button", { name: /switch watchlist/i })).textContent).toContain("Watchlist"),
    );
  });

  it("imports the old localStorage watchlist into SQLite on first load", async () => {
    localStorage.setItem("relativity.watchlist", JSON.stringify(["AAPL", "NIFTY"]));
    render(wrap(<DashboardPage />));

    const menu = await openSwitcher();
    expect(within(menu as HTMLElement).getByRole("menuitem", { name: /my watchlist/i })).toHaveTextContent("2");
    expect(WatchlistService.create).toHaveBeenCalledWith("My Watchlist", [
      { symbol: "AAPL" }, { symbol: "NIFTY" },
    ]);
    expect(localStorage.getItem("relativity.watchlist")).toBeNull();
  });

  it("restores legacy symbols into an existing empty list", async () => {
    state.lists = [{
      id: "w0", user_id: "u1", name: "My Watchlist", items: [],
      created_at: "2026-01-01", updated_at: "2026-01-01",
    }];
    localStorage.setItem("relativity.watchlist", JSON.stringify(["TSLA"]));
    // The dashboard rail pins each list (no switcher); the switcher lives on the
    // standalone panel, which is where this behavior runs.
    render(wrap(<WatchlistPanel runs={[]} plugins={[]} />));

    const menu = await openSwitcher();
    expect(within(menu as HTMLElement).getByRole("menuitem", { name: /my watchlist/i })).toHaveTextContent("1");
    expect(WatchlistService.update).toHaveBeenCalledWith("w0", { items: [{ symbol: "TSLA" }] });
  });

  it("removes the duplicate empty default lists created by the old bootstrap", async () => {
    state.lists = [
      { id: "w1", user_id: "u1", name: "My Watchlist", items: [], created_at: "2026-01-01", updated_at: "2026-01-01" },
      { id: "w2", user_id: "u1", name: "My Watchlist", items: [], created_at: "2026-01-01", updated_at: "2026-01-01" },
    ];
    render(wrap(<WatchlistPanel runs={[]} plugins={[]} />));

    const menu = await openSwitcher();
    expect(within(menu as HTMLElement).getAllByRole("menuitem", { name: /my watchlist/i })).toHaveLength(1);
    expect(WatchlistService.delete).toHaveBeenCalledWith("w2");
  });

  it("shows an error when the lists cannot be loaded instead of looking empty", async () => {
    // Two callers now read the lists on dashboard: the "My watchlists" pill's
    // avatar stack (ignores a failure) and the panel that must report it.
    vi.mocked(WatchlistService.list)
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"));
    render(wrap(<DashboardPage />));

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn’t load your watchlists/i);
    expect(WatchlistService.create).not.toHaveBeenCalled();
  });

  it("renders the TradingView-style table: chart, prices, verdict badges", async () => {
    state.lists = [{
      id: "w1", user_id: "u1", name: "My Watchlist",
      items: [{ symbol: "AAPL", source: "SEC" }, { symbol: "MSFT", source: "SEC" }],
      created_at: "2026-01-01", updated_at: "2026-01-01",
    }];
    // The dashboard page and the panel both queue listAnalyses in this fixture —
    // queue it twice so neither call drains the other's rows.
    const fixture = [
      { id: "r1", symbol: "AAPL", source: "SEC", share_name: "Apple Inc.", agent_name: "Chartist Analyst", verdict: "Strong", duration: 125, created_at: "2026-01-01T10:00:00Z" },
      { id: "r2", symbol: "AAPL", source: "SEC", share_name: "Apple Inc.", agent_name: "Risk Agent", verdict: "Fair", created_at: "2026-01-01T09:00:00Z" },
      { id: "r3", symbol: "MSFT", source: "SEC", share_name: "Microsoft", agent_name: "Chartist Analyst", verdict: "Sell", created_at: "2026-01-01T08:00:00Z" },
    ] as any;
    // One consumer now: the dashboard page passes runs to the panel (the old
    // second consumer was the calendar, which is gone).
    vi.mocked(AnalysisService.listAnalyses).mockResolvedValueOnce(fixture);
    render(wrap(<DashboardPage />));

    await toTable();
    await waitFor(() => expect(document.querySelectorAll("table").length).toBeGreaterThan(0), { timeout: 15000 });
      const table = panel().getByRole("table");
    // The table fits the column — no horizontal scroll.
    expect(table.parentElement!.className).not.toContain("overflow-x-auto");
    // Symbol carries the quote; every agent that ran gets its own column.
    expect(panel().getByRole("columnheader", { name: "Symbol" })).toBeTruthy();
    expect(panel().getByRole("columnheader", { name: "Chartist Analyst" })).toBeTruthy();
    expect(panel().getByRole("columnheader", { name: "Risk Agent" })).toBeTruthy();
    expect(panel().getAllByRole("columnheader")).toHaveLength(3);

    // AAPL carries both agents' verdicts, each in its own column; MSFT only
    // its own (Risk = dash).
    const appleRow = panel().getByRole("rowheader", { name: /AAPL/ }).closest("tr")!;
    expect(appleRow.textContent).toContain("Strong");
    expect(appleRow.textContent).toContain("Fair");
    expect(appleRow.querySelector('[aria-label="Remove AAPL from watchlist"]')).toBeTruthy();

    const msftRow = panel().getByRole("rowheader", { name: /MSFT/ }).closest("tr")!;
    expect(msftRow.textContent).toContain("Sell");
    expect(msftRow.textContent).toContain("—");

    // Verdicts read as tone dots now: data-tone carries the band (amber for
    // mid, red for bad), the word sits in the band's text-safe ink.
    const badgeEl = (row: HTMLElement, word: string) =>
      [...row.querySelectorAll("a.verdict-badge, span.verdict-badge")].find((s) => s.textContent?.startsWith(word));
    expect(badgeEl(appleRow, "Fair")?.getAttribute("data-tone")).toBe("caution");
    expect(badgeEl(msftRow, "Sell")?.getAttribute("data-tone")).toBe("bad");
    expect(badgeEl(appleRow, "Strong")?.getAttribute("data-tone")).toBe("good");
    // Every badge leads with its band dot (a plain span, not an icon).
    expect(badgeEl(appleRow, "Strong")?.querySelector("span[aria-hidden='true']")).toBeTruthy();

    // Badge → that agent's last run; ticker → the stock page.
    expect(badgeEl(appleRow, "Strong")?.getAttribute("href")).toBe("/research/r1");
    expect(within(appleRow).getByRole("link", { name: "AAPL" }).getAttribute("href")).toBe("/stock/AAPL?source=SEC");
    // The logo carries the same link as the ticker.
    expect(within(appleRow).getByRole("link", { name: /open AAPL stock page/i }).getAttribute("href")).toBe("/stock/AAPL?source=SEC");

    // No up/down sorting anywhere in the table.
    expect(panel().queryAllByRole("button", { name: /sort/i })).toHaveLength(0);
    for (const header of panel().getAllByRole("columnheader")) {
      expect(header.getAttribute("aria-sort")).toBeNull();
    }
  }, 30000);

  it("keeps the selected watchlist across remounts (like the heatmap's market)", async () => {
    state.lists = [
      { id: "w1", user_id: "u1", name: "My Watchlist", items: [], created_at: "2026-01-01", updated_at: "2026-01-01" },
      { id: "w2", user_id: "u1", name: "Tech", items: [], created_at: "2026-01-01", updated_at: "2026-01-01" },
    ];
    const { unmount } = render(wrap(<WatchlistPanel runs={[]} plugins={[]} />));
    const menu = await openSwitcher();
    fireEvent.click(within(menu as HTMLElement).getByRole("menuitem", { name: /tech/i }));
    await waitFor(() => expect(localStorage.getItem("relativity.watchlist.active")).toBe("w2"));
    unmount();

    render(wrap(<WatchlistPanel runs={[]} plugins={[]} />));
    expect((await screen.findByRole("button", { name: /switch watchlist/i })).textContent).toContain("Tech");
  });

  it("maps verdicts to badge glyphs: double thumbs, single thumbs, neutral face", () => {
    // Great (better than good) → two thumbs up; very bad → two thumbs down.
    expect(badgeIcons("Excellent")).toHaveLength(2);
    expect(badgeIcons("Outstanding")).toHaveLength(2);
    expect(badgeIcons("Very Poor")).toHaveLength(2);
    // Average/fair → the neutral face; plain good/bad → one thumb.
    expect(badgeIcons("Fair")).toEqual([FaceNeutral]);
    expect(badgeIcons("Strong")).toEqual([ThumbsUp]);
    expect(badgeIcons("Poor")).toEqual([ThumbsDown]);
    expect(badgeIcons(null)).toEqual([FaceNeutral]);
  });

  it("fills badges by severity: green shades, yellow average, red shades", () => {
    expect(badgeFill("Excellent")).toBe("#22C55E"); // great — deeper green
    expect(badgeFill("Strong")).toBe("#4ADE80"); // good — lighter green
    expect(badgeFill("Fair")).toBe("#FACC15"); // average — yellow
    expect(badgeFill("Poor")).toBe("#F87171"); // bad — lighter red
    expect(badgeFill("Very Poor")).toBe("#EF4444"); // very bad — deeper red
    expect(badgeFill(null)).toBe("#9CA3AF"); // unclassified — gray
  });

  it("compacts badge age into now / m / h / d / w, then a short date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    expect(badgeAge(at(0))).toBe("now");
    expect(badgeAge(at(5))).toBe("5m");
    expect(badgeAge(at(60 * 3))).toBe("3h");
    expect(badgeAge(at(60 * 24 * 2))).toBe("2d");
    expect(badgeAge(at(60 * 24 * 7 * 3))).toBe("3w");
    expect(badgeAge(at(60 * 24 * 40))).toBe("May 6"); // past five weeks → date
    expect(badgeAge(null)).toBe("");
    vi.useRealTimers();
  });

  it("names the agent on the verdict chip and runs / schedules it from the cell", async () => {
    state.lists = [{
      id: "w1", user_id: "u1", name: "My Watchlist",
      items: [{ symbol: "AAPL", source: "SEC" }],
      created_at: "2026-01-01", updated_at: "2026-01-01",
    }];
    const createdAt = "2026-01-01T10:00:00Z";
    vi.mocked(AnalysisService.listAnalyses).mockResolvedValue([
      { id: "r1", symbol: "AAPL", source: "SEC", share_name: "Apple Inc.", plugin_ids: ["p1"], verdict: "Strong", created_at: createdAt },
    ] as never[]);
    vi.mocked(PluginService.list).mockResolvedValue([{ id: "p1", display_name: "Chartist Analyst" }] as never[]);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    render(wrap(<DashboardPage />));
    await toTable();

    // The chip reads the verdict alone — the agent's name moved to its own
    // column header — and the when lives in the sr-only text and tooltip.
    const badge = await screen.findByRole("link", { name: /Strong/ });
    expect(badge.textContent).toContain("Strong");
    expect(badge.textContent).not.toContain("Chartist Analyst");
    expect(panel().getByRole("columnheader", { name: "Chartist Analyst" })).toBeTruthy();
    expect(badge.textContent).not.toContain(badgeAge(createdAt));
    expect(badge.querySelector(".sr-only")?.textContent).toContain("last run");

    // ↻ relaunches that agent on that symbol, then opens the new run.
    fireEvent.click(await screen.findByRole("button", { name: /run AAPL with Chartist Analyst again/i }));
    await waitFor(() => expect(AnalysisService.runAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: "AAPL", source: "SEC", plugin_ids: ["p1"] }),
    ));
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith("/research/r9", "_blank", "noreferrer"));

    // 📅 opens the cadence menu; picking Daily creates the 9:00 cron job…
    press(await screen.findByRole("button", { name: /schedule AAPL with Chartist Analyst/i }));
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /daily/i }));
    await waitFor(() => expect(AnalysisService.createCronJob).toHaveBeenCalledWith(
      expect.objectContaining({
        schedule: expect.objectContaining({ kind: "cron", expression: "0 9 * * *" }),
        payload: expect.objectContaining({ symbol: "AAPL", plugin_ids: ["p1"] }),
      }),
    ));
    // …and the cell flips to its scheduled state.
    expect(await screen.findByRole("button", { name: /schedule AAPL with Chartist Analyst — scheduled/i })).toBeTruthy();
    openSpy.mockRestore();
  });

  it("puts the switcher left and add / open / more-options right", async () => {
    render(wrap(<DashboardPage />));
    const region = await screen.findByRole("region", { name: "Watchlist" });
    const header = region.firstElementChild as HTMLElement;

    expect(within(header).getByRole("button", { name: /switch watchlist/i })).toBeTruthy();
    expect(within(header).getByRole("button", { name: /add stock/i })).toBeTruthy();

    const full = within(header).getByRole("link", { name: /open full watchlist/i });
    expect(full.getAttribute("href")).toBe("/watchlists");
    expect(full.getAttribute("target")).toBe("_blank");

    // Export / rename / delete live one menu behind the two the list lives by.
    press(within(header).getByRole("button", { name: /more options/i }));
    const menu = await screen.findByRole("menu");
    expect(within(menu as HTMLElement).getByRole("menuitem", { name: /export csv/i })).toBeTruthy();
    expect(within(menu as HTMLElement).getByRole("menuitem", { name: /rename/i })).toBeTruthy();
    expect(within(menu as HTMLElement).getByRole("menuitem", { name: /delete/i })).toBeTruthy();
  });

  it("switches the list to the radar view — one axis per agent, verdicts setting the level", async () => {
    state.lists = [{
      id: "w1", user_id: "u1", name: "My Watchlist",
      items: [{ symbol: "AAPL", source: "SEC" }],
      created_at: "2026-01-01", updated_at: "2026-01-01",
    }];
    vi.mocked(AnalysisService.listAnalyses).mockResolvedValue([
      { id: "r1", symbol: "AAPL", source: "SEC", share_name: "Apple Inc.", agent_name: "Chartist Analyst", verdict: "Strong", created_at: "2026-01-01T10:00:00Z" },
      { id: "r2", symbol: "AAPL", source: "SEC", share_name: "Apple Inc.", agent_name: "Risk Agent", verdict: "Fair", created_at: "2026-01-01T09:00:00Z" },
    ] as never[]);
    render(wrap(<DashboardPage />));
    // Radar is what a reader sees first — the toggle only shows once the
    // list has rows to draw.
    const radarBtn = await screen.findByRole("button", { name: /^radar$/i });
    expect(radarBtn.getAttribute("aria-pressed")).toBe("true");

    // The verdict columns become one chart per stock: every agent is an
    // axis, named on the chart so the shape reads back to its verdicts.
    expect(screen.getByTestId("watchlist-radar")).toBeTruthy();
    await waitFor(() => {
      expect(document.querySelector('svg[aria-label^="Radar of agent"]')).toBeTruthy();
    });
    const chart = document.querySelector('svg[aria-label^="Radar of agent"]') as SVGElement;
    // nivo's svg is the accessible chart: role and label, not a bare shape.
    expect(chart.getAttribute("role")).toBe("img");
    expect(chart.getAttribute("aria-label")).toContain("Chartist Analyst: Strong");
    expect(chart.getAttribute("aria-label")).toContain("Risk Agent: Fair");
    // Two agents, two variables — no padded axes inventing a shape.
    expect(chart.getAttribute("aria-label")!.split(" — ")[1].split(" · ")).toHaveLength(2);
    expect(chart.querySelectorAll("[data-axis]")).toHaveLength(2);
    // Each axis carries its agent's mark and name.
    expect(chart.querySelector('[data-axis="Chartist Analyst"]')).toBeTruthy();
    expect(chart.querySelector('[data-axis="Risk Agent"]')).toBeTruthy();

    // …and the table comes back when it's picked again.
    fireEvent.click(await screen.findByRole("button", { name: /^table$/i }));
    expect(panel().getByRole("columnheader", { name: "Chartist Analyst" })).toBeTruthy();
  });

  it("draws one variable when only one agent has run — never a padded triangle", async () => {
    state.lists = [{
      id: "w1", user_id: "u1", name: "My Watchlist",
      items: [{ symbol: "AAPL", source: "SEC" }],
      created_at: "2026-01-01", updated_at: "2026-01-01",
    }];
    vi.mocked(AnalysisService.listAnalyses).mockResolvedValue([
      { id: "r1", symbol: "AAPL", source: "SEC", share_name: "Apple Inc.", agent_name: "Chartist Analyst", verdict: "Strong", created_at: "2026-01-01T10:00:00Z" },
    ] as never[]);
    render(wrap(<DashboardPage />));
    // Radar is what a reader sees first — the toggle only shows once the
    // list has rows to draw.
    const radarBtn = await screen.findByRole("button", { name: /^radar$/i });
    expect(radarBtn.getAttribute("aria-pressed")).toBe("true");

    await waitFor(() => {
      expect(document.querySelector('svg[aria-label^="Radar of agent"]')).toBeTruthy();
    });
    const chart = document.querySelector('svg[aria-label^="Radar of agent"]') as SVGElement;
    // nivo's svg is the accessible chart: role and label, not a bare shape.
    expect(chart.getAttribute("role")).toBe("img");
    expect(chart.getAttribute("aria-label")!.split(" — ")[1].split(" · ")).toHaveLength(1);
    // One agent, one axis — and its name is the only one on the plot.
    expect(chart.querySelectorAll("[data-axis]")).toHaveLength(1);
    expect(chart.querySelector('[data-axis="Chartist Analyst"]')).toBeTruthy();
    const cell = chart.closest('[data-testid="watchlist-radar"]')!;
    // The whole name reads; only its right end dissolves when it runs long.
    expect(cell.textContent).toContain("Chartist Analyst");
    expect(cell.textContent).not.toContain("Risk Agent");
    const texts = chart.querySelectorAll('[data-axis="Chartist Analyst"] text');
    const label = texts[texts.length - 1];
    expect(label.getAttribute("text-anchor")).toBe("middle");
    const stops = chart.querySelectorAll("stop");
    expect(stops).toHaveLength(2);
    expect(stops[0].getAttribute("stop-color")).toBe("#fff");
  });
});
