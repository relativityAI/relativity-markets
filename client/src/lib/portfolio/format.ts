/**
 * Portfolio display formatting — ₹ in L/Cr (the spec's "₹3.09 L" style),
 * signed percentages, Indian financial years (Apr–Mar), relative times.
 * Kept apart from analysisFormat.ts: that one is market-aware (₹ vs $);
 * this file is the portfolio surface.
 *
 * The surface shows one currency at a time (the active portfolio's), so the
 * currency is a module-level read rather than a parameter on ~60 call sites.
 * ponytail: module-level display currency — pass it explicitly if two
 * portfolios in different currencies ever render at once.
 */

import { convert as fxConvert } from "./fx";

const LAKH = 1e5;
const CRORE = 1e7;

export type DisplayCurrency = "INR" | "USD";

let CCY: DisplayCurrency = "INR";

/** Set by the portfolio shell on the active payload; INR when absent. */
export function setDisplayCurrency(c: DisplayCurrency | undefined): void {
  CCY = c === "USD" ? "USD" : "INR";
}

/** The currency every portfolio number is currently rendered in. */
export function getDisplayCurrency(): DisplayCurrency {
  return CCY;
}

export const ccySymbol = (): string => (CCY === "USD" ? "$" : "₹");

const isUsd = (): boolean => CCY === "USD";

/**
 * Bring a money amount from its instrument currency to the display currency.
 * No-op when they match (the common path) or when no rate is in memory yet —
 * the shell gates mixed-currency renders on `fxReady`, so "raw" only ever
 * shows while rates are still loading.
 */
function toDisplay(v: number, ccy: DisplayCurrency | undefined, date?: string): number {
  if (!ccy || ccy === CCY || !Number.isFinite(v)) return v;
  return fxConvert(v, ccy, CCY, date ?? new Date().toISOString().slice(0, 10));
}

/** "₹3.09 L" / "₹1.25 Cr" compact INR; plain dollars for a US portfolio.
 *  `ccy` + `date` convert an instrument-currency amount first (mixed books). */
export function fmtINRCompact(v: number | null | undefined, ccy?: DisplayCurrency, date?: string): string {
  if (v == null || !Number.isFinite(v)) return "—";
  v = toDisplay(v, ccy, date);
  if (isUsd()) return `$${Math.round(v).toLocaleString("en-US")}`;
  const abs = Math.abs(v);
  if (abs >= CRORE) return `₹${(v / CRORE).toFixed(2)} Cr`;
  if (abs >= LAKH) return `₹${(v / LAKH).toFixed(2)} L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}

/** Exact thousands-separated amount: "₹1,23,456" / "$1,234". */
export function fmtINR(v: number | null | undefined, ccy?: DisplayCurrency, date?: string): string {
  if (v == null || !Number.isFinite(v)) return "—";
  v = toDisplay(v, ccy, date);
  return isUsd()
    ? `$${Math.round(v).toLocaleString("en-US")}`
    : `₹${Math.round(v).toLocaleString("en-IN")}`;
}

/** Signed amount with the sign always shown: "+₹949" / "−$82" / "₹0". */
export function fmtSignedINR(v: number | null | undefined, ccy?: DisplayCurrency, date?: string): string {
  if (v == null || !Number.isFinite(v)) return "—";
  v = toDisplay(v, ccy, date);
  const sym = ccySymbol();
  if (Math.abs(v) < 0.5) return `${sym}0`;
  const sign = v > 0 ? "+" : "−";
  const abs = Math.abs(v);
  if (isUsd()) {
    const body = abs >= 1e3 ? Math.round(abs).toLocaleString("en-US") : String(Math.round(abs));
    return `${sign}$${body}`;
  }
  const body =
    abs >= LAKH ? `${(abs / LAKH).toFixed(2)} L` : abs >= 1e3 ? Math.round(abs).toLocaleString("en-IN") : String(Math.round(abs));
  return `${sign}₹${body}`;
}

/** Signed percent with sign: "+0.31%" / "−0.03%" / "0.00%". */
export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (Math.abs(v) < 0.5 / 10 ** digits) return `${(0).toFixed(digits)}%`;
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}%`;
}

/** Unsigned percent (weights): "12.4%". */
export function fmtWeight(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(digits)}%`;
}

export function fmtQty(q: number | null | undefined): string {
  if (q == null || !Number.isFinite(q)) return "—";
  return Number.isInteger(q) ? String(q) : q.toFixed(2);
}

/** "17 Mar 2024". */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/**
 * The span between two dates as a length — "2y 9m 7d" — what the date pill
 * shows. Calendar-accurate: real months, days borrowing from the month they
 * underflow into. Empty when either date is unusable or the range inverts.
 */
export function fmtSpan(from: string, to: string): string {
  const a = new Date(`${from}T00:00:00Z`);
  const b = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || a > b) return "";
  let y = b.getUTCFullYear() - a.getUTCFullYear();
  let m = b.getUTCMonth() - a.getUTCMonth();
  let d = b.getUTCDate() - a.getUTCDate();
  if (d < 0) {
    m -= 1;
    // Days owed come from the month before the end date's own month.
    d += new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 0)).getUTCDate();
  }
  if (m < 0) {
    y -= 1;
    m += 12;
  }
  const parts: string[] = [];
  if (y) parts.push(`${y}y`);
  if (m) parts.push(`${m}m`);
  if (d || !parts.length) parts.push(`${d}d`);
  return parts.join(" ");
}

/** "Mar 2024" — month-granular axis labels. */
export function fmtMonth(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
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

/** Term badge words: "Long term" | "Short term" | "Intraday". */
export function fmtTerm(term: "long" | "short" | "intraday"): string {
  if (term === "long") return "Long term";
  if (term === "short") return "Short term";
  return "Intraday";
}

/** "FY 2024-25" — Indian financial year label for any date. */
export function fyLabelForDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  const year = d.getFullYear();
  const startYear = d.getMonth() >= 3 ? year : year - 1; // Apr–Mar
  return `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** The financial year containing a given date (defaults to today). */
export function currentFYLabel(asOf?: string): string {
  return fyLabelForDate(asOf ?? new Date().toISOString().slice(0, 10));
}

/** Inclusive [from, to] bounds of an FY label ("FY 2024-25"). */
export function fyBounds(label: string): { from: string; to: string } | null {
  const m = /^FY\s*(\d{4})-(\d{2})$/.exec(label.trim());
  if (!m) return null;
  const start = Number(m[1]);
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

/** Every FY label back from the current one (newest first), for selectors. */
export function fyLabelsBack(count: number, asOf?: string): string[] {
  const anchor = asOf ?? new Date().toISOString().slice(0, 10);
  const d = new Date(`${anchor}T00:00:00`);
  const startYear = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return Array.from({ length: count }, (_, i) => {
    const y = startYear - i;
    return `FY ${y}-${String((y + 1) % 100).padStart(2, "0")}`;
  });
}

/** Asset-kind display words: "Stock", "Mutual fund", … */
export const KIND_LABELS: Record<string, string> = {
  stock: "Stock",
  mutual_fund: "Mutual fund",
  etf: "ETF",
  bond: "Bond",
  other: "Other",
  option: "Option",
};

export function fmtKind(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}
