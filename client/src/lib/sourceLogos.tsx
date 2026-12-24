import { useState } from "react";
import { Boxes } from "lucide-react";
import { LuNewspaper, LuGlobe, LuChartLine } from "react-icons/lu";
import type { IconType } from "react-icons";
import { API_BASE } from "@/db";
import { sectorImage } from "@/lib/sectorImages";
import secLogo from "@/assets/sec_logo.png";
import nseLogo from "@/assets/nse_logo.png";
import voyagerLogo from "@/assets/voyager_logo.png";
import yahooLogo from "@/assets/yahoo_finance.png";
import youtubeLogo from "@/assets/youtube_logo.png";
import redditLogo from "@/assets/reddit_logo.png";

export type SourceKey = "sec" | "nse" | "voyager" | "yahoo" | "youtube" | "reddit" | "news" | "web" | "tradingview";
/** Tool-level placeholder: resolved to the run's exchange (SEC or NSE) at render time. */
export type ToolSourceKey = SourceKey | "exchange";

type SourceDef = { image?: string; icon?: IconType; label: string; full: string };

export const SOURCE_DEFS: Record<SourceKey, SourceDef> = {
    sec: { image: secLogo, label: "SEC", full: "U.S. Securities & Exchange Commission" },
    nse: { image: nseLogo, label: "NSE", full: "National Stock Exchange of India" },
    voyager: { image: voyagerLogo, label: "Voyager", full: "Voyager data engine" },
    yahoo: { image: yahooLogo, label: "Yahoo", full: "Yahoo Finance" },
    youtube: { image: youtubeLogo, label: "YouTube", full: "YouTube" },
    reddit: { image: redditLogo, label: "Reddit", full: "Reddit" },
    news: { icon: LuNewspaper, label: "News", full: "Market & ticker news" },
    web: { icon: LuGlobe, label: "Web", full: "Live web search" },
    tradingview: { icon: LuChartLine, label: "TradingView", full: "TradingView market data & technicals" },
};

export function SourceMark({ source, size = 12, muted = false }: { source: SourceKey; size?: number; muted?: boolean }) {
    const def = SOURCE_DEFS[source];
    if (def.image) {
        return (
            <img
                src={def.image}
                alt=""
                aria-hidden="true"
                title={def.full}
                height={size}
                style={{
                    height: size,
                    width: "auto",
                    objectFit: "contain",
                    display: "inline-block",
                    filter: muted ? "grayscale(1)" : undefined,
                    opacity: muted ? 0.7 : 1,
                }}
            />
        );
    }
    const Icon = def.icon!;
    return <Icon size={size} title={def.full} aria-label={def.full} style={{ color: "var(--ink-tertiary)", flexShrink: 0 }} />;
}

// Site favicon for a cited URL, via Google's favicon proxy.
// ponytail: third-party request per citation — self-host or drop if that
// becomes a privacy requirement.
export function FaviconMark({ url, size = 12 }: { url: string; size?: number }) {
    let host = "";
    try {
        host = new URL(url).hostname;
    } catch {
        /* malformed citation url — fall through to the broken-host mark */
    }
    if (!host) return <LuGlobe size={size} aria-hidden />;
    return (
        <img
            src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=${size * 2}`}
            alt=""
            aria-hidden="true"
            title={host}
            onError={(e) => (e.currentTarget.style.visibility = "hidden")}
            style={{ width: size, height: size, borderRadius: 2, flexShrink: 0, display: "inline-block" }}
        />
    );
}

// Circular country mark for a run's exchange — replaces the 🇮🇳/🇺🇸 emoji.
// TradingView's own SVGs, hotlinked (no asset to babysit).
export function CountryFlag({ country, size = 14, title }: { country?: string | null; size?: number; title?: string }) {
    const code = String(country || "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return null;
    return (
        <img
            src={`https://s3-symbol-logo.tradingview.com/country/${code}--big.svg`}
            alt=""
            aria-hidden="true"
            title={title || code}
            width={size}
            height={size}
            loading="lazy"
            onError={(e) => (e.currentTarget.style.display = "none")}
            style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0, display: "inline-block" }}
        />
    );
}

