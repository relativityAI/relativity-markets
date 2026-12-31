# DESIGN.md — UI spec

Font: **Inter, Regular 400** everywhere (any Inter face renders at weight 400; no bold, no light).

## Text — never bold, never full caps

Column names, micro labels, kickers and legends read as **`Column One`** — normal case, weight 400.
The muted ink (`--ink-tertiary`) and the small size do the "header" work, not shouting. In dark
mode table column names are full white `#ffffff` (colour only — still weight 400, still normal case).

Where it lives: `.dt thead th` and `.micro-label` in `client/src/index.css` (the portfolio page's
`.pf .dt thead th` already follows this spec — sentence case, 400).

Where tokens live: `client/src/index.css` (`:root` light / `html.dark`) and `client/src/console.css` (shadcn tokens).

## Buttons — anatomy (same for every type, both modes)

The reference pair is the portfolio header: **`Reports` = light**, **`+ Add` = heavy**
(the screenshot — a dark canvas, grey quiet button next to the solid blue one).

```
[leading icon 14px]   Label   [ChevronDown 13px]
```

| Property | Value |
|---|---|
| layout | `inline-flex`, vertically centered, `gap: 6px` |
| height | 28px on the portfolio canvas; 34px in dialogs/forms |
| padding | `0 13px` |
| radius | 6px (`--pf-r-control`) |
| label | sentence case, 0.8rem Inter, one line, never wraps, never all-caps |
| leading icon | 14px (FileText, Plus, Upload…) — always present |
| trailing chevron | 13px ChevronDown — only when the button opens a menu |
| border | none, unless the type says otherwise (only `med` in dark has one) |

- **light** = the `Reports` button: quiet grey fill, muted ink, no border — recedes.
- **heavy** = the `+ Add` button: solid blue fill, white ink, no border — the one loud control.
- **med** = in between: tinted fill, accent ink (+ hairline border in dark mode).

## Light mode

| Token | Value |
|---|---|
| bg | `#ffffff` |
| card bg | `#f9fafb` |
| card border | `#ebedf1`, thinnest (1px), all sides |
| table color | same as bg (`#ffffff`) |
| form input & all search-bar borders | `#e4e7ec` |
| hovered / clicked / selected buttons or cards | `#e5eefa` |

### Buttons — 3 types (light)

| Type | Fill | Ink | Border | Looks like |
|---|---|---|---|---|
| **heavy** | `#286cd2` | `#ffffff` | none | the **+ Add** button — solid blue, white text |
| **med** | `#eef3fc` | `#286cd2` | none | pale blue tint, blue text |
| **light** | `#f2f4f7` | normal ink | none | the **Reports** button — quiet grey, muted text |

## Dark mode

| Token | Value |
|---|---|
| bg | `#141519` |
| card bg | `#1A1D24` |
| table rows | alternating `#1A1C21` / `#141519` |
| table column names | full white `#ffffff` |
| form input color | `#21253B` |
| form input border | `#3D4053` |

### Buttons — 3 types (dark)

| Type | Fill | Ink | Border | Looks like |
|---|---|---|---|---|
| **heavy** | `#286cd2` | `#ffffff` | none | the **+ Add** button — solid blue, white text |
| **med** | `#20232a` | `#286cd1` | `#34383f`, 1px | dark slate, blue text, hairline edge |
| **light** | `#202125` | `#9e9fa3` | none | the **Reports** button — quiet grey, muted text |

## Notes for agents

- Rating colours (stars, verdict words, badges, donuts, accuracy): green `#22C55E`, yellow `#FACC15`, red `#EF4444` — one palette, `RATING` in `client/src/lib/analysisFormat.ts`.
- Hover/selected tint `#e5eefa` is defined for light; the dark counterpart is `#21253B` (derived from the dark input slate).
- Every card carries a full 1px `#ebedf1` border in light (`.card-shadow`, console `[data-slot=card]`, `.pf-panel`); dark keeps its top-hairline-only look.
- Button variants map to: compat `Button` → `solid` = heavy, `accent`/`secondary` = med, `subtle`/`surface` = light; portfolio page → `.pf-btn.primary` = heavy, `.pf-btn` = light, theme tokens `--btn-heavy-*` / `--btn-med-*` / `--btn-light-*`; homepage finder pills → "Find awesome stocks" wears `.btn-heavy`, "Screen awesome stocks" wears `.btn-med` (classes in `index.css` beside `.cta-pill`).
- Dashboard card title icons: a card whose title carries an exchange mark (the indices/movers flags) wears it raw; every other card leads its title with a **title chip** — a 24px `rounded-[6px]` tile filled with `color-mix(in srgb, var(--accent-primary) 14%, transparent)` (the cta-pill tint, so it themes both modes) and a 15px lucide glyph in `--accent-primary` (Market overview → `Activity`, Scheduled agents → `Clock`, Watchlists → `Star`, Opportunities → `TrendingUp`, My research → `History`, Research insights → `ChartRadar`). The strip title sits in a 44px header row with 12px of top padding (`h-11 pt-3`, `px-3`), so the title clears the card's top edge; the flag/glyph stays optically centred on the title line.
- Search bars and inputs always take their edge from `--field-line`; input fill from `--field-surface`.
