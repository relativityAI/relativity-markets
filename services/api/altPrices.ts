/**
 * Real price sources beyond plain Yahoo listings:
 *
 *  - Mutual funds → mfapi.in, the canonical Indian NAV feed (AMFI data),
 *    proxied + cached here so clients never hit it directly.
 *  - Gold (SGB valuation) → COMEX GC=F (USD/oz) × USDINR=X, divided to
 *    rupees per gram — real market data on both legs.
 *
 * The two mappers are pure so tests can pin them offline.
 */

import { getPriceHistory } from "../harness/marketdata.js";

export interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** troy ounce → gram (the SGB unit is one gram of gold). */
const OZ_TO_G = 31.1035;

/** mfapi rows (`dd-mm-yyyy`, nav as string) → ascending daily candles. */
export function mfapiNavToCandles(rows: { date: string; nav: string }[]): Candle[] {
  const out: Candle[] = [];
  for (const r of rows) {
    const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(r.date));
    const nav = Number(r.nav);
    if (!m || !Number.isFinite(nav) || nav <= 0) continue;
    out.push({ date: `${m[3]}-${m[2]}-${m[1]}`, open: nav, high: nav, low: nav, close: nav, volume: 0 });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** COMEX gold (USD/oz) × USD/INR → INR per gram, on dates both legs share. */
export function combineGold(gc: Candle[], fx: Candle[]): Candle[] {
  const fxByDate = new Map(fx.map((c) => [c.date, c.close]));
  const out: Candle[] = [];
  for (const g of gc) {
    const rate = fxByDate.get(g.date);
    if (rate == null || !Number.isFinite(g.close) || !Number.isFinite(rate)) continue;
    const v = Math.round(((g.close * rate) / OZ_TO_G) * 100) / 100;
    out.push({ date: g.date, open: v, high: v, low: v, close: v, volume: g.volume });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const mfCache = new Map<number, { at: number; candles: Candle[] }>();
const MF_TTL_MS = 6 * 60 * 60 * 1000; // NAVs publish once a evening — 6h is plenty.

/** Full NAV history for a scheme code; null when the feed has nothing. */
export async function fetchMfCandles(code: number): Promise<Candle[] | null> {
  const hit = mfCache.get(code);
  if (hit && Date.now() - hit.at < MF_TTL_MS) return hit.candles;
  try {
    const res = await fetch(`https://api.mfapi.in/mf/${code}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { date: string; nav: string }[] };
    const candles = mfapiNavToCandles(json.data ?? []);
    if (!candles.length) return null;
    mfCache.set(code, { at: Date.now(), candles });
    return candles;
  } catch {
    return null;
  }
}

/** Real INR-per-gram gold series for SGB valuation; null if a leg is missing. */
export async function fetchGoldCandles(range = "5y"): Promise<Candle[] | null> {
  try {
    const [gc, fx] = await Promise.all([getPriceHistory("GC=F", range), getPriceHistory("USDINR=X", range)]);
    if (!gc || !fx) return null;
    const candles = combineGold(gc.candles, fx.candles);
    return candles.length >= 5 ? candles : null;
  } catch {
    return null;
  }
}
