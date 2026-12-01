/**
 * Market data in-process: the yahoo-finance2 library's own MCP server,
 * bridged over an in-memory transport — no container, no port, no process.
 * Tool names/descriptions come from the library (quote, search, quoteSummary,
 * chart, …); the run's close() never touches this (one bridge per run, GC'd).
 */
import YahooFinance from "yahoo-finance2";
import { createYahooFinanceMcpServer, type YahooFinanceMcpClient } from "yahoo-finance2/mcp";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { loadMcpTools } from "@langchain/mcp-adapters";
import type { StructuredTool } from "@langchain/core/tools";

/** quoteCombine duplicates quote — skip it. */
const ENABLED = [
  "quote", "search", "quoteSummary", "chart", "historical", "options",
  "trendingSymbols", "screener", "recommendationsBySymbol", "insights",
  "fundamentalsTimeSeries",
];

export async function yahooFinanceTools(): Promise<StructuredTool[]> {
  const yf = new YahooFinance({
    suppressNotices: ["yahooSurvey"],
    validation: { logErrors: false },
    versionCheck: false,
  });
  // The library's MCP client type wants an index signature the class lacks.
  const server = createYahooFinanceMcpServer({ client: yf as unknown as YahooFinanceMcpClient, enabledTools: ENABLED });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "relativity", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return await loadMcpTools("yahoo", client);
}
