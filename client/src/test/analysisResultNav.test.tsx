import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";

vi.mock("@/db", () => ({
    AnalysisService: { readAnalysis: vi.fn(), cancelAnalysis: vi.fn() },
    AgentService: { list: vi.fn(async () => []) },
    API_BASE: "/api",
}));
vi.mock("../components/shared/AgentActivity", () => ({
    default: () => null,
    planFromTrace: () => null,
    ContextMeterFromTrace: () => null,
}));
vi.mock("@/components/report/ReportMarkdown", () => ({
    ReportMarkdown: () => <div data-testid="report-doc" />,
}));

import { AnalysisService } from "@/db";
import AnalysisResult from "@/pages/AnalysisResult";

const baseRun = {
    id: "r1",
    status: "complete",
    share_name: "Acme Ltd",
    symbol: "ACME",
    model: "gpt-x",
    created_at: "2026-01-01T00:00:00Z",
    duration: 42,
    skill_outputs: [],
    trace: [],
};

function wrap(ui: React.ReactElement) {
    return (
        <>
            <MemoryRouter initialEntries={["/analysis-result/r1"]}>
                <Routes>
                    <Route path="/analysis-result/:id" element={ui} />
                </Routes>
            </MemoryRouter>
        </>
    );
}

describe("AnalysisResult — one layout for every run state", () => {
    beforeEach(() => vi.clearAllMocks());

    it("a run with no report still renders the current layout, not the old tabs", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({ ...baseRun });
        render(wrap(<AnalysisResult />));
        expect(await screen.findByRole("link", { name: /back to runs/i })).toBeTruthy();
        expect(screen.getByRole("button", { name: /download as pdf/i })).toBeTruthy();
        // The three tabs are gone whatever the run did — one page, two sections.
        expect(screen.queryByRole("tab")).toBeNull();
        expect(screen.getByTestId("run-sidebar")).toBeTruthy();
        // The run's subject is still identified (the Stock row in the sidebar).
        const sidebar = await screen.findByTestId("run-sidebar");
        expect(sidebar.textContent).toContain("ACME");
        // Honest empty state instead of a verdict word for a verdict that
        // never landed.
        expect(await screen.findByText("No report was written for this run.")).toBeTruthy();
        expect(screen.queryByText(/unscored/i)).toBeNull();
    }, 30_000);

    it("failed run with no report: cause on the page, ways out under it, no verdict hero", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            status: "failed",
            error: "Server restarted while this run was in progress.",
        });
        render(wrap(<AnalysisResult />));

        const headline = await screen.findByRole("heading", { level: 1 });
        expect(headline.textContent).toContain("Run failed");
        // The cause is body copy on the page — never a hover-only title.
        expect(screen.getByText("Server restarted while this run was in progress.")).toBeTruthy();

        expect(screen.getByRole("button", { name: /^resume$/i })).toBeTruthy();
        expect(screen.getByRole("button", { name: /^retry$/i })).toBeTruthy();

        // Nothing from the old layout survives: no tabs, no stars, no
        // "Unscored" headline, no verdict disclaimer.
        expect(screen.queryByRole("tab")).toBeNull();
        expect(screen.queryByText(/unscored/i)).toBeNull();
        expect(screen.queryByText(/verdict as of/i)).toBeNull();
        expect(screen.queryByText(/not investment advice/i)).toBeNull();
    }, 30_000);

    it("harness run: report left, run facts right, no tabs, no column scrollbars", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            report: { markdown: "# Report" },
        });
        render(wrap(<AnalysisResult />));
        expect(await screen.findByTestId("report-doc")).toBeTruthy();

        expect(screen.getByRole("link", { name: /back to runs/i })).toBeTruthy();
        expect(screen.getByRole("button", { name: /download as pdf/i })).toBeTruthy();
        // The three tabs are gone: one page, two sections.
        expect(screen.queryByRole("tab")).toBeNull();
        // The right column owns the run's record: started, duration, stock.
        expect(screen.getByTestId("run-sidebar")).toBeTruthy();
        expect(screen.getByText("Run metadata")).toBeTruthy();
        expect(screen.getByText("Started")).toBeTruthy();
        expect(screen.getByText("42s")).toBeTruthy();
        expect(screen.getByText("Duration")).toBeTruthy();
        // The reasoning well starts collapsed — nothing expands itself.
        expect(screen.getByTestId("reasoning-toggle").getAttribute("aria-expanded")).toBe("false");
    });

    it("harness run: logo and verdict lead the report, facts live in the metadata card", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            source: "SEC",
            report: { markdown: "# Report", verdict: "Fair" },
        });
        render(wrap(<AnalysisResult />));
        await screen.findByTestId("report-doc");

        const logo = document.querySelector('img[title="ACME"]') as HTMLImageElement;
        expect(logo).toBeTruthy();
        expect(logo.getAttribute("src")).toContain("/logo/ACME");
        // The logo is full-bleed in its 128px slot: rounded corners sit on
        // the img itself (the 70% inset only made sense for the old circle clip).
        expect((logo.parentElement as HTMLElement).style.width).toBe("128px");
        expect(parseFloat(logo.style.width)).toBe(128);
        // The logo itself opens the stock page in a new tab.
        expect(screen.getByRole("link", { name: /open acme stock page/i }).getAttribute("target")).toBe("_blank");

        // The verdict word is the page's headline — the h1, and big.
        const h1 = screen.getByRole("heading", { level: 1 });
        expect(h1.textContent).toContain("Fair");
        expect(parseFloat(getComputedStyle(h1).fontSize)).toBeGreaterThan(40);
        // No "Verdict" label over the word, no identity line under it.
        expect(screen.queryByText("Verdict")).toBeNull();
        expect(screen.queryByText(/ACME ·/)).toBeNull();

        // What the identity line used to carry is in the metadata card:
        // the date (Started), the duration, the ticker — each shown once.
        expect(screen.getByText("Started")).toBeTruthy();
        expect(screen.getByText("42s")).toBeTruthy();
        expect(screen.getByText("ACME")).toBeTruthy();
    });

    it("failed harness run: says why it failed, points at Settings keys, offers retry", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            status: "failed",
            error: "401 Unauthorized: no provider key",
            report_document: { symbol: "ACME", sections: [] },
        });
        render(wrap(<AnalysisResult />));

        expect(await screen.findByText("401 Unauthorized: no provider key")).toBeTruthy();
        expect(screen.getByRole("link", { name: /settings → model providers/i })).toBeTruthy();
        expect(screen.getByRole("button", { name: /^retry$/i })).toBeTruthy();
    });

    it("completed run with only a data-source note: no warning chip, note lives on run info", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            report_document: { symbol: "ACME", verdict: "Fair", sections: [] },
            error: "unavailable data sources: tradingview — the run continued without them",
        });
        render(wrap(<AnalysisResult />));
        await screen.findByTestId("report-doc");

        // The report shipped — an unavailable source never earns the chip.
        expect(screen.queryByRole("button", { name: /report incomplete/i })).toBeNull();

        // It still surfaces, quietly, in the sidebar's Run notes.
        expect(await screen.findByText("Run notes")).toBeTruthy();
        expect(screen.getByText(/unavailable data sources: tradingview/)).toBeTruthy();
    });

    it("completed run with open todos keeps the Report incomplete chip", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            report_document: { symbol: "ACME", verdict: "Fair", sections: [] },
            error: "run ended before the plan was finished — 1 of 7 todo(s) still open, 3 section(s) written — Write the report sections",
        });
        render(wrap(<AnalysisResult />));
        await screen.findByTestId("report-doc");

        expect(screen.getByRole("button", { name: /report incomplete/i })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /report incomplete/i }));
        expect(await screen.findByText(/1 of 7 todo\(s\) still open/)).toBeTruthy();
    });

    it("running run: live feed on the right, kill switch armed only while live", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            status: "running",
        });
        render(wrap(<AnalysisResult />));

        // The report is not reachable mid-run; the live feed fills the right.
        expect(screen.queryByTestId("report-doc")).toBeNull();
        expect(screen.queryByRole("tab")).toBeNull();
        const stop = await screen.findByRole("button", { name: /stop the run/i });

        vi.mocked(AnalysisService.cancelAnalysis).mockResolvedValue({ canceled: true });
        fireEvent.click(stop);
        await vi.waitFor(() => expect(vi.mocked(AnalysisService.cancelAnalysis)).toHaveBeenCalledWith("r1"));
    });

    it("terminal run: no kill switch; a canceled run says Run stopped", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            status: "canceled",
            error: "Canceled by the user.",
            report: { markdown: "# Partial" },
            report_document: { symbol: "ACME", verdict: "Fair", sections: [] },
        });
        render(wrap(<AnalysisResult />));
        await screen.findByTestId("report-doc");

        expect(screen.queryByRole("button", { name: /stop the run/i })).toBeNull();
        expect(screen.getByRole("button", { name: /run stopped/i })).toBeTruthy();
        expect(screen.queryByRole("button", { name: /report incomplete/i })).toBeNull();
        // The cause is on the page, not behind the chip.
        expect(screen.getByText(/canceled by the user/i)).toBeTruthy();
        expect(screen.getByText(/the run was stopped — the report below is what had been written/i)).toBeTruthy();
    });
});
