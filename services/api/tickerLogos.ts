// Company logos for a ticker, hotlinked by symbol from four free sources —
// all keyed directly by the ticker, so there is no symbol→domain search and
// no cache to persist (TradingView below caches its one lookup step):
//   https://logoapi.sh/ticker/{TICKER}.svg              (US + many NSE)
//   https://images.financialmodelingprep.com/symbol/{T}.png  (broad, NSE = .NS)
//   https://api.dharun.dev/v1/logos/{SYMBOL}            (NSE only, misses show
//                                                        initials as a <text>)
//   https://s3-symbol-logo.tradingview.com/{slug}--600.png (widest NSE/BSE
//                                                        coverage; slug is
//                                                        name-based, resolved
//                                                        once via the scanner)
//
// logoapi.sh used to be the US-only host and dharun the NSE one, but dharun
// goes down (Cloudflare 1033) and logoapi has gaps on Indian tickers — so the
// list is tried in order and the first URL that actually returns an image wins.
// That keeps one dead provider from blanking every logo. The client's
// `?alt=1` retry starts one candidate later, for a host serving broken art.
//
// Logos are never downloaded or stored here — only a URL (or, for the PDF,
// the bytes of one image) moves around. Every host serves a .png variant,
// which is what the PDF path uses (PDFKit cannot embed SVG).

import { isNseSymbol } from "../shared/discovery.js";

const LOGOAPI = "https://logoapi.sh/ticker";
const FMP = "https://images.financialmodelingprep.com/symbol";
const DHARUN = "https://api.dharun.dev/v1/logos";

// dharun's "not found" payload: an 18×18 flat square with a <text> label —
// the symbol's initials. No real logo carries a <text> node, so any of them
// reads as a miss.
const NOT_FOUND = /<text[\s\S]*?<\/text>/;

type LogoSource = {
  kind: "logoapi" | "fmp" | "dharun" | "tradingview";
  /** URL the <img> / redirect uses. */
  svg: string;
  /** PNG variant for the PDF (FMP is PNG-only, so both fields match). */
  png: string;
};

/** Candidates in preference order. `alt` starts one host later so the UI's
 *  one retry can step past a host serving broken art. */
function candidates(symbol?: string, alt = false): LogoSource[] {
  // Tolerate Yahoo-style suffixes; every API wants the bare symbol.
  const key = String(symbol || "")
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/, "");
  if (!key) return [];
  const enc = encodeURIComponent(key);
  const ind = isNseSymbol(key);
  const fmpSuffix = ind ? ".NS" : "";

  const ordered: LogoSource[] = [
    { kind: "logoapi", svg: `${LOGOAPI}/${enc}.svg`, png: `${LOGOAPI}/${enc}.png` },
    { kind: "fmp", svg: `${FMP}/${enc}${fmpSuffix}.png`, png: `${FMP}/${enc}${fmpSuffix}.png` },
    ...(ind
      ? [{ kind: "dharun" as const, svg: `${DHARUN}/${enc}`, png: `${DHARUN}/${enc}.png` }]
      : []),
  ];
  return alt ? [...ordered.slice(1), ordered[0]] : ordered;
}

async function get(url: string, timeoutMs = 4000): Promise<Response | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? res : null;
  } catch {
    return null; // offline/timeout/404 — the next candidate gets a turn
  }
}

// FMP serves favicon-grade stubs for some tickers — BSE comes back 16×16
// grayscale — which upscaled into the 44–128px logo slots turns to mush.
// Under this on the LONGEST side it's a stub, not a logo. Wordmarks pass:
// HDFCBANK is 128×22 and must not be read as small.
const MIN_LOGO_PX = 64;

/** True when a PNG is a favicon-grade stub. The IHDR chunk carries width and
 *  height at bytes 16–23; anything that isn't a PNG (SVG, JPEG, a body too
 *  short to have one) passes — an SVG is vector and cannot be low-res. */
function pngIsStub(buf: Buffer): boolean {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return false;
  return Math.max(buf.readUInt32BE(16), buf.readUInt32BE(20)) < MIN_LOGO_PX;
}

/** True when this source serves a real image (not a 404 page, not dharun's
 *  initials placeholder, not a stub too small to blow up). */
async function works(src: LogoSource): Promise<boolean> {
  // dharun can be slow or down; don't let it hold up the whole lookup.
  const res = await get(src.svg, src.kind === "dharun" ? 2500 : 4000);
  if (!res) return false;
  const type = String(res.headers.get("content-type") || "");
  if (!type.startsWith("image/")) return false;
  try {
    const buf = Buffer.from(await res.arrayBuffer());
    // dharun's miss is an image, so it survives the content-type check —
    // the body has to be read to spot its initials placeholder.
    if (src.kind === "dharun" && NOT_FOUND.test(buf.toString("utf8"))) return false;
    if (type.includes("png") && pngIsStub(buf)) return false;
    return true;
  } catch {
    return false;
  }
}

