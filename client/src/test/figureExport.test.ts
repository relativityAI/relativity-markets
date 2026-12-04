import { describe, expect, it } from "vitest";
import { composeFigure } from "@/lib/figureExport";

const plot =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1040 520" width="1040" height="520"><text>plot</text></svg>';

describe("figure export composition", () => {
  it("composes the whole figure: light bg, Fig. N + title, measure, nested plot, caption, source", () => {
    const { body, w, h } = composeFigure(plot, {
      figN: 3,
      title: "Cloud margins beat the street estimate",
      measure: "trailing 12m",
      caption: "Operating margin versus consensus.",
      source: "Company filings",
    });
    expect(body).toContain('fill="#FAFAF9"'); // opaque light canvas
    expect(body).toContain("Fig. 3 Cloud margins beat the street estimate");
    expect(body).toContain("TRAILING 12M"); // measure uppercased
    expect(body).toContain('<svg x="0" y="'); // plot rides as a nested svg
    expect(body).toContain("Source: Company filings");
    expect(w).toBe(1040);
    expect(h).toBeGreaterThan(520); // taller than the plot alone
  });

  it("wraps long titles to 3 lines and ellipsizes the rest", () => {
    const { body } = composeFigure(plot, { title: "word ".repeat(120) });
    expect((body.match(/font-size:26px/g) || []).length).toBeLessThanOrEqual(3);
    expect(body).toContain("…");
  });

  it("escapes XML specials in context text and stands alone with no context", () => {
    expect(composeFigure(plot, { title: "A & B <C>" }).body).toContain("A &amp; B &lt;C&gt;");
    expect(composeFigure(plot).body).toContain("<text>plot</text>"); // no head, plot intact
  });
});
