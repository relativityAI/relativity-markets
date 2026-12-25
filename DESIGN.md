# DESIGN.md — UI spec

Font: **Inter, Regular 400** everywhere (any Inter face renders at weight 400; no bold, no light).

## Text — never bold, never full caps

Column names, micro labels, kickers and legends read as **`Column One`** — normal case, weight 400.
The muted ink (`--ink-tertiary`) and the small size do the "header" work, not shouting. In dark
mode table column names are full white `#ffffff` (colour only — still weight 400, still normal case).

Where it lives: `.dt thead th` and `.micro-label` in `client/src/index.css` (the portfolio page's
`.pf .dt thead th` already follows this spec — sentence case, 400).

Where tokens live: `client/src/index.css` (`:root` light / `html.dark`) and `client/src/console.css` (shadcn tokens).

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

| Type | Fill | Ink |
|---|---|---|
| **heavy** | `#286cd2` | white — the **+Add** button on the portfolio page (solid blue, that's it) |
| **med** | `#eef3fc` | `#286cd2` |
| **light** | `#f2f4f7` | normal ink |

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

| Type | Fill | Ink | Border |
|---|---|---|---|
| **heavy** | `#286cd2` | white | — |
| **med** | `#20232a` | `#286cd1` | `#34383f`, very thin (1px) |
| **light** | `#202125` | `#9e9fa3` | — |

## Notes for agents

- Hover/selected tint `#e5eefa` is defined for light; the dark counterpart is `#21253B` (derived from the dark input slate).
- Every card carries a full 1px `#ebedf1` border in light (`.card-shadow`, console `[data-slot=card]`, `.pf-panel`); dark keeps its top-hairline-only look.
- Button variants map to: compat `Button` → `solid` = heavy, `accent`/`secondary` = med, `subtle`/`surface` = light; portfolio page → `.pf-btn.primary` = heavy, `.pf-btn` = light, theme tokens `--btn-heavy-*` / `--btn-med-*` / `--btn-light-*`; homepage finder pills → "Find awesome stocks" wears `.btn-heavy`, "Screen awesome stocks" wears `.btn-med` (classes in `index.css` beside `.cta-pill`).
- Search bars and inputs always take their edge from `--field-line`; input fill from `--field-surface`.
