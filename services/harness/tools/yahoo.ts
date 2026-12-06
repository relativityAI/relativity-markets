/**
 * Market data tools — direct yahoo-finance2 calls. No MCP layer: the old
 * bridge (library MCP server → in-memory transport → MCP client → adapters)
 * translated JSON-RPC inside one process for nothing. Same 11 tools as plain
 * LangChain tools; schemas/descriptions live here, one file.
 */
import { tool } from "langchain";
import { z } from "zod";
import YahooFinance from "yahoo-finance2";
import type { StructuredTool } from "@langchain/core/tools";
import { TOOL_CATALOG } from "./catalog.js";

// One instance per run — created in yahooFinanceTools(), GC'd with the run.
const desc = (name: string) => TOOL_CATALOG.find((t) => t.name === name)?.description ?? name;
type YF = InstanceType<typeof YahooFinance>;

const Opts = z.record(z.string(), z.unknown()).optional().describe("Optional yahoo-finance2 query options, e.g. period1/period2 (epoch seconds), interval, modules, fields.");
const Sym = z.string().describe("Yahoo Finance symbol, e.g. AAPL, RELIANCE.NS, TCS.BO.");
const SymOrList = z.union([z.string(), z.array(z.string())]).describe("Symbol or list of symbols, e.g. \"AAPL\" or [\"AAPL\",\"MSFT\"].");

/** One tool = name + schema + the yf call. Every result JSON-stringified;
 *  errors come back as text for the agent to read, never a throw. */
function yfTool(yf: YF, name: string, schema: z.ZodTypeAny, call: (a: any, yf: YF) => Promise<unknown>): StructuredTool {
  return tool(
    async (args: any) => {
      try {
        return (JSON.stringify(await call(args, yf)) ?? "null");
      } catch (e: any) {
        return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      }
    },
    { name, description: desc(name), schema },
  ) as unknown as StructuredTool;
}

export function yahooFinanceTools(): StructuredTool[] {
  const yf = new YahooFinance({ suppressNotices: ["yahooSurvey"], validation: { logErrors: false }, versionCheck: false });
  return [
    yfTool(yf, "quote", z.object({ query: SymOrList, queryOptions: Opts }), (a, yf) => yf.quote(a.query, a.queryOptions)),
    yfTool(yf, "search", z.object({ query: z.string().describe("Search term, company name, or symbol, e.g. \"Apple\" or \"AAPL\"."), queryOptions: Opts }), (a, yf) => yf.search(a.query, a.queryOptions)),
    yfTool(yf, "quoteSummary", z.object({ symbol: Sym, queryOptions: Opts }), (a, yf) => yf.quoteSummary(a.symbol, a.queryOptions)),
    yfTool(yf, "chart", z.object({ symbol: Sym, queryOptions: z.record(z.string(), z.unknown()).describe("Chart options; must include period1 (epoch seconds). interval, period2, events optional.") }), (a, yf) => yf.chart(a.symbol, a.queryOptions)),
    yfTool(yf, "historical", z.object({ symbol: Sym, queryOptions: z.record(z.string(), z.unknown()).describe("Historical options; must include period1 (epoch seconds).") }), (a, yf) => yf.historical(a.symbol, a.queryOptions)),
    yfTool(yf, "options", z.object({ symbol: Sym, queryOptions: Opts }), (a, yf) => yf.options(a.symbol, a.queryOptions)),
    yfTool(yf, "trendingSymbols", z.object({ region: z.string().describe("Region code, e.g. \"US\", \"GB\", \"IN\"."), queryOptions: Opts }), (a, yf) => yf.trendingSymbols(a.region, a.queryOptions)),
    yfTool(yf, "screener", z.object({ scrId: z.string().optional().describe("Predefined screener id, e.g. \"day_gainers\", \"day_losers\", \"most_actives\"."), queryOptions: Opts }), (a, yf) => (typeof a.scrId === "string" ? yf.screener(a.scrId, a.queryOptions) : yf.screener(a.queryOptions ?? {}))),
    yfTool(yf, "recommendationsBySymbol", z.object({ query: SymOrList, queryOptions: Opts }), (a, yf) => yf.recommendationsBySymbol(a.query, a.queryOptions)),
    yfTool(yf, "insights", z.object({ symbol: Sym, queryOptions: Opts }), (a, yf) => yf.insights(a.symbol, a.queryOptions)),
    yfTool(yf, "fundamentalsTimeSeries", z.object({ symbol: Sym, queryOptions: z.record(z.string(), z.unknown()).describe("Fundamentals options; must include period1 (epoch seconds) and module.") }), (a, yf) => yf.fundamentalsTimeSeries(a.symbol, a.queryOptions)),
  ];
}
