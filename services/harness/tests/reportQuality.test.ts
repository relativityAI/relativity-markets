/**
 * The report quality gate + fix-in-place replace + candle rendering —
 * the schema-is-the-quality-bar contract (run 3fc8a093 shipped a literal
 * "Citation test — Placeholder" section and a 264K-char SVG; never again).
 */
import { describe, expect, it } from "vitest";
import { ReportCanvas } from "../report/canvas.js";
import { reportWriteTool } from "../tools/report-write.js";
import { renderFigure } from "../report/figure-kit.js";
import { downsamplePoints } from "../report/figure-kit.js";
import { extractSources } from "../report/sources.js";
import type { TraceEvent } from "../types.js";

const ledger = extractSources([
  {
    type: "tool_result",
    tool: "web_read",
    toolCallId: "a",
    status: "ok",
    result: "Title: Tips Music results\nURL: https://finance.yahoo.com/quote/TIPSMUSIC.NS/\nBody.",
    durationMs: 10,
  },
] as TraceEvent[]);

const goodChart = {
  type: "chart",
  title: "Price structure",
  caption: "Daily candles with the 50-day average",
  measure: "₹",
  spec: { kind: "candle", series: [{ label: "TIPSMUSIC.NS", points: [{ t: 1, v: 10, o: 9, h: 11, l: 8.5 }, { t: 2, v: 10.4, o: 10, h: 10.8, l: 9.9 }] }] },
  // citations appended by the tool from the ledger
};

describe("report_write quality gate", () => {
  it("rejects a placeholder section and says why", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    const tool = reportWriteTool({ canvas, sources: () => ledger });
    const res = (await tool.invoke({
      title: "Test",
      sections: [{ heading: { level: 2, text: "Citation test", tagline: "Placeholder" }, blocks: [{ type: "text", level: 1, text: "Test citation retention." }] }],
    })) as Record<string, unknown>;
    expect(canvas.sectionCount()).toBe(0);
    expect(String(res.error)).toContain("placeholder");
    expect((res.rejected as string[]).join(" ")).toContain("Citation test");
  });

  it("auto-repairs a chart with no caption and a plot section with no citations", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    const tool = reportWriteTool({ canvas, sources: () => ledger });
    const res = (await tool.invoke({
      title: "Price",
      sections: [
        {
          heading: { level: 2, text: "Price", tagline: "Up" },
          blocks: [{ ...goodChart, caption: "" }, { ...goodChart, title: "No citations after me" }],
        },
      ],
    })) as Record<string, unknown>;
    // The section LANDS — formatting is repaired, not thrown away (the
    // pre-salvage behavior dropped it and the run shipped one section short).
    expect(res.added).toBe(1);
    expect(canvas.sectionCount()).toBe(1);
    expect((res.autoFixed as string[]).join(" | ")).toContain("caption");
    const blocks = canvas.document().sections[0].blocks as { type: string; caption?: string }[];
    expect(blocks.filter((b) => b.type === "chart").every((b) => (b.caption ?? "").trim())).toBe(true);
    expect(blocks[blocks.length - 1].type).toBe("citations");
  });

  it("fix-in-place: replace swaps an existing section instead of appending", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    const tool = reportWriteTool({ canvas, sources: () => ledger });
    const section = { heading: { level: 2, text: "Verdict", tagline: "Fair" }, blocks: [{ type: "text", level: 1, text: "Market cap is ₹98,905 crore." }] };
    await tool.invoke({ title: "Verdict", sections: [section] });
    expect(canvas.sectionCount()).toBe(1);
    const res = (await tool.invoke({
      title: "Verdict",
      replace: "Verdict",
      sections: [{ heading: { level: 2, text: "Verdict", tagline: "Fair" }, blocks: [{ type: "text", level: 1, text: "Market cap is ₹9,890 crore." }] }],
    })) as Record<string, unknown>;
    expect(res.replaced).toBe("Verdict");
    expect(canvas.sectionCount()).toBe(1);
    const doc = canvas.document();
    expect(JSON.stringify(doc.sections[0].blocks)).toContain("₹9,890 crore");
    expect(JSON.stringify(doc.sections[0].blocks)).not.toContain("98,905");
  });

  it("replace on a missing heading names the available sections", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    const tool = reportWriteTool({ canvas, sources: () => ledger });
    await tool.invoke({
      title: "A",
      sections: [{ heading: { level: 2, text: "Valuation", tagline: "Rich" }, blocks: [{ type: "text", level: 1, text: "P/E 43.8." }] }],
    });
    const res = (await tool.invoke({
      title: "B",
      replace: "Valuationn",
      sections: [{ heading: { level: 2, text: "Other", tagline: "x" }, blocks: [{ type: "text", level: 1, text: "y." }] }],
    })) as Record<string, unknown>;
    expect(String(res.error)).toContain('"Valuation"');
  });

  it("salvages a section the old gate threw away whole (runs 5e7354fb/f1300068)", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    const tool = reportWriteTool({ canvas, sources: () => ledger });
    const res = (await tool.invoke({
      title: "Score",
      sections: [
        {
          heading: { level: 2, text: "Uptrend test", tagline: "Pass" },
          blocks: [
            { type: "text", level: 1, text: "The scorecard says pass." },
            // invented type + spec → pass-1 coercion lands this one as a chart
            {
              type: "scorecard",
              title: "Uptrend scorecard",
              caption: "How to read this: rising series.",
              spec: { kind: "multiline", series: [{ label: "px", points: [{ t: 1, v: 10 }, { t: 2, v: 11 }] }] },
            },
            // chart with no spec — unfixable shape, dropped by pass 2
            { type: "chart", title: "Broken candle" },
          ],
        },
      ],
    })) as Record<string, unknown>;
    // Before the salvage pass this section was rejected WHOLE — the model had
    // no budget left to retry and the run shipped one section short.
    expect(res.added).toBe(1);
    expect(res.salvaged).toBe(1);
    const blocks = canvas.document().sections[0].blocks as { type: string }[];
    expect(blocks.some((b) => b.type === "chart")).toBe(true);
  });

  it("drops an unfixable block but keeps the rest of the section (chart with no spec)", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    const tool = reportWriteTool({ canvas, sources: () => ledger });
    const res = (await tool.invoke({
      title: "Chart",
      sections: [
        {
          heading: { level: 2, text: "Weekly candles", tagline: "Trend" },
          blocks: [
            { type: "text", level: 1, text: "The weekly trend is up." },
            { type: "chart", title: "Two years of weekly candles" },
          ],
        },
      ],
    })) as Record<string, unknown>;
    expect(res.added).toBe(1);
    expect(res.salvaged).toBe(1);
    const blocks = canvas.document().sections[0].blocks as { type: string; text?: string }[];
    expect(blocks.some((b) => b.type === "chart")).toBe(false);
    expect(blocks.some((b) => b.type === "text" && b.text?.includes("weekly trend is up"))).toBe(true);
  });

  it("renders an invented table block as text so the data survives", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    const tool = reportWriteTool({ canvas, sources: () => ledger });
    const res = (await tool.invoke({
      title: "Table",
      sections: [
        {
          heading: { level: 2, text: "Earnings", tagline: "Growing" },
          blocks: [{ type: "table", columns: ["Year", "EPS"], rows: [["2024", "₹92"], ["2025", "₹101"]] }],
        },
      ],
    })) as Record<string, unknown>;
    expect(res.added).toBe(1);
    const blocks = canvas.document().sections[0].blocks as { type: string; text?: string }[];
    expect(blocks[0].type).toBe("text");
    expect(blocks[0].text).toContain("2024 | ₹92");
  });

  it("an empty source ledger never demands citations (run 56613656 burned to the backstop on this)", async () => {
    const canvas = new ReportCanvas("TIPSMUSIC");
    // no sources callback → canvas.sources() = empty registry (yahoo-only run)
    const tool = reportWriteTool({ canvas });
    const res = (await tool.invoke({
      title: "Chart",
      sections: [
        {
          heading: { level: 2, text: "Weekly candles", tagline: "Trend" },
          blocks: [{ ...goodChart, caption: "" }],
        },
      ],
    })) as Record<string, unknown>;
    expect(res.added).toBe(1);
    const blocks = canvas.document().sections[0].blocks as { type: string; caption?: string }[];
    expect(blocks.some((b) => b.type === "chart" && (b.caption ?? "").trim())).toBe(true);
    expect(blocks.some((b) => b.type === "citations")).toBe(false);
  });
});

