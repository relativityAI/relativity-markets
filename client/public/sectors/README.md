# Sector card images

Background art for Awesome Sectors opportunity cards (`client/src/lib/sectorImages.ts`
maps each taxonomy name → one of these files).

Expected files (PNG, ~640×400, landscape):

    technology.png        financials.png      healthcare.png
    pharma.png            energy.png          auto.png
    consumer-staples.png  industrials.png     forging.png
    defense.png           capital-goods.png   utilities.png
    real-estate.png       materials.png       chemicals.png
    telecom.png

Any sector without its own file falls back to `industrials.png`; a missing
file entirely degrades the card to its tinted strip (never a broken image).

Style: muted duotone, deep teal `#0E7490` + warm zinc grey, flat editorial
illustration, no text/logos. AI generation is blocked on billing right now —
add balance and ask for the set, or drop real photos here (any license you
have rights to).
