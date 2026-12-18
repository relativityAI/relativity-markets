import type { ReactNode } from "react";
import { useIconHover } from "@/components/icons/useIconHover";
import { cn } from "@/lib/utils";

/**
 * The desk: a full-width title bar, a sticky rail of drawers on the left, the
 * active drawer's panel taking the rest. One shell for every tabbed page in
 * the app — the Runs page drew its own, this is the shared version the
 * Workspace and Settings wear, so all three read as one product.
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

/** One drawer: the animated glyph answers the tab's own hover; the active
 *  drawer wears the accent tint. */
export function RailTab({
    active,
    icon: Icon,
    label,
    count,
    note,
    disabled,
    onClick,
    testid,
}: {
    active: boolean;
    icon: React.ComponentType<any>;
    label: string;
    count?: number;
    note?: string;
    disabled?: boolean;
    onClick: () => void;
    testid?: string;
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
                "flex w-full items-center gap-2.5 rounded-[8px] px-3 py-2 text-left font-app-body text-body-sm font-normal transition-colors",
                active
                    ? "cursor-pointer bg-[color-mix(in_srgb,var(--accent-primary)_10%,transparent)] text-[var(--accent-primary)]"
                    : disabled
                        ? "cursor-not-allowed text-[var(--ink-tertiary)] opacity-55"
                        : "cursor-pointer text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:[background-color:var(--surface-raised)]",
            )}
        >
            <Icon ref={glyph.ref} size={15} aria-hidden className="shrink-0" />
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
    tabs,
    active,
    onSelect,
    actions,
    railLabel = "Sections",
    testid,
    children,
}: {
    title: string;
    tabs: DeskTab[];
    active: string;
    onSelect: (key: string) => void;
    /** Right-hand slot on the title bar (rare — panels own their actions). */
    actions?: ReactNode;
    railLabel?: string;
    testid?: string;
    children: ReactNode;
}) {
    return (
        <div className="min-h-full bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
            <div className="flex w-full flex-col pt-6 pb-10">
                {/* Title bar — the page's name, nothing else. It holds its
                    place while the panel scrolls, and the rail sticks below
                    it (its top offset is the bar's own height plus the gap),
                    so the two never trade places. */}
                <div className="card-shadow sticky top-6 z-20 flex items-center justify-between gap-3 rounded-[10px] bg-[var(--surface-floating)] px-4 py-3">
                    <h1 title={title} className="min-w-0 truncate font-app-body text-[28px] leading-tight font-normal text-[var(--ink-primary)]">
                        {title}
                    </h1>
                    {actions}
                </div>

                <div className="mt-4 grid grid-cols-1 gap-6 md:grid-cols-[200px_minmax(0,1fr)] md:gap-8">
                    {/* The rail's cell stretches the full row height; the card
                        inside it sticks, so its top edge sits flush with the
                        panel's and stays in view while the panel scrolls. */}
                    <div>
                        <nav
                            aria-label={railLabel}
                            data-testid={testid}
                            className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-2 md:sticky md:top-[84px]"
                        >
                            <div className="flex flex-col gap-1">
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
                    </div>

                    <section className="min-w-0">{children}</section>
                </div>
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
}: {
    heading?: ReactNode;
    count?: ReactNode;
    actions?: ReactNode;
    /** One quiet row under the heading — search left, controls right. */
    strip?: ReactNode;
    children: ReactNode;
    className?: string;
}) {
    return (
        <div className={cn("card-shadow overflow-hidden rounded-[10px] bg-[var(--surface-floating)]", className)}>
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
