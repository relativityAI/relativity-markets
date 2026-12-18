/** The nine portfolio tabs, in spec order — ids ride the ?tab= query string. */

export interface TabDef {
  id: string;
  label: string;
}

export const TABS: TabDef[] = [
  { id: "overview", label: "Overview" },
  { id: "holdings", label: "Holdings" },
  { id: "analytics", label: "Analytics" },
  { id: "fundamentals", label: "Fundamentals" },
  { id: "technical", label: "Technical" },
  { id: "interviews", label: "Interviews" },
  { id: "pnl", label: "P&L" },
  { id: "dividends", label: "Dividends" },
  { id: "trades", label: "Trades" },
];

export const TAB_IDS = TABS.map((t) => t.id);

export function normalizeTab(raw: string | null): string {
  return raw && TAB_IDS.includes(raw) ? raw : "overview";
}

/** Asset-class filter pills shared by Holdings and Trades. */
export const ASSET_PILLS = [
  { value: "all", label: "All" },
  { value: "stocks", label: "Stocks" },
  { value: "mutual_funds", label: "Mutual funds" },
  { value: "other_assets", label: "Other assets" },
];

export function assetMatches(kind: string, filter: string): boolean {
  if (filter === "all") return true;
  if (filter === "stocks") return kind === "stock";
  if (filter === "mutual_funds") return kind === "mutual_fund";
  return kind === "etf" || kind === "bond" || kind === "other";
}

/** Timeframe pills shared by the Overview and Analytics charts. */
export const TIMEFRAMES = ["3M", "6M", "YTD", "1Y", "3Y", "5Y", "Max", "Custom"];

const dayMs = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Window bounds for a timeframe given the grid's as-of and start dates. */
export function windowFrom(
  tf: string,
  asOf: string,
  gridStart: string,
  custom: { from?: string; to?: string } = {},
): { from: string; to: string } {
  const end = custom.to && tf === "Custom" ? custom.to : asOf;
  const t = new Date(`${end}T00:00:00Z`).getTime();
  const back = tf === "3M" ? 91 : tf === "6M" ? 182 : tf === "1Y" ? 365 : tf === "3Y" ? 365 * 3 : tf === "5Y" ? 365 * 5 : null;
  let from: string;
  if (tf === "Custom" && custom.from) from = custom.from;
  else if (tf === "YTD") from = `${end.slice(0, 4)}-01-01`;
  else if (back != null) from = isoDay(t - back * dayMs);
  else from = gridStart; // Max
  return { from: from < gridStart ? gridStart : from, to: end };
}
