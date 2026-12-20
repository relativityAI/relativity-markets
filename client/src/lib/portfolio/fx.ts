/**
 * USD/INR daily rates from Frankfurter (ECB reference rates) — free, no key,
 * browser-callable (`Access-Control-Allow-Origin: *`). One 6-year series is
 * fetched per session and forward-filled over weekends/holidays so every
 * calendar date resolves. Conversion happens at the price-series boundary
 * (usePrices), so nothing downstream — math, charts, tables — needs to know
 * a rate existed.
 *
 * ponytail: single pair (USD↔INR) only — add more pairs when a third
 * currency reaches the UI.
 */

import type { DisplayCurrency } from "./format";

/** The "currency conversion source" link shown next to the toggle. */
export const FX_SOURCE_URL = "https://frankfurter.dev/";
export const FX_SOURCE_LABEL = "Frankfurter";

const BASE = "https://api.frankfurter.dev/v2/rates";

/** date → USD→INR rate, forward-filled across weekends/holidays. */
let rates: Map<string, number> | null = null;
let firstKey = "";
let lastKey = "";
let inflight: Promise<void> | null = null;
/** Bumped when a fetch lands so hooks can re-collect. */
let version = 0;

const MS_PER_DAY = 86_400_000;
const dayISO = (t: number) => new Date(t).toISOString().slice(0, 10);

/* The first hit on a cold CDN measured ~19s; every later one is ~30ms.
   So the series is written to localStorage and rehydrated on module load:
   after one successful fetch, every later visit of this session and the
   next 24h renders with rates in hand and the "Loading exchange rates…"
   gate never appears. */
const CACHE_KEY = "re.fx.usdinr.v1";
const CACHE_TTL = 24 * 60 * 60 * 1000;

/** Build the forward-filled map from a frankfurter row array. */
function fill(rows: { date: string; rate: number }[]): void {
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : 1));
  const map = new Map<string, number>();
  let rate = sorted[0].rate;
  let idx = 0;
  for (let t = Date.parse(`${sorted[0].date}T00:00:00Z`); t <= Date.parse(`${sorted.at(-1)!.date}T00:00:00Z`); t += MS_PER_DAY) {
    const iso = dayISO(t);
    while (idx < sorted.length && sorted[idx].date <= iso) {
      rate = sorted[idx].rate;
      idx++;
    }
    map.set(iso, rate);
  }
  rates = map;
  firstKey = sorted[0].date;
  lastKey = sorted.at(-1)!.date;
  version++;
}

function readCache(): { date: string; rate: number }[] | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { t?: number; rows?: { date: string; rate: number }[] };
    if (!parsed?.t || Date.now() - parsed.t > CACHE_TTL) return null;
    return Array.isArray(parsed.rows) && parsed.rows.length ? parsed.rows : null;
  } catch {
    return null;
  }
}

// Rehydrate before anything asks fxReady() — a returning visit never gates.
const cachedRows = readCache();
if (cachedRows) {
  try {
    fill(cachedRows);
  } catch {
    rates = null;
  }
}

/** Fetch (once) the USD/INR series covering `years` back from today. */
export function loadFx(years = 6): Promise<void> {
  if (rates) return Promise.resolve();
  if (inflight) return inflight;
  const to = new Date().toISOString().slice(0, 10);
  const from = dayISO(Date.now() - years * 365 * MS_PER_DAY);
  inflight = fetch(`${BASE}?from=${from}&to=${to}&base=usd&quotes=inr`)
    .then((res) => {
      if (!res.ok) throw new Error(`fx: ${res.status}`);
      return res.json() as Promise<{ date: string; rate: number }[]>;
    })
    .then((rows) => {
      if (!Array.isArray(rows) || !rows.length) throw new Error("fx: empty");
      fill(rows);
      try {
        if (typeof localStorage !== "undefined") localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), rows }));
      } catch {
        // Quota or private mode — the in-memory series still stands.
      }
    })
    .catch(() => {
      // Leave `rates` null — callers fall back to "unconverted, still loading".
      inflight = null;
      throw new Error("fx unavailable");
    });
  return inflight;
}

/** True once a series is in memory (safe to convert synchronously). */
export function fxReady(): boolean {
  return rates !== null;
}

/** Bumped on every successful load — hook dependency for re-collection. */
export function fxVersion(): number {
  return version;
}

/** USD→INR on `date` (forward-filled); anchors at the series edges. */
export function usdInrAt(date: string): number | null {
  if (!rates) return null;
  const direct = rates.get(date);
  if (direct != null) return direct;
  // Before the first rate (or an odd gap): walk back up to a week.
  let t = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  for (let i = 0; i < 7; i++) {
    t -= MS_PER_DAY;
    const r = rates.get(dayISO(t));
    if (r != null) return r;
  }
  // Outside the window (a trade older than the series, or past its end):
  // anchor at the nearest edge — never a wrong-unit raw number.
  if (date < firstKey) return rates.get(firstKey) ?? null;
  return rates.get(lastKey) ?? null;
}

/** Convert `amount` from one currency to the other on `date`. */
export function convert(amount: number, from: DisplayCurrency, to: DisplayCurrency, date: string): number {
  if (from === to) return amount;
  const usdInr = usdInrAt(date);
  if (usdInr == null || !Number.isFinite(usdInr) || usdInr <= 0) return amount;
  // from USD → INR: ×rate; from INR → USD: ÷rate.
  return from === "USD" ? amount * usdInr : amount / usdInr;
}
