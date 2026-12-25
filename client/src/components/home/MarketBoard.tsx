/**
 * Home's market board — the three surfaces the right column stacks:
 *
 *  - `TickerTape`   one static row per index: logo, price, change, sparkline.
 *                   Nothing scrolls, nothing repeats — a quote, not a marquee.
 *  - `IndicesBoard` the index/ETF basket with 1d/1w/1m/3m moves, sortable.
 *  - `MoversBoard`  the day's gainers / losers / most actives.
 *
 * Every row carries an icon and the action its section exists for: an index
 * row opens its own page and can screen stocks inside it, a mover row starts
 * an agent on that exact stock.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Activity, ArrowRight, ChevronsDown, ChevronsUp, ChevronsUpDown, Play, Search, X } from "lucide-react";
import {
    API_BASE,
    MarketService,
    TaxonomyService,
    type EntityHit,
    type MoverRow,
    type MovementRow,
    type StockGroup,
} from "@/db";
import { FIELD_SEARCH } from "@/lib/fields";
import { cachedJson } from "@/lib/marketCache";
import { cn } from "@/lib/utils";
import { FlagLogo, TickerLogo } from "@/lib/sourceLogos";
import { Img } from "@/components/shared/Img";

/** The same shell every home panel wears — no rule between them, and the
 *  full card edge in light only (DESIGN.md; dark stays rule-less). */
const PANEL = "rounded-[8px] card-edge bg-[var(--surface-floating)]";

const UP = "var(--electric-up)";
const DOWN = "var(--electric-down)";

/* ── Ticker rows ─────────────────────────────────────────────────────────── */

/** The tape's symbols — the two markets, exactly what the old mini-charts
 *  quoted, in Yahoo's own notation so the quote and sparkline resolve. */
const TAPE: Record<"us" | "in", { symbol: string; name: string }[]> = {
    us: [
        { symbol: "^GSPC", name: "S&P 500" },
        { symbol: "^NDX", name: "Nasdaq 100" },
    ],
    in: [{ symbol: "^BSESN", name: "Sensex" }],
};

/** The day's line for one symbol — the reference row's teal squiggle. Chart
 *  closes ride the module cache (60s — the server's own TTL) so flipping
 *  back to home redraws the squiggle instead of refetching the same chart. */
