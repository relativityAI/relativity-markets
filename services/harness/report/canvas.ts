/**
 * ReportCanvas — the in-memory report the agent writes onto.
 *
 * The canvas is an ordered list of section-groups; each lands through the
 * agent's `report_write` tool as full Sections (one heading + inner blocks).
 * `document()` compiles the canvas into a ReportDocument — the same schema the
 * UI already renders — so the canvas IS the report at every moment. The canvas
 * lives in process memory; the caller decides what to persist.
 *
 * Compilation is pass-through: sections land exactly as the agent wrote them.
 * Nothing is synthesized — no title, no timestamp, no citation tails, no
 * token rewriting. The source registry is set once by the harness from the
 * run's trace (report/sources.ts) — never agent-authored.
 */

import {
  SCHEMA_VERSION,
  SectionSchema,
  type ReportDocument,
  type Section,
  type Source,
} from "./document.js";
import { barTime } from "./builder.js";
import { urlKey } from "./sources.js";

export interface CanvasEntry {
  id: string;
  title: string;
  sections: Section[];
  /** Plan position (parallel runs) — document() orders by slot, write order breaks ties. */
  slot?: number;
}

const HIGHLIGHT_KINDS = new Set(["number", "positive", "negative", "citation", "neutral"]);

/** The composed block union — anything else the model invents gets repaired. */
const KNOWN_BLOCK_TYPES = new Set(["text", "callout", "chart", "diagram", "compare", "metrics", "code", "citations"]);

/** A table-shaped block has no composed schema — render it as plain text lines
 *  so the DATA survives (run 5e7354fb lost a whole section to type:"table"). */
function tableToText(b: any): { type: "text"; level: 1; text: string } {
  const rows: unknown[] = Array.isArray(b.rows) ? b.rows : [];
  const text = rows
    .map((r: unknown) => (Array.isArray(r) ? r.map((c) => (c == null ? "" : String(c))).join(" | ") : String(r ?? "")))
    .filter(Boolean)
    .join("\n");
  return { type: "text", level: 1, text: text || String(b.columns ?? "").toString() };
}

/** Coerce invented block types / highlight kinds back into the enum before
 *  schema grading — deterministic shape inference, never invented content. */
function repairSection(raw: any): any {
  if (raw && typeof raw === "object" && Array.isArray(raw.blocks)) {
    for (const b of raw.blocks) {
      if (!b || typeof b !== "object") continue;
      if ((b.type === "text" || b.type === "callout") && Array.isArray(b.highlights)) {
        for (const h of b.highlights) {
          if (h && typeof h === "object" && !HIGHLIGHT_KINDS.has(h.kind)) h.kind = "number";
        }
      }
      // Missing OR invented `type` inferred from shape — deterministic, never
      // guesses content (run 5e7354fb: type "table"/"scorecard" invented; run
      // f1300068: spec missing on a chart block).
      if (b.type == null || !KNOWN_BLOCK_TYPES.has(b.type)) {
        if (b.spec && typeof b.spec === "object") b.type = "chart";
        else if (Array.isArray(b.items)) b.type = "metrics";
        else if (Array.isArray(b.columns) && Array.isArray(b.rows)) Object.assign(b, tableToText(b));
        else if (typeof b.text === "string" && b.variant) b.type = "callout";
        else if (typeof b.text === "string") {
          b.type = "text";
          if (b.level == null) b.level = 1;
        }
        // Unrecognisable shape keeps its bogus type — the salvage pass in
        // validateComposed drops exactly that block and keeps the section.
      }
      // Figure `sourceId` is legacy — no repair: the agent cites sources in the
      // citations block itself.
      // Data token in `series` (a string) — tokens belong in `data`. Coerce
      // instead of rejecting the whole section over a field mixup.
      if (b.type === "chart" && b.spec && typeof b.spec.series === "string" && b.spec.data == null) {
        b.spec.data = b.spec.series;
        delete b.spec.series;
      }
      // Same mixup as a list of tokens: ["price","sma200"] → data.
      if (
        b.type === "chart" &&
        b.spec &&
        Array.isArray(b.spec.series) &&
        b.spec.series.length > 0 &&
        b.spec.series.every((x: unknown) => typeof x === "string") &&
        b.spec.data == null
      ) {
        b.spec.data = (b.spec.series as string[]).join(", ");
        delete b.spec.series;
      }
      // Series inlined with raw row shapes ({date, close} / missing label) —
      // coerce to the point contract ({t, v}) and label them. Rows that stay
      // unrecognisable are still rejected (never invent data).
      if (b.type === "chart" && b.spec && Array.isArray(b.spec.series)) {
        const names = b.spec.names;
        b.spec.series = b.spec.series.map((s: any, i: number) => {
          if (!s || typeof s !== "object" || !Array.isArray(s.points)) return s;
          const raw = s.points.some((p: any) => p && typeof p === "object" && typeof p.t !== "number" && (p.date != null || p.time != null));
          if (raw) {
            s.points = s.points.map((p: any) => {
              if (!p || typeof p !== "object") return p;
              if (typeof p.t !== "number") {
                const t = barTime(p);
                if (t != null) p.t = t;
              }
              // date-shaped rows: close beats volume (yahoo rows carry both)
              const v = [p.close, p.c, p.value, p.v].find((x: any) => typeof x === "number");
              if (v != null) p.v = v;
              return p;
            });
          }
          if (typeof s.label !== "string" || !s.label) {
            s.label = (Array.isArray(names) && typeof names[i] === "string" && names[i]) || `series${i + 1}`;
          }
          return s;
        });
      }
    }
  }
  if (raw?.heading && typeof raw.heading === "object" && raw.heading.level == null && typeof raw.heading.text === "string") {
    raw.heading.level = 2;
  }
  return raw;
}

