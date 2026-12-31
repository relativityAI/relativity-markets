import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { motion, useDragControls, type PanInfo } from "motion/react";
import { Activity, Clock, GripVertical, History, Star, TrendingUp, ChartRadar, X, type LucideIcon } from "lucide-react";

/** Every card the dashboard ships, in default order — the feed's own
 *  story first: Opportunities, then the day's movers, then the market
 *  overview and the indices it quotes. The layout state in DashboardPage
 *  is an ordering of these ids plus a hidden list — anything not in
 *  either (a newly shipped card) lands visible at the end. */
export const ALL_CARDS = [
    "opportunities",
    "movers",
    "overview",
    "indices",
    "scheduled",
    "watchlists",
    "research",
    "insights",
] as const;
export type CardId = (typeof ALL_CARDS)[number];

/** The card's name — the add-card menu, the remove/grip button labels. The
 *  body owns the visible heading (the boards carry their own titles). */
export const CARD_TITLES: Record<CardId, string> = {
    overview: "Market overview",
    indices: "Indices",
    movers: "Stock movers",
    scheduled: "Scheduled agents",
    watchlists: "Watchlists",
    opportunities: "Opportunities",
    research: "My research",
    insights: "Research insights",
};

/** The glyph each flag-less card wears ahead of its title — one map for
 *  the strip heading and the add-card menu, so the two never drift. */
export const CARD_ICONS: Partial<Record<CardId, LucideIcon>> = {
    overview: Activity,
    scheduled: Clock,
    watchlists: Star,
    opportunities: TrendingUp,
    research: History,
    insights: ChartRadar,
};

/** The tinted glyph tile a card's title leads with — the design's
 *  light-blue chip: accent at the cta-pill's 14% tint (so it themes with
 *  the surface) with the lucide glyph in accent, 24px tile / 15px glyph. */
export function TitleChip({ icon: Icon, size = 24, glyph = 15 }: { icon: LucideIcon; size?: number; glyph?: number }) {
    return (
        <span
            className="flex shrink-0 items-center justify-center rounded-[6px]"
            style={{
                width: size,
                height: size,
                background: "color-mix(in srgb, var(--accent-primary) 14%, transparent)",
            }}
        >
            <Icon size={glyph} className="text-[var(--accent-primary)]" aria-hidden="true" />
        </span>
    );
}

/** Where a pointer event keeps its coordinates — motion hands drag the
 *  original event, which is a PointerEvent for mouse/pen/touch on modern
 *  Chromium but a TouchEvent on the fallback path. */
function clientOf(e: MouseEvent | TouchEvent | PointerEvent): { x: number; y: number } {
    if ("clientX" in e && typeof e.clientX === "number") return { x: e.clientX, y: e.clientY };
    const t = (e as TouchEvent).changedTouches?.[0];
    return t ? { x: t.clientX, y: t.clientY } : { x: 0, y: 0 };
}

/** The dashboard's uniform card: DESIGN.md's card edge, a thin utility
 *  strip (grip left, remove right) and a body that scrolls its own content.
 *  Drag only ever starts from the grip, so the body keeps its own scrolling
 *  and its links/buttons stay clickable. The drop point goes back to the
 *  page as client coordinates; the page moves the card to the nearest slot. */
