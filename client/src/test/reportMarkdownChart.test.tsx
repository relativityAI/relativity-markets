import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { ReportMarkdown } from "@/components/report/ReportMarkdown";

/**
 * Fenced ```chart blocks render as figure-kit figures — the old Almanac
 * design with the hover layer baked into the SVG — not as raw code.
 */
describe("ReportMarkdown chart blocks", () => {
  it("renders a chart fence as a framed figure-kit SVG with the hover layer", () => {
    const md = [
      "## Story",
      "",
      "```chart",
      JSON.stringify({
        title: "Close price",
        measure: "USD",
        caption: "It rose.",
        spec: {
          kind: "line",
          series: [{ label: "close", points: [{ t: 1_764_000_000, v: 655.2 }, { t: 1_764_086_400, v: 661.4 }, { t: 1_764_172_800, v: 658.9 }] }],
        },
      }),
      "```",
    ].join("\n");
    const { container, getByText } = render(<ReportMarkdown markdown={md} />);
    // Framed like the old figures: title chrome, the SVG body, the caption.
    expect(getByText("Close price")).toBeTruthy();
    expect(getByText("It rose.")).toBeTruthy();
    const body = container.querySelector(".fig-body");
    expect(body?.querySelector("svg")).toBeTruthy();
    // Hover layer is baked into the SVG (crosshair segments + readout CSS).
    expect(body?.querySelector("svg .fig-seg")).toBeTruthy();
    expect(body?.querySelector("svg style")?.textContent).toContain("fig-ro");
    // A plain fence still renders as code, not a figure.
    const { container: c2 } = render(<ReportMarkdown markdown={"```\nplain\n```"} />);
    expect(c2.querySelector(".fig-body")).toBeNull();
  });

  it("renders a bad chart fence as a visible skip note, not a crash", () => {
    const { getByText, container } = render(<ReportMarkdown markdown={"```chart\n{ broken\n```"} />);
    expect(getByText(/Unreadable chart block/)).toBeTruthy();
    expect(container.querySelector("svg")).toBeNull();
  });

  it("survives a parseable spec with malformed pieces (series missing points)", () => {
    const md = [
      "```chart",
      JSON.stringify({ title: "Broken series", spec: { kind: "line", series: [{ label: "no points" }, { label: "ok", points: [{ t: 1, v: 2 }, { t: 2, v: 3 }] }] } }),
      "```",
    ].join("\n");
    const { container, getByText } = render(<ReportMarkdown markdown={md} />);
    // The good series still draws; the malformed one is dropped, nothing throws.
    expect(getByText("Broken series")).toBeTruthy();
    expect(container.querySelector(".fig-body svg")).toBeTruthy();
  });
});