/** Validate + lenient-repair a report_write payload; keeps only schema-valid
 *  sections — and SALVAGES the rest: a second repair pass, then drop the exact
 *  blocks the validator names (runs f1300068/5e7354fb lost whole sections to
 *  one malformed block while the other blocks were fine). */
export function validateComposed(raw: { sections: unknown[] }): {
  sections: Section[];
  invalid: string[];
  /** Sections that only landed because of the salvage pass. */
  salvaged: number;
} {
  const sections: Section[] = [];
  const invalid: string[] = [];
  let salvaged = 0;
  for (const [i, s] of (raw.sections ?? []).entries()) {
    // Work on a clone — the salvage pass deletes blocks, and the original args
    // are already recorded in the trace (the model's payload is never edited).
    let candidate: unknown;
    try {
      candidate = JSON.parse(JSON.stringify(s ?? null));
    } catch {
      candidate = s;
    }
    let parsed = SectionSchema.safeParse(repairSection(candidate));
    if (!parsed.success) {
      // Pass 2: drop the blocks the validator named (paths like "blocks.2.spec")
      // and re-grade — one unfixable block must not cost the whole section.
      const drop = new Set<number>();
      for (const issue of parsed.error.issues) {
        const m = /^blocks\.(\d+)(\.|$)/.exec(issue.path.join("."));
        if (m) drop.add(Number(m[1]));
      }
      if (drop.size && candidate && typeof candidate === "object" && Array.isArray((candidate as any).blocks)) {
        (candidate as any).blocks = (candidate as any).blocks.filter((_: unknown, idx: number) => !drop.has(idx));
        const retry = SectionSchema.safeParse(repairSection(candidate));
        if (retry.success) {
          parsed = retry;
          salvaged += 1;
        }
      }
    }
    if (parsed.success) sections.push(parsed.data);
    // Index + heading so the agent can map the failure to the section it just sent
    // (anonymous "spec: Required" had it re-writing already-accepted sections).
    else {
      const label = (s as any)?.heading?.text ?? (s as any)?.title ?? "?";
      invalid.push(`sections[${i}] ("${label}"): ${parsed.error.issues.slice(0, 3).map((x) => `${x.path.join(".") || "(root)"}: ${x.message}`).join("; ")}`);
    }
  }
  return { sections, invalid, salvaged };
}

export class ReportCanvas {
  readonly symbol: string;
  title?: string;
  subtitle?: string;
  private readonly entries: CanvasEntry[] = [];
  private registry: Source[] = [];