async function firstWorking(symbol?: string, alt = false): Promise<LogoSource | null> {
  for (const src of candidates(symbol, alt)) {
    if (await works(src)) return src;
  }
  // The ticker-keyed hosts all missed — TradingView's name-based CDN is the
  // last try, and the only one with art for many NSE/BSE tickers (TCM Ltd,
  // whose ticker TCMLMTD no other host has, lives there as tcm-ltd).
  return await tvLogo(symbol);
}

// ── TradingView ────────────────────────────────────────────────────────────
// The CDN's slugs are name-based ("TCM Ltd" → tcm-ltd), not ticker-keyed, so
// the slug is resolved once per symbol through TradingView's scanner (each
// row carries its logoid) and cached — the scan costs one request, and a
// symbol with no art on TradingView either (micro-caps: APPLCONTNR,
// PRISMOYO) is remembered as a miss so it never re-scans. The URL it yields
// is verified like any other host before it wins.
const TV_SCAN = "https://scanner.tradingview.com";
const TV_LOGO = "https://s3-symbol-logo.tradingview.com";
const tvSlug = new Map<string, { at: number; slug: string | null }>();
const TV_HIT_TTL_MS = 24 * 60 * 60_000;
const TV_MISS_TTL_MS = 6 * 60 * 60_000;

async function tvLogo(symbol?: string): Promise<LogoSource | null> {
  const raw = String(symbol || "").trim().toUpperCase();
  const key = raw.replace(/\.(NS|BO)$/, "");
  if (!key) return null;
  const hit = tvSlug.get(key);
  if (hit) {
    const ttl = hit.slug ? TV_HIT_TTL_MS : TV_MISS_TTL_MS;
    if (Date.now() - hit.at < ttl) {
      return hit.slug
        ? { kind: "tradingview", svg: `${TV_LOGO}/${hit.slug}--600.png`, png: `${TV_LOGO}/${hit.slug}--600.png` }
        : null;
    }
  }
  // The exchange comes from the caller's own suffix when it has one — a
  // .BO ticker can be a BSE-only listing the NSE symbol list has never
  // heard of (TCMLMTD). Bare keys fall back to the list, US prefixes on
  // one scanner batch.
  const us = !raw.endsWith(".BO") && !raw.endsWith(".NS") && !isNseSymbol(key);
  const tickers = us
    ? [`NASDAQ:${key}`, `NYSE:${key}`, `AMEX:${key}`]
    : raw.endsWith(".BO")
      ? [`BSE:${key}`, `NSE:${key}`]
      : [`NSE:${key}`, `BSE:${key}`];
  let slug: string | null = null;
  try {
    const res = await fetch(`${TV_SCAN}/${us ? "america" : "india"}/scan`, {
      method: "POST",
      signal: AbortSignal.timeout(4000),
      headers: { "content-type": "application/json", origin: "https://www.tradingview.com" },
      body: JSON.stringify({ symbols: { tickers, query: { types: [] } }, columns: ["logoid"] }),
    });
    if (res.ok) {
      const json: any = await res.json();
      // One column, one value per row: d[0] IS the logoid.
      for (const row of json?.data ?? []) {
        const id = typeof row?.d?.[0] === "string" ? row.d[0] : "";
        if (id) {
          slug = id;
          break;
        }
      }
    }
  } catch {
    // offline / throttled — falls through to the short-miss cache below
  }
  if (!slug) {
    tvSlug.set(key, { at: Date.now(), slug: null });
    return null;
  }
  const src: LogoSource = { kind: "tradingview", svg: `${TV_LOGO}/${slug}--600.png`, png: `${TV_LOGO}/${slug}--600.png` };
  // The logoid exists but the art may not — a 403 on the CDN is a miss too.
  if (!(await works(src))) {
    tvSlug.set(key, { at: Date.now(), slug: null });
    return null;
  }
  tvSlug.set(key, { at: Date.now(), slug });
  return src;
}

/** Logo URL for a ticker, or null when every source has none. The route
 *  caches the redirect, so the browser pays the verification cost rarely. */
export async function tickerLogoUrl(symbol?: string, alt = false): Promise<string | null> {
  const src = await firstWorking(symbol, alt);
  return src ? src.svg : null;
}

/** The logo as a data URI (PNG), for embedding in the PDF. */
export async function tickerLogoDataUri(symbol?: string): Promise<string | null> {
  const src = await firstWorking(symbol);
  if (!src) return null;
  const res = await get(src.png);
  if (!res) return null;
  const type = String(res.headers.get("content-type") || "");
  if (!type.startsWith("image/")) return null;
  try {
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}
