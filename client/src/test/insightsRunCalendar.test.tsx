/**
 * The insights calendar is always on and answers "how often": twelve
 * weeks of day cells shaded in bands by how many runs landed on each day
 * (0 / 1-3 / 4-10 / 11-14 / 15+, an accent ramp, never a verdict colour),
 * a hover that names the exact run count and the unique stocks behind
 * it, a runs-per-day legend — plus the note that explains the empty
 * scaffold to a reader with no runs at all.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { RunCalendar } from "@/pages/console/AgentDetail";
import type { AgentInsightPoint } from "@/db";

const point = (daysAgo: number, verdict: string, symbol?: string): AgentInsightPoint & { symbol?: string } => ({
    date: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    verdict,
    symbol,
});

/** The day cells — the grid inside the labelled calendar, legend excluded. */
const dayCells = (container: HTMLElement) =>
    [...container.querySelectorAll("div.grid > span")];

describe("insights calendar", () => {
    it("scaffolds twelve weeks and the banded runs-per-day legend when there are no runs", () => {
        const { container } = render(
            <RunCalendar note="No runs yet — verdicts land here the day the agent runs." />,
        );
        const grid = screen.getByRole("img");
        expect(grid.getAttribute("aria-label")).toContain("no runs yet");
        expect(
            screen.getByText("No runs yet — verdicts land here the day the agent runs."),
        ).toBeTruthy();
        expect(screen.getByText("Runs per day")).toBeTruthy();
        for (const label of ["0", "1-3", "4-10", "11-14", "15+"]) {
            expect(screen.getByText(label)).toBeTruthy();
        }
        // Twelve weeks × seven days of day cells behind the label.
        expect(dayCells(container).length).toBe(84);
    });

    it("bands cells by run count and hovers the exact runs and unique stocks", () => {
        const { container } = render(
            <RunCalendar
                points={[
                    // Four runs across three stocks on day three — AAA
                    // twice — one run on day two. Verdict words only feed
                    // the plot; the calendar counts runs.
                    point(3, "Good", "AAA"),
                    point(3, "Poor", "BBB"),
                    point(3, "Fair", "CCC"),
                    point(3, "Good", "AAA"),
                    point(2, "Poor", "AAA"),
                ]}
            />,
        );
        const grid = screen.getByRole("img");
        expect(grid.getAttribute("aria-label")).toContain("2 days with runs");
        // With runs on the board the cells speak — no "no runs" note.
        expect(screen.queryByText(/No runs yet/)).toBeNull();

        const cells = dayCells(container);
        const busy = cells.find((c) => (c.getAttribute("title") || "").includes("4 runs"));
        const single = cells.find((c) => (c.getAttribute("title") || "").includes("1 run"));
        // The hover names the exact count and the distinct stocks behind it.
        expect(busy?.getAttribute("title")).toContain("3 stocks");
        expect(single?.getAttribute("title")).toContain("1 stock");
        // Banded accent shading, not a verdict colour: 4 runs sits in the
        // 4-10 band, 1 run in the 1-3 band.
        expect((busy!.getAttribute("style") || "").includes("50%")).toBe(true);
        expect((single!.getAttribute("style") || "").includes("25%")).toBe(true);
        // Days with no run still explain themselves on hover.
        expect(cells.some((c) => (c.getAttribute("title") || "").includes("no runs"))).toBe(true);
    });
});
