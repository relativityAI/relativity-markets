/**
 * Canonical units for deterministic quant scoring (plan §6.2).
 *
 * Percentages are ALWAYS stored in percent units: 15 means 15%, never 0.15.
 * Snapshots and rules may arrive in either form, so values are canonicalized
 * before comparison. Scale contract: `null` = not meaningful / not computable
 * (unknown ≠ 0) — never invent a 0.
 */

export type Unit = "pct" | "ratio" | "currency" | "count" | "days";

export interface UnitSpec {
  unit: Unit;
  /** Multiplier from the raw provider value to the canonical unit. */
  scale: number;
}

export function toNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = parseFloat(v.replace(/,/g, "").replace(/%/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Canonicalize a percentage-ish value to percent units (15 = 15%).
 * A magnitude below 1 is treated as a fraction (0.15 → 15); anything at or
 * above 1 is already in percent units. Zero stays zero.
 */
export function toPercent(v: unknown): number | null {
  const n = toNumber(v);
  if (n === null) return n;
  if (n !== 0 && Math.abs(n) < 1) return n * 100;
  return n;
}

export type RuleOperator = "gt" | "gte" | "lt" | "lte" | "eq" | "between";

export interface ParsedRule {
  operator: RuleOperator;
  value: number | null;
  value_upper?: number | null;
}

const OPS: Array<[RegExp, RuleOperator]> = [
  [/^\s*>=/, "gte"],
  [/^\s*<=/, "lte"],
  [/^\s*>/, "gt"],
  [/^\s*</, "lt"],
  [/^\s*=\s*=/, "eq"],
  [/^\s*=/, "eq"],
];

/**
 * Parse a rule string like "> 15%", "between 10 and 20", "< 5" into
 * operator + threshold. For `unit === "pct"`, an explicit "%" keeps the value
 * as-is (already percent); a bare fraction is canonicalized via toPercent.
 */
export function parseRule(expr: string, unit: Unit = "ratio"): ParsedRule | null {
  if (!expr || typeof expr !== "string") return null;
  const s = expr.trim();
  const between = s.match(/^between\s+([^a]+)\s+and\s+(.+)$/i);
  if (between) {
    return {
      operator: "between",
      value: parseThreshold(between[1], unit),
      value_upper: parseThreshold(between[2], unit),
    };
  }
  for (const [re, op] of OPS) {
    if (re.test(s)) {
      return { operator: op, value: parseThreshold(s.replace(re, ""), unit) };
    }
  }
  const bare = parseThreshold(s, unit);
  return bare === null ? null : { operator: "eq", value: bare };
}

function parseThreshold(raw: string, unit: Unit): number | null {
  if (!/[0-9]/.test(raw)) return null;
  const hasPct = /%/.test(raw);
  const n = toNumber(raw);
  if (n === null) return null;
  if (unit !== "pct" || hasPct) return n;
  return toPercent(n);
}

/** Default minimum spread per unit for QUANT_SPREAD_V2 (D3). */
export const MIN_SPREAD: Record<Unit, number> = {
  pct: 2,
  ratio: 0.1,
  currency: 0.5,
  count: 1,
  days: 2,
};

/** Map a stored metric_type to a canonical unit (number → ratio by default). */
export function unitForMetricType(metricType: string | undefined): Unit {
  switch (metricType) {
    case "percentage":
      return "pct";
    case "currency":
      return "currency";
    case "date":
      return "days";
    default:
      return "ratio";
  }
}

/**
 * History-feature keys (plan §6.2 feature table) that quantitative rules may
 * reference directly (e.g. "roe_min_10y > 12"). findMetricId resolves these to
 * themselves so the snapshot lookup can pick the computed feature up; a missing
 * feature is null → unscored, never 0.
 */
export const FEATURE_KEYS: string[] = [
  "roe_annual",
  "roce_annual",
  "roic_ttm",
  "roe_min_10y",
  "roe_years_above_15",
  "gross_margin",
  "op_margin",
  "net_margin",
  "op_margin_slope_5y",
  "margin_stdev_10y",
  "revenue_cagr_3y",
  "revenue_cagr_5y",
  "revenue_cagr_10y",
  "eps_cagr_3y",
  "eps_cagr_5y",
  "eps_cagr_10y",
  "fcf_cagr_5y",
  "growth_consistency_10y",
  "fcf_conversion_5y",
  "accruals_ratio",
  "capex_to_depreciation",
  "cfo_positive_years_10y",
  "debt_to_equity_trend_5y",
  "net_debt_ebitda",
  "interest_coverage",
  "current_ratio",
  "share_count_change_5y",
  "dividend_years_paid_10y",
  "payout_ratio_5y_avg",
  "piotroski_f",
  "altman_z",
  "promoter_holding_change_4q",
  "promoter_pledge_pct",
  "fii_dii_holding_trend",
];

// Self-check: npx tsx src/units.ts
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const eq = (a: unknown, b: unknown) => {
    if (a !== b) throw new Error(`units: got ${String(a)} want ${String(b)}`);
  };
  eq(toPercent(0.15), 15);
  eq(toPercent(15), 15);
  eq(toPercent("0.15"), 15);
  eq(toPercent("46.6%"), 46.6);
  eq(toPercent(0), 0);
  const pct = parseRule("> 15%", "pct");
  eq(pct?.operator, "gt");
  eq(pct?.value, 15);
  const frac = parseRule("> 0.15", "pct");
  eq(frac?.value, 15);
  const between = parseRule("between 5 and 10");
  eq(between?.operator, "between");
  eq(between?.value, 5);
  eq(between?.value_upper, 10);
  eq(parseRule(""), null);
  eq(parseRule("x"), null);
  eq(parseRule("between 5 and 10", "pct")?.value, 5);
  eq(parseRule("between 5 and 10", "pct")?.value_upper, 10);
  eq(parseRule("< 0.5", "pct")?.value, 50);
}