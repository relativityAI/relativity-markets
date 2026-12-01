/**
 * ReportDocument — the single typed artifact the agent produces for output.
 *
 * v2: the document is a list of FULL SECTIONS — each owns exactly one heading
 * and an ordered list of inner blocks (text / figures / tables …). Heading and
 * paragraph are no longer independent top-level blocks. Every figure carries a
 * required sourceId; the renderers print the source beneath it.
 *
 * Analysis produces this document; rendering is deterministic code in the UI.
 * The model never emits UI markup: separating "what was concluded" from "how
 * it is drawn" is what prevents the information loss the OpenUI attempt had.
 *
 * v1 (flat block list) survives only as a READ path — stored runs keep
 * rendering via SectionV1Schema / flatten-free legacy converters.
 */

import { z } from "zod";

export const SCHEMA_VERSION = "relativity/report.v2";
/** Stored (pre-section) documents — read-path only. */
export const V1_SCHEMA_VERSION = "relativity/report.v1";

const SeriesPointSchema = z.object({
  t: z.number(),
  v: z.number(),
  /** Optional OHLC for candle charts; when present, candles render natively. */
  o: z.number().optional(),
  h: z.number().optional(),
  l: z.number().optional(),
});

const SeriesSchema = z.object({
  label: z.string(),
  points: z.array(SeriesPointSchema),
});

/** A single chart. Time-series kinds use `series`; categorical use `categories`+`values`;
 *  `table`/`matrix` use `columns`+`rows`. */
export const ChartSpecSchema = z.object({
  kind: z.enum([
    "line",
    "multiline",
    "area",
    "candle",
    "hbar",
    "vbar",
    "gbar",
    "table",
    "matrix",
    "kpi-card",
    "stat-spark",
  ]),
  /**
   * Domain token(s) the harness resolves and expands into `series`
   * (e.g. "price" or "price, sma200"). Lets the model request a real chart
   * without transcribing bars. See report/builder.attachChartData.
   */
  data: z.string().optional(),
  /**
   * Agent-chosen display names for the `data` tokens, positional
   * ("price, sma20" + ["AAPL", "20-day average"]). Absent → harness token
   * labels (close, SMA20…).
   */
  names: z.array(z.string()).optional(),
  series: z.array(SeriesSchema).optional(),
  categories: z.array(z.string()).optional(),
  values: z.array(z.number()).optional(),
  /**
   * kind:"gbar"/"vbar" — grouped columns: named series aligned to `categories`
   * (vbar pairs primary totals with a secondary marker series; gbar 2–4 groups).
   */
  groups: z.array(z.object({ name: z.string(), values: z.array(z.number()) })).optional(),
  /**
   * Plot ink (hex) — the channel for skill report-structures that prescribe a
   * colour palette. Hex-only: this string is interpolated into SVG styles.
   * Absent → theme story ink (figure-kit's var(--c) fallback).
   */
  color: z.string().regex(/^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/).optional(),
  /** kind:"table"/"matrix" — column headers. */
  columns: z.array(z.string()).optional(),
  /**
   * kind:"table"/"matrix" — one array per row. Cells are strings, numbers, or
   * (table) { text, sub?, bar? } — a level-1 line, level-2 sub-line and an
   * optional 0..1 underline gauge.
   */
  rows: z
    .array(
      z.array(
        z.union([
          z.string(),
          z.number(),
          z.object({ text: z.string(), sub: z.string().optional(), bar: z.number().min(0).max(1).optional() }),
        ]),
      ),
    )
    .optional(),
  /** kind:"matrix" — column headers left UN-shaded (plain values, e.g. "Below peak"). */
  plain: z.array(z.string()).optional(),
});

/** Mermaid diagram — the harness renders it to SVG (never raw HTML). */
export const DiagramSpecSchema = z.object({
  syntax: z.literal("mermaid"),
  code: z.string().min(1),
});

export type DiagramSpec = z.infer<typeof DiagramSpecSchema>;

const HighlightSchema = z.object({
  text: z.string(),
  kind: z.enum(["number", "positive", "negative", "citation", "neutral"]),
  sourceId: z.string().optional(),
});

