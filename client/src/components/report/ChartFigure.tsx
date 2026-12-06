import { useMemo } from "react";
import { Box, Flex, Text } from "@/compat/ui";
import { renderFigure } from "@harness/report/figure-kit.js";
import "./reportMarkdown.css";

/**
 * One report figure — the harness's own figure-kit drawing (Almanac design,
 * hover crosshair/readout CSS baked into the SVG), framed like the old report
 * renderer's Fig. block: title + measure on top, caption below.
 *
 * The agent authors a fenced ```chart block (JSON); this parses it and renders
 * the same server-grade figure the old pipeline produced. `chart` blocks are
 * also what the PDF path understands, so one authoring format feeds both.
 */
export function ChartFigure({ raw }: { raw: string }) {
    const { svg, title, measure, caption } = useMemo(() => {
        let block: Record<string, unknown> | null = null;
        try {
            block = JSON.parse(raw) as Record<string, unknown>;
        } catch {
            block = null;
        }
        if (!block || typeof block !== "object") return { svg: null, title: "", measure: "", caption: "" };
        // Accept the block shape ({title, measure, spec, caption}) or a bare spec.
        const spec = (block.spec ?? block) as Parameters<typeof renderFigure>[0];
        const title = typeof block.title === "string" ? block.title : "";
        const measure = typeof block.measure === "string" ? block.measure : "";
        const caption = typeof block.caption === "string" ? block.caption : "";
        // Agent-authored JSON — any malformed spec degrades to the skip frame,
        // never a blank report page.
        let svg: string | null = null;
        try {
            svg = renderFigure(spec, { unit: measure || undefined, label: title || undefined });
        } catch {
            svg = null;
        }
        return { svg, title, measure, caption };
    }, [raw]);

    if (!svg) {
        return (
            <Box className="fig-frame" my={4}>
                <Text fontSize="sm" color="var(--ink-tertiary)">Unreadable chart block — skipped.</Text>
            </Box>
        );
    }
    return (
        <Box className="fig-frame" my={4} data-testid="report-figure">
            {(title || measure) && (
                <Flex className="fig-head">
                    {title && <Text className="fig-title">{title}</Text>}
                    {measure && <Text className="fig-measure">{measure}</Text>}
                </Flex>
            )}
            <Box className="fig-body" dangerouslySetInnerHTML={{ __html: svg }} />
            {caption && <Text className="fig-cap">{caption}</Text>}
        </Box>
    );
}
