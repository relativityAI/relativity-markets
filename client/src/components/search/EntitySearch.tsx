/**
 * EntitySearch — the TradingView-style symbol search used by the navbar and
 * the New Run entity picker.
 *
 * Tabs (Symbols | Plugins | Runs), filter pills (All/Stocks/Sectors/…), and
 * rows that mirror the TV anatomy: 32px logo · ticker · type tag · full name,
 * with the change badge + exchange name + exchange mark on the right.
 * Empty query shows Recent searches (localStorage) or a Popular seed — the
 * dropdown never opens dead.
 *
 * `hotkey` wires Ctrl/Cmd+K (navbar only — the New Run form omits it).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { SearchIcon } from "@/components/icons/search";
import { useIconHover } from "@/components/icons/useIconHover";
import {
    AnalysisService,
    PluginService,
    TaxonomyService,
    fetchQuoteChanges,
    type EntityHit,
    type EntityLevel,
    type PluginSummary,
} from "@/db";
import { TickerLogo, SourceMark, GroupMark, FlagLogo } from "@/lib/sourceLogos";
import { preloadSectorArt, resolveSectorArt } from "@/lib/sectorArt";

// The mark moved next to TickerLogo (a ticker cell falls back to it); re-exported
// so the picker's importers keep one home for it.
export { GroupMark };
import { FIELD } from "@/lib/fields";
import { cn } from "@/lib/utils";

export type EntityPick =
    | { kind: "stock"; symbol: string; source: string; name: string; exchange?: string }
    | { kind: "group"; key: string; name: string }
    | { kind: "plugin"; id: string; name: string }
    | { kind: "run"; id: string; label: string };

const RECENTS_KEY = "rel.search.recent.v1";
const RECENTS_MAX = 8;

function loadRecents(): EntityHit[] {
    try {
        const raw = JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]");
        return Array.isArray(raw) ? raw : [];
    } catch {
        return [];
    }
}

const hitId = (h: EntityHit) => (h.type === "group" ? `group:${h.key}` : `stock:${h.source}:${h.symbol}`);

function recordRecent(hit: EntityHit): EntityHit[] {
    const next = [hit, ...loadRecents().filter((r) => hitId(r) !== hitId(hit))].slice(0, RECENTS_MAX);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
    return next;
}

function removeRecent(id: string): EntityHit[] {
    const next = loadRecents().filter((r) => hitId(r) !== id);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
    return next;
}

/** Popular seed when there is no history — static, no backend round trip. */
const POPULAR: EntityHit[] = [
    { type: "stock", symbol: "RELIANCE", name: "Reliance Industries Limited", source: "NSE", exchange: "NSE" },
    { type: "stock", symbol: "TCS", name: "Tata Consultancy Services Limited", source: "NSE", exchange: "NSE" },
    { type: "stock", symbol: "HDFCBANK", name: "HDFC Bank Limited", source: "NSE", exchange: "NSE" },
    { type: "stock", symbol: "AAPL", name: "Apple Inc.", source: "SEC", exchange: "NASDAQ" },
    { type: "stock", symbol: "MSFT", name: "Microsoft Corporation", source: "SEC", exchange: "NASDAQ" },
    { type: "stock", symbol: "NVDA", name: "NVIDIA Corporation", source: "SEC", exchange: "NASDAQ" },
];

const LEVEL_LABEL: Record<EntityLevel, string> = {
    sector: "SECTOR",
    industry_group: "INDUSTRY GROUP",
    industry: "INDUSTRY",
    basic_industry: "BASIC INDUSTRY",
    sub_industry: "SUB-INDUSTRY",
    index: "INDEX",
};

/** The universe picker's browse order — broadest first, indices on top. */
const BROWSE_LEVELS: { level: EntityLevel; label: string }[] = [
    { level: "index", label: "Indices" },
    { level: "sector", label: "Sectors" },
    { level: "industry_group", label: "Industry groups" },
    { level: "industry", label: "Industries" },
    { level: "basic_industry", label: "Basic industries" },
    { level: "sub_industry", label: "Sub-industries" },
];

