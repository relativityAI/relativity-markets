import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { useIconHover } from "@/components/icons/useIconHover";
import { cn } from "@/lib/utils";

/**
 * The desk: the page's name over a one-line summary, the drawers as a
 * horizontal tab strip under it, the active drawer's panel taking the rest.
 * One shell for every tabbed page in the app — the Runs page draws its own
 * head but reuses the same tab, so all three read as one product.
 */

export type DeskTab = {
    key: string;
    label: string;
    icon: React.ComponentType<any>;
    /** A count rides along only where it means something. */
    count?: number;
    disabled?: boolean;
    /** Small trailing note ("Soon") for a drawer that is not open yet. */
    note?: string;
    testid?: string;
};

/** One drawer, as a horizontal tab: the animated glyph answers the tab's own
 *  hover; the active tab sits on the accent underline. `busy` swaps the glyph
 *  for a spinner — the tab's own work is live (a run in flight). */
export function RailTab({
    active,
    icon: Icon,
    label,
    count,
    note,
    disabled,
    onClick,
    testid,
    busy,
}: {
    active: boolean;
    icon: React.ComponentType<any>;
    label: string;
    count?: number;
    note?: string;
    disabled?: boolean;
    onClick: () => void;
    testid?: string;
    busy?: boolean;
}) {
    const glyph = useIconHover();
    return (
        <button
            type="button"
            aria-current={active ? "page" : undefined}
            aria-disabled={disabled || undefined}
            data-testid={testid}
            onClick={() => { if (!disabled) onClick(); }}
            onMouseEnter={glyph.onMouseEnter}
            onMouseLeave={glyph.onMouseLeave}
            className={cn(
                "flex shrink-0 cursor-pointer items-center gap-2 border-b-2 pb-3 pt-2 text-left font-app-body text-body-lg font-normal transition-colors",
                active
                    ? "border-[var(--accent-primary)] text-[var(--ink-primary)]"
                    : disabled
                        ? "cursor-not-allowed border-transparent text-[var(--ink-tertiary)] opacity-55"
                        : "border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                "focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]",
            )}
        >
            {busy ? (
                <Loader2 size={15} aria-hidden className="shrink-0 motion-safe:animate-spin text-[var(--signal-live)]" />
            ) : (
                <Icon ref={glyph.ref} size={15} aria-hidden className="shrink-0" />
            )}
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {note && (
                <span className="shrink-0 rounded-[5px] bg-[var(--surface-recessed)] px-1.5 py-0.5 font-app-body text-micro leading-none text-[var(--ink-tertiary)]">
                    {note}
                </span>
            )}
            {count != null && count > 0 && (
                <span className="shrink-0 font-app-body text-caption tabular-nums text-[var(--ink-tertiary)]">{count}</span>
            )}
        </button>
    );
}

export function PageDesk({
    title,
    subtitle,
    tabs,
    active,
    onSelect,
    actions,
    railLabel = "Sections",
    testid,
    children,
}: {
    title: string;
    /** One line under the title — the keywords for what lives on this page. */
    subtitle?: string;
    tabs: DeskTab[];
    active: string;
    onSelect: (key: string) => void;
    /** Right-hand slot on the title line (rare — panels own their actions). */
    actions?: ReactNode;
    railLabel?: string;
    testid?: string;
    children: ReactNode;
}) {
    return (
        <div className="min-h-full bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
            <div className="flex w-full flex-col pt-10 pb-12">
                {/* Head — the page's name in Inter over a one-line summary of
                    what lives here. No card: the tab strip below carries the
                    structure. */}
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
                    <div className="min-w-0">
                        <h1 className="font-[family-name:var(--font-body)] text-[32px] leading-tight font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                            {title}
                        </h1>
                        {subtitle && (
                            <p className="mt-2.5 max-w-[72ch] font-app-body text-body-lg text-[var(--ink-tertiary)]">
                                {subtitle}
                            </p>
                        )}
                    </div>
                    {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
                </div>

                {/* The drawers, horizontal: the active tab on the accent
                    underline over one hairline. Sticky under its own canvas
                    wash, so the strip stays reachable while a long panel
                    scrolls; sideways scroll when the labels do not fit. */}
                <nav
                    aria-label={railLabel}
                    data-testid={testid}
                    className="sticky top-0 z-20 bg-[var(--surface-canvas)] pt-6"
                >
                    <div className="flex gap-x-7 overflow-x-auto border-b border-[var(--hairline)]">
                        {tabs.map((t) => (
                            <RailTab
                                key={t.key}
                                testid={t.testid}
                                active={active === t.key}
                                icon={t.icon}
                                label={t.label}
                                count={t.count}
                                note={t.note}
                                disabled={t.disabled}
                                onClick={() => onSelect(t.key)}
                            />
                        ))}
                    </div>
                </nav>

                <section className="mt-8 min-w-0">{children}</section>
            </div>
        </div>
    );
}

/**
 * The panel a drawer opens into: one floating card, an optional heading line
 * (name + count on the left, the drawer's own actions on the right), an
 * optional control strip ruled off above the content, then the content.
 */
export function DeskPanel({
    heading,
    count,
    actions,
    strip,
    children,
    className,
    testId,
}: {
    heading?: ReactNode;
    count?: ReactNode;
    actions?: ReactNode;
    /** One quiet row under the heading — search left, controls right. */
    strip?: ReactNode;
    children: ReactNode;
    className?: string;
    testId?: string;
}) {
    return (
        <div data-testid={testId} className={cn("card-shadow overflow-hidden rounded-[10px] bg-[var(--surface-floating)]", className)}>
            {(heading || actions) && (
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
                    <div className="flex min-w-0 items-baseline gap-2">
                        {heading && (
                            <h2 title={typeof heading === "string" ? heading : undefined} className="min-w-0 truncate font-app-body text-title leading-snug font-normal text-[var(--ink-primary)]">
                                {heading}
                            </h2>
                        )}
                        {count != null && (
                            <span className="shrink-0 font-app-body text-label font-normal tabular-nums text-[var(--ink-tertiary)]">
                                {count}
                            </span>
                        )}
                    </div>
                    {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
                </div>
            )}
            {strip && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
                    {strip}
                </div>
            )}
            {children}
        </div>
    );
}
