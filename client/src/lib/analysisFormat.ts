/**
 * Shared result-page formatting + band semantics (plan 0.7 / D4 / E2–E4, E8).
 *
 * Bands live in ONE place so score colors mean the same thing everywhere
 * (previously 70/40 was hard-coded in several files with different scales,
 * including the 0.7/0.4-vs-0..100 bug in generateVerdict). Currency comes
 * from the instrument's market, not a hard-coded ₹.
 */

import { FaceNeutral, ThumbsDown, ThumbsUp, type LucideIcon } from "lucide-react";

export type MarketCurrency = "INR" | "USD";

/** Market from the run's data source ("nse" | "sec" | …). Defaults to USD. */
export function currencyForSource(source?: string | null): MarketCurrency {
  return String(source || "").toLowerCase() === "nse" ? "INR" : "USD";
}

const CURRENCY_SYMBOL: Record<MarketCurrency, string> = { INR: "₹", USD: "$" };

/**
 * Market-aware compact currency (E4): ₹ in Cr/Lakh for Indian listings,
 * $ in M/B for US listings — never "₹…B" mixed conventions.
 */
export function formatCurrencyForMarket(val: number, currency: MarketCurrency = "USD"): string {
  const sym = CURRENCY_SYMBOL[currency];
  if (currency === "INR") {
    if (val >= 1e7) return `${sym}${(val / 1e7).toFixed(2)}Cr`;
    if (val >= 1e5) return `${sym}${(val / 1e5).toFixed(2)}L`;
    return `${sym}${val.toLocaleString()}`;
  }
  if (val >= 1e9) return `${sym}${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `${sym}${(val / 1e6).toFixed(2)}M`;
  if (val >= 1e3) return `${sym}${(val / 1e3).toFixed(1)}K`;
  return `${sym}${val.toLocaleString()}`;
}

/** Action buckets live on the profile in the full plan; these are the defaults. */
export interface ScoreBands {
  shortlistAt: number; // score ≥ shortlistAt → shortlist
  watchAt: number; // score ≥ watchAt → watch, else pass
}

export const DEFAULT_BANDS: ScoreBands = { shortlistAt: 75, watchAt: 55 };

export type ActionBucket = "shortlist" | "watch" | "pass";

/** The verdict strip's action bucket — a process label, not investment advice. */
export function actionBucket(score: number, bands: ScoreBands = DEFAULT_BANDS): ActionBucket {
  if (score >= bands.shortlistAt) return "shortlist";
  if (score >= bands.watchAt) return "watch";
  return "pass";
}

export interface BandStyle {
  color: string;
  bg: string;
  label: string;
}

/** The rating palette — every rating surface (stars, verdict words, badges,
 *  donuts, accuracy) draws its green / yellow / red from here, so a grade
 *  looks the same colour on the homepage, opportunities, a result page and
 *  the workflow console. Listed in DESIGN.md. */
export const RATING = {
  good: "#22C55E",
  caution: "#FACC15",
  bad: "#EF4444",
} as const;

/** The rating ink for a tone — undefined = no rating, render it neutral. */
function toneInk(tone: VerdictTone): string | undefined {
  if (tone === "good") return RATING.good;
  if (tone === "caution") return RATING.caution;
  if (tone === "bad") return RATING.bad;
  return undefined;
}

/** Shared band → color/label mapping on the 0–100 scale (fixes E3's scale bug). */
export function bandForScore(score: number | null | undefined): BandStyle {
  if (score == null) {
    return { color: "var(--ink-tertiary)", bg: "var(--surface-recessed)", label: "unscored" };
  }
  const bucket = actionBucket(score);
  if (bucket === "shortlist") {
    return { color: RATING.good, bg: "transparent", label: "Shortlist" };
  }
  if (bucket === "watch") {
    return { color: RATING.caution, bg: "transparent", label: "Watch" };
  }
  return { color: RATING.bad, bg: "transparent", label: "Pass" };
}

/**
 * Headline verdict — five hard-coded ranges on the 0–100 scale. The result
 * page leads with this word, so its wording and colour live here beside the
 * bands they're derived from: red below 40, amber through the middle,
 * green once the score earns it.
 */
export interface Verdict {
  label: string;
  color: string;
}

export function verdictForScore(score: number | null | undefined): Verdict {
  if (score == null || !Number.isFinite(score)) {
    return { label: "Unscored", color: "var(--ink-tertiary)" };
  }
  // Subtle tint: mute the signal toward ink so the word reads as colored
  // text, not a bright badge.
  const muted = (c: string) => `color-mix(in srgb, ${c} 60%, var(--ink-primary))`;
  if (score >= 90) return { label: "Outstanding", color: muted(RATING.good) };
  if (score >= 70) return { label: "Strong", color: muted(RATING.good) };
  if (score >= 55) return { label: "Fair", color: muted(RATING.caution) };
  if (score >= 40) return { label: "Underwhelming", color: muted(RATING.caution) };
  return { label: "Subpar", color: muted(RATING.bad) };
}

/**
 * Map a score to the legacy 3-signal palette used by bars/indicators
 * (kept for visual continuity, now on one shared 0–100 scale).
 */
export function scoreSignal(score: number): "positive" | "caution" | "negative" {
  if (score >= DEFAULT_BANDS.watchAt) return "positive";
  if (score >= 40) return "caution";
  return "negative";
}

/**
 * Strip score scaffolding the pipeline leaves in analyst markdown (E2):
 * FINAL_SCORE lines, "Score: NN/100" headers and bare score-table stubs are
 * developer/debug output — the number already lives in the hero and tables.
 */
export function stripScoreScaffolding(markdown?: string | null): string {
  if (!markdown) return "";
  return markdown
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      if (/^FINAL_SCORE\s*[:：=]/i.test(t)) return false;
      if (/^[-*_>*\s#`]*\bFINAL_SCORE\b[:：=]?/i.test(t)) return false;
      // Bare one-line score stubs: "Score: 72/100", "**Final Score: 61.5**",
      // "# Final Score: 42 out of 100" — never prose that merely mentions a score.
      if (
        /^[-*_>*\s#`]*\*{0,2}(final\s+)?score\*{0,2}\s*[:：=]\s*\d+(\.\d+)?\s*(\/\s*100|out of 100)?\*{0,2}\.?$/i.test(
          t,
        )
      )
        return false;
      return true;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Coverage → compact label for the chip beside the score (E8). */
