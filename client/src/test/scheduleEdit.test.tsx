/**
 * Editing a schedule reopens the job it was created from: the stored cadence
 * and run settings load back into the dialog, and saving PATCHes that job
 * rather than creating a second one. `draftFromSpec` is the parser doing the
 * loading, so it carries the direct cases too.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AgentService, AnalysisService, type AgentCardSummary, type CronJobRow } from "@/db";
import { draftFromSpec } from "@/components/schedule/ScheduleFields";
import ScheduledAgents from "@/pages/console/ScheduledAgents";

beforeAll(() => {
    if (!window.matchMedia) {
        Object.defineProperty(window, "matchMedia", {
            writable: true,
            value: (q: string) => ({
                matches: false,
                media: q,
                onchange: null,
                addListener: () => {},
                removeListener: () => {},
                addEventListener: () => {},
                removeEventListener: () => {},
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

const card = (id: string, name: string): AgentCardSummary => ({
    id,
    name,
    type: "sector-analyst",
    icon: "",
    skills: [],
    llm: "default_llm",
    instructions: "",
    tools: [],
    max_rpm: 60,
    max_retry_limit: 3,
    subagents: [],
    allow_code_execution: true,
    permissions: [],
    todo_list: false,
    built_in: true,
});

const job: CronJobRow = {
    id: "job-1",
    user_id: "local",
    enabled: true,
    schedule: { kind: "cron", expression: "30 14 * * 1,4", timezone: "UTC" },
    payload: {
        kind: "agentTurn",
        symbol: "PVRINOX",
        share_name: "PVRINOX Ltd",
        source: "NSE",
        agent_id: "minervini-agent",
        model: "gpt-4o",
        max_steps: 12,
    },
    state: {
        nextRunAtMs: Date.now() + 3_600_000,
        runningAtMs: null,
        lastRunAtMs: null,
        lastRunId: null,
        lastStatus: "OK",
        lastError: null,
        lastDurationMs: 1_000,
        consecutiveErrors: 0,
    },
    created_at: "2026-12-09T20:05:16.758Z",
};

/** Radix menus open on pointerdown, not click. */
const press = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { button: 0 });
    fireEvent.click(el);
};

describe("draftFromSpec", () => {
    it("reads each stored shape back into the preset that wrote it", () => {
        expect(draftFromSpec({ kind: "every", intervalMs: 86_400_000 })).toEqual({ freq: "every", everyN: 1, everyUnit: "days" });
        expect(draftFromSpec({ kind: "cron", expression: "0 9 * * 1-5" })).toEqual({ freq: "trading", atTime: "09:00" });
        expect(draftFromSpec({ kind: "cron", expression: "30 14 * * 1,4" })).toEqual({ freq: "weekly", atTime: "14:30", weekdays: [1, 4] });
        expect(draftFromSpec({ kind: "cron", expression: "15 6 3 * *" })).toEqual({ freq: "monthly", atTime: "06:15", monthDay: 3 });
        expect(draftFromSpec({ kind: "cron", expression: "*/15 * * * *" })).toEqual({ freq: "cron", cronExpr: "*/15 * * * *" });
        expect(draftFromSpec({ kind: "at", atMs: Date.UTC(2026, 5, 1, 9, 30) }).freq).toBe("once");
    });
});

describe("editing a schedule", () => {
    beforeEach(() => {
        vi.spyOn(AgentService, "list").mockResolvedValue([
            card("bottleneck-hunter-agent", "Bottleneck Hunter Agent"),
            card("minervini-agent", "Minervini Agent"),
        ]);
        vi.spyOn(AnalysisService, "listCronJobs").mockResolvedValue([job]);
        vi.spyOn(AnalysisService, "getAvailableModels").mockResolvedValue(["gpt-4o"]);
        vi.spyOn(AnalysisService, "updateCronJob").mockResolvedValue(job);
        vi.spyOn(AnalysisService, "createCronJob").mockResolvedValue(job);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("reopens the job's cadence and settings, and saves them back", async () => {
        render(
            <MemoryRouter>
                <ScheduledAgents />
            </MemoryRouter>,
        );

        press(await screen.findByRole("button", { name: /schedule actions for minervini agent/i }));
        const menu = await screen.findByRole("menu");
        fireEvent.click(within(menu).getByRole("menuitem", { name: /edit schedule/i }));

        // The stored cadence, not the create default ("Every weekday at 9:00").
        expect(await screen.findByTestId("schedule-dialog")).toBeTruthy();
        expect(screen.getByTestId("schedule-preview").textContent).toBe("Monday, Thursday at 2:30 PM");
        // The payload's own entity and model.
        expect(screen.getByText("PVRINOX Ltd")).toBeTruthy();

        fireEvent.click(screen.getByTestId("schedule-save"));

        await waitFor(() =>
            expect(AnalysisService.updateCronJob).toHaveBeenCalledWith("job-1", {
                schedule: { kind: "cron", expression: "30 14 * * 1,4", timezone: expect.any(String) },
                payload: expect.objectContaining({
                    kind: "agentTurn",
                    symbol: "PVRINOX",
                    share_name: "PVRINOX Ltd",
                    source: "NSE",
                    agent_id: "minervini-agent",
                    model: "gpt-4o",
                    max_steps: 12,
                }),
            }),
        );
        expect(AnalysisService.createCronJob).not.toHaveBeenCalled();
        // The full ScheduledAgents page mounts behind this dialog — the same
        // load-sensitive mount the home tests already give 30s.
    }, 30000);
});
