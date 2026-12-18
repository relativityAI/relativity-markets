/**
 * A schedule row names the agent its payload actually rides. A legacy id
 * (`warren-buffett`) matches no card this build ships; the row must spell
 * that id out rather than borrow the first card's name — the old
 * `agents[0]` fallback filed every orphan under Bottleneck Hunter on the
 * Schedule tab while that agent's own page (which filters on `agent_id`)
 * honestly showed none.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AgentService, AnalysisService, type AgentCardSummary, type CronJobRow } from "@/db";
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

const job = (id: string, agentId: string, symbol: string): CronJobRow => ({
    id,
    user_id: "local",
    enabled: true,
    schedule: { kind: "every", intervalMs: 86_400_000 },
    payload: { kind: "agentTurn", symbol, source: "NSE", agent_id: agentId },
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
});

describe("schedule agent attribution", () => {
    beforeEach(() => {
        // Shipped cards come back alphabetical, so Bottleneck Hunter Agent is
        // the first one the old fallback reached for.
        vi.spyOn(AgentService, "list").mockResolvedValue([
            card("bottleneck-hunter-agent", "Bottleneck Hunter Agent"),
            card("minervini-agent", "Minervini Agent"),
        ]);
        vi.spyOn(AnalysisService, "listCronJobs").mockResolvedValue([
            job("job-orphan", "warren-buffett", "PVRINOX"),
            job("job-known", "minervini-agent", "RKFORGE"),
        ]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("spells out a payload id no card answers to", async () => {
        render(
            <MemoryRouter>
                <ScheduledAgents />
            </MemoryRouter>,
        );
        expect(await screen.findByText("Warren buffett")).toBeTruthy();
        expect(screen.queryByText("Bottleneck Hunter Agent")).toBeNull();
    });

    it("keeps a payload that names a card on that card", async () => {
        render(
            <MemoryRouter>
                <ScheduledAgents />
            </MemoryRouter>,
        );
        // One row rides the shipped card; the other is the orphan above.
        expect(await screen.findByText("Minervini Agent")).toBeTruthy();
        expect(screen.getAllByRole("listitem").length).toBe(2);
    });
});
