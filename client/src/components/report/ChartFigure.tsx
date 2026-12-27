import { useMemo } from "react";
import { Box, Flex, Text } from "@/compat/ui";
import { renderFigure } from "@harness/report/figure-kit.js";
import { downloadSvg, downloadPng, downloadCsv } from "@/lib/figureExport";
import type { ChartSpec } from "@/lib/reportContract";
import "./reportMarkdown.css";

/**
 * One report figure — the harness's own figure-kit drawing (Almanac design,
 * hover crosshair/readout CSS baked into the SVG), framed as a floating card
 * (the dashboard's surface language): title + measure on top, the plot, the
 * caption, and live downloads (SVG / PNG / CSV) on the footer row.
 *
 * The agent authors a fenced ```chart block (JSON); this parses it and renders
 * the same server-grade figure the old pipeline produced. `chart` blocks are
 * also what the PDF path understands, so one authoring format feeds both.
 */
export function ChartFigure({ raw }: { raw: string }) {
    const parsed = useMemo(() => {
        let block: Record<string, unknown> | null = null;
        try {
            block = JSON.parse(raw) as Record<string, unknown>;
        } catch {
            block = null;
        }
        if (!block || typeof block !== "object") return { spec: null as ChartSpec | null, svg: null as string | null, title: "", measure: "", caption: "" };
        // Accept the block shape ({title, measure, spec, caption}) or a bare spec.
        const spec = (block.spec ?? block) as ChartSpec;
        const title = typeof block.title === "string" ? block.title : "";
        const measure = typeof block.measure === "string" ? block.measure : "";
        const caption = typeof block.caption === "string" ? block.caption : "";
        // Agent-authored JSON — any malformed spec degrades to the skip frame,
        // never a blank report page.
        let svg: string | null = null;
        try {
            svg = renderFigure(spec as Parameters<typeof renderFigure>[0], { unit: measure || undefined, label: title || undefined });
        } catch {
            svg = null;
        }
        return { spec, svg, title, measure, caption };
    }, [raw]);

    const { svg, spec, title, measure, caption } = parsed;
    if (!svg) {
        return (
            <Box className="fig-frame" my={4}>
                <Text fontSize="sm" color="var(--ink-tertiary)">Unreadable chart block — skipped.</Text>
            </Box>
        );
    }
    // Exports carry the whole figure (title, measure, caption) so each file
    // stands alone; the CSV is the pure data behind the plot.
    const exportCtx = { title: title || undefined, measure: measure || undefined, caption: caption || undefined };
    const name = title || "figure";
    return (
        <Box
            className="fig-frame card-shadow rounded-[10px] bg-[var(--surface-floating)]"
            my={4}
            p={4}
            data-testid="report-figure"
        >
            {(title || measure) && (
                <Flex className="fig-head">
                    {title && <Text className="fig-title">{title}</Text>}
                    {measure && <Text className="fig-measure">{measure}</Text>}
                </Flex>
            )}
            <Box className="fig-body" dangerouslySetInnerHTML={{ __html: svg }} />
            {caption && <Text className="fig-cap">{caption}</Text>}
            <Flex className="fig-foot">
                <Box className="fig-exports">
                    <button type="button" onClick={() => void downloadSvg(svg, name, exportCtx)} aria-label={`Download ${name} as SVG`}>
                        SVG
                    </button>
                    <button type="button" onClick={() => downloadPng(svg, name, exportCtx)} aria-label={`Download ${name} as PNG`}>
                        PNG
                    </button>
                    {spec && (
                        <button type="button" onClick={() => downloadCsv(spec, name)} aria-label={`Download ${name} data as CSV`}>
                            CSV
                        </button>
                    )}
                </Box>
            </Flex>
        </Box>
    );
}
