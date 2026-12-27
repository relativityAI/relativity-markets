/**
 * Regression for the harness run page: AgentActivity (the agent-workspace
 * reasoning feed) and RunMetadata (the run info tab) must render the
 * assistant-ui elements against a REAL run's trace — dece8c63, a failed run
 * with write_todos, a news tool, and a failed shareholdings call. The fixture
 * ends with the "usage" event the server now appends (token tally for the
 * cost meter).
 *
 * Fixture: src/test/fixtures/harness-trace.json (generated from the sqlite
 * run store — regenerate via the query in the repo notes if the trace shape
 * changes).
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { ReactElement } from "react";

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
  if (!("ResizeObserver" in globalThis)) {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  }
});

import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "next-themes";
import AgentActivity from "../components/shared/AgentActivity";
import type { TraceEvent } from "../lib/traceTypes";
import fixture from "./fixtures/harness-trace.json";

function wrap(ui: ReactElement) {
  return (
    <>
      <ThemeProvider attribute="class" defaultTheme="dark">{ui}</ThemeProvider>
    </>
  );
}

describe("AgentActivity — harness reasoning feed (assistant-ui elements)", () => {
  it("renders the agent-plan, flat tool calls, web search, and tool failure from a real trace", () => {
    const events = fixture.trace as TraceEvent[];
    render(
      wrap(
        <AgentActivity
          title="Reasoning history"
          events={events}
          agent={fixture.agent_name}
          active={false}
        />,
      ),
    );

    // AgentPlan derived from write_todos (the todo-list element is not used).
    expect(screen.getAllByText("Gather price/technical evidence (price history, technicals, quote)").length).toBeGreaterThan(0);
    expect(document.querySelector('[data-slot="agent-plan"]')).toBeTruthy();
    expect(document.querySelector('[data-slot="todo-list"]')).toBeNull();
    // No run-activity wrapper — the rows render flat, no "Finished" disclosure.
    expect(document.querySelector('[data-slot="run-activity"]')).toBeNull();

    // ToolCall row for a market-data tool.
    expect(screen.getAllByText("get_current_price").length).toBeGreaterThan(0);

    // WebSearch element fed by get_ticker_news stories.
    expect(screen.getAllByText(/Mufin Green Finance gets RBI licence/i).length).toBeGreaterThan(0);

    // ToolError element for the failed call(s) — the agent retried once.
    expect(screen.getAllByText("get_shareholdings").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/ON CONFLICT specification/i).length).toBeGreaterThan(0);

    // The dashboard-card agent header: the agent's name stands alone.
    expect(screen.getAllByText(fixture.agent_name).length).toBeGreaterThan(0);
  });

  it("renders the model's real todo statuses when the run is finished (no fake all-done)", () => {
    // The fixture's last write_todos has 1 completed + 1 in_progress + 3 pending
    // — a finished run shows exactly what the agent claimed, ticks included.
    render(
      wrap(
        <AgentActivity
          title="Reasoning history"
          events={fixture.trace as TraceEvent[]}
          agent={fixture.agent_name}
          active={false}
        />,
      ),
    );

    const bar = document.querySelector('[data-slot="agent-plan"] [role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("20");
    expect(screen.getAllByText("1 of 5").length).toBeGreaterThan(0);
    // sr-only per-step status: the model's own states, not a guessed sweep.
    expect(screen.getAllByText("in progress", { selector: ".sr-only" }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("not started", { selector: ".sr-only" }).length).toBeGreaterThan(0);
  });

  it("runs the reasoning timer from the run's start, not from mount", () => {
    render(
      wrap(
        <AgentActivity
          title="Analyzing"
          events={[]}
          active
          startedAt={Date.now() - 5_000}
        />,
      ),
    );
    expect(screen.getAllByText("00:05").length).toBeGreaterThan(0);
  });
});
