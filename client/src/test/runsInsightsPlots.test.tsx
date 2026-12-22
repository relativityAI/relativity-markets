/**
 * The insights tab draws an overview calendar plus five nivo plots — a
 * line, bars, a swarm and a treemap — none of which has live data in a
 * test DOM, so this hands the section a period of synthetic runs and
 * asserts each plot puts its marks on the page (and that an empty period
 * still says so).
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import RunsInsights from "@/components/RunsInsights";

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const run = (over: Record<string, unknown>) => ({
    id: Math.random().toString(36).slice(2),
    created_at: ago(1),
    status: "completed",
    duration: 90,
    model: "gpt-4o",
    ...over,
});

const SCORED_RUNS = 3; // PVRINOX ×2 and RKFORGE carry a total_score

const RUNS = [
    run({ symbol: "PVRINOX", share_name: "PVR Inox", total_score: 82, agent_name: "Technicals" }),
    run({ symbol: "PVRINOX", share_name: "PVR Inox", total_score: 64, agent_name: "Technicals" }),
    run({ symbol: "RKFORGE", share_name: "RK Forge", total_score: 38, agent_name: "Value" }),
    run({ symbol: "ACUTAAS", share_name: "Acutaas", status: "failed", agent_name: "Value" }),
    run({ symbol: "TDPOWERSYS", share_name: "TD Power", status: "running", model: "claude-4", agent_name: "Technicals" }),
];

describe("RunsInsights plots", () => {
    it("draws every plot for a period that has runs", () => {
        const { container } = render(
            <RunsInsights runs={RUNS} labelPlugin={(a: any) => String(a.agent_name || "—")} />
        );

        // The overview calendar: the chosen year, one cell a day, whole weeks wide.
        const calendar = container.querySelector('div[aria-label^="Calendar of"]');
        expect(calendar).toBeTruthy();
        const cells = [...calendar!.querySelectorAll("rect")];
        // Jan 1 → today of the current year, so at least the days so far.
        const daysSoFar =
            Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 1).getTime()) / 86_400_000) + 1;
        expect(cells.length).toBeGreaterThanOrEqual(daysSoFar);
        // The headline numbers the calendar sits beside.
        const summary = container.querySelector('[data-testid="insights-summary"]');
        expect(summary).toBeTruthy();
        expect(summary!.textContent).toContain("5 runs");
        expect(summary!.textContent).toContain("4 stocks covered");

        // Runs over time.
        expect(container.querySelector('svg[aria-label$="days"]')).toBeTruthy();
        expect(container.querySelector('svg[aria-label^="Runs per stock"]')).toBeTruthy();
        // The count rides just above its own bar, never inside one.
        const barSvg = container.querySelector('svg[aria-label^="Runs per stock"]')!;
        const barCounts = [...barSvg.querySelectorAll("text")].filter(
            (t) => !t.getAttribute("transform"),
        );
        expect(barCounts.length).toBeGreaterThanOrEqual(4);
        for (const t of barCounts) expect(t.getAttribute("y")).toBe("-12");

        // Every scored run as one dot on the score axis.
        const swarm = container.querySelector('div[aria-label^="Scores per agent"]');
        expect(swarm).toBeTruthy();
        expect(swarm!.querySelectorAll("circle").length).toBe(SCORED_RUNS);

        // Model share as blocks.
        const treemap = container.querySelector('svg[aria-label^="Runs per model"]');
        expect(treemap).toBeTruthy();
        expect(treemap!.querySelectorAll("rect").length).toBeGreaterThan(1);
        // Six charts plus their springs are slow under jsdom's fake layout.
    }, 30_000);

    it("says so instead of plotting when the period is empty", () => {
        const { container } = render(<RunsInsights runs={[]} labelPlugin={() => "—"} />);
        expect(screen.getAllByText("Not enough data yet.").length).toBeGreaterThan(0);
        // No chart marks at all — only the empty-state glyph.
        expect(container.querySelector("svg[aria-label]")).toBeNull();
    });
});