export function coverageLabel(coverage?: number | null): string {
  if (coverage == null || !Number.isFinite(coverage)) return "";
  const pct = Math.round(coverage * (coverage <= 1 ? 100 : 1));
  return `${pct}%`;
}

/** Below the profile's minimum coverage the headline number is suppressed. */
const MIN_COVERAGE_DEFAULT = 0.6;

export function insufficientCoverage(coverage?: number | null, min: number = MIN_COVERAGE_DEFAULT): boolean {
  return coverage != null && Number.isFinite(coverage) && coverage < min;
}

/* ── Run verdicts ───────────────────────────────────────────────────────────
   The runs table and the insights cards grade a run identically, so the
   harness five-band mapping and the score fallback live here beside the
   other band tables. */

/**
 * The five verdict bands, worst first — the client's ONE copy of the words
 * the harness grades with. The server's owner is
 * `services/harness/report/verdict.ts` (`VERDICTS`), but that module imports
 * `@langchain/core` to grade a report, so importing it here would drag the
 * LLM runtime into the browser bundle; this is the client's mirror of that
 * single constant. Every client-side band list derives from it — the
 * workflow console's dots, the agent-detail y-axis (which once spelled the
 * first band "Very poor", a word the server never emits), the signal map
 * and the band index.
 */
export const VERDICT_BANDS = ["Very Poor", "Poor", "Fair", "Good", "Excellent"] as const;

/** The 3-signal tone each band carries, index-aligned with VERDICT_BANDS —
 *  tones, never a second list of the words. */
const BAND_SIGNALS = ["negative", "negative", "caution", "positive", "positive"] as const;

/** Harness stock verdict (report.verdict) → the 3-signal palette, derived
 *  from VERDICT_BANDS so the words and their tones cannot drift apart. */
const QUALITY_SIGNAL: Record<string, "positive" | "caution" | "negative"> = Object.fromEntries(
  VERDICT_BANDS.map((band, i) => [band, BAND_SIGNALS[i]] as const),
);

export type VerdictTone = "good" | "caution" | "bad" | "neutral";

/** Chip colour for a verdict label — the harness five-band words, the
    score-band words, the buy/sell vocabulary the watchlist and alerts use,
    and "Failed" (what a dead run alerts with). Case-insensitive, so the
    same word colours a badge wherever it appears. */
