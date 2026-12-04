import { useEffect, useState, type CSSProperties, type ReactNode, type ComponentType } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Clock, Play, Earth, LayoutGrid, CalendarDays, ArrowRight, RotateCcwClock } from "lucide-react";
import { AnalysisService, API_BASE, PluginService, WatchlistService, type CronJobRow, type PluginSummary } from "@/db";
import sp500Logo from "@/assets/indices/s-and-p-500.svg";
import nasdaq100Logo from "@/assets/indices/nasdaq-100.svg";
import sensexLogo from "@/assets/indices/bse-sensex.svg";
import ScheduleCalendar from "@/components/ScheduleCalendar";
import WatchlistPanel from "@/components/WatchlistPanel";
import { TickerLogo } from "@/lib/sourceLogos";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";
import { Tooltip } from "radix-ui";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** Big borderless pill shown under an empty section. */
function BigGhost({ to, icon: Icon, children }: { to: string; icon: ComponentType<{ size?: number }>; children: ReactNode }) {
    return (
        <Link
            to={to}
            className="mt-3 flex h-14 w-full items-center justify-center gap-2.5 rounded-[12px] border-0 bg-[var(--surface-raised)] font-app-body text-[15px] font-normal text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised-hover)] hover:text-[var(--ink-primary)]"
        >
            <Icon size={18} />
            {children}
        </Link>
    );
}

/** One left-rail tool: icon button + tooltip opening to its right. Active
 *  tools get the raised chip and full ink; the calendar keeps its live blue
 *  via `color`. `hover:[background-color:…]` (not hover:bg-*) because
 *  index.css kills every hover:bg utility globally. */
function RailIcon({ icon: Icon, label, tip, active, color, onPress }: {
    icon: ComponentType<{ size?: number }>;
    label: string;
    tip: string;
    active: boolean;
    color?: string;
    onPress: () => void;
}) {
    return (
        <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
                <Tooltip.Trigger asChild>
                    <button
                        type="button"
                        onClick={onPress}
                        aria-pressed={active}
                        aria-label={label}
                        className={`flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[8px] transition-colors ${
                            active
                                ? "bg-[var(--surface-raised)] text-[var(--ink-primary)]"
                                : "text-[var(--ink-tertiary)] hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)]"
                        }`}
                        style={color ? { color } : undefined}
                    >
                        <Icon size={20} />
                    </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                    <Tooltip.Content
                        side="right"
                        sideOffset={6}
                        style={{
                            background: "var(--surface-inverse)",
                            color: "var(--ink-inverse-primary)",
                            fontSize: "11.5px",
                            padding: "5px 8px",
                            borderRadius: 4,
                            zIndex: 60,
                        }}
                    >
                        {tip}
                    </Tooltip.Content>
                </Tooltip.Portal>
            </Tooltip.Root>
        </Tooltip.Provider>
    );
}

/** TradingView heatmap embed (iframe widget). NIFTY50 is in TradingView's
 *  dataset list but the embed silently falls back to SPX500 for it — verified
 *  by rendering SPX500/NIFTY50/NIFTY/SENSEX side by side — so India is SENSEX. */
const HEATMAP_SOURCES = [
    { id: "SPX500", label: "S&P 500", symbol: "^GSPC", logo: sp500Logo },
    { id: "NASDAQ100", label: "Nasdaq 100", symbol: "^NDX", logo: nasdaq100Logo },
    { id: "SENSEX", label: "Sensex", symbol: "^BSESN", logo: sensexLogo },
] as const;

const HEATMAP_KEY = "relativity.heatmapSource";

/** Market overview's built-in tab toggle: the same indices the heatmap
 *  offers, plus the large caps the watchlist tracks. */
const OVERVIEW_TABS = [
    {
        title: "Indices",
        symbols: [
            { s: "FOREXCOM:SPXUSD", d: "S&P 500" },
            { s: "FOREXCOM:NSXUSD", d: "Nasdaq 100" },
            { s: "BSE:SENSEX", d: "Sensex" },
            { s: "FTSE:UKX", d: "FTSE 100" },
            { s: "FOREXCOM:NI225", d: "Nikkei 225" },
        ],
    },
    {
        title: "Stocks",
        symbols: [
            { s: "NASDAQ:AAPL", d: "Apple" },
            { s: "NASDAQ:NVDA", d: "NVIDIA" },
            { s: "NASDAQ:MSFT", d: "Microsoft" },
            { s: "NASDAQ:AMZN", d: "Amazon" },
            { s: "NASDAQ:TSLA", d: "Tesla" },
        ],
    },
];