export function FlagLogo({ source, size = 14, title }: { source?: string | null; size?: number; title?: string }) {
    const key = String(source || "").toUpperCase() === "NSE" ? "IN" : "US";
    return <CountryFlag country={key} size={size} title={title ?? (key === "IN" ? "India" : "United States")} />;
}

/**
 * A plugin's market scope as flags: its country when it has one, else the
 * supported markets (India + US) — "works for any market" = all of them.
 */
export function MarketFlags({ country, size = 14 }: { country?: string | null; size?: number }) {
    const code = String(country || "").trim().toUpperCase();
    const codes = /^[A-Z]{2}$/.test(code) ? [code] : ["IN", "US"];
    return (
        <span className="inline-flex shrink-0 items-center gap-1">
            {codes.map((c) => (
                <CountryFlag key={c} country={c} size={size} />
            ))}
        </span>
    );
}

// Company logo for a ticker, served by our own /logo/:symbol route (which
// resolves symbol → domain server-side and redirects to the Ticker Logos
// CDN). Unknown ticker falls back to its initial rather than a broken image.

/** Sample a loaded logo: true for a near-black monochrome glyph (AAPL & co)
 *  that would vanish on the dark plate. Both logo hosts send CORS `*`, so
 *  the canvas is readable; anything else (tainted canvas, decode hiccup)
 *  just returns false and the logo renders untouched. */
function isDarkMono(img: HTMLImageElement): boolean {
    try {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (!w || !h || w * h > 400_000) return false;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return false;
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, w, h).data;
        let opaque = 0;
        let colored = 0;
        let dark = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 64) continue;
            opaque++;
            const mx = Math.max(d[i], d[i + 1], d[i + 2]);
            if (mx - Math.min(d[i], d[i + 1], d[i + 2]) > 40) colored++;
            if (mx < 96) dark++;
        }
        return opaque > 4 && colored / opaque < 0.08 && dark / opaque > 0.6;
    } catch {
        return false;
    }
}

/** A sector/industry/taxonomy group as a mark: an outline glyph under 24px,
 *  the tinted tile above it. Lives here (not with the entity picker) so a
 *  ticker cell can fall back to it without an import cycle. */
export function GroupMark({ size = 32 }: { size?: number }) {
    // Small slots (the picked chip, a table's logo column) drop the tile: an
    // outline glyph under ~24px has nothing left to draw with.
    if (size < 24) {
        return <Boxes size={size} strokeWidth={2.5} aria-hidden="true" className="shrink-0 text-[var(--accent-primary)]" />;
    }
    return (
        <span
            aria-hidden="true"
            style={{
                width: size,
                height: size,
                borderRadius: Math.max(6, Math.round(size * 0.24)),
            }}
            className="flex shrink-0 items-center justify-center bg-[color-mix(in_srgb,var(--accent-primary)_13%,transparent)]"
        >
            <Boxes
                size={Math.round(size * 0.54)}
                strokeWidth={size >= 64 ? 1.6 : 2}
                className="text-[var(--accent-primary)]"
            />
        </span>
    );
}

/** A ticker, not a taxonomy key: no colon, no spaces, a sane length. The
 *  keys (`IN:BASIC_INDUSTRY:IN070205004`, portfolio slugs) and anything else
 *  that is not a symbol never reach a logo host. */
const IS_TICKER = /^[A-Za-z0-9.^=-]{1,15}$/;

