/**
 * Static catalog of the run toolbox — name + description for consumers that
 * need to know which tools exist without connecting to anything (draft
 * prompts, GET /tool-catalog, the skill-author TOOL_LIST).
 *
 * Hand-maintained: change it when buildRunTools' allow-lists change.
 * Deliberately static — probing the MCPs per request would keep the one
 * remaining container warm just to render a reference page.
 */

export const TOOL_CATALOG: { name: string; description: string }[] = [
  // Web search (DuckDuckGo free, Tavily with key — no container).
  { name: "web_search", description: "Search the open web (topic=news for recent news). Returns url, title, content, score." },
  { name: "web_read", description: "Read one URL's content as plain text (Jina Reader; no PDFs)." },

  // Market data (yahoo-finance2, in-process — no yfmcp container).
  { name: "search", description: "Search Yahoo Finance instruments, companies, and related news by symbol, name, or keyword." },
  { name: "quote", description: "Real-time quote data for one or more Yahoo Finance symbols." },
  { name: "quoteSummary", description: "Quote summary modules: price, summaryDetail, defaultKeyStatistics, assetProfile, financialData, earnings, upgradeDowngradeHistory, holders, fundProfile (pass modules)." },
  { name: "chart", description: "Chart-ready historical price, dividend, split, and earnings data (pass period1, interval)." },
  { name: "historical", description: "Historical price, dividend, or split records (pass period1, interval)." },
  { name: "options", description: "Options chain: expirations, calls, puts, strikes, IV, open interest." },
  { name: "screener", description: "Run a Yahoo Finance screener (predefined id like day_gainers, or a custom query)." },
  { name: "trendingSymbols", description: "Trending symbols for a region (US, GB, DE…)." },
  { name: "recommendationsBySymbol", description: "Related/similar stock recommendations for one or more symbols." },
  { name: "insights", description: "Yahoo analyst insights, reports, significant developments, and events." },
  { name: "fundamentalsTimeSeries", description: "Financial statement time series (income, balance sheet, cash flow; pass period1 + module)." },

  // Local stock TA (yahoo OHLCV).
  { name: "stock_technical_analysis", description: "Full stock TA: EMA10/20/50/200, RSI14, MACD, Bollinger, ATR14, VWAP, 15 candlestick patterns, BUY/SELL/HOLD bias. Use exchange=NSE or BSE for India." },
];

/** Server-name → human label (GET /mcp-sources, navbar tooltips). Custom
 *  servers fall back to their name; add an entry when a default returns. */
export const MCP_LABELS: Record<string, string> = {};

export function getToolCatalog(): { name: string; description: string }[] {
  return TOOL_CATALOG;
}
