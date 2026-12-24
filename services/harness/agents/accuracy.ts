/**
 * Rating accuracy — how well an agent's verdicts line up with what the
 * stock did next.
 *
 * The headline number is the rank correlation (Spearman) between a
 * verdict's band and the forward return: +1 = perfectly ordered, 0 = a
 * coin flip, −1 = systematically backwards. Hit rate is the plain-English
 * companion: of the verdicts that made a directional call, how many landed.
 *
 * Verdicts newer than the horizon are skipped, never scored as misses.
 * Pure helpers only; the API route owns I/O.
 */

import type { Candle } from "../marketdata.js";
import { verdictBand, verdictForRun, type InsightRun } from "./insights.js";

/** The windows a score can be read over, in calendar days. */
export const HORIZONS = { "1w": 7, "1m": 30, "3m": 90 } as const;
export type Horizon = keyof typeof HORIZONS;

/** One verdict paired with what the stock did after it. */
export interface Sample {
  band: number;
  ret: number;
}

export interface Accuracy {
  /** Rank correlation of band vs return, −1…1. null = too few verdicts. */
  ic: number | null;
  /** Share of directional calls that landed, 0…1. null = no calls made. */
  hit_rate: number | null;
  hits: number;
  calls: number;
  /** Verdicts that had both a band and a reachable horizon. */
  n: number;
}

/** % from the close at the verdict to the nearest close `days` later.
 *  null when the history doesn't reach the horizon — not a miss. */
export function forwardReturn(candles: Candle[], verdictDate: string | null | undefined, days: number): number | null {
  if (!candles.length || !verdictDate) return null;
  const day = String(verdictDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const from =
    [...candles].reverse().find((c) => c.date <= day) ??
    candles.find((c) => c.date >= day);
  if (!from || !from.close) return null;
  const target = new Date(`${from.date}T00:00:00Z`);
  target.setUTCDate(target.getUTCDate() + days);
  const to = target.toISOString().slice(0, 10);
  const end = candles.find((c) => c.date >= to);
  if (!end || !end.close || end.date === from.date) return null;
  return ((end.close - from.close) / from.close) * 100;
}

/** Every verdict of these runs the price history can score at `days`. */
export function samplesAt(runs: InsightRun[], candles: Candle[], days: number): Sample[] {
  const out: Sample[] = [];
  for (const run of runs) {
    const band = verdictBand(verdictForRun(run));
    if (band == null) continue;
    const ret = forwardReturn(candles, run.created_at, days);
    if (ret == null) continue;
    out.push({ band, ret });
  }
  return out;
}

/** Spearman rank correlation of band vs return. Ranks are averaged over
 *  ties — verdict bands repeat constantly, so ties are the normal case.
 *  null below three pairs or when one side never varies. */
export function rankIC(samples: Sample[]): number | null {
  if (samples.length < 3) return null;
  return pearson(rank(samples.map((s) => s.band)), rank(samples.map((s) => s.ret)));
}

/** Directional calls only: band ≥ 4 expects up, ≤ 2 expects down, and a
 *  Fair verdict or a flat move is no call at all. */
export function hitRate(samples: Sample[]): { hits: number; calls: number; rate: number | null } {
  let hits = 0;
  let calls = 0;
  for (const s of samples) {
    if (s.band === 3 || s.ret === 0) continue;
    if (s.ret > 0 === s.band > 3) hits++;
    calls++;
  }
  return { hits, calls, rate: calls ? hits / calls : null };
}

export function score(samples: Sample[]): Accuracy {
  const h = hitRate(samples);
  return { ic: rankIC(samples), hit_rate: h.rate, hits: h.hits, calls: h.calls, n: samples.length };
}

/** 1-based ranks, ties sharing the average of the places they occupy. */
function rank(values: number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(values.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]] === values[order[i]]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]] = avg;
    i = j + 1;
  }
  return out;
}

function pearson(x: number[], y: number[]): number | null {
  const n = x.length;
  const mx = x.reduce((a, b) => a + b, 0) / n;
  const my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}