export const SourceSchema = z.object({
  id: z.string(),
  label: z.string(),
  tool: z.string(),
  url: z.string().optional(),
  value: z.string(),
});

const ArtifactRefSchema = z.object({
  id: z.string(),
  kind: z.enum(["xlsx", "pdf", "csv"]),
  label: z.string(),
  url: z.string(),
});

/** Figure `sourceId` is legacy — the agent cites sources in the citations block itself. */

// ── v2 blocks (the contents of a section) ──────────────────────────────────

/**
 * Text block. level 1 = the section's claim / lead (carries the inline
 * sources); level 2 = the supporting detail (optional — figures may follow
 * level 1 directly).
 */
export const TextBlockSchema = z.object({
  type: z.literal("text"),
  level: z.union([z.literal(1), z.literal(2)]),
  text: z.string(),
  highlights: z.array(HighlightSchema).optional(),
});

export const BlockSchema = z.discriminatedUnion("type", [
  TextBlockSchema,
  z.object({ type: z.literal("callout"), variant: z.enum(["info", "warn", "key"]), title: z.string().optional(), text: z.string(), highlights: z.array(HighlightSchema).optional() }),
  z.object({
    type: z.literal("chart"),
    title: z.string().optional(),
    /** 3–5 word coloured strapline — required on stat cards. */
    tagline: z.string().optional(),
    spec: ChartSpecSchema,
    panels: z.array(ChartSpecSchema).optional(),
    caption: z.string().optional(),
    /** Axis unit (×, %, USD bn…) — figure anatomy. */
    measure: z.string().optional(),
    /** Legacy (stored docs) — the agent cites sources in the citations block now. */
    sourceId: z.string().optional(),
    /** Plot ink (hex) — section-level so it sits beside measure where models write it. */
    color: z.string().regex(/^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/).optional(),
    /** Assembly-rendered, self-contained SVGs, index-aligned with [spec, ...panels]. */
    svgs: z.array(z.string()).optional(),
  }),
  z.object({ type: z.literal("diagram"), title: z.string().optional(), spec: DiagramSpecSchema, caption: z.string().optional(), sourceId: z.string().optional() }),
  z.object({
    type: z.literal("compare"),
    title: z.string().optional(),
    before: z.union([ChartSpecSchema, DiagramSpecSchema]),
    after: z.union([ChartSpecSchema, DiagramSpecSchema]),
    sourceId: z.string().optional(),
  }),
  z.object({
    type: z.literal("metrics"),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
        delta: z.string().optional(),
        tone: z.enum(["neutral", "positive", "negative"]).optional(),
        sourceId: z.string().optional(),
      }),
    ),
  }),
  z.object({ type: z.literal("code"), language: z.string().optional(), text: z.string() }),
  z.object({
    type: z.literal("citations"),
    refs: z.array(z.union([z.string(), z.object({ source: z.string().min(1), url: z.string().optional() })])),
  }),
]);

/** A full section: exactly one heading + its inner blocks. */
export const SectionSchema = z.object({
  heading: z.object({
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    text: z.string().min(1),
    /** 3–5 word coloured answer under the title. */
    tagline: z.string().optional(),
  }),
  blocks: z.array(BlockSchema),
  // No pairing rule: level-2 detail is optional and figures may follow level-1
  // directly — the old "must pair" contract is what forced padded prose.
});

export const ReportDocumentSchema = z.object({
  schema: z.literal(SCHEMA_VERSION),
  /** Optional — only when the agent supplies one; never synthesized. */
  title: z.string().min(1).optional(),
  subtitle: z.string().optional(),
  generatedAt: z.string().optional(),
  symbol: z.string().min(1),
  sections: z.array(SectionSchema),
  sources: z.array(SourceSchema),
  /** Footnote order (source ids) — legacy docs only; never computed anymore. */
  footnotes: z.array(z.string()).optional(),
  artifacts: z.array(ArtifactRefSchema).optional(),
});

// ── v1 (flat) — stored-run read path only ──────────────────────────────────

