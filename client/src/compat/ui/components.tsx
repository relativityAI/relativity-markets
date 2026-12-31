/**
 * Form components — the ones call sites still use, over plain DOM + Radix
 * (via the existing shadcn primitives where behavior matters).
 */
import { useState, type CSSProperties } from "react";
import { Slot as RSlot } from "radix-ui";
import { pseudoProps, Spinner } from "./primitives";

/* Loose prop bag: unknown props pass through to the element;
 * onValueChange/onClick are declared so inline callbacks get a contextual
 * signature instead of an implicit any. */
type AnyProps = Record<string, any> & {
    onValueChange?: (details: any) => void;
    onClick?: (event: any) => void;
};

/* ── Button ─────────────────────────────────────────────────────────────── */

type Variant = "solid" | "subtle" | "surface" | "outline" | "ghost" | "plain" | "accent" | "secondary" | "line" | "muted";

const BTN_PALETTE: Record<string, string> = {
    blue: "var(--accent-primary)",
    red: "var(--signal-negative-text)",
    teal: "var(--signal-positive)",
    green: "var(--signal-positive)",
    gray: "var(--ink-secondary)",
    yellow: "var(--signal-caution)",
    orange: "var(--signal-caution)",
};

function btnStyles(variant: Variant = "subtle", colorPalette?: string, _disabled?: boolean): CSSProperties {
    /* The three button designs (DESIGN.md): heavy / med / light, driven by
       theme tokens so dark mode flips fill and ink together. */
    switch (variant) {
        case "solid": {
            const palette = colorPalette ? BTN_PALETTE[colorPalette] : undefined;
            return palette ? { background: palette, color: "#fff" } : { background: "var(--btn-heavy-bg)", color: "var(--btn-heavy-ink)" };
        }
        case "accent":
        case "secondary":
            return { background: "var(--btn-med-bg)", color: "var(--btn-med-ink)", border: "1px solid var(--btn-med-border)" };
        case "outline":
        case "line":
            return { background: "transparent", color: "var(--ink-primary)", border: "var(--hairline-w) solid var(--field-line)" };
        case "ghost":
        case "plain":
        case "muted":
            return { background: "transparent", color: "var(--ink-secondary)" };
        case "surface":
        default: // subtle
            return { background: "var(--btn-light-bg)", color: "var(--btn-light-ink)", border: "1px solid var(--btn-light-border)" };
    }
}

export const Button = function Button(props: AnyProps) {
    const {
        variant, colorPalette, size = "md", loading, disabled,
        asChild, as, color, bg, ...raw
    } = props;
    const rest = pseudoProps(raw);
    const pad = size === "xs" ? { padding: "4px 8px", fontSize: "var(--text-caption)" }
        : size === "sm" ? { padding: "6px 12px", fontSize: "var(--text-label)" }
        : size === "lg" ? { padding: "10px 20px", fontSize: "var(--text-body-lg)" }
        : { padding: "8px 16px", fontSize: "var(--text-body-sm)" };
    const style: CSSProperties = {
        display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
        borderRadius: "var(--radius-box)",
        // Buttons do not inherit font-family from the page, so without this every
        // button renders in the browser's default UI font.
        fontFamily: "inherit",
        fontWeight: 500,
        cursor: disabled || loading ? "not-allowed" : "pointer",
        opacity: disabled || loading ? 0.55 : 1,
        border: "none",
        transition: "background-color 120ms, opacity 120ms",
        ...pad,
        ...(color ? { color } : {}),
        ...(bg ? { background: bg } : {}),
        ...btnStyles(variant, colorPalette, disabled),
        ...(rest.style || {}),
    };
    const Comp: any = as || "button";
    // asChild: merge button styles onto the single child (Chakra's Slot semantics).
    if (asChild) {
        return <RSlot.Root style={style} {...rest}>{props.children}</RSlot.Root>;
    }
    return (
        <Comp
            type={Comp === "button" && !("type" in rest) ? "button" : (rest as any).type}
            disabled={Comp === "button" ? disabled || loading : undefined}
            {...rest}
            style={style}
        >
            {loading && <Spinner size="sm" style={{ width: 14, height: 14 }} />}
            {props.children}
        </Comp>
    );
};

/* ── Switch ─────────────────────────────────────────────────────────────── */

export function Switch(props: AnyProps) {
    const { checked, defaultChecked, onCheckedChange, disabled, ...rest } = props;
    const [on, setOn] = useState(defaultChecked ?? false);
    const isOn = checked ?? on;
    return (
        <button
            type="button"
            role="switch"
            aria-checked={isOn}
            disabled={disabled}
            onClick={() => { const n = !isOn; setOn(n); onCheckedChange?.(n); }}
            {...rest}
            style={{
                width: 36, height: 20, borderRadius: 999,
                background: isOn ? "var(--accent-primary)" : "var(--hairline)",
                position: "relative", cursor: "pointer", border: "none", padding: 0,
                transition: "background-color 150ms",
                ...(rest.style || {}),
            }}
        >
            <span style={{
                position: "absolute", top: 2, left: isOn ? 18 : 2,
                width: 16, height: 16, borderRadius: "50%", background: "#fff",
                transition: "left 150ms", boxShadow: "0 1px 2px rgba(0,0,0,0.2)",
            }} />
        </button>
    );
}