/** Market widget in one of the rail's two views. The view toggle lives in
 *  the left tool rail; this panel carries the per-widget controls (the
 *  heatmap's index chips + day-change badges) and the embed itself. */
function MarketPanel({ view }: { view: string }) {
    const [source, setSource] = useState<string>(() => {
        const saved = localStorage.getItem(HEATMAP_KEY);
        return HEATMAP_SOURCES.some((s) => s.id === saved) ? String(saved) : HEATMAP_SOURCES[0].id;
    });
    const [changes, setChanges] = useState<Record<string, number | null>>({});

    // Source choice survives a reload.
    useEffect(() => { localStorage.setItem(HEATMAP_KEY, source); }, [source]);

    // Day change per index: last intraday close vs the feed's previous close.
    useEffect(() => {
        let alive = true;
        Promise.all(
            HEATMAP_SOURCES.map((s) =>
                fetch(`${API_BASE}/market/chart/${encodeURIComponent(s.symbol)}?range=1d&interval=5m`, { cache: "no-store" })
                    .then((r) => (r.ok ? r.json() : null))
                    .catch(() => null)
                    .then((d: { closes?: number[]; previous_close?: number | null } | null) => {
                        const last = d?.closes?.[d.closes.length - 1];
                        const prev = d?.previous_close;
                        return [s.id, typeof last === "number" && prev ? ((last - prev) / prev) * 100 : null] as const;
                    }),
            ),
        ).then((rows) => { if (alive) setChanges(Object.fromEntries(rows)); });
        return () => { alive = false; };
    }, []);

    return (
        <section>
            {/* No pill: the shadcn default (bg-muted / border / p-1) is
                overridden so the buttons sit on the canvas, and the selected
                chip uses the watchlist's own bg-console-surface. */}
            {view === "heatmap" && (
                <Tooltip.Provider delayDuration={0}>
                    <ToggleGroup
                        type="single"
                        value={source}
                        onValueChange={(v) => { if (v) setSource(v); }}
                        aria-label="Heatmap index"
                        className="mt-3 flex h-auto justify-start gap-4 border-0 bg-transparent p-0"
                    >
                        {HEATMAP_SOURCES.map((s) => {
                            const ch = changes[s.id];
                            return (
                                <Tooltip.Root key={s.id}>
                                    <Tooltip.Trigger asChild>
                                        <ToggleGroupItem
                                            value={s.id}
                                            // Base shadcn gives every item flex-1 (full-width,
                                            // content centred); the rail needs content-width,
                                            // left-packed chips — inline style beats the cascade.
                                            style={{ flex: "0 0 auto" }}
                                            aria-label={ch == null ? s.label : `${s.label}, day change ${ch >= 0 ? "plus" : "minus"} ${Math.abs(ch).toFixed(1)} percent`}
                                            className="w-[34px] flex-col items-center gap-1 rounded-[8px] border-0 bg-transparent px-0 py-1 font-app-body font-normal text-console-ink-3 transition-colors hover:bg-transparent hover:text-console-ink data-[state=on]:bg-transparent data-[state=on]:text-console-ink data-[state=on]:shadow-none"
                                        >
                                            <img src={s.logo} alt="" aria-hidden="true" className="size-[26px] shrink-0 rounded-full" />
                                            <span
                                                className="font-app-tabular text-[10px] leading-none"
                                                style={{ color: ch == null ? undefined : ch >= 0 ? "var(--signal-positive-text)" : "var(--signal-negative-text)" }}
                                            >
                                                {ch == null ? "—" : `${ch >= 0 ? "+" : "−"}${Math.abs(ch).toFixed(1)}%`}
                                            </span>
                                        </ToggleGroupItem>
                                    </Tooltip.Trigger>
                                    <Tooltip.Portal>
                                        <Tooltip.Content
                                            sideOffset={6}
                                            style={{
                                                background: "var(--surface-inverse)",
                                                color: "var(--ink-inverse-primary)",
                                                fontSize: "11.5px",
                                                padding: "5px 8px",
                                                borderRadius: 4,
                                                zIndex: 60,
                                            }}
                                        >
                                            {s.label}
                                        </Tooltip.Content>
                                    </Tooltip.Portal>
                                </Tooltip.Root>
                            );
                        })}
                    </ToggleGroup>
                </Tooltip.Provider>
            )}
            {/* Portrait on purpose: the widget's treemap packs sector groups
                along the short edge, so a tall box keeps it to ~2 sectors
                wide instead of 8 unreadable slivers. Height lives on the
                WRAPPER — the embed script overwrites its own container with
                inline height:100%, which would otherwise resolve to auto. */}
            <div className={`h-[600px] w-full overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface-canvas)] ${view === "heatmap" ? "mt-3" : ""}`}>
                {view === "heatmap" ? (
                    <TvWidget
                        src={EMBED("stock-heatmap")}
                        config={{
                            exchanges: [],
                            dataSource: source,
                            grouping: "sector",
                            blockSize: "market_cap_basic",
                            blockColor: "change",
                            symbolUrl: "",
                            hasTopBar: false,
                            isDataSetEnabled: false,
                            isZoomEnabled: true,
                            hasSymbolTooltip: true,
                            isMonoSize: false,
                        }}
                        className="h-full w-full"
                    />
                ) : (
                    <TvWidget
                        src={EMBED("market-overview")}
                        config={{
                            showChart: true,
                            dateRange: "12M",
                            showSymbolLogo: true,
                            showFloatingTooltip: false,
                            largeChartUrl: "",
                            tabs: OVERVIEW_TABS,
                        }}
                        className="h-full w-full"
                    />
                )}
            </div>
        </section>
    );
}