export function verdictTone(label: string | null | undefined): VerdictTone {
  if (!label) return "neutral";
  const q = QUALITY_SIGNAL[label];
  if (q) return q === "positive" ? "good" : q === "caution" ? "caution" : "bad";
  const v = label.trim().toLowerCase();
  if (["outstanding", "strong", "shortlist", "buy", "excellent", "good"].includes(v)) return "good";
  if (["fair", "underwhelming", "hold", "watch", "neutral"].includes(v)) return "caution";
  if (["subpar", "pass", "error", "failed", "sell", "poor", "very poor"].includes(v)) return "bad";
  return "neutral";
}

/** 1 (worst) … 5 (best) band for the agent-insights timeline; null
 *  when the word is not a verdict this project knows. The five harness
 *  bands come from VERDICT_BANDS — the score-band vocabulary beside them
 *  (subpar, strong, outstanding …) is this project's own scale. */
export function verdictBandIndex(label: string | null | undefined): number | null {
  const v = (label || "").trim().toLowerCase();
  const band = VERDICT_BANDS.findIndex((b) => b.toLowerCase() === v);
  if (band >= 0) return band + 1;
  if (v === "subpar") return 1;
  if (v === "underwhelming") return 2;
  if (v === "hold" || v === "watch" || v === "neutral") return 3;
  if (v === "strong" || v === "buy" || v === "shortlist") return 4;
  if (v === "outstanding") return 5;
  return null;
}

/** Watchlist badge glyphs — thumbs tell the story: double up = great
 *  (better than good), double down = very bad, neutral face = average/fair
 *  (and anything unclassified). Colour comes from badgeFill. */
export function badgeIcons(label: string | null | undefined): LucideIcon[] {
  const v = (label || "").trim().toLowerCase();
  if (v === "outstanding" || v === "excellent") return [ThumbsUp, ThumbsUp];
  if (v === "very poor") return [ThumbsDown, ThumbsDown];
  const tone = verdictTone(label);
  if (tone === "good") return [ThumbsUp];
  if (tone === "bad") return [ThumbsDown];
  return [FaceNeutral];
}

/** Badge/dot fill by severity — shades of green and red (deeper = more
 *  severe), yellow for average, gray when unclassified. All sit in the
 *  light-fill range so near-black ink holds ≥4.5:1 in light mode; the
 *  dark-mode rule in index.css deepens them for white ink. */
export function badgeFill(label: string | null | undefined): string {
  const v = (label || "").trim().toLowerCase();
  if (v === "outstanding" || v === "excellent") return RATING.good;
  if (v === "very poor") return RATING.bad;
  const tone = verdictTone(label);
  const ink = toneInk(tone);
  if (ink) return ink;
  return "#9CA3AF";
}

/** Compact verdict age shown right on the badge — "now" / "4m" / "5h" /
 *  "3d" / "2w", then a short date past five weeks. Answers "is this verdict
 *  old?" without a hover. */