/** The "logo" slot for a group row: the sector's art (inherited down the
    taxonomy tree by lib/sectorArt.ts) — a failed file falls back to the
    tinted glyph tile, never a broken box. */
function GroupImage({ hit }: { hit: EntityHit }) {
    const [failed, setFailed] = useState(false);
    if (failed) return <GroupMark size={40} />;
    return (
        <img
            src={resolveSectorArt({ key: hit.key, name: hit.name })}
            alt=""
            aria-hidden="true"
            onError={() => setFailed(true)}
            className="size-10 shrink-0 rounded-[10px] object-cover"
        />
    );
}

/** Neutral type badge — small, softly-rounded chip after the name: uncolored,
 *  tinted muted bg, static (never clickable, never vanishes on row hover).
 *  Also the agent rows' category chip on the dashboard rail. */
export function TypeTag({ children }: { children: ReactNode }) {
    return (
        <span
            aria-hidden="true"
            className="pointer-events-none shrink-0 select-none rounded-[4px] bg-[color-mix(in_srgb,var(--ink-primary)_9%,transparent)] px-1.5 py-px leading-4 font-[family-name:var(--font-body)] text-micro font-normal tracking-[0.05em] text-[var(--ink-primary)] uppercase"
        >
            {children}
        </span>
    );
}

/** TV's green +16% change pill. */
function ChangeBadge({ pct }: { pct: number }) {
    const up = pct >= 0;
    return (
        <span
            className={cn(
                "shrink-0 rounded-full px-1.5 py-px font-[family-name:var(--font-body)] text-label font-normal tabular-nums",
                up
                    ? "bg-[color-mix(in_srgb,var(--signal-positive)_14%,transparent)] text-[var(--signal-positive-text,var(--signal-positive))]"
                    : "bg-[color-mix(in_srgb,var(--signal-negative)_14%,transparent)] text-[var(--signal-negative-text,var(--signal-negative))]",
            )}
        >
            {up ? "+" : ""}
            {pct.toFixed(1)}%
        </span>
    );
}

function Row({
    hit,
    pct,
    active,
    idx,
    querying,
    onHover,
    onPick,
    onRemove,
}: {
    hit: EntityHit;
    pct?: number;
    active: boolean;
    idx: number;
    querying: boolean;
    onHover: () => void;
    onPick: () => void;
    onRemove?: () => void;
}) {
    const isGroup = hit.type === "group";
    const title = isGroup ? hit.name : (hit.symbol || "").toUpperCase();
    return (
        <div
            id={`entity-search-opt-${idx}`}
            role="option"
            aria-selected={active}
            tabIndex={-1}
            onMouseEnter={onHover}
            onClick={onPick}
            data-testid={`entity-row-${isGroup ? "group" : "stock"}-${isGroup ? hit.key : hit.symbol}`}
            className={cn(
                "group/row flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-3 text-left transition-colors",
                active && "bg-[var(--surface-recessed)]",
            )}
        >
            {isGroup ? <GroupImage hit={hit} /> : <TickerLogo symbol={hit.symbol} size={40} />}
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                    <span
                        className={cn(
                            "truncate font-app-body text-title font-normal leading-tight",
                            querying ? "text-[var(--accent-primary)]" : "text-[var(--ink-primary)]",
                        )}
                    >
                        {title}
                    </span>
                </span>
                <span className="mt-0.5 flex items-center gap-2 truncate font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)]">
                    <span className="truncate">
                        {isGroup
                            ? hit.level === "index"
                                ? `index · ${hit.symbol || ""}`
                                : `${LEVEL_LABEL[hit.level || "sector"].toLowerCase()} · ${hit.count ?? 0} stocks`
                            : hit.name}
                    </span>
                    {isGroup ? <TypeTag>{LEVEL_LABEL[hit.level || "sector"]}</TypeTag> : <TypeTag>STOCK</TypeTag>}
                </span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
                {!isGroup && pct != null && <ChangeBadge pct={pct} />}
                <span className="font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)]">
                    {isGroup ? hit.source : hit.exchange || hit.source}
                </span>
                {/* The market, said twice and said big: the country's flag
                    beside the exchange mark, both well above the old 14px. */}
                <FlagLogo source={hit.source} size={18} />
                <SourceMark source={hit.source.toLowerCase() === "nse" ? "nse" : "sec"} size={26} />
                {onRemove && (
                    <button
                        type="button"
                        aria-label={`Remove ${title} from recent searches`}
                        onClick={(e) => {
                            e.stopPropagation();
                            onRemove();
                        }}
                        className="rounded-full p-0.5 text-[var(--ink-primary)] opacity-0 transition group-hover/row:opacity-100 hover:text-[var(--ink-primary)] focus-visible:opacity-100"
                    >
                        <X className="size-3.5" aria-hidden />
                    </button>
                )}
            </span>
        </div>
    );
}