export const SectionV1Schema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), text: z.string() }),
  z.object({ type: z.literal("paragraph"), text: z.string(), highlights: z.array(HighlightSchema).optional() }),
  z.object({ type: z.literal("callout"), variant: z.enum(["info", "warn", "key"]), title: z.string().optional(), text: z.string(), highlights: z.array(HighlightSchema).optional() }),
  z.object({
    type: z.literal("table"),
    title: z.string().optional(),
    columns: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number()]))),
    caption: z.string().optional(),
  }),
  z.object({
    type: z.literal("chart"),
    title: z.string().optional(),
    spec: ChartSpecSchema,
    panels: z.array(ChartSpecSchema).optional(),
    caption: z.string().optional(),
    measure: z.string().optional(),
    sourceId: z.string().optional(),
    color: z.string().regex(/^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/).optional(),
    svgs: z.array(z.string()).optional(),
  }),
  z.object({ type: z.literal("citations"), refs: z.array(z.string()) }),
  z.object({ type: z.literal("diagram"), title: z.string().optional(), spec: DiagramSpecSchema, caption: z.string().optional() }),
  z.object({
    type: z.literal("badges"),
    items: z.array(z.object({ label: z.string(), tone: z.enum(["neutral", "positive", "negative", "accent"]).optional() })),
  }),
  z.object({
    type: z.literal("compare"),
    title: z.string().optional(),
    before: z.union([ChartSpecSchema, DiagramSpecSchema]),
    after: z.union([ChartSpecSchema, DiagramSpecSchema]),
  }),
  z.object({
    type: z.literal("metrics"),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
        delta: z.string().optional(),
        tone: z.enum(["neutral", "positive", "negative"]).optional(),
        sourceId: z.string().optional(),
      }),
    ),
  }),
  z.object({ type: z.literal("code"), language: z.string().optional(), text: z.string() }),
  z.object({ type: z.literal("quote"), text: z.string(), attribution: z.string().optional(), sourceId: z.string().optional() }),
]);

export const ReportDocumentV1Schema = z.object({
  schema: z.literal(V1_SCHEMA_VERSION),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  generatedAt: z.string(),
  symbol: z.string().min(1),
  sections: z.array(SectionV1Schema),
  sources: z.array(SourceSchema),
  footnotes: z.array(z.string()).optional(),
  artifacts: z.array(ArtifactRefSchema).optional(),
});

export type SeriesPoint = z.infer<typeof SeriesPointSchema>;
export type Series = z.infer<typeof SeriesSchema>;
export type ChartSpec = z.infer<typeof ChartSpecSchema>;
export type Highlight = z.infer<typeof HighlightSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;
export type Block = z.infer<typeof BlockSchema>;
export type Section = z.infer<typeof SectionSchema>;
export type ReportDocument = z.infer<typeof ReportDocumentSchema>;
export type SectionV1 = z.infer<typeof SectionV1Schema>;
export type ReportDocumentV1 = z.infer<typeof ReportDocumentV1Schema>;

/** Superscript marker for footnote n (¹ ² ³ …), `[n]` past nine. */
const SUP_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
/** Footnote marker. Always non-ASCII — never parseable as data. */
export const supGlyph = (n: number): string => String(n).split("").map((d) => SUP_DIGITS[+d] ?? d).join("");

/** Every block of every section, in document order. */
export function allBlocks(doc: Pick<ReportDocument, "sections">): Block[] {
  return doc.sections.flatMap((s) => s.blocks);
}

/**
 * Count the chart blocks a document carries — the single definition every
 * `min_charts` check uses. KPI cards (kpi-card, stat-spark) are not plots.
 */
export function countCharts(doc: Pick<ReportDocument, "sections">): number {
  return allBlocks(doc).filter((b) => b.type === "chart" && b.spec.kind !== "kpi-card" && b.spec.kind !== "stat-spark").length;
}

/** Headings present in a document (lowercased), for `required_sections` checks. */
export function sectionHeadings(doc: Pick<ReportDocument, "sections">): string[] {
  return doc.sections.map((s) => s.heading.text.toLowerCase());
}
