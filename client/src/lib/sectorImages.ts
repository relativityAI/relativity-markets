/**
 * Sector card images — a small generated set in client/public/sectors/,
 * one per broad bucket, aliased down from every finer taxonomy name so a
 * niche sector (Forging, Cement, Power) still lands on relevant art.
 * Files are generated PNGs; add a slug here the day a new sector needs its
 * own image (everything unmapped falls back to `industrials`).
 */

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
    "automobiles": "auto",
    "auto ancillaries": "auto",
    ev: "auto",
    // industrials
    "capital goods": "capital-goods",
    "capital-goods": "capital-goods",
    machinery: "capital-goods",
    engineering: "capital-goods",
    "heavy engineering": "capital-goods",
    defence: "defense",
    aerospace: "defense",
    "aerospace & defence": "defense",
    "metals & mining": "materials",
    "metals and mining": "materials",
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
};

const slugify = (s: string) =>
    s.toLowerCase().trim().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The image path for a sector/industry name or taxonomy key, or null when
 *  nothing in the set is even a rough match (caller paints the tint instead). */
export function sectorImage(nameOrKey?: string | null): string | null {
    if (!nameOrKey) return null;
    // Taxonomy keys: "IN:SECTOR:IN01" — the display name rides beside them,
    // but a bare key still resolves through its last segment.
    const raw = String(nameOrKey).includes(":") ? String(nameOrKey).split(":").pop()! : String(nameOrKey);
    const slug = slugify(raw);
    if (!slug) return null;
    if (IMAGES.has(slug)) return `/sectors/${slug}.png`;
    const alias = ALIASES[slug] ?? ALIASES[raw.toLowerCase().trim()];
    if (alias && IMAGES.has(alias)) return `/sectors/${alias}.png`;
    return `/sectors/industrials.png`;
}

export default sectorImage;
