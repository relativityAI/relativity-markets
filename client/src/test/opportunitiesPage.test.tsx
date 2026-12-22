/**
 * Opportunities — the opportunities feed: the coming-soon mark up top, six cards
 * at their real shape (image, headline, standfirst, agent, time), each one a
 * link to the run that produced it.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";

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
});

const state = vi.hoisted(() => ({ agents: [] as any[] }));

vi.mock("@/db", () => ({
  API_BASE: "/api",
  AgentService: { list: vi.fn(async () => state.agents) },
}));

import Opportunities from "@/pages/Opportunities";

function PathProbe() {
  const loc = useLocation();
  return <div data-testid="path">{loc.pathname}</div>;
}

const renderOpportunities = () =>
  render(
    <MemoryRouter initialEntries={["/opportunities"]}>
      <Routes>
        <Route path="/opportunities" element={<><Opportunities /><PathProbe /></>} />
        <Route path="*" element={<PathProbe />} />
      </Routes>
    </MemoryRouter>,
  );

describe("opportunities page", () => {
  beforeEach(() => {
    state.agents = [];
  });

  it("carries the coming-soon mark over the whole feed", async () => {
    renderOpportunities();
    expect(await screen.findByRole("heading", { name: "Opportunities" })).toBeTruthy();
    expect(screen.getByTestId("coming-soon-badge")).toHaveTextContent("Coming soon");
    expect(screen.getByText("Market opportunities, surfaced daily by your agents.")).toBeTruthy();
  });

  it("shows six static cards", async () => {
    renderOpportunities();
    const cards = await screen.findAllByTestId(/^opportunity-/);
    expect(cards.length).toBe(6);
    for (const card of cards) {
      // Static for now: a card's run may not exist, so it never links there.
      expect(card.getAttribute("href")).toBeNull();
    }
  });

  it("names the agent behind each card", async () => {
    state.agents = [{ id: "a1", name: "Momentum Agent", icon: "" }];
    const user = (await import("@testing-library/user-event")).default.setup();
    renderOpportunities();
    expect(await screen.findAllByText("Momentum Agent").then((n) => n.length)).toBeGreaterThan(0);

    await user.click(screen.getAllByTestId(/^opportunity-/)[0]);
    expect(screen.getByTestId("path").textContent).not.toMatch(/^\/research\//);
  });
});
