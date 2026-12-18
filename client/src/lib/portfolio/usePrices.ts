/**
 * Daily close series for portfolio symbols — real feeds only:
 *
 *  - Yahoo listings (stocks, ETFs, indexes) → /stocks/:symbol/candles
 *  - Indian mutual funds → /mutualfunds/:schemeCode/candles (mfapi/AMFI)
 *  - Gold (SGB valuation) → /stocks/GOLD/candles (COMEX × USD/INR)
 *  - Fixed-rate accruals (PPF) → generated locally from the real notified
 *    rate and the seeded principal — a rule, not a random walk.
 *
 * Responses cache in-module for 60s so tab switches don't refetch. The
 * collected series is read from that cache during render; fetches only bump
 * a version counter (no setState synchronously inside the effect). Partial
 * failure is by design: a symbol nothing resolves for falls back to the
 * payload's navSeries / last trade price inside math.ts.
 */

import { useEffect, useMemo, useState } from "react";
import { API_BASE } from "@/db";
import type { NavPoint, PriceSource } from "./types";
import type { SeriesMap } from "./math";

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, NavPoint[]>();
const cachedAt = new Map<string, number>();

const MS_PER_DAY = 86_400_000;

const EMPTY: PriceSeriesState = { series: {}, loading: false, missing: [] };

/** Symbols whose request already came back empty — not "loading" any more. */
const failed = new Set<string>();

/** Weekday series compounding at a fixed annual rate — PPF-style accrual. */
export function accrualSeries(from: string, anchor: number, ratePct: number, to: string): NavPoint[] {
  const start = new Date(`${from}T00:00:00Z`).getTime();
  const end = new Date(`${to}T00:00:00Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || anchor <= 0) return [];
  const growth = 1 + ratePct / 100;
  const points: NavPoint[] = [];
  for (let t = start; t <= end; t += MS_PER_DAY) {
    const d = new Date(t);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const years = (t - start) / (365.25 * MS_PER_DAY);
    points.push({ date: d.toISOString().slice(0, 10), price: Math.round(anchor * Math.pow(growth, years) * 100) / 100 });
  }
  return points;
}

const accrualKey = (symbol: string, src: Extract<PriceSource, { kind: "accrual" }>) =>
  `accrual:${symbol}:${src.from}:${src.anchor}:${src.ratePct}`;

/** The fetch URL for a symbol under its price source (nse suffixing server-side). */
export function candlesUrlFor(symbol: string, sources: Record<string, PriceSource> | undefined, range: string): string {
  const src = sources?.[symbol];
  if (src?.kind === "mf") return `${API_BASE}/mutualfunds/${src.schemeCode}/candles`;
  if (src?.kind === "gold") return `${API_BASE}/stocks/GOLD/candles?range=${encodeURIComponent(range)}`;
  return `${API_BASE}/stocks/${encodeURIComponent(symbol)}/candles?range=${encodeURIComponent(range)}&source=nse`;
}

export interface PriceSeriesState {
  series: SeriesMap;
  loading: boolean;
  /** Symbols that resolved nothing (no feed knows them). */
  missing: string[];
}

/** Read the module cache for every requested symbol (pure, render-time). */
function collectFrom(uniq: string[], srcs: Record<string, PriceSource>, range: string): PriceSeriesState {
  const series: SeriesMap = {};
  const missing: string[] = [];
  let loading = false;
  for (const s of uniq) {
    const src = srcs[s];
    const k = src?.kind === "accrual" ? accrualKey(s, src) : candlesUrlFor(s, srcs, range);
    const pts = cache.get(k);
    if (pts?.length) series[s] = pts;
    else if (failed.has(k)) missing.push(s);
    else loading = true; // requested, no answer yet
  }
  return { series, loading, missing };
}

export function usePriceSeries(
  symbols: string[],
  sources?: Record<string, PriceSource>,
  range = "5y",
): PriceSeriesState {
  const key = symbols.filter(Boolean).join(",");
  const srcKey = JSON.stringify(sources ?? {});
  // Bumped when fetches land so the render re-reads the module cache.
  const [version, setVersion] = useState(0);

  const uniq = useMemo(() => [...new Set(key.split(",").filter(Boolean))], [key]);
  const srcs = useMemo(() => JSON.parse(srcKey) as Record<string, PriceSource>, [srcKey]);

  useEffect(() => {
    if (!uniq.length) return;
    const now = Date.now();

    // Accruals are a pure rule — compute locally, no request.
    for (const s of uniq) {
      const src = srcs[s];
      if (src?.kind === "accrual") {
        const k = accrualKey(s, src);
        if (!cache.has(k) || now - (cachedAt.get(k) ?? 0) > CACHE_TTL_MS) {
          cache.set(k, accrualSeries(src.from, src.anchor, src.ratePct, new Date().toISOString().slice(0, 10)));
          cachedAt.set(k, Date.now());
        }
      }
    }

    const stale = uniq.filter((s) => {
      const src = srcs[s];
      if (src?.kind === "accrual") return false;
      const k = candlesUrlFor(s, srcs, range);
      return !cache.has(k) || now - (cachedAt.get(k) ?? 0) > CACHE_TTL_MS;
    });
    if (!stale.length) return; // all cached — render already sees it

    let cancelled = false;
    Promise.allSettled(
      stale.map(async (s) => {
        const url = candlesUrlFor(s, srcs, range);
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`${s}: ${res.status}`);
          const json = (await res.json()) as { candles?: { date: string; close: number }[] };
          const points = (json.candles ?? []).map((c) => ({ date: c.date, price: c.close }));
          if (!points.length) throw new Error(`${s}: empty`);
          cache.set(url, points);
          cachedAt.set(url, Date.now());
          failed.delete(url);
        } catch {
          failed.add(url); // known-empty after this — stop reporting "loading"
        }
      }),
    ).then(() => {
      if (!cancelled) setVersion((v) => v + 1);
    });

    return () => {
      cancelled = true;
    };
    // `version` is read by the collect memo below, not here: bumping it
    // re-reads the cache without re-running this fetch effect.
  }, [uniq, srcs, range]);

  // Re-collect whenever the cache may have changed: after a fetch lands
  // (`version`) or when the inputs change (useMemo deps).
  const collected = useMemo(() => {
    void version; // re-read the module cache when a fetch lands
    return collectFrom(uniq, srcs, range);
  }, [uniq, srcs, range, version]);

  return uniq.length ? collected : EMPTY;
}

/** Last two closes per symbol (for daily-change math) from a series map. */
export function prevCloseOf(points: NavPoint[] | undefined): number | null {
  if (!points || points.length < 2) return null;
  return points[points.length - 2].price;
}
