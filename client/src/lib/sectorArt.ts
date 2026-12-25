/**
 * SectorArt — one image per broad sector, inherited down the taxonomy tree.
 *
 * The logic:
 *   1. `sectorImages.ts` holds the explicit registry — one file per BROAD
 *      bucket, plus name aliases. New art arrives as a file in
 *      /sectors/ + one alias line; nothing else needs touching.
 *   2. A node's image is its NEAREST ancestor with explicit art — walked
 *      from the node itself up its taxonomy `path` (deepest match wins).
 *      A sub-industry lands on its sector's picture; the day a deeper
 *      node registers its own file, it automatically takes over.
 *   3. Before the tree has loaded (first search keystrokes) — or when a
 *      node has no path — resolution falls back to the name-alias
 *      heuristic, then to `industrials.jpg`.
 *
 * The tree is `TaxonomyService.browse()` (every group with its ancestor
 * path), fetched once per session and cached — the taxonomy is static.
 * `resolveSectorArt()` stays synchronous and always returns a path.
 */
import { sectorArtMatch, sectorImage } from "@/lib/sectorImages";
import { TaxonomyService, type StockGroup } from "@/db";

/** group key → resolved file, built once the tree lands. */
const artByKey = new Map<string, string>();
/** lowercased group name → resolved file — a name-keyed fallback. */
const artByName = new Map<string, string>();

let treePromise: Promise<void> | null = null;

/** Deepest segment of the path that has explicit art (self included), or
 *  null when nothing along the chain is registered. */
function walkPath(path?: string[]): string | null {
    if (!path?.length) return null;
    for (let i = path.length - 1; i >= 0; i--) {
        const hit = sectorArtMatch(path[i]);
        if (hit) return hit;
    }
    return null;
}

function buildIndex(groups: StockGroup[]) {
    for (const g of groups) {
        const art = walkPath(g.path?.length ? g.path : [g.name]) ?? sectorImage(g.name);
        artByKey.set(g.key, art);
        if (g.name) artByName.set(g.name.toLowerCase(), art);
    }
}

/** Kick the one-time taxonomy fetch. Safe to call repeatedly; failures
 *  leave the maps empty and resolution just uses the alias heuristic. */
export function preloadSectorArt(): Promise<void> {
    if (!treePromise) {
        treePromise = TaxonomyService.browse()
            .then((groups) => buildIndex(Array.isArray(groups) ? groups : []))
            .catch(() => {});
    }
    return treePromise;
}

/** The image for a taxonomy node — sync, always a path (never null).
 *  Order: cached tree resolution by key → by name → the node's own
 *  ancestor path walked fresh → the name-alias heuristic. */
export function resolveSectorArt(node: { key?: string; name?: string; path?: string[] }): string {
    if (node.key && artByKey.has(node.key)) return artByKey.get(node.key)!;
    if (node.name && artByName.has(node.name.toLowerCase())) return artByName.get(node.name.toLowerCase())!;
    const walked = walkPath(node.path);
    if (walked) return walked;
    return sectorImage(node.name);
}

export default resolveSectorArt;