export function TickerLogo({ symbol, size = 20, shadow = false }: { symbol?: string; size?: number; shadow?: boolean }) {
    const sym = String(symbol || "").trim();
    const [failed, setFailed] = useState(false);
    const [monoDark, setMonoDark] = useState(false);
    // Sector art lives in public/sectors/ and a slug can be listed before its
    // file lands — a 404 there must not leave a broken-image box in the hero.
    const [tileFailed, setTileFailed] = useState(false);
    // First host 404s on some tickers (logoapi.sh's gaps) — retry on the
    // other one before giving up and showing the letter.
    const [alt, setAlt] = useState(false);
    // Simple rounded corners instead of a circle clip: circular logo art
    // still reads as a circle (its own corners are transparent), square
    // logos get soft corners. Radius scales with the slot (~20%) — no
    // border, no plate behind it.
    const radius = Math.max(3, Math.round(size * 0.2));
    if (!sym) return null;
    // Not a ticker — a taxonomy key (`IN:BASIC_INDUSTRY:…`), a synthetic key
    // (`SCREENER:nse`) or a portfolio slug. No logo host can resolve it, so
    // the sector art stands in (sectorImage falls back to a default tile).
    if (!IS_TICKER.test(sym)) {
        const img = tileFailed ? null : sectorImage(sym);
        // No art (or its file 404s): the group's tinted tile stands in.
        if (!img) return <GroupMark size={size} />;
        return (
            <img
                src={img}
                alt=""
                aria-hidden="true"
                title={sym}
                loading="lazy"
                onError={() => setTileFailed(true)}
                style={{
                    width: size,
                    height: size,
                    objectFit: "cover",
                    display: "inline-block",
                    flexShrink: 0,
                    borderRadius: Math.max(4, Math.round(size * 0.24)),
                }}
            />
        );
    }
    if (failed) {
        return (
            <span
                aria-hidden="true"
                title={sym}
                style={{
                    width: size,
                    height: size,
                    flexShrink: 0,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: radius,
                    background: "var(--surface-recessed)",
                    color: "var(--ink-tertiary)",
                    fontSize: Math.max(9, Math.round(size * 0.5)),
                    fontWeight: 600,
                    lineHeight: 1,
                    boxShadow: shadow ? "var(--shadow-card)" : undefined,
                }}
            >
                {sym[0].toUpperCase()}
            </span>
        );
    }
    return (
        // Plate lives on the WRAPPER: `filter: invert(1)` (dark mode, black
        // glyphs) inverts everything on the element it’s set on — background
        // included — so the plate must never sit on the filtered <img>.
        <span
            style={{
                width: size,
                height: size,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                borderRadius: radius,
                overflow: "hidden",
                boxShadow: shadow ? "var(--shadow-card)" : undefined,
                // No plate: the logos are SVGs with their own art — render as-is.
            }}
        >
            <img
                // v=4: busts the browser's cached 302 — the redirect itself used to be
                // cached for a day, so a new logo source took a day to show.
                // Also forces a fresh CORS fetch — a response cached before
                // crossOrigin was added would taint the canvas and kill detection.
                src={`${API_BASE}/logo/${encodeURIComponent(sym)}?v=5${alt ? "&alt=1" : ""}`}
                alt=""
                aria-hidden="true"
                title={sym}
                loading="lazy"
                decoding="async"
                // no-cors images taint the canvas — without this the mono-dark
                // pixel check always throws and black logos stay black.
                crossOrigin="anonymous"
                data-mono-dark={monoDark ? "1" : undefined}
                onLoad={(e) => {
                    if (!monoDark && isDarkMono(e.currentTarget)) setMonoDark(true);
                }}
                onError={() => (alt ? setFailed(true) : setAlt(true))}
                style={{
                    // Full-bleed in its slot — the 70% inset only made sense
                    // for the old circle clip; the radius sits on the img
                    // itself so a square logo's own corners round, while a
                    // circular logo is untouched.
                    width: size,
                    height: size,
                    objectFit: "contain",
                    display: "inline-block",
                    borderRadius: radius,
                }}
            />
        </span>
    );
}