/** Yahoo symbol for the quotes call — NSE needs the .NS suffix. */
const yahooSymbol = (h: EntityHit): string => (h.source.toUpperCase() === "NSE" ? `${h.symbol}.NS` : h.symbol ?? "");

// Session cache so tab-flips don’t refetch plugin/run catalogs.
const pluginCache: { list?: PluginSummary[] } = {};
const runCache: { list?: any[] } = {};

export default function EntitySearch({
    open,
    onOpenChange,
    onPick,
    placeholder = "Search company, sector, industry…",
    showTabs = true,
    groupsOnly = false,
    stocksOnly = false,
    hotkey = false,
    autoFocus = false,
    picked,
    onClear,
}: {
    open: boolean;
    /** Focus opens the dropdown; outside click / Escape / ✕ close it. */
    onOpenChange: (open: boolean) => void;
    onPick: (pick: EntityPick) => void;
    placeholder?: string;
    showTabs?: boolean;
    /** A universe picker (screener): groups and indices only, never stocks. */
    groupsOnly?: boolean;
    /** A company picker: stocks only, never a sector or industry. */
    stocksOnly?: boolean;
    /** Clears the parent's picked entity — what the bar's ✕ does when a
     *  selection is showing and the query is empty. */
    onClear?: () => void;
    hotkey?: boolean;
    autoFocus?: boolean;
    /** Current selection chip — sits inside the bar while the query is empty
     *  (select vibe: the bar shows what's picked; typing re-opens the search). */
    picked?: ReactNode;
}) {
    const [query, setQuery] = useState("");
    const [tab, setTab] = useState<"symbols" | "plugins" | "runs">("symbols");
    const [pill, setPill] = useState<"all" | "indices" | "stocks" | "sectors" | "industries" | "subs">("all");
    // The picker's mode is the flow's: a pill left over from another mode
    // filters against a pool that no longer holds it.
    useEffect(() => setPill("all"), [groupsOnly, stocksOnly]);
    const [hits, setHits] = useState<EntityHit[]>([]);
    const [searching, setSearching] = useState(false);
    const [recents, setRecents] = useState<EntityHit[]>([]);
    // Warm the sector-art tree once — by the time results render, the
    // key→art map is usually built (the alias heuristic covers the gap).
    useEffect(() => {
        void preloadSectorArt();
    }, []);
    // Universe picker, nothing typed: every group on offer, loaded once.
    const [browse, setBrowse] = useState<EntityHit[] | null>(null);
    const [pcts, setPcts] = useState<Record<string, number>>({});
    const [pluginHits, setPluginHits] = useState<{ id: string; name: string }[]>([]);
    const [runHits, setRunHits] = useState<{ id: string; label: string; symbol?: string; status?: string }[]>([]);
    const [activeIdx, setActiveIdx] = useState(-1);
    const wrapRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    // The magnifier plays when the field is hovered or focused — the glyph
    // answers the control, not its own 16px box.
    const glyph = useIconHover();
    const abortRef = useRef<AbortController | null>(null);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const listId = "entity-search"; // one live search per page — static ids are safe

    // Fresh recents each open — another tab may have written them.
    useEffect(() => {
        if (open) setRecents(loadRecents());
    }, [open]);

    // A universe picker must show what it can offer before you type — a bare
    // recents list hid every other option. One fetch, cached for the page.
    useEffect(() => {
        if (!groupsOnly || browse !== null) return;
        let alive = true;
        TaxonomyService.browse()
            .then((rows) => {
                if (!alive || !Array.isArray(rows)) return;
                setBrowse(
                    rows.map((g) => ({
                        type: "group" as const,
                        key: g.key,
                        name: g.name,
                        source: g.market,
                        level: g.level,
                        count: g.count,
                        symbol: g.symbol,
                        sub: g.level === "index" ? `INDEX · ${g.symbol || ""}` : undefined,
                    })),
                );
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [groupsOnly, browse]);

    // Viewport fit — the list never drops off the bottom of the screen:
    // cap its height to the room below the bar, and flip it above the bar
    // when that’s the bigger half (deep zoom, short windows).
    const [fit, setFit] = useState<{ above: number; below: number } | null>(null);
    useLayoutEffect(() => {
        if (!open) return;
        const measure = () => {
            const r = inputRef.current?.getBoundingClientRect();
            if (r) setFit({ above: r.top, below: window.innerHeight - r.bottom });
        };
        measure();
        window.addEventListener("resize", measure);
        window.addEventListener("scroll", measure, true);
        return () => {
            window.removeEventListener("resize", measure);
            window.removeEventListener("scroll", measure, true);
        };
    }, [open]);
    const flipUp = !!fit && fit.below < 220 && fit.above > fit.below;
    const listMaxH = fit ? Math.min(680, Math.max(180, flipUp ? fit.above : fit.below)) : 680;

    // Click outside closes.
    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (!wrapRef.current?.contains(e.target as Node)) onOpenChange(false);
        };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [open, onOpenChange]);

    // Ctrl/Cmd+K focuses the box — navbar only (the form omits the hotkey).
    useEffect(() => {
        if (!hotkey) return;
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                onOpenChange(true);
                inputRef.current?.focus();
            }
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [hotkey]);

    // Debounced entity search.
    useEffect(() => {
        if (!open || tab !== "symbols") return;
        if (debounceRef.current) clearTimeout(debounceRef.current);
        abortRef.current?.abort();
        const q = query.trim();
        setActiveIdx(-1);
        debounceRef.current = setTimeout(async () => {
            if (!q) {
                setHits([]);
                setSearching(false);
                return;
            }
            setSearching(true);
            const controller = new AbortController();
            abortRef.current = controller;
            const live = () => !controller.signal.aborted;
            try {
                const rows = await TaxonomyService.search(q, undefined, controller.signal);
                if (live()) {
                    setHits(Array.isArray(rows) ? rows : []);
                    setSearching(false);
                }
            } catch (err: any) {
                if (live() && err?.name !== "AbortError") {
                    setHits([]);
                    setSearching(false);
                }
            }
        }, 300);
        return () => {
            if (debounceRef.current) clearTimeout(debounceRef.current);
        };
    }, [query, open, tab]);

    // Second pass — change badges never block the list.
    const visibleSymbols = useMemo(() => {
        if (tab !== "symbols") return [];
        return hits.filter((h) => h.type === "stock" && h.symbol).map(yahooSymbol);
    }, [hits, tab]);
    useEffect(() => {
        if (!open || visibleSymbols.length === 0) return;
        let alive = true;
        fetchQuoteChanges(visibleSymbols.slice(0, 30))
            .then((out) => {
                if (alive && out && Object.keys(out).length) setPcts((prev) => ({ ...prev, ...out }));
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [open, visibleSymbols]);

    // Plugins / Runs tabs — small stable lists, fetched once per session.
    useEffect(() => {
        if (!open || tab === "symbols") return;
        const lower = query.trim().toLowerCase();
        const match = (s: string) => s.toLowerCase().includes(lower);
        if (tab === "plugins") {
            (pluginCache.list
                ? Promise.resolve(pluginCache.list)
                : PluginService.list().then((p) => (pluginCache.list = p)))
                .then((p) =>
                    setPluginHits(
                        p
                            .filter((x) => match(`${x.display_name} ${x.description || ""}`))
                            .slice(0, 10)
                            .map((x) => ({ id: x.id, name: x.display_name })),
                    ),
                )
                .catch(() => setPluginHits([]));
        } else {
            (runCache.list
                ? Promise.resolve(runCache.list)
                : AnalysisService.listAnalyses().then((rows) => {
                      runCache.list = Array.isArray(rows) ? rows : [];
                      return runCache.list;
                  }))
                .then((rows) =>
                    setRunHits(
                        rows
                            .filter((a: any) => match(`${a.share_name || ""} ${a.symbol || ""} ${a.model || ""}`))
                            .slice(0, 10)
                            .map((a: any) => ({
                                id: String(a.analysis_id || a._id || a.id || ""),
                                label: a.share_name || a.symbol || "Run",
                                status: a.status ? String(a.status) : undefined,
                            })),
                    ),
                )
                .catch(() => setRunHits([]));
        }
    }, [open, tab, query]);

    const pick = useCallback(
        (target: EntityPick) => {
            onOpenChange(false);
            setQuery("");
            setActiveIdx(-1);
            onPick(target);
        },
        [onOpenChange, onPick],
    );

    const pickEntity = useCallback(
        (hit: EntityHit) => {
            setRecents(recordRecent(hit));
            pick(
                hit.type === "group"
                    ? { kind: "group", key: hit.key!, name: hit.name }
                    : { kind: "stock", symbol: hit.symbol!, source: hit.source, name: hit.name, exchange: hit.exchange },
            );
        },
        [pick],
    );

    // ── Visible rows ─────────────────────────────────────────────────────────
    const querying = query.trim() !== "";
    const filteredRows: EntityHit[] = useMemo(() => {
        if (!querying) return [];
        const pool = groupsOnly
            ? hits.filter((h) => h.type === "group")
            : stocksOnly
              ? hits.filter((h) => h.type === "stock")
              : hits;
        switch (pill) {
            case "indices":
                return pool.filter((h) => h.level === "index");
            case "stocks":
                return pool.filter((h) => h.type === "stock");
            case "sectors":
                return pool.filter((h) => h.level === "sector");
            case "industries":
                return pool.filter((h) => h.level === "industry_group" || h.level === "industry");
            case "subs":
                return pool.filter((h) => h.level === "basic_industry" || h.level === "sub_industry");
            default:
                return pool;
        }
    }, [querying, hits, pill, groupsOnly, stocksOnly]);
    // Default view: recents first, then what's on offer — Popular for a stock
    // picker, every group level for a universe picker (which has no stocks).
    const defaultSections: { label: string; rows: EntityHit[]; clearable?: boolean }[] = useMemo(() => {
        if (querying) return [];
        const recent = groupsOnly
            ? recents.filter((h) => h.type === "group")
            : stocksOnly
              ? recents.filter((h) => h.type === "stock")
              : recents;
        const browseSections = groupsOnly
            ? browse === null
                ? [{ label: "Loading groups…", rows: [] as EntityHit[] }]
                : BROWSE_LEVELS.flatMap(({ level, label }) => {
                      const rows = browse.filter((h) => h.level === level);
                      return rows.length ? [{ label, rows }] : [];
                  })
            : [{ label: "Popular", rows: POPULAR }];
        return [
            ...(recent.length ? [{ label: "Recent searches", rows: recent, clearable: true }] : []),
            ...browseSections,
        ];
    }, [querying, recents, groupsOnly, stocksOnly, browse]);

    // Flat cursor order across whatever list is showing.
    const flat: { id: string; pick: () => void }[] = useMemo(() => {
        if (tab === "symbols") {
            const rows = querying ? filteredRows : defaultSections.flatMap((s) => s.rows);
            return rows.map((h) => ({ id: hitId(h), pick: () => pickEntity(h) }));
        }
        if (tab === "plugins") {
            return pluginHits.map((p) => ({
                id: `plugin:${p.id}`,
                pick: () => pick({ kind: "plugin", id: p.id, name: p.name }),
            }));
        }
        return runHits.map((r) => ({ id: `run:${r.id}`, pick: () => pick({ kind: "run", id: r.id, label: r.label }) }));
    }, [tab, querying, filteredRows, defaultSections, pluginHits, runHits, pickEntity, pick]);

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "Escape") {
            onOpenChange(false);
            inputRef.current?.blur();
            return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!flat.length) return;
            e.preventDefault();
            setActiveIdx((i) =>
                e.key === "ArrowDown" ? (i + 1) % flat.length : i <= 0 ? flat.length - 1 : i - 1,
            );
        } else if (e.key === "Enter") {
            e.preventDefault();
            flat[Math.max(activeIdx, 0)]?.pick();
        }
    };

    const PILLS: { id: typeof pill; label: string }[] = [
        { id: "all" as const, label: "All" },
        ...(stocksOnly ? [] : [{ id: "indices" as const, label: "Indices" }]),
        // A universe picker never offers stocks; a company picker never
        // offers the group levels.
        ...(groupsOnly ? [] : [{ id: "stocks" as const, label: "Stocks" }]),
        ...(stocksOnly
            ? []
            : [
                  { id: "sectors" as const, label: "Sectors" },
                  { id: "industries" as const, label: "Industries" },
                  { id: "subs" as const, label: "Sub-industries" },
              ]),
    ];

    return (
        <div ref={wrapRef} onKeyDown={onKeyDown} className="relative" data-testid="entity-search">
            <div
                className="relative"
                onMouseEnter={glyph.onMouseEnter}
                onMouseLeave={glyph.onMouseLeave}
            >
                <SearchIcon
                    ref={glyph.ref}
                    size={16}
                    className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[var(--ink-primary)]"
                />
                {/* One field chrome for both homes: --field-line and an
                    8px corner, transparent so the bar sits on whatever surface
                    holds it — the navbar card or the dialog. The kill-switch
                    strips hover:bg utilities, so hover/focus ride the border
                    instead; the global :focus-visible ring is the keyboard
                    cue. */}
                <input
                    ref={inputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onFocus={() => {
                        setRecents(loadRecents());
                        onOpenChange(true);
                        glyph.ref.current?.startAnimation?.();
                    }}
                    placeholder={picked && !querying ? "" : placeholder}
                    aria-label={placeholder}
                    role="combobox"
                    aria-expanded={open}
                    aria-controls={listId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeIdx >= 0 && open ? `${listId}-opt-${activeIdx}` : undefined}
                    autoFocus={autoFocus}
                    className={`${FIELD} h-9 w-full pr-16 pl-9`}
                />
                <span className="absolute top-1/2 right-2.5 flex -translate-y-1/2 items-center gap-1.5">
                    {/* The shortcut hint while the bar rests — navbar only
                        (the New Run form's bar omits the hotkey). It steps
                        aside the moment the picker opens. */}
                    {hotkey && !querying && !open && (
                        <kbd
                            aria-hidden="true"
                            className="rounded-[5px] border border-[var(--hairline)] bg-[var(--surface-floating)] px-1.5 py-0.5 font-app-body text-micro font-normal leading-none text-[var(--ink-tertiary)]"
                        >
                            Ctrl + K
                        </kbd>
                    )}
                    {/* One ✕, three jobs: clear the query, clear the picked
                        entity, then close. Without the middle one the bar's ✕
                        looked dead — it only closed a dropdown that was
                        already closed. */}
                    {(querying || picked || open) && (
                        <button
                            type="button"
                            aria-label={querying ? "Clear search" : picked ? "Clear selection" : "Close search"}
                            onClick={() => {
                                if (querying) {
                                    setQuery("");
                                    inputRef.current?.focus();
                                    return;
                                }
                                if (picked && onClear) {
                                    onClear();
                                    onOpenChange(false);
                                    return;
                                }
                                onOpenChange(false);
                                setQuery("");
                            }}
                            className="text-[var(--ink-primary)] hover:text-[var(--ink-primary)]"
                        >
                            <X size={14} aria-hidden />
                        </button>
                    )}
                </span>
                {/* The picked entity, inside the bar — under the pointer it’s
                    still the input: clicking focuses and opens the picker. */}
                {picked && !querying && (
                    <span
                        data-testid="entity-search-picked"
                        className="pointer-events-none absolute top-1/2 left-9 flex max-w-[calc(100%-6rem)] -translate-y-1/2 items-center gap-2"
                    >
                        {picked}
                    </span>
                )}
            </div>

            {open && (
                <div
                    id={listId}
                    role="listbox"
                    aria-label="Search results"
                    className={cn(
                        "absolute left-1/2 z-50 w-[760px] max-w-[94vw] -translate-x-1/2 overflow-y-auto rounded-[12px] border border-[var(--hairline)] bg-[var(--surface-floating)] py-3",
                        flipUp ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]",
                    )}
                    style={{ maxHeight: listMaxH }}
                >
                    {showTabs && (
                        <div className="flex items-center gap-5 mx-4 border-b border-[var(--hairline)]">
                            {(["symbols", "plugins", "runs"] as const).map((t) => (
                                <button
                                    key={t}
                                    type="button"
                                    onClick={() => setTab(t)}
                                    aria-selected={tab === t}
                                    className={cn(
                                        "-mb-px border-b-2 py-2.5 font-[family-name:var(--font-body)] text-body transition-colors",
                                        tab === t
                                            ? "border-[var(--ink-primary)] text-[var(--ink-primary)]"
                                            : "border-transparent text-[var(--ink-primary)] hover:text-[var(--ink-primary)]",
                                    )}
                                >
                                    {t === "plugins" ? "Knowledge" : t[0].toUpperCase() + t.slice(1)}
                                </button>
                            ))}
                        </div>
                    )}

                    {showTabs && tab === "symbols" && (
                        <div className="flex flex-wrap items-center gap-1.5 px-4 pt-2.5 pb-1">
                            {PILLS.map((p) => (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => setPill(p.id)}
                                    aria-pressed={pill === p.id}
                                    className={cn(
                                        "rounded-full px-3 py-1 font-[family-name:var(--font-body)] text-body-sm transition-colors",
                                        pill === p.id
                                            ? "bg-[var(--ink-primary)] text-[var(--surface-canvas)]"
                                            : "bg-[var(--surface-recessed)] text-[var(--ink-primary)] hover:text-[var(--ink-primary)]",
                                    )}
                                >
                                    {p.label}
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="px-1.5 pt-1 pb-1.5">
                        {tab === "symbols" && searching && (
                            <div className="px-2.5 py-2.5 font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)]">
                                Searching…
                            </div>
                        )}

                        {tab === "symbols" && !searching && (
                            querying ? (
                                <>
                                    {filteredRows.map((hit) => {
                                        const idx = flat.findIndex((f) => f.id === hitId(hit));
                                        return (
                                            <Row
                                                key={hitId(hit)}
                                                hit={hit}
                                                pct={hit.type === "stock" && hit.symbol ? pcts[yahooSymbol(hit)] : undefined}
                                                active={idx === activeIdx}
                                                idx={Math.max(idx, 0)}
                                                querying={querying}
                                                onHover={() => setActiveIdx(idx)}
                                                onPick={() => flat[idx]?.pick()}
                                            />
                                        );
                                    })}
                                    {filteredRows.length === 0 && (
                                        <div className="px-2.5 py-2.5 font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)]">
                                            Nothing matches “{query}”.
                                        </div>
                                    )}
                                </>
                            ) : (
                                defaultSections.map((section) => (
                                    <div key={section.label} role="group" aria-label={section.label}>
                                        <div className="flex items-center justify-between px-2.5 pt-1 pb-1">
                                            <span className="font-[family-name:var(--font-body)] text-caption font-normal text-[var(--ink-primary)]">
                                                {section.label}
                                            </span>
                                            {section.clearable && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        localStorage.removeItem(RECENTS_KEY);
                                                        setRecents([]);
                                                    }}
                                                    className="text-[var(--ink-primary)] hover:opacity-60"
                                                    aria-label="Clear recent searches"
                                                >
                                                    <X size={12} aria-hidden />
                                                </button>
                                            )}
                                        </div>
                                        {section.rows.map((hit) => {
                                            const idx = flat.findIndex((f) => f.id === hitId(hit));
                                            return (
                                                <Row
                                                    key={hitId(hit)}
                                                    hit={hit}
                                                    pct={hit.type === "stock" && hit.symbol ? pcts[yahooSymbol(hit)] : undefined}
                                                    active={idx === activeIdx}
                                                    idx={Math.max(idx, 0)}
                                                    querying={querying}
                                                    onHover={() => setActiveIdx(idx)}
                                                    onPick={() => flat[idx]?.pick()}
                                                    onRemove={section.clearable ? () => setRecents(removeRecent(hitId(hit))) : undefined}
                                                />
                                            );
                                        })}
                                    </div>
                                ))
                            )
                        )}

                        {tab === "plugins" &&
                            (pluginHits.length ? (
                                pluginHits.map((p) => {
                                    const idx = flat.findIndex((f) => f.id === `plugin:${p.id}`);
                                    return (
                                        <div
                                            key={p.id}
                                            role="option"
                                            aria-selected={idx === activeIdx}
                                            tabIndex={-1}
                                            id={`entity-search-opt-${Math.max(idx, 0)}`}
                                            onMouseEnter={() => setActiveIdx(idx)}
                                            onClick={() => flat[idx]?.pick()}
                                            data-testid={`entity-row-plugin-${p.id}`}
                                            className={cn(
                                                "flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2.5",
                                                idx === activeIdx && "bg-[var(--surface-recessed)]",
                                            )}
                                        >
                                            <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-body)] text-body-lg text-[var(--ink-primary)]">
                                                {p.name}
                                            </span>
                                            <TypeTag>KNOWLEDGE</TypeTag>
                                        </div>
                                    );
                                })
                            ) : (
                                <div className="px-2.5 py-2.5 font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)]">
                                    No knowledge matches “{query}”.
                                </div>
                            ))}

                        {tab === "runs" &&
                            (runHits.length ? (
                                runHits.map((r) => {
                                    const idx = flat.findIndex((f) => f.id === `run:${r.id}`);
                                    return (
                                        <div
                                            key={r.id}
                                            role="option"
                                            aria-selected={idx === activeIdx}
                                            tabIndex={-1}
                                            id={`entity-search-opt-${Math.max(idx, 0)}`}
                                            onMouseEnter={() => setActiveIdx(idx)}
                                            onClick={() => flat[idx]?.pick()}
                                            data-testid={`entity-row-run-${r.id}`}
                                            className={cn(
                                                "flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2.5",
                                                idx === activeIdx && "bg-[var(--surface-recessed)]",
                                            )}
                                        >
                                            {r.symbol && <TickerLogo symbol={r.symbol} size={40} />}
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate font-[family-name:var(--font-body)] text-body-lg text-[var(--ink-primary)]">
                                                    {r.label}
                                                </span>
                                                {r.status && (
                                                    <span className="block font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)]">
                                                        Run · {r.status}
                                                    </span>
                                                )}
                                            </span>
                                            <TypeTag>RUN</TypeTag>
                                        </div>
                                    );
                                })
                            ) : (
                                <div className="px-2.5 py-2.5 font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)]">
                                    No runs match “{query}”.
                                </div>
                            ))}
                    </div>
                </div>
            )}
        </div>
    );
}