/** Listing stamp — "Dec 29, 5:16 PM": the date and the time, no year. */
export function feedStamp(iso?: string | null): string {
    const d = new Date(iso || "");
    return isNaN(+d)
        ? ""
        : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function badgeAge(iso?: string | null): string {
  if (!iso) return "";
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "";
  if (diff < 60_000) return "now";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Text-safe signal ink for a verdict word (badges, pills, tinted chips) —
 *  the twins that hold 4.5:1 on canvas and on their own 14% tint. undefined
 *  = no signal: render it neutral. */
export function verdictInk(label: string | null | undefined): string | undefined {
  return toneInk(verdictTone(label));
}

/** Signal ink for a 0–10 rating — the same three tints the word verdicts
 *  use, cut at 5 and 7. No score = no signal (neutral). */
export function scoreInk(score: number | null | undefined): string | undefined {
  if (score == null || !Number.isFinite(score)) return undefined;
  if (score >= 7) return RATING.good;
  if (score >= 5) return RATING.caution;
  return RATING.bad;
}

/** How many of the five stars a 0–10 rating fills — score ÷ 2, rounded. */
export function scoreStars(score: number | null | undefined): number | null {
  if (score == null || !Number.isFinite(score)) return null;
  return Math.max(0, Math.min(5, Math.round(score / 2)));
}

/** Run lifecycle words — a STATUS, never a grade. A failed, stopped or
 *  still-running run has no verdict, so it must not earn stars, a band, or
 *  a slot in an average: "failed" reads as not rated, not as the worst
 *  rating. Case-insensitive, matched against the label as written. */
const STATUS_WORDS = new Set([
  // died or stopped midway
  "failed", "failure", "error", "errored", "crashed", "budget_exhausted",
  "budget exhausted", "timeout", "timed_out", "timed out", "aborted",
  "interrupted", "stopped", "killed", "incomplete", "partial",
  // stopped by the user
  "canceled", "cancelled",
  // still going — no verdict yet, and none promised
  "pending", "queued", "running", "processing", "in_progress", "in progress",
  "started", "scheduled",
  // settled with nothing to grade
  "completed", "complete", "success", "succeeded", "done", "ok",
  "unscored", "unrated", "unknown", "no verdict", "none", "null", "n/a", "na", "run",
]);

/** True when the label is run lifecycle text rather than a verdict. */
function statusWord(label: string | null | undefined): boolean {
  return !!label && STATUS_WORDS.has(label.trim().toLowerCase());
}

/** How many of the five stars a verdict word fills — the same 1 (worst) …
 *  5 (best) band the radar plot and the insights timeline read, so a
 *  verdict always means the same number of stars wherever it shows. The
 *  vocabulary outside that scale (buy/sell) falls back to its tone:
 *  good → 4, caution → 3, bad → 1. null = no rating this project knows —
 *  a status ("failed", "running") and an unknown word alike draw five
 *  EMPTY stars rather than guess: only a verdict earns a rating. */
export function verdictStars(label: string | null | undefined): number | null {
  if (statusWord(label)) return null;
  const band = verdictBandIndex(label);
  if (band != null) return band;
  switch (verdictTone(label)) {
    case "good":
      return 4;
    case "caution":
      return 3;
    case "bad":
      return 1;
    default:
      return null;
  }
}

export interface RunVerdict {
  label: string;
  tone: VerdictTone;
  /** 3-signal palette, for dots/indicators. */
  signal: "positive" | "caution" | "negative";
}

/** A run as verdict readers see it: the flat grade the list select exposes
 *  plus the two places a detail payload can carry it. */
export interface VerdictSource {
  verdict?: string | null;
  report?: { verdict?: unknown } | null;
  report_document?: { verdict?: unknown } | null;
  total_score?: number | null;
}

/**
 * Agent runs grade off the critical path: the row lands complete with a report
 * but the verdict still seconds away. True only in that window — completed,
 * agent-mode, report in, no grade, updated within the last 3 min. After that
 * the grade is effectively dead and "Unscored" is the honest word.
 */
export function verdictPending(
  a: (VerdictSource & { status?: string | null; run_mode?: string | null; updated_at?: string | null; report?: any }) | null | undefined,
): boolean {
  if (String(a?.run_mode || "") !== "agent") return false;
  const s = String(a?.status || "").toLowerCase();
  if (!["complete", "completed", "success"].includes(s)) return false;
  const md = typeof a?.report === "string" ? a.report : typeof a?.report?.markdown === "string" ? a.report.markdown : null;
  if (!md || reportVerdictWord(a)) return false;
  return Date.now() - +new Date(a?.updated_at || 0) < 180_000;
}

/**
 * The harness grade (`report.verdict`) from whichever copy of the report is
 * in hand — the flat `verdict` key the list select flattens, the `report`
 * column, or the canvas `report_document`. Grading runs off the request's
 * critical path, so the three copies can disagree for a few seconds; reading
 * all of them is what stops a finished run from rendering with no verdict.
 * null = the grade has not landed (or the run failed before one).
 */
export function reportVerdictWord(a: VerdictSource | null | undefined): string | null {
  const words = [a?.verdict, a?.report?.verdict, a?.report_document?.verdict];
  for (const w of words) if (typeof w === "string" && w.trim()) return w.trim();
  return null;
}

/**
 * The word a run leads with anywhere a verdict is needed as text: the harness
 * grade first, else the score band, else "Unscored" — never blank. Agent-era
 * runs never get a `total_score`, so without the grade first the hero and the
 * PDF would always read "Unscored".
 */
export function verdictWordFor(a: VerdictSource | null | undefined): string {
  return reportVerdictWord(a) ?? verdictForScore(a?.total_score).label;
}

/**
 * A run's verdict: the harness grade inside report.verdict wins; skill-era
 * rows without one fall back to the score band. null = no verdict at all.
 */
export function runVerdict(a: VerdictSource): RunVerdict | null {  const score = typeof a.total_score === "number" && Number.isFinite(a.total_score) ? a.total_score : null;
  const label = reportVerdictWord(a) || (score != null ? verdictForScore(score).label : null);
  if (!label) return null;
  const tone = verdictTone(label);
  return { label, tone, signal: tone === "good" ? "positive" : tone === "bad" ? "negative" : "caution" };
}

/** Statuses that mean the run is still working — on its way, not
 *  incomplete, so no recovery affordance should nudge the reader yet. */
const LIVE_STATUSES = new Set([
  "pending", "queued", "running", "processing", "in_progress", "in progress", "started", "scheduled",
]);

/** Statuses that mean the user stopped the run on purpose. A cancel is a
 *  decision, never a failure: it is never counted as incomplete. */
const CANCEL_STATUSES = new Set(["canceled", "cancelled"]);

/** Statuses that mean the run died or was stopped midway. */
const DEAD_STATUSES = new Set([
  "failed", "failure", "error", "errored", "crashed", "budget_exhausted", "budget exhausted",
  "timeout", "timed_out", "timed out", "aborted", "interrupted", "stopped", "killed",
  "incomplete", "partial",
]);

/**
 * A run that never reached a verdict: it failed, was stopped midway, or
 * settled with nothing written to grade. A run still live is NOT
 * incomplete — it simply has not finished. One predicate for every surface
 * that offers a way out (the run result page, the research table, the
 * watchlist's batch banner), so "x/y incomplete" always means the same thing.
 */
export function runIncomplete(
  a: (VerdictSource & { status?: string | null }) | null | undefined,
): boolean {
  if (!a) return false;
  const st = String(a.status ?? a.verdict ?? "").trim().toLowerCase();
  if (LIVE_STATUSES.has(st)) return false;
  // Stopped by hand: the reader asked for it, so it is not a shortfall.
  if (CANCEL_STATUSES.has(st)) return false;
  if (DEAD_STATUSES.has(st)) return true;
  // A grade landed — the harness word (never a status word posing as one).
  const word = reportVerdictWord(a);
  if (word && !statusWord(word)) return false;
  // Skill-era rows grade off the score instead.
  if (typeof a.total_score === "number" && Number.isFinite(a.total_score)) return false;
  // Settled, terminal, and there is nothing to read: incomplete.
  return true;
}

/* ── Compact display formatting ─────────────────────────────────────────────
   The home for small formatters several surfaces used to keep a private
   copy of: `timeAgo` was two byte-identical copies (stock page + watchlist),
   `fmtPct` two (watchlist + portfolio), and the token counters four. Every
   convention below produces exactly the text its surface produced before the
   move — the four token counters disagree with each other (K vs k, rounding,
   a billions tier), so they were gathered here, not merged: picking one
   convention changes numbers people read and is a product decision. */

/** "just now" / "4m ago" / "3h ago" / "2d ago" / a date past 30 days —
 *  the stamp on a run row in the feed, the stock page and the watchlist. */
export function timeAgo(dateStr?: string): string {
  if (!dateStr) return "";
  const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

/** Signed percent with sign: "+0.31%" / "−0.03%" / "0.00%" — the app-wide
 *  convention (typographic minus), used by the portfolio tables and the
 *  watchlist's quote rows alike. */
export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (Math.abs(v) < 0.5 / 10 ** digits) return `${(0).toFixed(digits)}%`;
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}%`;
}

/** "2 months ago" / "3 weeks ago" — interview timestamps. */
export function fmtRelTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days < 1) return "today";
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (days < 30) return `${Math.floor(days / 7)} week${Math.floor(days / 7) === 1 ? "" : "s"} ago`;
  if (days < 365) return `${Math.floor(days / 30)} month${Math.floor(days / 30) === 1 ? "" : "s"} ago`;
  return `${Math.floor(days / 365)} year${Math.floor(days / 365) === 1 ? "" : "s"} ago`;
}

/** Workflow console token count — "999 · 12.4K · 1.5M": one decimal,
 *  uppercase K, millions at the top (the CLI's own convention). */
export function fmtTok(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n);
}

/** Runs-insights token count — "940 · 12k · 12.4k · 5.0M · 20M": clamped
 *  at zero, rounded to whole tokens, adaptive precision (money-style). */
export function fmtTokInsights(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
  if (v >= 1e4) return `${Math.round(v / 1e3)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(v);
}

/** Run-view token count — "999 · 12.4k · 3.1M · 2.0B": lowercase k, one
 *  decimal, billions at the top. */
export function fmtTokens(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
}

/** Agent-activity header tally — "626K · 5.0M · 2.0B": rounded uppercase K,
 *  billions at the top. */
export function fmtTokensActivity(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1000)}K`;
  return String(n);
}
