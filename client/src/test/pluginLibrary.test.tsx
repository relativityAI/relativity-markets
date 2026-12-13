/**
 * Plugins page — one denormalized table of every skill across every plugin:
 * plugin identity on each row, origin badge, flags, last update, and source
 * icons (the skill's own upstream file link for GitHub repos).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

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
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

vi.mock("@/db", () => {
  const builtIn = {
    id: "dyp-ask",
    name: "Dyp Ask",
    description: "AI Berkshire skill: 段永平问答：以他的方式思考.",
    category: "fundamentals",
    source_url: "https://github.com/xbtlin/ai-berkshire/blob/main/skills/dyp-ask.md",
    plugin: {
      id: "ai-berkshire",
      display_name: "AI Berkshire",
      origin: "relativity",
      verified: 1,
      country: null,
      avatar: null,
      version_date: "2026-11-27",
      sources: [{ label: "github.com/xbtlin/ai-berkshire", url: "https://github.com/xbtlin/ai-berkshire" }],
      install_source: null,
      updated_at: "2026-11-27T00:00:00.000Z",
    },
  };
  const custom = {
    id: "my-skill",
    name: "My Skill",
    description: "A custom skill with a description long enough to fade out in the table cell.",
    category: "custom",
    source_url: null,
    plugin: {
      id: "my-skills",
      display_name: "My Skills",
      origin: "custom",
      verified: 0,
      country: "IN",
      avatar: null,
      version_date: null,
      sources: [],
      install_source: "https://github.com/someone/else",
      updated_at: "2026-11-28T10:00:00.000Z",
    },
  };
  return {
    PluginService: {
      listSkills: vi.fn(async () => [builtIn, custom]),
      hub: vi.fn(async () => ({ generatedAt: null, syncedAt: null, skills: 0, error: null })),
      importUrl: vi.fn(async () => ({ id: "x", display_name: "X" })),
      importZip: vi.fn(async () => ({ id: "x", display_name: "X" })),
    },
  };
});

import PluginLibrary from "@/pages/console/PluginLibrary";

const renderPage = () =>
  render(
    <MemoryRouter>
      <PluginLibrary />
    </MemoryRouter>,
  );

describe("Plugins — one skills table", () => {
  it("renders every skill denormalized with type, flags, update date and sources", async () => {
    renderPage();
    await screen.findByText("Dyp Ask");

    expect(screen.getByText("AI Berkshire")).toBeTruthy();
    expect(screen.getByText("My Skills")).toBeTruthy();
    expect(screen.getAllByText("Built-in").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Custom").length).toBeGreaterThan(0);
    // A skill name opens that skill in place (never a new tab).
    const nameLinks = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(nameLinks).toContain("/workspace/knowledge/ai-berkshire/dyp-ask");
    expect(document.querySelector('a[href="/workspace/knowledge/ai-berkshire/dyp-ask"]')?.getAttribute("target")).toBeNull();
    // Last updated: manifest date when present, else the row's updated_at day.
    expect(screen.getByText("2026-11-27")).toBeTruthy();
    expect(screen.getByText("2026-11-28")).toBeTruthy();

    // Source icons: the skill's own blob link wins over the repo-level source;
    // the custom skill falls back to its install source (a plain web link).
    const links = screen.getAllByLabelText(/^Source:/).map((a) => a.getAttribute("href"));
    expect(links.some((h) => h === "https://github.com/xbtlin/ai-berkshire/blob/main/skills/dyp-ask.md")).toBe(true);
    expect(links).toContain("https://github.com/someone/else");
    // One icon per repo — the ai-berkshire repo link doesn't duplicate.
    expect(links.filter((h) => h?.startsWith("https://github.com/xbtlin/ai-berkshire")).length).toBe(1);
  });

  it("filters the table by search text and origin chip", async () => {
    renderPage();
    await screen.findByText("Dyp Ask");

    await userEvent.type(screen.getByTestId("plugin-search"), "dyp");
    expect(screen.getByText("Dyp Ask")).toBeTruthy();
    expect(screen.queryByText("My Skill")).toBeNull();

    await userEvent.clear(screen.getByTestId("plugin-search"));
    await userEvent.click(screen.getByTestId("plugin-filter-custom"));
    expect(screen.queryByText("Dyp Ask")).toBeNull();
    expect(screen.getByText("My Skill")).toBeTruthy();
  });
});
