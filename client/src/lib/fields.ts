/**
 * The one field look — inputs, textareas and dropdown triggers across every
 * form and popup in the app.
 *
 * A field carries no fill of its own: `--field-line` (a deliberately soft
 * boundary — index.css records the measured trade against WCAG 1.4.11) and
 * a normal 8px
 * corner are what make it read as a control lying on the dialog's own
 * surface, instead of a second, greyer box inside the card. The border is
 * also the only thing that changes on hover/focus, so states never move the
 * layout.
 *
 * Focus is the global `:focus-visible` ring from index.css (2px accent) —
 * these classes deliberately do not set `outline-none`. `text-base md:text-sm`
 * keeps iOS from auto-zooming into sub-16px text, `font-normal` keeps field
 * text at 400 where the page body runs light. Height and width stay with the
 * caller (`h-8` in toolbars, `h-9` in forms) so adopting the look never
 * moves anything else.
 */
const FIELD_BASE =
    "min-w-0 rounded-[8px] bg-transparent px-3 text-base md:text-sm font-normal text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-tertiary)]";

// Light: DESIGN.md's input edge (#e4e7ec = --field-line). Dark: same edge as
// the agent chips (--hairline), not --field-line.
export const FIELD = `${FIELD_BASE} border border-[var(--field-line)] dark:border-[var(--hairline)] hover:border-[var(--ink-tertiary)]`;

/** The same edge with DESIGN.md's resting fill (`--field-surface`): a field
 *  sitting on chrome — the navbar band — needs its own surface to read as a
 *  control instead of a hole in the bar. The field face matches every other
 *  search bar in the app (16px, stepping to 14 from md) and carries no
 *  weight pin: it takes the weight of the surface that holds it. */
export const FIELD_FILLED =
    "min-w-0 rounded-[8px] border border-[var(--field-line)] dark:border-[var(--hairline)] bg-[var(--field-surface)] px-3 text-base md:text-sm text-[var(--ink-primary)] transition-colors placeholder:text-[var(--ink-tertiary)] hover:border-[var(--ink-tertiary)]";

/** The same, with room for a leading icon (search fields) — and the
 *  market button's own edge: a hairline at rest, the accent lighting it
 *  on hover, so every search bar in the app answers the pointer the way
 *  the navbar's country select does. */
export const FIELD_SEARCH = `${FIELD_BASE} border border-[var(--field-line)] dark:border-[var(--hairline)] pl-8 hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))]`;

/** The same, for a textarea — content padding instead of a line height. */
export const FIELD_AREA = `${FIELD} py-2`;

/**
 * A composite trigger: a listbox/combobox button, or a trigger whose own
 * text input is the field. Keyboard focus lands on the inner control, so the
 * open/focused state shows as the trigger's line turning accent — the
 * trigger is the thing the eye is already on.
 */
export const FIELD_TRIGGER =
    "min-w-0 rounded-[8px] border border-[var(--field-line)] bg-transparent px-3 text-base md:text-sm font-normal text-[var(--ink-primary)] transition-colors hover:border-[var(--ink-tertiary)] focus-within:border-[var(--accent-primary)]";