export function DashboardCard({
    id,
    title,
    action,
    canRemove,
    onRemove,
    onMoveBy,
    onDropAt,
    children,
}: {
    id: CardId;
    /** The strip's heading — a string for most cards, a node for the
     *  boards (flag and floor badge ride along). */
    title: ReactNode;
    /** An optional control on the title line — the card that offers a way
     *  in ("View all") carries it beside its heading, not on its own row. */
    action?: ReactNode;
    /** False on the last remaining card — a dashboard always shows one. */
    canRemove: boolean;
    onRemove: () => void;
    /** Keyboard reorder from the grip: one slot earlier / later. */
    onMoveBy: (delta: -1 | 1) => void;
    /** The drag ended at this client-space point. */
    onDropAt: (point: { x: number; y: number }) => void;
    children: ReactNode;
}) {
    const controls = useDragControls();
    const [dragging, setDragging] = useState(false);
    /** The drag's start in both coordinate spaces: the drop is the start's
     *  client position plus the pointer's travel, so it stays right whatever
     *  space `info.point` uses. */
    const start = useRef<{ point: { x: number; y: number }; client: { x: number; y: number } } | null>(null);
    /** The buttons' labels come from the registry, not the heading node. */
    const label = CARD_TITLES[id];

    const focusRing =
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";
    /* 26px targets (p-1.5 + the 14px glyph) — the grip needs to be an easy
       grab, and the remove hit area comes along. `cursor-pointer` keeps the
       remove reading as a button under the strip's own grab cursor. */
    const stripBtn = `cursor-pointer rounded-[4px] p-1.5 text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] disabled:pointer-events-none disabled:opacity-40 ${focusRing}`;

    return (
        <motion.div
            data-card={id}
            layout
            // Entrance only — 160ms ease-out from 0.97 (a view's first
            // load and a card added back are the infrequent moments worth
            // staging); reduced motion keeps the fade, drops the travel.
            // Removals unmount at once — the neighbours' layout spring
            // animates the gap, which is the motion that matters.
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{
                duration: 0.16,
                ease: [0.2, 0, 0, 1],
                layout: { type: "spring", duration: 0.3, bounce: 0 },
            }}
            drag
            dragListener={false}
            dragControls={controls}
            dragSnapToOrigin
            dragMomentum={false}
            onDragStart={(e, info: PanInfo) => {
                setDragging(true);
                start.current = { point: info.point, client: clientOf(e) };
            }}
            onDragEnd={(_e, info: PanInfo) => {
                setDragging(false);
                const s = start.current;
                start.current = null;
                if (!s) return;
                onDropAt({
                    x: s.client.x + (info.point.x - s.point.x),
                    y: s.client.y + (info.point.y - s.point.y),
                });
            }}
            whileDrag={{ scale: 1.02, zIndex: 50, boxShadow: "0 16px 40px rgb(0 0 0 / 0.18)" }}
            className={`group/card relative flex h-[480px] flex-col overflow-hidden rounded-[8px] card-edge bg-[var(--surface-floating)]${
                dragging ? " cursor-grabbing" : ""
            }`}
        >
            {/* The strip: the title owns the left, the controls sit right —
                no rule between it and the body, so the heading reads as the
                card's own top section. The whole strip (bar the two buttons)
                is the drag surface, so reordering never needs the tiny grip. */}
            <div
                onPointerDown={(e: ReactPointerEvent) => {
                    if ((e.target as HTMLElement).closest("button")) return;
                    controls.start(e);
                }}
                className="flex h-11 shrink-0 cursor-grab touch-none items-center gap-1.5 px-3 pt-3 select-none active:cursor-grabbing"
            >
                <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden font-app-body text-title leading-[1.3] font-normal text-[var(--ink-primary)]">
                    {typeof title === "string" ? <span className="truncate">{title}</span> : title}
                </span>
                {action && <span className="shrink-0">{action}</span>}
                <button
                    type="button"
                    aria-label={`${label} card — drag to reorder, or press the arrow keys`}
                    title="Drag to reorder · arrow keys move"
                    onPointerDown={(e: ReactPointerEvent) => {
                        if (e.button === 0) controls.start(e);
                    }}
                    onKeyDown={(e: KeyboardEvent) => {
                        if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                            e.preventDefault();
                            onMoveBy(-1);
                        } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                            e.preventDefault();
                            onMoveBy(1);
                        }
                    }}
                    className={`cursor-grab touch-none ${stripBtn} active:cursor-grabbing`}
                >
                    <GripVertical size={14} aria-hidden="true" />
                </button>
                <button
                    type="button"
                    onClick={onRemove}
                    disabled={!canRemove}
                    aria-label={`Remove ${label} card`}
                    title={canRemove ? "Remove card" : "The last card can't be removed"}
                    className={stripBtn}
                >
                    <X size={14} aria-hidden="true" />
                </button>
            </div>
            {/* No `overscroll-contain`: a card is not an overlay, and with
                it the wheel died at a card's edge instead of carrying on to
                the page — reaching the end of a card now chains to the page
                scroll (better-ui: contain belongs to dialogs and menus).
                `@container` makes the card's own width the query the board
                tables hide columns against — a 2/3-col card drops its least
                important columns instead of scrolling sideways. */}
            <div className="@container min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {children}
            </div>
        </motion.div>
    );
}