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

/** TradingView heatmap embed (iframe widget). NIFTY50 is in TradingView's
 *  dataset list but the embed silently falls back to SPX500 for it — verified
 *  by rendering SPX500/NIFTY50/NIFTY/SENSEX side by side — so India is SENSEX. */
const HEATMAP_SOURCES = [
    { id: "SPX500", label: "S&P 500", symbol: "^GSPC", logo: sp500Logo },
    { id: "NASDAQ100", label: "Nasdaq 100", symbol: "^NDX", logo: nasdaq100Logo },
    { id: "SENSEX", label: "Sensex", symbol: "^BSESN", logo: sensexLogo },
] as const;

const HEATMAP_KEY = "relativity.heatmapSource";
const VIEW_KEY = "relativity.marketView";

/** Icon-only switch between the two market widgets — no titles, left aligned. */
const VIEWS = [
    { id: "heatmap", label: "Heatmap", icon: Earth },
    { id: "overview", label: "Market overview", icon: LayoutGrid },
] as const;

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

/** Heatmap or market overview, switched by icon. Replaces the hero text at the top of the rail. */
function MarketPanel() {
    const [view, setView] = useState<string>(() => {
        const saved = localStorage.getItem(VIEW_KEY);
        return VIEWS.some((v) => v.id === saved) ? String(saved) : VIEWS[0].id;
    });
    const [source, setSource] = useState<string>(() => {
        const saved = localStorage.getItem(HEATMAP_KEY);
        return HEATMAP_SOURCES.some((s) => s.id === saved) ? String(saved) : HEATMAP_SOURCES[0].id;
    });
    const [changes, setChanges] = useState<Record<string, number | null>>({});

    // Last choice survives a reload.
    useEffect(() => { localStorage.setItem(VIEW_KEY, view); }, [view]);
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
            {/* Icon-only switch: no titles, just the two glyphs, left aligned. */}
            <ToggleGroup
                type="single"
                value={view}
                onValueChange={(v) => { if (v) setView(v); }}
                aria-label="Market widget"
                className="flex h-auto justify-start gap-4 border-0 bg-transparent p-0"
            >
                {VIEWS.map((v) => (
                    <ToggleGroupItem
                        key={v.id}
                        value={v.id}
                        aria-label={v.label}
                        title={v.label}
                        className="flex-none w-[34px] justify-center rounded-[6px] border-0 bg-transparent p-0 text-console-ink-3 transition-colors hover:bg-transparent hover:text-console-ink data-[state=on]:bg-transparent data-[state=on]:text-console-ink data-[state=on]:shadow-none"
                    >
                        <v.icon size={22} />
                    </ToggleGroupItem>
                ))}
            </ToggleGroup>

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
            <div className="mt-3 h-[600px] w-full overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface-canvas)]">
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
    // Right rail: calendar starts collapsed (takes its width back for the
    // watchlist column); the icon is the toggle.
    const [calOpen, setCalOpen] = useState(false);
    const navigate = useNavigate();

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
                {/* Three columns, LinkedIn-style: the market widget on the
                    left, the run composer + the watchlist in the middle, the
                    week's schedule on the right (2 : 5 : 3). Below lg they
                    stack in reading order. */}
                <div
                    className={`grid items-start gap-x-10 gap-y-10 pt-7 transition-[grid-template-columns,column-gap] duration-500 ease-out ${
                        calOpen
                            ? "lg:grid-cols-[2fr_5fr_3fr]"
                            : "lg:grid-cols-[2fr_5fr_0.2fr] lg:gap-x-6"
                    }`}
                >
                    {/* Left — heatmap / market overview. Sticky: it holds while
                        the middle column scrolls (lg+). */}
                    <div className="order-1 flex min-w-0 flex-col gap-12 pb-12 lg:sticky lg:top-7">
                        <MarketPanel />
                    </div>

                    {/* Middle — the run composer, then the watchlists. */}
                    <div className="order-2 flex min-w-0 flex-col gap-4 pb-12">
                        {/* Composer row — Start a run, and to its right the
                            latest runs (the cluster the navbar used to carry):
                            the three most recent symbols, one link to the
                            past-runs page. The composer keeps the lion's share
                            (flex-basis 320px, grows); the runs card wraps below
                            it only when the column is too narrow to share. */}
                        <div className="flex flex-wrap items-stretch gap-4">
                            <div className={`rel-run-cta ${CARD_CLS} flex min-w-0 flex-[1_1_320px] items-center justify-between gap-3 p-2.5`}>
                                <button
                                    type="button"
                                    onClick={() => navigate("/new-run")}
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-[8px] px-1.5 py-1.5 text-left transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                >
                                    <span className="rel-cta-chip flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--signal-live)] text-white">
                                        <Play size={20} fill="currentColor" />
                                    </span>
                                    <span className="truncate text-[18px] font-normal text-[var(--ink-primary)]">
                                        Start a run…
                                    </span>
                                </button>
                                {/* Hover fill via arbitrary property, not hover:bg-* —
                                    index.css has a global [class*="hover:bg"] { background:
                                    transparent !important } that kills every hover:bg utility
                                    (that's why the highlight "disappeared"). Neutral token:
                                    darker than the card in light, brighter in dark. */}
                                {/* Scheduled leads and carries the resting tint —
                                    recurring runs are the point; Single is the
                                    quiet fallback. Both keep the neutral hover. */}
                                <div className="flex shrink-0 items-center gap-1.5">
                                    <Link
                                        to="/new-run?mode=alert"
                                        className="flex cursor-pointer items-center gap-2 rounded-[8px] bg-[color-mix(in_srgb,var(--signal-caution)_14%,transparent)] px-3 py-2 text-[14px] font-normal text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                    >
                                        <Clock size={16} style={{ color: "var(--signal-caution)" }} /> Scheduled run
                                    </Link>
                                    <Link
                                        to="/new-run"
                                        className="flex cursor-pointer items-center gap-2 rounded-[8px] px-3 py-2 text-[14px] font-normal text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                    >
                                        <Play size={16} style={{ color: "var(--signal-live)" }} /> Single run
                                    </Link>
                                </div>
                            </div>

                            {/* Latest runs — a history icon plus the three most
                                recent symbols as an overlapping tile stack,
                                newest rightmost and on top. Resting = collapsed;
                                hovering the card fans the tiles apart a little,
                                navbar data-source style. One link to /runs. */}
                            {latestRuns.length > 0 && (
                                <Link
                                    to="/runs"
                                    aria-label="Latest runs"
                                    className={`${CARD_CLS} group/runs relative flex shrink-0 cursor-pointer items-center gap-4 px-4 transition-colors hover:[background-color:var(--surface-raised-hover)]`}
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
                                        Anek Latin regular. */}
                                    <span className="pointer-events-none invisible absolute left-1/2 top-full z-40 mt-1.5 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--hairline)] bg-[var(--surface-canvas)] px-2 py-1 font-[family-name:var(--font-body)] text-xs font-normal text-[var(--ink-primary)] opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.12)] transition-all duration-150 group-hover/runs:delay-150 group-hover/runs:visible group-hover/runs:opacity-100 group-focus-within/runs:visible group-focus-within/runs:opacity-100 group-focus-within/runs:delay-0 group-active/runs:visible group-active/runs:opacity-100">
                                        Latest runs
                                    </span>
                                </Link>
                            )}
                        </div>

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

                    {/* Right — the month's schedule. Sticky so it holds while
                        the middle column scrolls (lg+), and height-capped with
                        its own scrollbar: the month view runs past the fold, so
                        the rail scrolls the last few weeks instead of dragging
                        the sticky panel out of reach. The icon strip runs down
                        the calendar's right edge (more tools stack under it
                        later); the first icon collapses the calendar sideways —
                        the grid track animates, so the watchlist column widens
                        into the freed space. Collapsed, the rail also takes a
                        negative left margin (into the column gap) so the icon
                        sits close to the watchlist without touching the left
                        column. The scroll lives on the section, never the rail,
                        so a scrollbar can't shove the icons left of the
                        navbar's right edge. */}
                    <div
                        className={`order-3 flex min-w-0 flex-row gap-2 pb-12 transition-[margin-left] duration-500 ease-out lg:sticky lg:top-7 ${
                            calOpen ? "" : "lg:-ml-4"
                        }`}
                    >
                        {/* Scheduled runs — the month's occurrences on a grid.
                            No section title: the calendar carries itself. */}
                        <section
                            className={
                                calOpen
                                    ? "min-w-0 flex-1 lg:max-h-[calc(100vh-9rem)] lg:overflow-y-auto"
                                    : "hidden"
                            }
                        >
                            <ScheduleCalendar view="month" minimal />
                            {jobs.length === 0 && (
                                <BigGhost to="/new-run" icon={Clock}>Set up a schedule</BigGhost>
                            )}
                        </section>
                        {/* Side strip on the calendar's right edge — one icon
                            per tool, each with its own hover popover. ml-auto
                            pins it to the rail's right edge in both states, so
                            only the calendar moves; -mr-1.5 eats the 6px page
                            scrollbar so the icon lands flush on the navbar's
                            right end. */}
                        <Tooltip.Provider delayDuration={0}>
                            <div className="ml-auto -mr-1.5 flex shrink-0 flex-col items-center gap-1.5">
                                <Tooltip.Root>
                                    <Tooltip.Trigger asChild>
                                        <button
                                            type="button"
                                            onClick={() => setCalOpen((v) => !v)}
                                            aria-expanded={calOpen}
                                            aria-label="Toggle schedule calendar"
                                            className="flex size-9 cursor-pointer items-center justify-center rounded-[8px] transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                            style={{ color: "var(--signal-live)" }}
                                        >
                                            <CalendarDays size={20} />
                                        </button>
                                    </Tooltip.Trigger>
                                    <Tooltip.Portal>
                                        <Tooltip.Content
                                            side="left"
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
                                            {calOpen ? "Collapse calendar" : "Expand calendar"}
                                        </Tooltip.Content>
                                    </Tooltip.Portal>
                                </Tooltip.Root>
                            </div>
                        </Tooltip.Provider>
                    </div>
                </div>
            </div>
        </div>
    );
}