describe("figure-kit — the chart diet", () => {
  it("downsamples to ≤120 points, keeping both endpoints", () => {
    const pts = Array.from({ length: 500 }, (_, i) => ({ t: i, v: i }));
    const out = downsamplePoints(pts);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out[0]).toEqual(pts[0]);
    expect(out[out.length - 1]).toEqual(pts[499]);
  });

  it("candle renders compact class-driven markup and caps its bars", () => {
    const pts = Array.from({ length: 250 }, (_, i) => ({ t: 1700000000 + i * 86400, v: 100 + (i % 5), o: 99 + (i % 5), h: 102 + (i % 5), l: 98 + (i % 5) }));
    const svg = renderFigure(
      { kind: "candle", series: [{ label: "px", points: pts }] },
      { unit: "₹" },
    );
    expect(svg).toBeTruthy();
    expect(svg!).toContain('class="fig-up"');
    expect(svg!).toContain('class="fig-wick"');
    // ≤120 candles ⇒ ≤120 bodies — the 264K-SVG failure mode is gone
    const bodies = svg!.match(/class="fig-up"|class="fig-dn"/g) ?? [];
    expect(bodies.length).toBeLessThanOrEqual(120);
    expect(svg!.length).toBeLessThan(40_000);
  });

  it("a 3-series 250-point multiline stays small (the TIPSMUSIC chart was 264K chars)", () => {
    const pts = Array.from({ length: 250 }, (_, i) => ({ t: 1700000000 + i * 86400, v: 500 + Math.sin(i / 9) * 40 }));
    const svg = renderFigure(
      { kind: "multiline", series: [{ label: "Tips Music", points: pts }, { label: "50-day average", points: pts }, { label: "200-day average", points: pts.slice(50) }] },
      { unit: "₹" },
    );
    expect(svg).toBeTruthy();
    expect(svg!.length).toBeLessThan(45_000);
  });
});