/** Shared card shell: the composer and every watchlist on the home rail. */
const CARD_CLS = "rounded-[8px] bg-[var(--surface-floating)]";

/** Homepage card order for the watchlists — a local layout preference, so it
 *  lives in localStorage rather than a column on the row. Unknown/new ids
 *  fall to the end in their fetched order (sort is stable). */
const WL_ORDER_KEY = "rel.home.watchlist-order";
function applyWatchlistOrder<T extends { id: string }>(list: T[]): T[] {
    let order: unknown = null;
    try { order = JSON.parse(localStorage.getItem(WL_ORDER_KEY) || "null"); } catch { /* corrupt → fetched order */ }
    const ids = Array.isArray(order) ? order.filter((x): x is string => typeof x === "string") : [];
    const pos = new Map(ids.map((id, i) => [id, i]));
    return [...list].sort((a, b) => (pos.get(a.id) ?? ids.length) - (pos.get(b.id) ?? ids.length));
}

export default function HomePage() {
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [runs, setRuns] = useState<any[]>([]);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    const [watchlists, setWatchlists] = useState<{ id: string }[]>([]);
    // Left tool rail: three SELECTIONS — heatmap, overview, calendar — that
    // share ONE panel track next to the rail (market and calendar are two
    // views of the same track, like heatmap and overview), so at most one
    // shows at a time and every open animates identically: the track grows
    // in place. Panels always start closed on a fresh land/refresh. Pressing
    // the active icon again collapses everything.
    const [activePanel, setActivePanel] = useState<"heatmap" | "overview" | "calendar" | null>(null);
    const navigate = useNavigate();

    // Rail press: select that panel (closing whichever was open) — or, when
    // it is already the open one, collapse the whole panel area.
    const pressTool = (id: "heatmap" | "overview" | "calendar") =>
        setActivePanel((cur) => (cur === id ? null : id));

    // Latest runs — the three most recent run symbols (the cluster the navbar
    // used to carry), now a card beside the run composer. Same sort/filter
    // the navbar used: newest first, only runs that have a symbol.
    const latestRuns = runs
        .filter((r) => r?.symbol)
        .sort((a, b) => +new Date(b.created_at || 0) - +new Date(a.created_at || 0))
        .slice(0, 3)
        .map((r) => ({ id: String(r.id || r.analysis_id || ""), symbol: String(r.symbol) }));

    // The CTA's "N" hint has to be true: press N anywhere outside a field.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
            navigate("/new-run");
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [navigate]);

    useEffect(() => {
        Promise.allSettled([
            AnalysisService.listCronJobs(),
            AnalysisService.listAnalyses(),
            PluginService.list(),
            WatchlistService.list(),
        ]).then(([s, r, a, w]) => {
            if (s.status === "fulfilled" && Array.isArray(s.value)) setJobs(s.value);
            if (r.status === "fulfilled" && Array.isArray(r.value)) setRuns(r.value);
            if (a.status === "fulfilled" && Array.isArray(a.value)) setPlugins(a.value);
            if (w.status === "fulfilled" && Array.isArray(w.value)) setWatchlists(applyWatchlistOrder(w.value));
        });
    }, []);

    // ↑/↓ on a card swaps it with its neighbour and remembers the order.
    const moveWatchlist = (i: number, dir: -1 | 1) =>
        setWatchlists((prev) => {
            const j = i + dir;
            if (j < 0 || j >= prev.length) return prev;
            const next = [...prev];
            [next[i], next[j]] = [next[j], next[i]];
            try { localStorage.setItem(WL_ORDER_KEY, JSON.stringify(next.map((w) => w.id))); } catch { /* private mode */ }
            return next;
        });

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
            <div>
                {/* Action row — Scheduled / Single / Latest runs, one card
                    each, equal height, full layout width ABOVE the rail +
                    panel + watchlist. Pinned like the rail: it holds at the
                    top of the scroller while the page scrolls, opaque so the
                    panels slide under it; the sticky rail/panels sit at
                    top-20 to clear its pinned height. The old Start-a-run
                    card is gone — these two cards cover it, and N still
                    jumps to /new-run. */}
                <div className="sticky top-0 z-30 bg-[var(--surface-canvas)] pb-3 pt-3">
                    <div className="flex flex-wrap items-stretch gap-4">
                        {/* Hover fill via arbitrary property, not hover:bg-* —
                            index.css has a global [class*="hover:bg"] { background:
                            transparent !important } that kills every hover:bg
                            utility (that's why the highlight "disappeared"). */}
                        {/* Scheduled carries the caution tint — recurring runs
                            are the point; Single gets the live blue the old
                            play chip had. */}
                        <Link
                            to="/new-run?mode=alert"
                            className="flex h-16 min-w-0 flex-[1_1_220px] cursor-pointer items-center justify-center gap-2.5 rounded-[8px] bg-[color-mix(in_srgb,var(--signal-caution)_26%,transparent)] px-4 text-[16px] font-normal text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
                        >
                            <Clock size={20} style={{ color: "var(--signal-caution)" }} /> Schedule a run
                        </Link>
                        <Link
                            to="/new-run"
                            className="flex h-16 min-w-0 flex-[1_1_220px] cursor-pointer items-center justify-center gap-2.5 rounded-[8px] bg-[color-mix(in_srgb,var(--signal-live)_26%,transparent)] px-4 text-[16px] font-normal text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
                        >
                            <Play size={20} style={{ color: "var(--signal-live)" }} /> New run
                        </Link>

                        {/* Latest runs — a history icon plus the three most
                            recent symbols as an overlapping tile stack,
                            newest rightmost and on top. Resting = collapsed;
                            hovering the card fans the tiles apart a little,
                            navbar data-source style. One link to /runs. */}
                        {latestRuns.length > 0 && (
                            <Link
                                to="/runs"
                                aria-label="Latest runs"
                                className={`${CARD_CLS} group/runs relative flex h-16 shrink-0 cursor-pointer items-center gap-4 px-4 transition-colors hover:[background-color:var(--surface-raised-hover)]`}
                            >
                                <RotateCcwClock size={24} aria-hidden="true" style={{ color: "var(--ink-primary)" }} />
                                <span className="flex items-center">
                                    {[...latestRuns].reverse().map((r, i) => (
                                        <span
                                            key={r.id || i}
                                            className={`relative flex shrink-0 transition-transform duration-300 ease-in-out delay-150 will-change-transform group-hover/runs:delay-0 group-hover/runs:[transform:translateX(calc((var(--i)_-_1)_*_12px))] ${i > 0 ? "-ml-2" : ""}`}
                                            style={{ "--i": i } as CSSProperties}
                                        >
                                            <TickerLogo symbol={r.symbol} size={40} />
                                        </span>
                                    ))}
                                </span>
                                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)]">
                                    <ArrowRight size={14} aria-hidden="true" />
                                </span>
                                {/* Quick popup on hover/focus — same treatment as
                                    the navbar's data-source chips: floats below,
                                    Inter regular. */}
                                <span className="pointer-events-none invisible absolute left-1/2 top-full z-40 mt-1.5 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--hairline)] bg-[var(--surface-canvas)] px-2 py-1 font-[family-name:var(--font-body)] text-xs font-normal text-[var(--ink-primary)] opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.12)] transition-all duration-150 group-hover/runs:delay-150 group-hover/runs:visible group-hover/runs:opacity-100 group-focus-within/runs:visible group-focus-within/runs:opacity-100 group-focus-within/runs:delay-0 group-active/runs:visible group-active/runs:opacity-100">
                                    Latest runs
                                </span>
                            </Link>
                        )}
                    </div>
                </div>

                {/* Left tool rail + the panel track + the watchlist column.
                    The rail is always visible (60px track: 36px icon + gap);
                    all three selections SHARE one panel track, so exactly one
                    of them can be open — the track animates in place (0fr →
                    2fr or 3fr) and the freed width flows to the watchlist
                    column. Panels space themselves with lg:pr-6 instead of a
                    column gap so a closed panel leaves no dead gap behind.
                    Below lg everything stacks in reading order. */}
                <div
                    className={`grid items-start gap-y-10 transition-[grid-template-columns] duration-500 ease-out ${
                        activePanel === null
                            ? "lg:grid-cols-[60px_minmax(0,0fr)_minmax(0,5fr)]"
                            : activePanel === "calendar"
                                ? "lg:grid-cols-[60px_minmax(0,3fr)_minmax(0,5fr)]"
                                : "lg:grid-cols-[60px_minmax(0,2fr)_minmax(0,5fr)]"
                    }`}
                >
                    {/* Tool rail — heatmap / overview / calendar, one icon
                        each, vertical from lg up. Sticky: it holds below the
                        pinned action row while the panels and the watchlist
                        column scroll. Explicit
                        col/row start: a display:none panel must never let
                        the other tracks slide over. */}
                    <div role="group" aria-label="Panels" className="order-1 pb-12 lg:col-start-1 lg:row-start-1 lg:sticky lg:top-24 lg:pr-6">
                        {/* Slight card-tinted strip behind the rail icons —
                            the same surface the run cards use. */}
                        <div className={`${CARD_CLS} flex w-fit gap-1.5 p-1 lg:flex-col`}>
                        <RailIcon
                            icon={Earth}
                            label="Heatmap"
                            tip={activePanel === "heatmap" ? "Hide heatmap" : "Heatmap"}
                            active={activePanel === "heatmap"}
                            onPress={() => pressTool("heatmap")}
                        />
                        <RailIcon
                            icon={LayoutGrid}
                            label="Market overview"
                            tip={activePanel === "overview" ? "Hide overview" : "Market overview"}
                            active={activePanel === "overview"}
                            onPress={() => pressTool("overview")}
                        />
                        <RailIcon
                            icon={CalendarDays}
                            label="Schedule calendar"
                            tip={activePanel === "calendar" ? "Collapse calendar" : "Expand calendar"}
                            active={activePanel === "calendar"}
                            color="var(--signal-live)"
                            onPress={() => pressTool("calendar")}
                        />
                        </div>
                    </div>

                    {/* Market panel — the heatmap or the overview, whichever
                        the rail has selected. Shares the panel track with the
                        calendar (one of the two is display:none, so they
                        stack in the same cell); display:none (not unmount)
                        keeps the embeds' state for the next open. Sticky:
                        it holds below the pinned action row (lg+). */}
                    <div className={`order-2 min-w-0 pb-12 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-24 lg:pr-6 ${activePanel === "heatmap" || activePanel === "overview" ? "" : "hidden"}`}>
                        <MarketPanel view={activePanel === "overview" ? "overview" : "heatmap"} />
                    </div>

                    {/* The watchlists — the column the collapsed panel's
                        width flows into. */}
                    <div className="order-3 flex min-w-0 flex-col gap-4 pb-12 lg:col-start-3 lg:row-start-1">
                        {/* Watchlist — every list in its own card, one below the other.
                            The panel's own pb-12 is page spacing, useless inside a card.
                            ↑/↓ (in the panel's icon row) reorder the cards; the
                            first/last card disables its dead direction. */}
                        {(watchlists.length ? watchlists.map((w) => w.id) : [undefined]).map((id, i) => (
                            <div key={id ?? i} className={`${CARD_CLS} p-3 [&>section]:pb-0`}>
                                <WatchlistPanel
                                    listId={id}
                                    runs={runs}
                                    plugins={plugins}
                                    reorder={
                                        id
                                            ? {
                                                up: i > 0,
                                                down: i < watchlists.length - 1,
                                                onMove: (dir) => moveWatchlist(i, dir),
                                            }
                                            : undefined
                                    }
                                />
                            </div>
                        ))}
                    </div>

                    {/* Schedule calendar — the rail's third tool, the second
                        view of the shared panel track (same cell as the
                        market; one of them is display:none). Sticky and
                        height-capped with its own scrollbar: the month view
                        runs past the fold, so the panel scrolls the last few
                        weeks instead of dragging the sticky panel out of
                        reach. */}
                    <div className={`order-4 min-w-0 pb-12 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-24 lg:pr-6 ${activePanel === "calendar" ? "" : "hidden"}`}>
                        <section className="min-w-0 lg:max-h-[calc(100vh-9rem)] lg:overflow-y-auto">
                            <ScheduleCalendar view="month" minimal />
                            {jobs.length === 0 && (
                                <BigGhost to="/new-run" icon={Clock}>Set up a schedule</BigGhost>
                            )}
                        </section>
                    </div>
                </div>
            </div>
        </div>
    );
}