// Maps an agent tool name to the real data sources it pulls from. "exchange"
// is a placeholder resolved to the run's exchange (SEC or NSE) at render time.
const TOOL_SOURCES: Record<string, ToolSourceKey[]> = {
    get_financial_metrics: ["exchange", "voyager"],
    get_financials: ["exchange", "voyager"],
    get_income_statements: ["exchange", "voyager"],
    get_balance_sheets: ["exchange", "voyager"],
    get_cash_flows: ["exchange", "voyager"],
    get_announcements: ["exchange", "voyager"],
    search_company_documents: ["exchange", "voyager"],
    read_latest_transcript: ["exchange", "voyager"],
    read_latest_presentation: ["exchange", "voyager"],
    read_pdf: ["exchange", "voyager"],
    parse_pdf_document: ["exchange", "voyager"],
    get_document_index: ["exchange", "voyager"],
    get_shareholdings: ["exchange", "voyager"],
    analyze_management_sentiment: ["voyager"],
    get_dcf_valuation: ["exchange", "voyager"],
    get_pull_status: ["exchange", "voyager"],
    trigger_data_pull: ["exchange", "voyager"],
    get_pull_job_status: ["voyager"],
    list_pull_jobs: ["voyager"],
    list_categories: ["exchange", "voyager"],
    get_market_news: ["news"],
    get_ticker_news: ["news"],
    search_reddit: ["reddit"],
    search_youtube: ["youtube"],
    get_youtube_transcript: ["youtube"],
    web_search: ["web"],
    web_read: ["web"],
    search: ["yahoo"],
    quote: ["yahoo"],
    quoteSummary: ["yahoo"],
    chart: ["yahoo"],
    historical: ["yahoo"],
    options: ["yahoo"],
    screener: ["yahoo"],
    trendingSymbols: ["yahoo"],
    recommendationsBySymbol: ["yahoo"],
    insights: ["yahoo"],
    fundamentalsTimeSeries: ["yahoo"],
    financial_news: ["tradingview"],
    market_sentiment: ["tradingview"],
    combined_analysis: ["tradingview"],
    market_snapshot: ["tradingview"],
    stock_prices: ["tradingview"],
    yahoo_price: ["tradingview"],
    stock_technical_analysis: ["yahoo"],
    coin_analysis: ["tradingview"],
    multi_timeframe_analysis: ["tradingview"],
    backtest_strategy: ["tradingview"],
    compare_strategies: ["tradingview"],
    walk_forward_backtest_strategy: ["tradingview"],
    multi_agent_analysis: ["tradingview"],
    get_technical_analysis: ["tradingview"],
    get_multi_timeframe_analysis: ["tradingview"],
    get_candlestick_patterns: ["tradingview"],
    get_stock_decision: ["tradingview"],
    screen_stocks: ["tradingview"],
    scan_by_signal: ["tradingview"],
    stock_screener: ["tradingview"],
};

// Single branded mark for one tool call. "exchange" has no logo of its own —
// resolve it to SEC and let the card pick the run's real exchange elsewhere.
// ponytail: no exchange-aware variant; thread the run's exchange in when a
// result card actually needs to distinguish SEC from NSE.
export function sourceForTool(tool: string | undefined): SourceKey {
    const name = String(tool || "");
    const keys = TOOL_SOURCES[name] || [];
    const key = keys.find((k) => k !== "exchange") || keys[0] || "web";
    return key === "exchange" ? "sec" : key;
}

// Unique, ordered list of sources really used by a parameter's tool calls.
export function sourcesUsedForParam(calls: { tool_name?: string }[] | undefined): ToolSourceKey[] {
    const out: ToolSourceKey[] = [];
    for (const c of calls || []) {
        const name = String(c?.tool_name || "");
        const keys = TOOL_SOURCES[name] || [];
        for (const k of keys) {
            if (!out.includes(k)) out.push(k);
        }
    }
    return out;
}