function Spark({ symbol }: { symbol: string }) {
    const [pts, setPts] = useState<number[] | null>(null);
    useEffect(() => {
        let alive = true;
        const url = `${API_BASE}/market/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m`;
        cachedJson<number[]>(url, 5 * 60_000, () =>
            fetch(url)
                .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
                .then((d: { closes?: number[] }) => {
                    if (!Array.isArray(d?.closes)) throw new Error("no closes");
                    return d.closes as number[];
                }),
        )
            .then((closes) => {
                if (alive) setPts(closes);
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [symbol]);

    if (!pts || pts.length < 2) return <span aria-hidden className="block h-9 w-full" />;
    const min = Math.min(...pts);
    const span = (Math.max(...pts) - min) || 1;
    const W = 120;
    const H = 36;
    const path = pts
        .map((p, i) => `${((i / (pts.length - 1)) * W).toFixed(1)},${(H - 3 - ((p - min) / span) * (H - 6)).toFixed(1)}`)
        .join(" ");
    const rising = pts[pts.length - 1] >= pts[0];
    return (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden className="block h-9 w-full">
            <polyline
                points={path}
                fill="none"
                stroke={rising ? UP : DOWN}
                strokeWidth="1.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
            />
        </svg>
    );
}

/** An index's short code — what its badge prints. Yahoo has no logo for
 *  `^NSEI`, and the ticker fallback just renders a caret. */
const INDEX_CODE: Record<string, string> = {
    "^GSPC": "500",
    "^DJI": "DJI",
    "^IXIC": "IXIC",
    "^NDX": "100",
    "^RUT": "R2K",
    "^VIX": "VIX",
    "^NSEI": "N50",
    "^BSESN": "SEN",
    "^NSEBANK": "BNK",
    "^CNXIT": "IT",
    "^CNXAUTO": "AUTO",
    "^CNXPHARMA": "PHRM",
    "^CNXFMCG": "FMCG",
    "^CNXMETAL": "METL",
    "^CNXENERGY": "NRG",
    "^CNXREALTY": "RLTY",
    "^CNXFIN": "FIN",
    "^INDIAVIX": "VIX",
};

/** Every mark is a local file in `public/index-logos/` — no hotlinking, so
 *  the row never depends on a third-party host being up. Anything with no
 *  file here falls back to the drawn badge. */
const LOGO = (file: string) => `/index-logos/${file}`;

function indexImage(symbol: string): string | null {
    switch (symbol) {
        // NSE indices wear the exchange's mark — Sensex is BSE's, so it wears
        // BSE's own mark instead of the drawn badge it used to fall back to.
        case "^NSEI":
        case "^NSEBANK":
        case "^CNXIT":
        case "^CNXAUTO":
        case "^CNXPHARMA":
        case "^CNXFMCG":
        case "^CNXMETAL":
        case "^CNXENERGY":
        case "^CNXREALTY":
        case "^CNXFIN":
        case "^INDIAVIX":
            return LOGO("nse.png");
        case "^BSESN":
            return LOGO("bse.png");
        case "^GSPC":
            return LOGO("sp500.png");
        case "^NDX":
            return LOGO("nasdaq-100.png");
        case "^IXIC":
            return LOGO("nasdaq-composite.png");
        case "^RUT":
            return LOGO("russell-2000.png");
        case "^DJI":
            return LOGO("dow-jones-industrial.png");
        case "^VIX":
            return LOGO("volatility-index.png");
        default:
            return null;
    }
}

/** The mark an index row wears: the exchange's logo, or a solid dot carrying
 *  its short code when there is no logo (or the host is unreachable). */
function IndexMark({ symbol, size = 28 }: { symbol: string; size?: number }) {
    const [failed, setFailed] = useState(false);
    const img = indexImage(symbol);
    const code = INDEX_CODE[symbol] || symbol.replace(/^\^/, "").slice(0, 4).toUpperCase();
    const india = /^\^(NSE|CNX|INDIA)/.test(symbol);
    const box: CSSProperties = {
        width: size,
        height: size,
        borderRadius: Math.max(4, Math.round(size * 0.24)),
        background: india ? "#0B5CD5" : "var(--accent-primary)",
    };
    if (img && !failed) {
        // Square slot, art contained: the file's own aspect decides what
        // fills it, nothing is ever clipped — and a slow first load shows
        // the shared loader instead of an empty gap.
        return (
            <Img
                src={img}
                title={symbol}
                size={size}
                radius={Math.max(4, Math.round(size * 0.24))}
                onError={() => setFailed(true)}
            />
        );
    }
    return (
        <span
            aria-hidden="true"
            title={symbol}
            className="inline-flex shrink-0 items-center justify-center rounded-full font-app-body font-normal tabular-nums"
            style={{
                ...box,
                borderRadius: "9999px",
                fontSize: Math.max(9, Math.round(size * 0.34)),
                letterSpacing: "-0.02em",
                color: "#fff",
            }}
        >
            {code}
        </span>
    );
}

/** An index wears its badge; every other row wears its ticker logo. */
function Mark({ symbol, size = 28 }: { symbol: string; size?: number }) {
    return symbol.startsWith("^") ? (
        <IndexMark symbol={symbol} size={size} />
    ) : (
        <TickerLogo symbol={symbol} size={size} />
    );
}

/** Index groups by their Yahoo symbol — the tape and the table both need it
 *  to open an index on its own page instead of a ticker page. */function useIndexKeys(): Record<string, string> {
    const [keys, setKeys] = useState<Record<string, string>>({});
    useEffect(() => {
        let alive = true;
        TaxonomyService.browse()
            .then((groups: StockGroup[]) => {
                if (alive)
                    setKeys(
                        Object.fromEntries(
                            groups.filter((g) => g.symbol && g.level === "index").map((g) => [g.symbol as string, g.key]),
                        ),
                    );
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, []);
    return keys;
}

export function TickerTape({ region }: { region: "us" | "in" }) {
    const rows = TAPE[region];
    const [quotes, setQuotes] = useState<Record<string, MovementRow>>({});
    const indexKeys = useIndexKeys();

    useEffect(() => {
        let alive = true;
        MarketService.movements(rows.map((r) => r.symbol))
            .then((data) => {
                if (alive) setQuotes(Object.fromEntries(data.map((d) => [d.symbol, d])));
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [region]);

    return (
        <div data-testid="ticker-tape" className={`${PANEL} overflow-hidden`}>
            {rows.map((t) => {
                const q = quotes[t.symbol];
                const groupKey = indexKeys[t.symbol];
                return (
                    <div key={t.symbol} className="flex min-w-0 items-center gap-3 overflow-hidden px-3 py-2.5">
                        <Link
                            to={groupKey ? `/group/${encodeURIComponent(groupKey)}` : `/stock/${encodeURIComponent(t.symbol)}`}
                            className="flex min-w-0 flex-1 items-center gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                        >
                            <Mark symbol={t.symbol} size={34} />
                            <span className="min-w-0">
                                <span className="block truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                    {t.name}
                                </span>
                                <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-app-body text-caption">
                                    <span className="font-normal tabular-nums text-[var(--ink-secondary)]">
                                        {q && Number.isFinite(q.price)
                                            ? q.price.toLocaleString(undefined, { maximumFractionDigits: 2 })
                                            : "—"}
                                    </span>
                                    <span className="text-[var(--ink-tertiary)]">{region === "in" ? "INR" : "USD"}</span>
                                    <span
                                        className="font-normal tabular-nums"
                                        style={{
                                            color:
                                                !q || q.d1 == null
                                                    ? "var(--ink-tertiary)"
                                                    : q.d1 >= 0
                                                      ? UP
                                                      : DOWN,
                                        }}
                                    >
                                        {q && q.d1 != null
                                            ? `${q.d1 >= 0 ? "+" : ""}${q.d1.toFixed(2)}%`
                                            : "—"}
                                    </span>
                                </span>
                            </span>
                        </Link>
                        <span className="w-28 shrink-0 sm:w-36">
                            <Spark symbol={t.symbol} />
                        </span>
                    </div>
                );
            })}
        </div>
    );
}

/* ── Sorting ─────────────────────────────────────────────────────────────── */

type Dir = "asc" | "desc";
interface Sort {
    k: string;
    dir: Dir;
}

function Th({
    label,
    k,
    sort,
    onSort,
    num,
}: {
    label: string;
    k: string;
    sort: Sort;
    onSort: (k: string) => void;
    num?: boolean;
}) {
    const active = sort.k === k;
    const Icon = !active ? ChevronsUpDown : sort.dir === "desc" ? ChevronsUp : ChevronsDown;
    return (
        <th scope="col" className={num ? "num" : undefined}>
            <button
                type="button"
                onClick={() => onSort(k)}
                aria-label={`Sort by ${label}`}
                className={cn(
                    "inline-flex cursor-pointer items-center gap-1 transition-opacity hover:opacity-70",
                    num && "justify-end",
                )}
            >
                {label}
                <Icon
                    aria-hidden
                    className="size-3.5"
                    style={{
                        color: active ? (sort.dir === "desc" ? UP : DOWN) : "var(--ink-tertiary)",
                        opacity: active ? 1 : 0.55,
                    }}
                />
            </button>
        </th>
    );
}

/** One direction toggle for a table: click cycles desc → asc → desc. */
function useSorter(initial: string) {
    const [sort, setSort] = useState<Sort>({ k: initial, dir: "desc" });
    const onSort = (k: string) =>
        setSort((prev) => (prev.k !== k ? { k, dir: "desc" } : { k, dir: prev.dir === "desc" ? "asc" : "desc" }));
    const by = <T,>(rows: T[], get: (r: T) => number | string | null | undefined) =>
        [...rows].sort((a, b) => {
            const av = get(a);
            const bv = get(b);
            const an = typeof av === "number" ? av : av == null ? -Infinity : 0;
            const bn = typeof bv === "number" ? bv : bv == null ? -Infinity : 0;
            const c = typeof av === "number" || typeof bv === "number" ? an - bn : String(av ?? "").localeCompare(String(bv ?? ""));
            return sort.dir === "desc" ? -c : c;
        });
    return { sort, onSort, by };
}

/* ── Cells ───────────────────────────────────────────────────────────────── */

function Pct({ v }: { v: number | null }) {
    if (v == null || !Number.isFinite(v)) return <span className="tabular-nums text-[var(--ink-tertiary)]">—</span>;
    const up = v >= 0;
    return (
        <span className="inline-flex items-center justify-end gap-1 font-normal tabular-nums" style={{ color: up ? UP : DOWN }}>
            {up ? <ChevronsUp aria-hidden className="size-3.5 shrink-0" /> : <ChevronsDown aria-hidden className="size-3.5 shrink-0" />}
            {`${up ? "+" : ""}${v.toFixed(2)}%`}
        </span>
    );
}

/** The market's own currency glyph — ₹ for India, $ for the US. */
const CURRENCY = (region: "us" | "in") => (region === "in" ? "₹" : "$");

const money = (v: number | null | undefined, region: "us" | "in" = "us") =>
    v == null || !Number.isFinite(v) ? "—" : `${CURRENCY(region)}${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

/** Big numbers, in the market's own words: India reads Cr/L, everything
 *  else reads T/B/M/K. */
const compact = (v: number | null | undefined, region: "us" | "in" = "us") => {
    if (v == null || !Number.isFinite(v)) return "—";
    const abs = Math.abs(v);
    const scaled = (n: number, unit: string) => `${(v / n).toFixed(2)}${unit}`;
    if (region === "in") {
        if (abs >= 1e7) return scaled(1e7, "Cr");
        if (abs >= 1e5) return scaled(1e5, "L");
        if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
        return String(Math.round(v));
    }
    if (abs >= 1e12) return scaled(1e12, "T");
    if (abs >= 1e9) return scaled(1e9, "B");
    if (abs >= 1e6) return scaled(1e6, "M");
    if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return String(Math.round(v));
};

/** Market value in the market's own words — India reads ₹ with crore /
 *  lakh crore ("₹850 Cr", "₹19.2L Cr"), the US reads $ with T/B/M. Volume
 *  stays unitless (shares, not money) in `compact` above. */
const compactCap = (v: number | null | undefined, region: "us" | "in") => {
    if (v == null || !Number.isFinite(v)) return "—";
    const sym = CURRENCY(region);
    if (region === "in") {
        if (v >= 1e12) return `${sym}${(v / 1e12).toFixed(2)}L Cr`;
        if (v >= 1e9) return `${sym}${(v / 1e9).toFixed(2)}K Cr`;
        return `${sym}${(v / 1e7).toFixed(1)} Cr`;
    }
    if (v >= 1e12) return `${sym}${(v / 1e12).toFixed(2)}T`;
    if (v >= 1e9) return `${sym}${(v / 1e9).toFixed(2)}B`;
    return `${sym}${(v / 1e6).toFixed(1)}M`;
};

function Loading({ label }: { label: string }) {
    return (
        <div className="flex items-center justify-center gap-3 py-10 text-[var(--ink-tertiary)]">
            <span aria-hidden className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            <span className="font-app-body text-body-sm font-normal">{label}</span>
        </div>
    );
}

/* ── The title-row search ────────────────────────────────────────────────── */

interface SearchHit {
    key: string;
    label: string;
    sub?: string;
    go: string;
}

/** The header's search: an always-expanded field with results under it —
 *  no icon-to-open step. One component, two datasources — industries on the
 *  left board, stocks on the right. */
function RowSearch({
    placeholder,
    search,
}: {
    placeholder: string;
    search: (q: string, signal: AbortSignal) => Promise<SearchHit[]>;
}) {
    const [q, setQ] = useState("");
    const [hits, setHits] = useState<SearchHit[]>([]);
    const [busy, setBusy] = useState(false);
    const boxRef = useRef<HTMLDivElement>(null);
    const navigate = useNavigate();

    // Debounce, then fetch — an in-flight answer is dropped on the next key.
    useEffect(() => {
        if (!q.trim()) {
            setHits([]);
            return;
        }
        const t = setTimeout(async () => {
            const controller = new AbortController();
            setBusy(true);
            try {
                const rows = await search(q.trim(), controller.signal);
                if (!controller.signal.aborted) setHits(rows);
            } catch {
                if (!controller.signal.aborted) setHits([]);
            } finally {
                if (!controller.signal.aborted) setBusy(false);
            }
        }, 250);
        return () => clearTimeout(t);
    }, [q, search]);

    // Click away drops the results — the field itself stays put.
    useEffect(() => {
        const away = (e: MouseEvent) => {
            if (boxRef.current && !boxRef.current.contains(e.target as Node)) setHits([]);
        };
        document.addEventListener("mousedown", away);
        return () => document.removeEventListener("mousedown", away);
    }, []);

    return (
        <div ref={boxRef} className="relative w-40 sm:w-56">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" />
            <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={placeholder}
                aria-label={placeholder}
                className={`${FIELD_SEARCH} h-8 w-full font-app-body ${q ? "pr-7" : ""}`}
            />
            {q && (
                <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQ("")}
                    className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[4px] text-[var(--ink-tertiary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    <X aria-hidden className="size-3.5" />
                </button>
            )}
            {(busy || hits.length > 0) && (
                <ul className="card-shadow absolute top-full right-0 left-0 z-30 mt-1 max-h-64 overflow-y-auto rounded-[8px] bg-[var(--surface-floating)] py-1">
                    {busy && hits.length === 0 && (
                        <li className="px-3 py-2 font-app-body text-body-sm text-[var(--ink-tertiary)]">Searching…</li>
                    )}
                    {hits.map((h) => (
                        <li key={h.key}>
                            <button
                                type="button"
                                onClick={() => {
                                    navigate(h.go);
                                    setHits([]);
                                    setQ("");
                                }}
                                className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:[background-color:var(--surface-recessed)]"
                            >
                                <span className="min-w-0 truncate font-app-body text-body-sm text-[var(--ink-primary)]">{h.label}</span>
                                {h.sub && (
                                    <span className="shrink-0 font-app-body text-caption text-[var(--ink-tertiary)]">{h.sub}</span>
                                )}
                            </button>
                        </li>
                    ))}
                    {!busy && hits.length === 0 && (
                        <li className="px-3 py-2 font-app-body text-body-sm text-[var(--ink-tertiary)]">Nothing found.</li>
                    )}
                </ul>
            )}
        </div>
    );
}

function SectionHead({ title, children }: { title: ReactNode; children?: ReactNode }) {
    return (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
            <h2 className="flex items-center gap-2 font-app-body text-title leading-[1.3] font-normal text-[var(--ink-primary)]">{title}</h2>
            {children}
        </div>
    );
}

/* ── Indices & ETFs ──────────────────────────────────────────────────────── */

/** The basket each market shows — every index and ETF Yahoo answers for,
 *  so a symbol that fails simply drops out of the table instead of showing
 *  a dead row. */
const BASKET: Record<"us" | "in", { symbol: string; name: string }[]> = {
    us: [
        { symbol: "^GSPC", name: "S&P 500" },
        { symbol: "^DJI", name: "Dow Jones Industrial Average" },
        { symbol: "^IXIC", name: "Nasdaq Composite" },
        { symbol: "^NDX", name: "Nasdaq 100" },
        { symbol: "^RUT", name: "Russell 2000" },
        { symbol: "^VIX", name: "CBOE Volatility Index" },
        { symbol: "SPY", name: "SPDR S&P 500 ETF" },
        { symbol: "IVV", name: "iShares Core S&P 500" },
        { symbol: "VOO", name: "Vanguard S&P 500 ETF" },
        { symbol: "QQQ", name: "Invesco QQQ Trust" },
        { symbol: "DIA", name: "SPDR Dow Jones Industrial ETF" },
        { symbol: "IWM", name: "iShares Russell 2000" },
        { symbol: "VTI", name: "Vanguard Total Stock Market" },
        { symbol: "VUG", name: "Vanguard Growth ETF" },
        { symbol: "VTV", name: "Vanguard Value ETF" },
        { symbol: "XLK", name: "Technology Select" },
        { symbol: "XLF", name: "Financial Select" },
        { symbol: "XLE", name: "Energy Select" },
        { symbol: "XLV", name: "Health Care Select" },
        { symbol: "XLI", name: "Industrials Select" },
        { symbol: "XLC", name: "Communication Select" },
        { symbol: "XLU", name: "Utilities Select" },
        { symbol: "XLP", name: "Consumer Staples Select" },
        { symbol: "XLY", name: "Consumer Discretionary Select" },
        { symbol: "XLB", name: "Materials Select" },
        { symbol: "SMH", name: "VanEck Semiconductor" },
        { symbol: "KRE", name: "SPDR Regional Banking" },
        { symbol: "XBI", name: "SPDR Biotech" },
        { symbol: "GLD", name: "SPDR Gold Shares" },
        { symbol: "TLT", name: "iShares 20+ Year Treasury" },
        { symbol: "EEM", name: "iShares MSCI Emerging Markets" },
        { symbol: "EFA", name: "iShares MSCI EAFE" },
        { symbol: "VWO", name: "Vanguard FTSE Emerging Markets" },
        { symbol: "VNQ", name: "Vanguard Real Estate" },
    ],
    in: [
        { symbol: "^NSEI", name: "Nifty 50" },
        { symbol: "^BSESN", name: "Sensex" },
        { symbol: "^NSEBANK", name: "Nifty Bank" },
        { symbol: "^CNXIT", name: "Nifty IT" },
        { symbol: "^CNXAUTO", name: "Nifty Auto" },
        { symbol: "^CNXPHARMA", name: "Nifty Pharma" },
        { symbol: "^CNXFMCG", name: "Nifty FMCG" },
        { symbol: "^CNXMETAL", name: "Nifty Metal" },
        { symbol: "^CNXENERGY", name: "Nifty Energy" },
        { symbol: "^CNXREALTY", name: "Nifty Realty" },
        { symbol: "^CNXFIN", name: "Nifty Financial Services 25/50" },
        { symbol: "^INDIAVIX", name: "India VIX" },
    ],
};

export function IndicesBoard({ region }: { region: "us" | "in" }) {
    const basket = BASKET[region];
    const [rows, setRows] = useState<MovementRow[]>([]);
    const [loading, setLoading] = useState(true);
    /** Index groups, by their Yahoo symbol — an index row opens its own page
     *  and screens stocks inside it; an ETF has no group and opens the ticker. */
    const indexKeys = useIndexKeys();
    const { sort, onSort, by } = useSorter("d1");

    useEffect(() => {
        let alive = true;
        setLoading(true);
        MarketService.movements(basket.map((b) => b.symbol))
            .then((data) => {
                if (alive) setRows(data);
            })
            .catch(() => {
                if (alive) setRows([]);
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [region]);

    const nameOf = (sym: string) => basket.find((b) => b.symbol === sym)?.name || sym;
    const sorted = useMemo(
        () =>
            by(
                rows.map((r) => ({ ...r, name: nameOf(r.symbol) })),
                (r) => (sort.k === "name" ? r.name : (r as any)[sort.k]),
            ),
        [rows, sort],
    );

    const industrySearch = useMemo(
        () => async (q: string, signal: AbortSignal) => {
            const market = region === "in" ? "NSE" : "SEC";
            const hits: EntityHit[] = await TaxonomyService.search(q, market, signal);
            return hits
                .filter((h) => h.type === "group" && h.key)
                .slice(0, 8)
                .map((h) => ({
                    key: h.key as string,
                    label: h.name,
                    sub: h.count ? `${h.count} stocks` : undefined,
                    go: `/group/${encodeURIComponent(h.key as string)}`,
                }));
        },
        [region],
    );

    return (
        <section aria-label="Indices and ETFs" data-testid="indices-board" className={`${PANEL} p-3 pb-0`}>
            <SectionHead
                title={
                    <>
                        <FlagLogo source={region === "in" ? "NSE" : "SEC"} size={18} />
                        {region === "in" ? "Indian indices & ETFs" : "US indices & ETFs"}
                    </>
                }
            >
                <RowSearch placeholder="Search more industries…" search={industrySearch} />
            </SectionHead>

            {loading ? (
                <Loading label="Loading moves…" />
            ) : (
                <div className="dt-scroll -mx-3 rounded-b-[8px]">
                    <table className="dt dt-plain dt-flat dt-board" aria-label="Index and ETF moves">
                        <thead>
                            <tr>
                                <Th label="Instrument" k="name" sort={sort} onSort={onSort} />
                                <Th label="Price" k="price" sort={sort} onSort={onSort} num />
                                <Th label="1d" k="d1" sort={sort} onSort={onSort} num />
                                <Th label="1w" k="w1" sort={sort} onSort={onSort} num />
                                <Th label="1m" k="m1" sort={sort} onSort={onSort} num />
                                <Th label="3m" k="m3" sort={sort} onSort={onSort} num />
                                <th scope="col" className="num">
                                    <span className="sr-only">Actions</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {sorted.map((r) => {
                                const groupKey = indexKeys[r.symbol];
                                const page = groupKey
                                    ? `/group/${encodeURIComponent(groupKey)}`
                                    : `/stock/${encodeURIComponent(r.symbol)}`;
                                const screen = groupKey
                                    ? `/research?tab=new-run&card=stocks&group=${encodeURIComponent(groupKey)}`
                                    : "/research?tab=new-run&card=stocks&fresh=1";
                                return (
                                    <tr key={r.symbol} className="group/row transition-colors">
                                        <td>
                                            <Link
                                                to={page}
                                                className="flex min-w-0 items-center gap-2.5 hover:opacity-80"
                                                style={{ textDecoration: "none" }}
                                            >
                                                <Mark symbol={r.symbol} size={28} />
                                                <span className="min-w-0">
                                                    <span className="block truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                        {r.name}
                                                    </span>
                                                    <span className="block truncate font-app-body text-caption text-[var(--ink-tertiary)]">
                                                        {r.symbol}
                                                    </span>
                                                </span>
                                            </Link>
                                        </td>
                                        <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-secondary)]">
                                            {money(r.price, region)}
                                        </td>
                                        <td className="num font-app-body text-body-sm">
                                            <Pct v={r.d1} />
                                        </td>
                                        <td className="num font-app-body text-body-sm">
                                            <Pct v={r.w1} />
                                        </td>
                                        <td className="num font-app-body text-body-sm">
                                            <Pct v={r.m1} />
                                        </td>
                                        <td className="num font-app-body text-body-sm">
                                            <Pct v={r.m3} />
                                        </td>
                                        <td className="num">
                                            <Link
                                                to={screen}
                                                /* DESIGN.md "med" button: tinted fill, blue ink,
                                                    thin edge in dark (transparent in light). The
                                                    hover uses background-color (not bg-*) so the
                                                    global no-hover-fill rule leaves the fill alone. */
                                                className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--btn-med-border)] bg-[var(--btn-med-bg)] px-2.5 py-1 font-app-body text-caption whitespace-nowrap text-[var(--btn-med-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--btn-med-ink)_10%,var(--btn-med-bg))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                            >
                                                Find awesome stocks
                                                <ArrowRight aria-hidden className="size-3.5" />
                                            </Link>
                                        </td>
                                    </tr>
                                );
                            })}
                            {sorted.length === 0 && (
                                <tr>
                                    <td colSpan={7} className="dt-message text-body-sm text-[var(--ink-tertiary)]">
                                        No moves available right now — Yahoo didn’t answer.
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

/* ── Stock movers ────────────────────────────────────────────────────────── */

type MoverTab = "gainers" | "losers" | "actives";

/** Each tab wears the glyph its own column already wears — the green up /
 *  red down chevrons on the two movers screens, a live pulse on most
 *  actives (volume, not direction). */
const TABS: { key: MoverTab; label: string; icon: ReactNode; ink: string }[] = [
    { key: "gainers", label: "Daily gainers", icon: <ChevronsUp aria-hidden className="size-3.5" />, ink: UP },
    { key: "losers", label: "Daily losers", icon: <ChevronsDown aria-hidden className="size-3.5" />, ink: DOWN },
    { key: "actives", label: "Most actives", icon: <Activity aria-hidden className="size-3.5" />, ink: "var(--signal-live)" },
];

export function MoversBoard({ region }: { region: "us" | "in" }) {
    const [tab, setTab] = useState<MoverTab>("gainers");
    const [feed, setFeed] = useState<Record<MoverTab, MoverRow[]>>({ gainers: [], losers: [], actives: [] });
    const [loading, setLoading] = useState(true);
    const { sort, onSort, by } = useSorter("change_pct");

    useEffect(() => {
        let alive = true;
        setLoading(true);
        MarketService.movers(region)
            .then((d) => {
                if (alive) setFeed({ gainers: d.gainers || [], losers: d.losers || [], actives: d.actives || [] });
            })
            .catch(() => {
                if (alive) setFeed({ gainers: [], losers: [], actives: [] });
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [region]);

    const source = region === "in" ? "NSE" : "SEC";
    // A row with no cap, no price or no change is a broken listing (block-deal
    // stubs, halted tickers) — it can't be compared against the rest, so it
    // never reaches the table.
    const usable = (r: MoverRow) => (r.market_cap ?? 0) > 0 && (r.price ?? 0) > 0 && r.change_pct != null;
    const sorted = useMemo(
        () => by(feed[tab].filter(usable), (r) => (sort.k === "name" ? r.name : (r as any)[sort.k])),
        [feed, tab, sort],
    );

    const stockSearch = useMemo(
        () => async (q: string, signal: AbortSignal) => {
            const res = await fetch(`${API_BASE}/stocks/search?${new URLSearchParams({ query: q, source })}`, { signal });
            const data: any[] = await res.json();
            return data.slice(0, 8).map((r) => ({
                key: `${r.source}:${r.ticker}`,
                label: r.name || r.ticker,
                sub: r.ticker,
                go: `/stock/${encodeURIComponent(r.ticker)}?source=${r.source === "nse" ? "NSE" : "SEC"}`,
            }));
        },
        [source],
    );

    return (
        <section aria-label="Stock movers" data-testid="movers-board" className={`${PANEL} p-3 pb-0`}>
            <SectionHead
                title={
                    <>
                        <FlagLogo source={region === "in" ? "NSE" : "SEC"} size={18} />
                        {region === "in" ? "Indian stock movers" : "US stock movers"}
                        {/* The junk filter, stated where it bites: the board
                            only lists real companies above the floor. */}
                        <span className="shrink-0 whitespace-nowrap rounded-[5px] bg-[var(--surface-recessed)] px-1.5 py-0.5 font-app-body text-caption font-normal leading-[1.4] tabular-nums text-[var(--ink-tertiary)]">
                            {region === "in" ? "Mkt cap > ₹1000 Cr" : "Mkt cap > $100M"}
                        </span>
                    </>
                }
            >
                <RowSearch placeholder="Search stocks…" search={stockSearch} />
            </SectionHead>

            <div className="mb-1 flex flex-wrap gap-x-1 gap-y-1" role="tablist" aria-label="Mover screens">
                {TABS.map((t) => (
                    <button
                        key={t.key}
                        type="button"
                        role="tab"
                        aria-selected={tab === t.key}
                        onClick={() => setTab(t.key)}
                        className={cn(
                            "flex cursor-pointer items-center gap-1.5 rounded-[6px] px-2.5 py-1 font-app-body text-body-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
                            tab === t.key
                                ? "bg-[var(--surface-recessed)] text-[var(--ink-primary)]"
                                : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                        )}
                    >
                        <span className="inline-flex shrink-0 items-center" style={{ color: t.ink }}>
                            {t.icon}
                        </span>
                        {t.label}
                    </button>
                ))}
            </div>

            {loading ? (
                <Loading label="Loading movers…" />
            ) : (
                <div className="dt-scroll -mx-3 rounded-b-[8px]">
                    <table className="dt dt-plain dt-flat dt-board" aria-label={TABS.find((t) => t.key === tab)?.label}>
                        <thead>
                            <tr>
                                <Th label="Stock" k="name" sort={sort} onSort={onSort} />
                                <Th label="Price" k="price" sort={sort} onSort={onSort} num />
                                <Th label="Change" k="change_pct" sort={sort} onSort={onSort} num />
                                <Th label="Volume" k="volume" sort={sort} onSort={onSort} num />
                                <Th label="Mkt cap" k="market_cap" sort={sort} onSort={onSort} num />
                                <th scope="col" className="num">
                                    <span className="sr-only">Actions</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {sorted.map((r) => (
                                <tr key={r.symbol} className="group/row transition-colors">
                                    <td>
                                        <Link
                                            to={`/stock/${encodeURIComponent(r.symbol)}?source=${source}`}
                                            className="flex min-w-0 items-center gap-2.5 hover:opacity-80"
                                            style={{ textDecoration: "none" }}
                                        >
                                            <Mark symbol={r.symbol} size={28} />
                                            <span className="min-w-0">
                                                <span className="block truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                    {r.name}
                                                </span>
                                                {/* The sub-line is the ticker — pointless when
                                                    Yahoo had no company name and the row fell
                                                    back to the symbol itself ("XRX / XRX"). */}
                                                {r.symbol.toLowerCase() !== r.name.toLowerCase() && (
                                                    <span className="block truncate font-app-body text-caption text-[var(--ink-tertiary)]">
                                                        {r.symbol}
                                                    </span>
                                                )}
                                            </span>
                                        </Link>
                                    </td>
                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-secondary)]">
                                        {money(r.price, region)}
                                    </td>
                                    <td className="num font-app-body text-body-sm">
                                        <Pct v={r.change_pct} />
                                    </td>
                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-tertiary)]">
                                        {compact(r.volume, region)}
                                    </td>
                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-tertiary)]">
                                        {compactCap(r.market_cap, region)}
                                    </td>
                                    <td className="num">
                                        {/* DESIGN.md "med" button: tinted fill, blue ink,
                                            thin edge in dark (transparent in light). Same
                                            treatment as the indices board's action button. */}
                                        <Link
                                            to={`/research?tab=new-run&card=analyze&symbol=${encodeURIComponent(r.symbol)}&source=${source}`}
                                            className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--btn-med-border)] bg-[var(--btn-med-bg)] px-2.5 py-1 font-app-body text-caption whitespace-nowrap text-[var(--btn-med-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--btn-med-ink)_10%,var(--btn-med-bg))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                        >
                                            <Play aria-hidden className="size-3.5" />
                                            Run an agent
                                        </Link>
                                    </td>
                                </tr>
                            ))}
                            {sorted.length === 0 && (
                                <tr>
                                    <td colSpan={6} className="dt-message text-body-sm text-[var(--ink-tertiary)]">
                                        {feed[tab].length
                                            ? "Every row on this screen failed the market-cap filter."
                                            : "Nothing came back from Yahoo for this market yet."}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}
