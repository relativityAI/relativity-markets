/**
 * Agent insights — the per-stock verdict history behind an agent card.
 *
 * "Verdict" is the project's run grade: the harness stock verdict word
 * (Very Poor…Excellent) stored in report.verdict, with the legacy 0–100
 * score band as the fallback. Pure helpers only; the API route owns I/O.
 */

import type { Candle } from "../marketdata.js";

/** A run summary as the insights route reads it. */
export interface InsightRun {
  symbol?: string | null;
  share_name?: string | null;
  source?: string | null;
  status?: string | null;
  created_at?: string | null;
  verdict?: unknown;
  total_score?: number | null;
}

/** The harness grade first, else the 0–100 score band — same rule as the UI's
 *  runVerdict(). null = this run has no verdict to plot. */
export function verdictForRun(run: Pick<InsightRun, "verdict" | "total_score">): string | null {
  const word = typeof run.verdict === "string" ? run.verdict.trim() : "";
  if (word) return word;
  const score = typeof run.total_score === "number" && Number.isFinite(run.total_score) ? run.total_score : null;
  if (score == null) return null;
  if (score >= 90) return "Outstanding";
  if (score >= 70) return "Strong";
  if (score >= 55) return "Fair";
  if (score >= 40) return "Underwhelming";
  return "Subpar";
}

/** 1 (worst) … 5 (best) so a timeline can draw the trend. null = unplotted. */
export function verdictBand(label: string | null | undefined): number | null {
  const v = (label || "").trim().toLowerCase();
  if (v === "very poor" || v === "subpar") return 1;
  if (v === "poor" || v === "underwhelming") return 2;
  if (v === "fair" || v === "hold" || v === "watch" || v === "neutral") return 3;
  if (v === "good" || v === "strong" || v === "buy" || v === "shortlist") return 4;
  if (v === "excellent" || v === "outstanding") return 5;
  return null;
}

export interface PriceMove {
  at: number;
  current: number;
  change_pct: number;
  from_date: string;
  to_date: string;
}

/** Close on (or before) the verdict date → latest close. Null when the history
 *  does not reach the date or the source is unavailable. */
export function priceChangeSince(candles: Candle[], verdictDate: string | null | undefined): PriceMove | null {
  if (!candles.length || !verdictDate) return null;
  const day = String(verdictDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at =
    [...candles].reverse().find((c) => c.date <= day) ??
    candles.find((c) => c.date >= day);
  const last = candles[candles.length - 1];
  if (!at || !last || !at.close) return null;
  return {
    at: at.close,
    current: last.close,
    change_pct: ((last.close - at.close) / at.close) * 100,
    from_date: at.date,
    to_date: last.date,
  };
}
