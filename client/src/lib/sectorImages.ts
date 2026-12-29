/**
 * Sector card images — a small generated set in client/public/sectors/,
 * one per broad bucket, aliased down from every finer taxonomy name so a
 * niche sector (Forging, Cement, Power) still lands on relevant art.
 * Files are flat vector tiles (SVG, duotone blue/zinc); add a slug here the
 * day a new sector needs its own image (everything unmapped falls back to
 * `industrials`). Dropped real photos instead? Change EXT below.
 */

/** The tile file extension — JPEG photos today; flip to ".png"/".svg" if the set changes format. */
const EXT = ".jpg";

/** Canonical image slugs — one file each: /sectors/<slug>.png */
const IMAGES = new Set([
    "technology",
    "financials",
    "healthcare",
    "pharma",
    "energy",
    "auto",
    "consumer-staples",
    "industrials",
    "forging",
    "defense",
    "capital-goods",
    "utilities",
    "real-estate",
    "materials",
    "chemicals",
    "telecom",
]);

/** Taxonomy name / slug → image slug. Lowercased, hyphenated lookup. */
const ALIASES: Record<string, string> = {
    // tech
    it: "technology",
    "information-technology": "technology",
    "information technology": "technology",
    software: "technology",
    semiconductors: "technology",
    // financials
    bank: "financials",
    banks: "financials",
    banking: "financials",
    nbfc: "financials",
    "financial-services": "financials",
    insurance: "financials",
    "financial services": "financials",
    // health
    healthcare: "healthcare",
    "health care": "healthcare",
    hospitals: "healthcare",
    "pharmaceuticals": "pharma",
    "pharma & healthcare": "pharma",
    "pharma and healthcare": "pharma",
    "drug manufacturing": "pharma",
    // energy
    oil: "energy",
    "oil & gas": "energy",
    "oil and gas": "energy",
    petroleum: "energy",
    power: "utilities",
    electricity: "utilities",
    renewables: "utilities",
    solar: "utilities",
    // consumer
    fmcg: "consumer-staples",
    "fast moving consumer goods": "consumer-staples",
    "consumer staples": "consumer-staples",
    "household products": "consumer-staples",
    food: "consumer-staples",
    beverages: "consumer-staples",
    retail: "auto",
    "consumer discretionary": "auto",
    "consumer durables": "auto",
    automobiles: "auto",
    "auto ancillaries": "auto",
    ev: "auto",
    // industrials
    "basic materials": "materials",
    "basic-materials": "materials",
    "consumer cyclical": "auto",
    "consumer-cyclical": "auto",
    "capital goods": "capital-goods",
    // castings & forgings — its own art, not capital-goods' inheritance
    "castings-and-forgings": "forging",
    "castings-forgings": "forging",
    "casting-and-forging": "forging",
    castings: "forging",
    forgings: "forging",
    foundry: "forging",
    foundries: "forging",
    "capital-goods": "capital-goods",
    machinery: "capital-goods",
    engineering: "capital-goods",
    "heavy engineering": "capital-goods",
    defence: "defense",
    aerospace: "defense",
    "aerospace & defence": "defense",
    "metals & mining": "materials",
    "metals and mining": "materials",
    metals: "materials",
    steel: "materials",
    mining: "materials",
    cement: "materials",
    "construction materials": "materials",
    glass: "materials",
    paper: "materials",
    chemicals: "chemicals",
    "chemicals & petrochemicals": "chemicals",
    "specialty chemicals": "chemicals",
    paints: "chemicals",
    "oil & gas refining": "energy",
    telecom: "telecom",
    telecommunications: "telecom",
    "communication services": "telecom",
    media: "telecom",
    "realty": "real-estate",
    "real estate": "real-estate",
    "realty & construction": "real-estate",
    infrastructure: "industrials",
    railways: "industrials",
    logistics: "industrials",
    shipping: "industrials",
    aviation: "industrials",
    textiles: "consumer-staples",
    "consumer services": "consumer-staples",
    hospitality: "consumer-staples",
    tourism: "consumer-staples",
    "ancillary": "industrials",
    "dyes & dye intermediates": "chemicals",
    // Taxonomy labels that ship as their own group name (screener / GICS)
    // and would otherwise land on no art at all. Slug-form keys — the
    // lookup tries the slug first.
    "automobile-and-auto-components": "auto",
    commodities: "materials",
    construction: "capital-goods",
    diversified: "industrials",
    "forest-materials": "materials",
    "media-entertainment-publication": "telecom",
    "oil-gas-consumable-fuels": "energy",
    services: "industrials",
    telecommunication: "telecom",
    finance: "financials",
    miscellaneous: "industrials",
    other: "industrials",
};

const slugify = (s: string) =>
    s.toLowerCase().trim().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** One explicit lookup: exact slug, then the alias table. */
function hit(s: string): string | null {
    const slug = slugify(s);
    if (!slug) return null;
    if (IMAGES.has(slug)) return `/sectors/${slug}${EXT}`;
    const alias = ALIASES[slug] ?? ALIASES[s.toLowerCase().trim()];
    return alias && IMAGES.has(alias) ? `/sectors/${alias}${EXT}` : null;
}

/** Explicit match only — null when nothing in the set or aliases maps
 *  (no fallback). The inheritance walk in lib/sectorArt.ts uses this to
 *  test each ancestor; sectorImage() wraps it with the default tile.
 *
 *  Free-text labels (the funnel names its own industries — "Utilities
 *  (data-centre power demand)", "Quality cash-yield financials") resolve
 *  in two extra passes: drop the parenthetical, then try each word — the
 *  first word that names a known bucket wins. Still explicit: a word that
 *  isn't in the tables maps nothing, so a wrong picture stays impossible. */
export function sectorArtMatch(nameOrKey?: string | null): string | null {
    if (!nameOrKey) return null;
    // Taxonomy keys: "IN:SECTOR:IN01" — the display name rides beside them,
    // but a bare key still resolves through its last segment.
    const raw = String(nameOrKey).includes(":") ? String(nameOrKey).split(":").pop()! : String(nameOrKey);
    const direct = hit(raw);
    if (direct) return direct;
    const base = raw.split(/[(:[]/)[0];
    const baseHit = hit(base);
    if (baseHit) return baseHit;
    for (const token of slugify(base).split("-")) {
        const tokenHit = hit(token);
        if (tokenHit) return tokenHit;
    }
    return null;
}

/** The image path for a sector/industry name or taxonomy key — always a
 *  path: an explicit match, else the default tile. Card strips use
 *  sectorArtMatch() instead: no match there means NO image (a flat tint
 *  beats a confidently wrong picture). */
export function sectorImage(nameOrKey?: string | null): string {
    return sectorArtMatch(nameOrKey) ?? `/sectors/industrials${EXT}`;
}

export default sectorImage;
