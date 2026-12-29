/** Static tool catalog — hand-maintained mirror of the live tool names. */
export const TOOL_CATALOG: { name: string; description: string }[] = [
  { name: "web_search", description: "Search the open web. Returns JSON {kind, provider, results:[{title,url,content,published,siteName}]} — `provider` is the search backend that served it. freshness/date_after/date_before for recency." },
  { name: "web_read", description: "Read one URL's content as plain text (direct fetch + readability; a configured extract provider rescues JS-heavy or blocked pages)." },

  { name: "search", description: "Search Yahoo Finance instruments, companies, and related news by symbol, name, or keyword." },
  { name: "quote", description: "Real-time quote data for one or more Yahoo Finance symbols." },
  { name: "quoteSummary", description: "Quote summary modules: price, summaryDetail, defaultKeyStatistics, assetProfile, financialData, earnings, upgradeDowngradeHistory, holders, fundProfile (pass modules)." },
  { name: "chart", description: "Chart-ready historical price, dividend, split, and earnings data (pass period1, interval; period1 must be before period2 — reversed ranges return InvalidRange)." },
  { name: "historical", description: "Historical price, dividend, or split records (pass period1, interval; period1 must be before period2 — reversed ranges return InvalidRange)." },
  { name: "options", description: "Options chain: expirations, calls, puts, strikes, IV, open interest." },
  { name: "screener", description: "Screen stocks two ways. (1) PREDEFINED: pass scrId — day_gainers, day_losers, most_actives, undervalued_large_caps, undervalued_growth_stocks, growth_technology_stocks, aggressive_small_caps, small_cap_gainers, most_shorted_stocks, portfolio_anchors. (2) CUSTOM: pass criteria[] to filter on your own fields — each criterion is {field, operator, operands}, all AND-ed; optional anyOf[] ORs a group. Operators: EQ NEQ GT GTE LT LTE IN OUT. Fields: exchange, sector, industry, intradaymarketcap, peratio.lasttwelvemonths, epsgrowth.lasttwelvemonths, quarterlyrevenuegrowth.quarterly, estimated_earnings_growth, percentchange, fiftytwowkhigh, fiftytwowklow, fiftydaymovingavg, twohundreddaymovingavg, dayvolume, avgdailyvol3m, number_of_institutional_holders, percent_of_shares_outstanding_bought_by_institutions, pegratio_5y. Scope a market with exchange (NSI=NSE India, NMS/NYQ=US) — NOT region. Custom mode also takes lang, sortField, sortType (ASC|DESC), count, offset, quoteType (equity|etf|mutualfund|index)." },
  { name: "trendingSymbols", description: "Trending symbols for a region (US, GB, DE…)." },
  { name: "recommendationsBySymbol", description: "Related/similar stock recommendations for one or more symbols." },
  { name: "insights", description: "Yahoo analyst insights, reports, significant developments, and events." },
  { name: "fundamentalsTimeSeries", description: "Financial statement time series (income, balance sheet, cash flow; pass period1 + module). Exact module names: 'financials', 'balance-sheet', 'cash-flow'." },

  { name: "list_constituents", description: "Resolve a group key (sector/industry/index) to its name, breadcrumb path and constituent stocks." },
  { name: "list_groups", description: "List available groups (sectors, industries, indices) for a market. Pass market='US' or 'IN'. Groups differ by market." },
  { name: "search_groups", description: "Search groups by name fragment (e.g. 'semiconductor', 'banking'). Pass market to scope." },
];

export const MCP_LABELS: Record<string, string> = {};

export function getToolCatalog(): { name: string; description: string }[] {
  return [...TOOL_CATALOG];
}
