/**
 * Sector artwork coverage — the card strip renders NO image when a label has
 * no tile (a flat tint beats a confidently wrong picture), so the only thing
 * that can silently rot is coverage: a new taxonomy group shipping with no
 * art, or an alias pointing at a file that was deleted.
 *
 * Scope: every name the weekly funnel can publish as a card — India's sectors
 * and industry groups, plus the US's broad sectors. US *industry groups*
 * (157 fine-grained GICS names) are deliberately out: they render the tint
 * until someone draws art for them, which is the honest outcome, not a bug.
 *
 * @vitest-environment node — it reads the filesystem, and jsdom's
 * import.meta.url is an http URL (fileURLToPath would throw).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sectorArtMatch } from "@/lib/sectorImages";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SECTORS_DIR = fileURLToPath(new URL("../../public/sectors/", import.meta.url));
const IMAGES_TS = fileURLToPath(new URL("../lib/sectorImages.ts", import.meta.url));

/** Minimal CSV: header row, quoted fields, no embedded newlines. */
function col(file: string, ...names: string[]): string[] {
    const lines = readFileSync(join(ROOT, file), "utf8").trim().split("\n");
    const head = lines[0].split(",");
    const idx = names.map((n) => head.indexOf(n));
    const out = new Set<string>();
    for (const line of lines.slice(1)) {
        const cells = line.split(",");
        for (const i of idx) if (i >= 0 && cells[i]?.trim()) out.add(cells[i].trim());
    }
    return [...out];
}

const NAMES = [
    ...col("services/taxonomy/data/screener_taxonomy.csv", "sector", "industry_group"),
    ...col("services/taxonomy/data/us_groups.csv", "sector"),
];

describe("sector artwork", () => {
    it("every publishable taxonomy name lands on a real file", () => {
        const missing = NAMES.filter((n) => !sectorArtMatch(n));
        expect(missing, `no art for: ${missing.join(" | ")} — add a tile or an ALIAS entry`).toEqual([]);
    });

    it("every tile the registry names exists on disk", () => {
        const src = readFileSync(IMAGES_TS, "utf8");
        // The IMAGES set + every alias VALUE (right of a colon) — both are
        // promises that a file exists. Alias keys are names, not tiles.
        const imgBlock = src.split("const IMAGES = new Set(")[1]?.split(");")[0] ?? "";
        const slugs = [
            ...[...imgBlock.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]),
            ...[...src.matchAll(/:\s*"([a-z0-9-]+)"/g)].map((m) => m[1]),
        ];
        const gone = [...new Set(slugs)].filter((s) => !existsSync(join(SECTORS_DIR, `${s}.jpg`)));
        expect(gone, `alias points at a missing tile: ${gone.join(", ")}`).toEqual([]);
    });
});
