# Sector card images

Background art for sector/group surfaces (`client/src/lib/sectorImages.ts`
maps each taxonomy name → one of these files). Consumed by the group page's
header tile, ticker-logo fallbacks and the opportunities cards.

Current set: **JPEG photos, 640×400, landscape** — sourced from Pexels
(free license, attribution not required): circuit boards, bank facades,
hospitals, pills, pumpjacks, cars, groceries, factories, forges, jets,
gears, pylons, skylines, foundries, labs, towers.

    technology.jpg        financials.jpg      healthcare.jpg
    pharma.jpg            energy.jpg          auto.jpg
    consumer-staples.jpg  industrials.jpg     forging.jpg
    defense.jpg           capital-goods.jpg   utilities.jpg
    real-estate.jpg       materials.jpg       chemicals.jpg
    telecom.jpg

The `*.svg` files alongside are hand-drawn flat duotone fallback tiles —
unused while the JPEGs are in place; point `EXT` in sectorImages.ts at
".svg" to switch back to them (e.g. if a photo ever has to come down).

**How these reach every industry/sub-industry:** `lib/sectorArt.ts` walks
each node's taxonomy path and inherits the nearest ancestor that has an
image — a sub-industry lands on its broad sector's picture, and the day a
deeper bucket registers its own file, it takes over automatically (deepest
match wins). New broad-sector art = drop the file here + one alias line in
`sectorImages.ts`.

Any sector without its own file falls back to `industrials.jpg`; a missing
file entirely degrades the caller to its glyph/tint fallback (never a
broken image). Swap any photo by dropping a new file here with the same
name.
