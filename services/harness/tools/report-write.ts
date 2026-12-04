/**
 * report_write — the agent's only way onto the report canvas.
 *
 * One call appends one section-group: schema-graded Sections. Invalid blocks
 * are rejected per-section (valid ones still land), so one malformed block
 * never costs the rest of the write. Citations are enforced HERE, where the
 * evidence is still fresh: refs are validated against the run's verified
 * source ledger, and a section whose refs all drop (or that never had a
 * citations block) gets one backfilled from the sources gathered so far —
 * every section ships a per-section source list, never empty.
 *
 * The schema is the quality bar, not the prompt: formatting violations are
 * AUTO-REPAIRED before the gate (missing chart captions get a default
 * "how to read this", citations are resolved/backfilled/kept last, and
 * validateComposed salvages schema-invalid sections by repairing or dropping
 * exactly the broken blocks) — only real content failures (placeholder
 * headings, unfixable shapes) are rejected. `replace` lets the agent FIX an
 * already-written section instead of shipping an inline "correction to an
 * earlier line" — the wrong number is replaced, not annotated.
 */
import { tool } from "langchain";
import { z } from "zod";
import type { StructuredTool } from "@langchain/core/tools";
import { validateComposed, type ReportCanvas } from "../report/canvas.js";
import { resolveRefs } from "../report/sources.js";
import type { Section, Source } from "../report/document.js";

/** Backfill cap: the freshest sources at write time are the likeliest relevant. */
const BACKFILL = 8;

/** Plots (chart kinds that draw data — cards excluded) need a reading line. */
const CARD_KINDS = new Set(["kpi-card", "stat-spark"]);

/**
 * The quality gate — errors that the schema can't see but the report format
 * demands. Returns one message per failing section; each names the fix.
 * `citationsRequired` is false when the run's verified source ledger is empty
 * (yahoo-only runs put no URL in any tool result) — demanding a citations
 * block then is unfulfillable and the model just burns rounds retrying.
 */
function qualityGate(sections: Section[], citationsRequired: boolean): string[] {
  const problems: string[] = [];
  for (const [i, s] of sections.entries()) {
    const h = (s.heading.text ?? "").trim();
    if (h.length < 3 || /^(test|citation test|placeholder|untitled|todo|draft|wip)\b/i.test(h)) {
      problems.push(
        `sections[${i}] ("${h}"): heading looks like a placeholder or test — sections ship to the user verbatim; give it a real title (or fold its content into an existing section)`,
      );
    }
    for (const b of s.blocks) {
      if (b.type === "chart" && !CARD_KINDS.has(b.spec.kind) && !(b.caption ?? "").trim()) {
        problems.push(
          `sections[${i}] ("${h}"): chart "${b.title ?? "?"}" has no caption — every plot carries a one-line "how to read this" (block.caption)`,
        );
      }
    }
    const hasPlot = s.blocks.some((b) => b.type === "chart" && !CARD_KINDS.has(b.spec.kind));
    const last = s.blocks[s.blocks.length - 1];
    if (citationsRequired && hasPlot && last?.type !== "citations") {
      problems.push(
        `sections[${i}] ("${h}"): ends without a citations block — a section that plots outside data ends with citations ({ source, url } refs copied from your tool results)`,
      );
    }
  }
  return problems;
}

