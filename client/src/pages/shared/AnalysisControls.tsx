import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { motion, AnimatePresence } from "motion/react";
import { MdCheck } from "react-icons/md";
import { FIELD_TRIGGER } from "@/lib/fields";

const font = "var(--font-body)";
const ink1 = "var(--ink-primary)";
const ink2 = "var(--ink-secondary)";
const ink3 = "var(--ink-tertiary)";
const panel = "var(--surface-panel)";
const recessed = "var(--surface-recessed)";
const hairline = "var(--hairline)";
const positive = "var(--signal-positive)";
const canvas = "var(--surface-canvas)";

export function MenuDropdown({ value, placeholder, search, logo, chips, tall, compact, disabled, children }: {
    value: string | null;
    placeholder: string;
    /** In-place search: the trigger itself is the text input — no header block in the panel. */
    search?: { value: string; onChange: (v: string) => void; placeholder?: string };
    /** Optional icon shown before the trigger's value. */
    logo?: ReactNode;
    /** Multi-select picks, rendered on their own line INSIDE the trigger, so
     *  they stay visible while the panel is open over them. Passing chips
     *  grows the trigger; passing none keeps the fixed one-line field. */
    chips?: ReactNode;
    /** Grow the trigger to a tall field — room for a big leading logo (the
     *  agent picker wears the card's mark at 40px instead of the 16px chip). */
    tall?: boolean;
    /** 28px instead of the form's 36 — the compact control rhythm. */
    compact?: boolean;
    disabled?: boolean;
    children: (close: () => void) => ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const [refocusTick, setRefocusTick] = useState(0);
    // The panel's id: the search trigger is a combobox, so aria-expanded on
    // it needs a listbox to point at (aria-controls), and axe rejects
    // aria-expanded on a plain textbox.
    const panelId = useId();
    // Set while we return focus after a selection: that focus event must not
    // re-open the panel (a picked value would show as an empty search box).
    const skipNextOpenRef = useRef(false);
    const [panelEl, setPanelEl] = useState<HTMLDivElement | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLDivElement>(null);

    const close = useCallback(() => {
        if (panelEl && panelEl.contains(document.activeElement)) setRefocusTick((t) => t + 1);
        setOpen(false);
    }, [panelEl]);

    useEffect(() => {
        if (refocusTick > 0 && !open) {
            const target = rootRef.current?.querySelector("input") ?? triggerRef.current;
            skipNextOpenRef.current = true;
            target?.focus();
            queueMicrotask(() => {
                skipNextOpenRef.current = false;
            });
        }
    }, [refocusTick, open]);

    // Closing (selection, outside click, Escape) always starts the next open fresh.
    useEffect(() => {
        if (!open) search?.onChange("");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    useEffect(() => {
        if (disabled) setOpen(false);
    }, [disabled]);

    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, []);

    const focusOption = useCallback((idx: number) => {
        const opts = Array.from(panelEl?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
        if (!opts.length) return;
        const i = Math.min(Math.max(idx, 0), opts.length - 1);
        opts[i].focus();
        opts[i].scrollIntoView({ block: "nearest" });
    }, [panelEl]);

    useEffect(() => {
        if (open) {
            // Searchable panels open straight into their own text input (the
            // trigger); plain lists land on the first option.
            const input = rootRef.current?.querySelector("input");
            if (input) {
                input.focus();
                return;
            }
            const opts = Array.from(panelEl?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
            const current = opts.indexOf(document.activeElement as HTMLElement);
            focusOption(current >= 0 ? current : 0);
        }
    }, [open, focusOption, panelEl]);

    const onTriggerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Escape" && open) {
            e.preventDefault();
            close();
            return;
        }
        if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
            if (!open) {
                e.preventDefault();
                setOpen(true);
            } else if (e.target instanceof HTMLInputElement && e.key === "ArrowDown") {
                e.preventDefault();
                focusOption(0);
            }
        }
    };

    const moveOption = (delta: number) => {
        const opts = Array.from(panelEl?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
        const cur = opts.indexOf(document.activeElement as HTMLElement);
        focusOption(cur + delta);
    };

    const onPanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            moveOption(e.key === "ArrowDown" ? 1 : -1);
        } else if (e.key === "Escape") {
            e.preventDefault();
            close();
        } else if (e.key === "Tab") {
            setOpen(false);
        }
    };

    return (
        <div ref={rootRef} style={{ position: "relative" }}>
            <motion.div
                ref={triggerRef}
                role={search ? undefined : "button"}
                tabIndex={search ? undefined : disabled ? -1 : 0}
                aria-disabled={disabled || undefined}
                aria-expanded={search ? undefined : open}
                aria-haspopup={search ? undefined : "listbox"}
                onClick={() => { if (!disabled) (search ? setOpen(true) : setOpen((o) => !o)); }}
                onFocus={
                    search && !disabled
                        ? () => {
                              if (skipNextOpenRef.current) return;
                              setOpen(true);
                          }
                        : undefined
                }
                onKeyDown={disabled ? undefined : onTriggerKeyDown}
                whileTap={{ scale: 0.96 }}
                className={`${FIELD_TRIGGER} flex ${chips ? "min-h-9 flex-wrap py-1.5" : tall ? "min-h-14 py-2" : compact ? "h-7" : "h-9"} items-center gap-x-1.5 gap-y-2 ${disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`}
            >
                {logo && <span style={{ display: "inline-flex", flexShrink: 0, marginRight: 2 }}>{logo}</span>}
                {search ? (
                    <input
                        disabled={disabled}
                        value={open || search.value ? search.value : (value ?? "")}
                        placeholder={open ? (search.placeholder ?? placeholder) : placeholder}
                        onChange={(e) => {
                            search.onChange(e.target.value);
                            // Typing must open the panel even if focus didn’t
                            // (e.g. refocus after a prior pick) — otherwise the
                            // keystrokes hit a closed list and vanish.
                            if (!disabled) setOpen(true);
                        }}
                        aria-label={placeholder}
                        role="combobox"
                        aria-expanded={open}
                        aria-controls={open ? panelId : undefined}
                        aria-autocomplete="list"
                        aria-haspopup="listbox"
                        className="text-base md:text-sm"
                        style={{
                            flex: 1,
                            minWidth: 0,
                            border: "none",
                            outline: "none",
                            background: "transparent",
                            padding: 0,
                            fontFamily: font,
                            fontWeight: 400,
                            color: ink1,
                        }}
                    />
                ) : (
                    <span
                        style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            fontSize: "var(--text-body)",
                            fontFamily: font,
                            fontWeight: 400,
                            color: value ? ink1 : ink3,
                        }}
                    >
                        {value || placeholder}
                    </span>
                )}
                <motion.span
                    animate={{ rotate: open ? 180 : 0 }}
                    transition={{ type: "spring", bounce: 0, duration: 0.25 }}
                    style={{ display: "inline-flex", flexShrink: 0, color: ink3 }}
                >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m6 9 6 6 6-6" />
                    </svg>
                </motion.span>
                {chips && <span className="flex w-full flex-wrap items-center gap-1.5">{chips}</span>}
            </motion.div>
            <AnimatePresence>
                {open && (
                    <motion.div
                        ref={setPanelEl}
                        id={panelId}
                        role="listbox"
                        tabIndex={-1}
                        initial={{ opacity: 0, scale: 0.985, y: -3 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.99, y: -2, transition: { duration: 0.12, ease: "easeOut" } }}
                        transition={{ type: "spring", bounce: 0, duration: 0.25 }}
                        onKeyDown={onPanelKeyDown}
                        style={{
                            position: "absolute",
                            top: "calc(100% + 6px)",
                            left: 0,
                            right: 0,
                            zIndex: 50,
                            transformOrigin: "top left",
                            background: canvas,
                            border: `1px solid ${hairline}`,
                            borderRadius: "12px",
                            padding: "4px",
                            maxHeight: "320px",
                            overflowY: "auto",
                            // The list scrolls; never let its tail spin the page behind it.
                            overscrollBehavior: "contain",
                            outline: "none",
                        }}
                        className="listbox-panel"
                    >
                        {children(close)}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

export function DropdownItem({ label, sub, tag, selected, logo, onClick, id, active, quiet }: {
    label: string;
    sub?: ReactNode;
    /** Right-aligned trailing chip — rendered in the lighter ink (e.g. market name). */
    tag?: string;
    selected?: boolean;
    logo?: ReactNode;
    onClick: () => void;
    /** Combobox wiring: element id + keyboard-cursor tint (no checkmark). */
    id?: string;
    active?: boolean;
    /** Long lists drop the spring for a plain button: a keystroke that
     *  re-filters 200+ rows must not re-animate every one of them. */
    quiet?: boolean;
}) {
    const style: React.CSSProperties = {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        width: "100%",
        textAlign: "left",
        padding: "8px 10px",
        border: "none",
        // Inner radius: the panel's 12px is this plus its 4px padding.
        borderRadius: "8px",
        background: active ? "var(--surface-recessed)" : "transparent",
        cursor: "pointer",
    };
    /* No outline: "none" — the global :focus-visible ring shows; inset
       offset so the ring isn’t clipped by the panel's scroll box. */
    const a11y = {
        role: "option" as const,
        id,
        "aria-selected": selected ?? active,
        tabIndex: -1,
        onClick,
        style,
        className: "focus-visible:[outline-offset:-2px]",
    };
    const body = (
        <>
            {logo && <span style={{ display: "inline-flex", flexShrink: 0 }}>{logo}</span>}
            <span style={{ flex: 1, minWidth: 0 }}>
                <span
                    style={{
                        display: "block",
                        fontSize: "var(--text-body-sm)",
                        fontFamily: font,
                        fontWeight: selected ? 500 : 400,
                        color: ink1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                    }}
                >
                    {label}
                </span>
                {sub && (
                    <span
                        style={{
                            display: "block",
                            fontSize: "var(--text-caption)",
                            fontWeight: 400,
                            fontFamily: font,
                            color: ink3,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                        }}
                    >
                        {sub}
                    </span>
                )}
            </span>
            {tag && (
                <span
                    style={{
                        flexShrink: 0,
                        fontSize: "var(--text-caption)",
                        fontWeight: 300,
                        fontFamily: font,
                        color: ink3,
                        whiteSpace: "nowrap",
                    }}
                >
                    {tag}
                </span>
            )}
            {selected && (
                <motion.span
                    initial={{ scale: 0.4, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ type: "spring", bounce: 0.3, duration: 0.25 }}
                    style={{ display: "inline-flex", flexShrink: 0 }}
                >
                    <MdCheck size={13} color={positive} />
                </motion.span>
            )}
        </>
    );
    if (quiet) return <button type="button" {...a11y}>{body}</button>;
    return (
        <motion.button
            type="button"
            {...a11y}
            whileTap={{ scale: 0.96 }}
            transition={{ type: "spring", bounce: 0, duration: 0.12 }}
        >
            {body}
        </motion.button>
    );
}

type PressButtonProps = {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    flex?: boolean;
    style?: React.CSSProperties;
};

export function PrimaryButton({ children, onClick, disabled, flex, style }: PressButtonProps) {
    return (
        <motion.button
            type="button"
            data-solid=""
            disabled={disabled}
            onClick={onClick}
            whileTap={disabled ? undefined : { scale: 0.96 }}
            transition={{ type: "spring", bounce: 0, duration: 0.15 }}
            style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                flex: flex ? 1 : undefined,
                width: flex ? undefined : "100%",
                height: "44px",
                padding: "0 18px",
                background: disabled ? recessed : ink1,
                color: disabled ? ink3 : canvas,
                border: "none",
                borderRadius: "9999px",
                fontFamily: font,
                fontWeight: 500,
                fontSize: "var(--text-body)",
                cursor: disabled ? "default" : "pointer",
                boxShadow: disabled
                    ? "none"
                    : `inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 1px 2px color-mix(in srgb, ${ink1} 14%, transparent)`,
                ...style,
            }}
        >
            {children}
        </motion.button>
    );
}

export function SecondaryButton({ children, onClick, disabled, flex, style }: PressButtonProps) {
    return (
        <motion.button
            type="button"
            data-solid=""
            disabled={disabled}
            onClick={onClick}
            whileTap={disabled ? undefined : { scale: 0.96 }}
            transition={{ type: "spring", bounce: 0, duration: 0.15 }}
            style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                flex: flex ? 1 : undefined,
                height: "38px",
                padding: "0 16px",
                background: panel,
                color: ink2,
                border: `1px solid ${hairline}`,
                borderRadius: "9999px",
                fontFamily: font,
                fontWeight: 500,
                fontSize: "var(--text-body-sm)",
                cursor: disabled ? "default" : "pointer",
                ...style,
            }}
        >
            {children}
        </motion.button>
    );
}

export function ResumingButton({ children, style }: { children: ReactNode; style?: React.CSSProperties }) {
    return (
        <button
            type="button"
            data-solid=""
            disabled
            style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                width: "100%",
                height: "44px",
                background: recessed,
                color: ink3,
                border: "none",
                borderRadius: "12px",
                fontFamily: font,
                fontWeight: 500,
                fontSize: "var(--text-body)",
                cursor: "default",
                ...style,
            }}
        >
            {children}
        </button>
    );
}
