import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";

vi.mock("@/db", () => ({
    AnalysisService: { readAnalysis: vi.fn(), cancelAnalysis: vi.fn() },
    API_BASE: "/api",
}));
vi.mock("@/lib/skillLibrary", () => ({
    useSkillLibrary: () => ({ library: [] }),
}));
vi.mock("../components/shared/AgentActivity", () => ({ default: () => null }));
vi.mock("@/components/report/ReportDocumentRenderer", () => ({
    ReportDocumentRenderer: () => <div data-testid="report-doc" />,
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

async function expectRunInfoHasDuration() {
    fireEvent.click(screen.getByRole("tab", { name: /run info/i }));
    expect(await screen.findByText("Duration")).toBeTruthy();
    expect(screen.getByText("42s")).toBeTruthy();
}

describe("AnalysisResult navbar", () => {
    beforeEach(() => vi.clearAllMocks());

    it("legacy run: back link, pill tabs and download share one line", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({ ...baseRun });
        render(wrap(<AnalysisResult />));
        expect(await screen.findByText("Acme Ltd")).toBeTruthy();

        expect(screen.getByRole("link", { name: /back to runs/i })).toBeTruthy();
        for (const label of ["Report", "Reasoning", "Run Info"]) {
            expect(screen.getByRole("tab", { name: new RegExp(`^${label}`, "i") })).toBeTruthy();
        }
        expect(screen.getByRole("button", { name: /download as pdf/i })).toBeTruthy();

        // Selected tab is wired to the pill state (variant="subtle" tints it).
        expect(screen.getByRole("tab", { name: /^report/i }).getAttribute("aria-selected")).toBe("true");
        expect(screen.getByRole("tab", { name: /^reasoning/i }).getAttribute("aria-selected")).toBe("false");

        // Metadata lives on the Run Info tab, not under the report.
        await expectRunInfoHasDuration();
    });

    it("harness run: report / agent workspace / run info on one line", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            report_document: { symbol: "ACME", sections: [] },
        });
        render(wrap(<AnalysisResult />));
        expect(await screen.findByTestId("report-doc")).toBeTruthy();

        expect(screen.getByRole("link", { name: /back to runs/i })).toBeTruthy();
        for (const label of ["Report", "Agent Workspace", "Run Info"]) {
            expect(screen.getByRole("tab", { name: new RegExp(`^${label}`, "i") })).toBeTruthy();
        }
        expect(screen.getByRole("button", { name: /download as pdf/i })).toBeTruthy();

        await expectRunInfoHasDuration();
    });

    it("harness run: big logo, identity line and verdict lead the report", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            source: "SEC",
            report_document: { symbol: "ACME", verdict: "Fair", sections: [] },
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

        // One identity line above the logo: ticker · full name · run date · duration.
        const identity = screen.getByRole("heading");
        expect(identity.textContent).toContain("ACME");
        expect(identity.textContent).toContain("Acme Ltd");
        expect(identity.textContent).toMatch(/Ran \d{1,2} \w{3} \d{4}/);
        expect(identity.textContent).toContain("42s");
        // Name link opens the stock page in a new tab.
        expect(screen.getByRole("link", { name: /Acme Ltd/i }).getAttribute("target")).toBe("_blank");
        // No ticker beside the name, no "Verdict" label.
        expect(screen.queryByText("Verdict")).toBeNull();
        expect(parseFloat(getComputedStyle(screen.getByText("Fair")).fontSize)).toBeGreaterThan(40);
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
        expect(screen.getByText(/check settings → api keys/i)).toBeTruthy();
        expect(screen.getByRole("button", { name: /^retry$/i })).toBeTruthy();
    });

    it("completed run with only a data-source note: no warning chip, note lives on run info", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            report_document: { symbol: "ACME", verdict: "Fair", sections: [] },
            error: "unavailable data sources: searxng — the run continued without them",
        });
        render(wrap(<AnalysisResult />));
        await screen.findByTestId("report-doc");

        // The report shipped — an unavailable source never earns the chip.
        expect(screen.queryByRole("button", { name: /report incomplete/i })).toBeNull();

        // It still surfaces, quietly, on the Run info tab.
        fireEvent.click(screen.getByRole("tab", { name: /run info/i }));
        expect(await screen.findByText("Run notes")).toBeTruthy();
        expect(screen.getByText(/unavailable data sources: searxng/)).toBeTruthy();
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

    it("running run: kill switch on the agent workspace, armed only while live", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            status: "running",
        });
        render(wrap(<AnalysisResult />));

        // Workspace-first while running — the stop control lives there.
        expect(await screen.findByRole("tab", { name: /agent workspace/i })).toBeTruthy();
        expect(screen.queryByRole("tab", { name: /^report/i })).toBeNull();
        const stop = screen.getByRole("button", { name: /stop the analysis/i });

        vi.mocked(AnalysisService.cancelAnalysis).mockResolvedValue({ canceled: true });
        fireEvent.click(stop);
        await vi.waitFor(() => expect(vi.mocked(AnalysisService.cancelAnalysis)).toHaveBeenCalledWith("r1"));
    });

    it("terminal run: no kill switch; a canceled run says Run stopped", async () => {
        vi.mocked(AnalysisService.readAnalysis).mockResolvedValue({
            ...baseRun,
            status: "canceled",
            error: "Canceled by the user.",
            report_document: { symbol: "ACME", verdict: "Fair", sections: [] },
        });
        render(wrap(<AnalysisResult />));
        await screen.findByTestId("report-doc");

        expect(screen.queryByRole("button", { name: /stop the analysis/i })).toBeNull();
        expect(screen.getByRole("button", { name: /run stopped/i })).toBeTruthy();
        expect(screen.queryByRole("button", { name: /report incomplete/i })).toBeNull();
        // The cause is on the page, not behind the chip.
        expect(screen.getByText(/canceled by the user/i)).toBeTruthy();
        expect(screen.getByText(/the run was stopped — the report below is what had been written/i)).toBeTruthy();
    });
});