export function reportWriteTool(o: {
  canvas: ReportCanvas;
  notify?: () => void;
  /** Verified source ledger so far — live, mined from the running trace. */
  sources?: () => Source[];
}): StructuredTool {
  return tool(
    async ({ title, sections, replace }) => {
      const v = validateComposed({ sections });
      if (!v.sections.length) {
        return {
          error: `no valid sections (${v.invalid.join(" | ") || "empty sections array"})`,
          rejected: v.invalid,
        };
      }
      const ledger = o.sources?.() ?? o.canvas.sources();
      // An empty verified ledger (yahoo-only runs: no URL ever entered a tool
      // result) makes citations unfulfillable — the gate must not demand them,
      // and any block the model sent can't resolve, so the section ships
      // without a stub instead of being rejected forever (run 56613656 burned
      // its whole budget retrying exactly this).
      const citationsRequired = ledger.length > 0;
      // Auto-repair formatting BEFORE the quality gate — a missing chart
      // caption or a citations block that isn't last is formatting, not
      // content: fix it here so the agent's section lands instead of being
      // thrown away (runs f1300068/5e7354fb each lost a section to exactly
      // these two violations, with no budget left to retry).
      const fixed: string[] = [];
      let dropped = 0;
      for (const s of v.sections) {
        for (const b of s.blocks) {
          if (b.type === "chart" && !CARD_KINDS.has(b.spec.kind) && !(b.caption ?? "").trim()) {
            const read = b.title ? b.title.charAt(0).toLowerCase() + b.title.slice(1) : "the plot shows the data behind the analysis above";
            b.caption = `How to read this: ${read.replace(/[.\s]+$/, "")}.`;
            fixed.push(`caption added to chart "${b.title ?? "?"}"`);
          }
        }
        if (citationsRequired) {
          // Citations: resolve refs against the verified ledger, backfill when
          // missing/empty — and keep it the LAST block on plotting sections.
          const cites = s.blocks.find((b) => b.type === "citations");
          if (cites?.type === "citations") {
            const before = cites.refs.length;
            cites.refs = resolveRefs(cites.refs, ledger);
            dropped += before - cites.refs.length;
            if (!cites.refs.length && ledger.length) {
              // Every ref dropped or none given — backfill from the verified ledger.
              cites.refs = ledger.slice(-BACKFILL).map((src) => ({ source: src.label, url: src.url }));
            }
          } else if (ledger.length) {
            // No citations block — attach the verified sources gathered so far.
            s.blocks.push({
              type: "citations",
              refs: ledger.slice(-BACKFILL).map((src) => ({ source: src.label, url: src.url })),
            });
            fixed.push("citations backfilled from the run's verified sources");
          }
          const hasPlot = s.blocks.some((b) => b.type === "chart" && !CARD_KINDS.has(b.spec.kind));
          if (hasPlot) {
            const last = s.blocks[s.blocks.length - 1];
            if (last?.type !== "citations") {
              const tail = s.blocks.find((b) => b.type === "citations");
              if (tail?.type === "citations") {
                s.blocks = [...s.blocks.filter((b) => b !== tail), tail];
                fixed.push("citations moved to the section's end");
              }
            }
          }
        } else if (s.blocks.some((b) => b.type === "citations")) {
          s.blocks = s.blocks.filter((b) => b.type !== "citations");
          fixed.push("dropped citations (no verified sources in this run)");
        }
      }
      // Quality gate AFTER repair — schema-valid ≠ report-quality; what's left
      // here (placeholder headings, unfixable shapes) still gets rejected.
      const gate = qualityGate(v.sections, citationsRequired);
      const kept = gate.length ? v.sections.filter((_, i) => !gate.some((g) => g.startsWith(`sections[${i}]`))) : v.sections;
      if (!kept.length) {
        return {
          error: `all sections rejected by the quality gate:\n${gate.join("\n")}`,
          rejected: [...v.invalid, ...gate],
        };
      }

      // Fix-in-place: swap an already-written section instead of annotating it.
      let replaced: string | undefined;
      if (replace?.trim()) {
        if (!o.canvas.replaceSection(replace, kept[0])) {
          const heads = o.canvas.headings();
          return {
            error: `no section titled "${replace}" to replace. Sections on the canvas: ${heads.slice(0, 20).map((x) => `"${x}"`).join(", ")}. Use replace with an EXACT existing heading.`,
            rejected: v.invalid,
          };
        }
        replaced = replace.trim();
      } else {
        o.canvas.appendSections(title, kept);
      }
      o.notify?.();
      return {
        ...(replaced ? { replaced } : { added: kept.length }),
        totalSections: o.canvas.sectionCount(),
        ...(v.salvaged ? { salvaged: v.salvaged } : {}),
        ...(fixed.length ? { autoFixed: fixed.slice(0, 4) } : {}),
        ...(gate.length ? { rejected: [...v.invalid, ...gate] } : v.invalid.length ? { rejected: v.invalid } : {}),
        ...(dropped
          ? { droppedRefs: `${dropped} citation link(s) were dropped — only URLs from your own tool results survive. Cite sources exactly as the tool returned them.` }
          : {}),
      };
    },
    {
      name: "report_write",
      description:
        "Write one section-group of the report onto the report canvas, or FIX an existing one with `replace`. Each section is a COMPLETE unit: { heading: {level,text}, blocks: [...] } — one heading, then any mix of text/figure blocks (see the full-section contract), ending with a citations block. Call repeatedly; each call appends. When a section you already wrote needs a correction (a wrong number, a better chart), pass `replace` with its EXACT heading text — do not write 'correction to an earlier line' notes. The active skill's Report structure (BINDING) governs what you write — its section list, summary box, sentence-length and table rules — not a generic format.",
      schema: z.object({
        title: z.string().describe("Short section-group label (2–5 words), e.g. 'What's new' — a label only, not a heading"),
        sections: z.array(z.any()).min(1).describe("Full sections — each { heading: {level, text}, blocks: [...] } per the output-format contract"),
        replace: z
          .string()
          .optional()
          .describe("EXACT heading text of an existing section to REPLACE with sections[0] — the fix-in-place op. Omit to append normally."),
        sources: z.array(z.any()).optional().describe("Deprecated — ignored. Cite sources in the section's citations block instead: refs of { source, url } copied from your tool results."),
      }),
    },
  );
}
