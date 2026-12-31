/**
 * The run result page's head controls — Resume and Export PDF.
 *
 * The gating is what these assert: Resume only where POST /analysis/:id/resume
 * can actually succeed (a run that ended without finishing, never a live or a
 * completed one), Export PDF only once a report has landed for this view's run.
 * The export's failure has to stay on screen as an alert, not vanish.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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
  if (!globalThis.ResizeObserver) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

const state = vi.hoisted(() => ({
  run: null as Record<string, unknown> | null,
  resumeAnalysis: vi.fn(),
  exportPdf: vi.fn(),
}));

vi.mock("@/db", () => ({
  API_BASE: "/api",
  AgentService: { list: vi.fn(async () => []) },
  AnalysisService: {
    readAnalysis: vi.fn(async () => state.run),
    resumeAnalysis: (...a: unknown[]) => state.resumeAnalysis(...a),
    exportPdf: (...a: unknown[]) => state.exportPdf(...a),
    cancelAnalysis: vi.fn(async () => ({ canceled: true })),
    rerunAnalysis: vi.fn(async () => ({ id: "next", status: "RUNNING" })),
  },
  WorkflowService: {
    // The id is an analysis run, so the workflow lookup misses first.
    read: vi.fn(async () => {
      throw new Error("Not a workflow run");
    }),
    abort: vi.fn(async () => ({})),
  },
}));

vi.mock("@/components/ui/toaster", () => ({ toaster: { create: vi.fn() } }));
// The header is under test — the flow diagram, the activity trace and the
// report body are heavy React Flow / markdown trees with no say in it.
vi.mock("@/components/workflows/FlowDiagram", () => ({ __esModule: true, default: () => null }));
vi.mock("@/components/shared/AgentActivity", () => ({ __esModule: true, default: () => null }));
vi.mock("@/components/report/ReportMarkdown", () => ({
  ReportMarkdown: ({ markdown }: { markdown: string }) => <div data-testid="report">{markdown}</div>,
}));
vi.mock("@/components/ScoreDonut", () => ({ __esModule: true, default: () => null }));
vi.mock("@/components/shared/AgentIcon", () => ({ __esModule: true, default: () => null }));
vi.mock("@/lib/sourceLogos", () => ({ GroupMark: () => null, TickerLogo: () => null }));
vi.mock("@/lib/modelLogos", () => ({ ModelLogo: () => null }));

import RunView from "@/pages/RunView";

/** A settled analysis run as `GET /analysis/:id` returns it. */
const runRow = (over: Record<string, unknown> = {}) => ({
  id: "run-1",
  symbol: "NVDA",
  share_name: "NVIDIA Corporation",
  status: "ERROR",
  error: "the model blew up",
  created_at: "2026-12-30T10:00:00Z",
  updated_at: "2026-12-30T10:05:00Z",
  report: { markdown: "# Final report" },
  trace: [],
  ...over,
});

const renderRun = () =>
  render(
    <MemoryRouter initialEntries={["/research/run-1"]}>
      <Routes>
        <Route path="/research/:id" element={<RunView />} />
      </Routes>
    </MemoryRouter>,
  );

describe("run result head controls", () => {
  beforeEach(() => {
    state.run = runRow();
    state.resumeAnalysis.mockImplementation(async () => ({ ok: true }));
    state.exportPdf.mockImplementation(async () => {});
  });

  it("offers Resume on a run that ended without finishing, and resumes in place", async () => {
    renderRun();
    // The head only renders once the analysis row has resolved.
    await screen.findByTestId("run-stop");

    const resume = await screen.findByTestId("run-resume");
    expect(resume).toHaveTextContent("Resume");

    fireEvent.click(resume);
    await waitFor(() => expect(state.resumeAnalysis).toHaveBeenCalledWith("run-1"));
  });

  it("never offers Resume on a completed run", async () => {
    state.run = runRow({ status: "COMPLETED" });
    renderRun();
    await screen.findByTestId("run-stop");

    expect(await screen.findByTestId("run-export-pdf")).toBeTruthy();
    expect(screen.queryByTestId("run-resume")).toBeNull();
  });

  it("never offers Resume on a run that is still running", async () => {
    state.run = runRow({ status: "RUNNING", report: null, error: null });
    renderRun();
    await screen.findByTestId("run-stop");

    await waitFor(() => {
      expect(screen.queryByTestId("run-resume")).toBeNull();
      expect(screen.queryByTestId("run-export-pdf")).toBeNull();
    });
  });

  it("exports the report as a PDF under the run's own name", async () => {
    state.run = runRow({ status: "COMPLETED" });
    renderRun();
    await screen.findByTestId("run-stop");

    fireEvent.click(await screen.findByTestId("run-export-pdf"));
    await waitFor(() => expect(state.exportPdf).toHaveBeenCalledWith("run-1", "NVIDIA Corporation"));
  });

  it("keeps a failed export on screen as an alert", async () => {
    state.run = runRow({ status: "COMPLETED" });
    state.exportPdf.mockRejectedValueOnce(new Error("No analysis to export"));
    renderRun();
    await screen.findByTestId("run-stop");

    fireEvent.click(await screen.findByTestId("run-export-pdf"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No analysis to export");
    // The button comes back once the failure lands.
    await waitFor(() => expect(screen.getByTestId("run-export-pdf")).toBeEnabled());
  });
});