  constructor(symbol: string, title?: string, subtitle?: string) {
    this.symbol = symbol;
    this.title = title?.trim() || undefined;
    this.subtitle = subtitle;
  }

  /** Append one report_write call: land its sections unchanged. `slot` fixes
   *  the section-group's position in the compiled document (parallel workers
   *  write concurrently; order must follow the plan, not completion order).
   *  Stable sort keeps write order within equal slots. */
  appendSections(title: string, sections: Section[], slot?: number): void {
    const n = this.entries.length + 1;
    const entry: CanvasEntry = {
      id: `t${n}`,
      title: title?.trim() || `Section ${n}`,
      sections,
    };
    if (slot != null) entry.slot = slot;
    this.entries.push(entry);
  }

  /** Verified source ledger for this run (mined from the trace) — the
   *  registry citation refs and figure source lines resolve against. */
  setSources(sources: Source[]): void {
    this.registry = sources;
  }

  sources(): Source[] {
    return this.registry;
  }

  /**
   * Drop registry entries no section actually cites — the Sources panel shows
   * what backs the report, not everything the run ever touched (a news search
   * sprays dozens of nav links into the trace; none of them is evidence).
   * Label-only citations keep their match by label.
   */
  pruneToCitedSources(): void {
    const urls = new Set<string>();
    const labels = new Set<string>();
    for (const e of this.entries) {
      for (const s of e.sections) {
        for (const b of s.blocks) {
          if (b.type !== "citations") continue;
          for (const r of b.refs) {
            if (typeof r === "string") {
              labels.add(r.trim().toLowerCase());
            } else {
              if (r.url) urls.add(urlKey(r.url));
              labels.add(r.source.trim().toLowerCase());
            }
          }
        }
      }
    }
    this.registry = this.registry.filter(
      (s) => (s.url && urls.has(urlKey(s.url))) || labels.has(s.label.trim().toLowerCase()),
    );
  }

  /** Section-groups (id → title) — what report_remove may target. */
  groups(): { id: string; title: string; sections: number }[] {
    return this.entries.map((e) => ({ id: e.id, title: e.title, sections: e.sections.length }));
  }

  /** Drop a section-group by id or exact title (report_remove). False when absent. */
  removeGroup(idOrTitle: string): boolean {
    const i = this.entries.findIndex((e) => e.id === idOrTitle || e.title === idOrTitle);
    if (i < 0) return false;
    this.entries.splice(i, 1);
    return true;
  }

  /** Fix-in-place: swap the first section whose heading matches (case-insensitive,
   *  exact text) with `section`. False when no match — report_write's `replace`
   *  op turns "correction to an earlier line" notes into real edits. */
  replaceSection(headingText: string, section: Section): boolean {
    const key = headingText.trim().toLowerCase();
    for (const e of this.entries) {
      const i = e.sections.findIndex((s) => s.heading.text.trim().toLowerCase() === key);
      if (i >= 0) {
        e.sections[i] = section;
        return true;
      }
    }
    return false;
  }

  /** Section headings on the canvas (write order) — for actionable tool errors. */
  headings(): string[] {
    return this.entries.flatMap((e) => e.sections.map((s) => s.heading.text));
  }

  sectionCount(): number {
    return this.entries.reduce((n, e) => n + e.sections.length, 0);
  }

  /**
   * Compile the canvas into a ReportDocument. Section order is slot order
   * (plan position in parallel runs), write order breaking ties — so the
   * document is deterministic regardless of which worker finished first.
   * Pass-through: nothing is injected (no title, no timestamp, no citations).
   */
  document(): ReportDocument {
    const ordered = [...this.entries].sort(
      (a, b) => (a.slot ?? Number.MAX_SAFE_INTEGER) - (b.slot ?? Number.MAX_SAFE_INTEGER),
    );
    const sections: Section[] = ordered.flatMap((e) => e.sections);
    const doc: ReportDocument = {
      schema: SCHEMA_VERSION,
      symbol: this.symbol,
      sections,
      sources: this.sources(),
    };
    if (this.title) doc.title = this.title;
    if (this.subtitle) doc.subtitle = this.subtitle;
    return doc;
  }
}
