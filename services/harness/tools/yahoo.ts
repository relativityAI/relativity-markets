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

const Opts = z.record(z.string(), z.unknown()).optional().describe("Optional yahoo-finance2 query options (tool-specific fields only, e.g. modules/fields — NOT date ranges; chart/historical take period1/period2, quote does not).");
const Sym = z.string().describe("Yahoo Finance symbol, e.g. AAPL, RELIANCE.NS, TCS.BO.");
const SymOrList = z.union([z.string(), z.array(z.string())]).describe("Symbol or list of symbols, e.g. \"AAPL\" or [\"AAPL\",\"MSFT\"].");

const Criterion = z.object({
  field: z.string().describe("Yahoo screener field, e.g. exchange, sector, industry, intradaymarketcap, peratio.lasttwelvemonths, epsgrowth.lasttwelvemonths, fiftytwowkhigh, dayvolume, number_of_institutional_holders. (Use `exchange`, not `region`, to scope a market: NSI=NSE, NMS/NYQ=US.)"),
  operator: z.enum(["EQ", "NEQ", "GT", "GTE", "LT", "LTE", "IN", "OUT"]).describe("Comparison operator."),
  operands: z.array(z.union([z.string(), z.number()])).min(1).describe("Value(s) to compare against: [\"NSI\"], [1000000000], [\"Technology\",\"Financial Services\"]."),
});

const ScreenerSchema = z.object({
  scrId: z.string().optional().describe("Predefined screen id — US only, e.g. \"day_gainers\", \"day_losers\", \"most_actives\". For non-US markets use `criteria` instead."),
  criteria: z.array(Criterion).optional().describe("Custom filters — supply this instead of scrId to build your own screen (all criteria are AND-ed)."),
  anyOf: z.array(Criterion).optional().describe("Optional OR group — matches if ANY of these criteria hold; AND-ed with `criteria`."),
  region: z.string().optional().describe("Region for the screen, e.g. \"US\", \"IN\", \"GB\"."),
  lang: z.string().optional().describe("Language, e.g. \"en-US\", \"en-IN\"."),
  sortField: z.string().optional().describe("Sort field for a custom screen, e.g. intradaymarketcap, percentchange, eodvolume."),
  sortType: z.enum(["ASC", "DESC"]).optional().describe("Sort direction for a custom screen."),
  count: z.number().int().min(1).max(250).optional().describe("Results to return (default 25)."),
  offset: z.number().int().min(0).optional().describe("Pagination offset for a custom screen."),
  quoteType: z.string().optional().describe("Instrument type for a custom screen: equity (default), etf, mutualfund, index."),
  queryOptions: Opts,
});

/** The crumb cookie is parked under the library's fake host, so read it back
 *  from there rather than importing its private getCrumb. */
const CRUMB_URL = "http://config.yf2/";
const SCREEN_URL = "https://query1.finance.yahoo.com/v1/finance/screener";

async function readCrumb(yf: YF): Promise<string | null> {
  try {
    const jar = (yf as any)._opts?.cookieJar;
    if (!jar) return null;
    const cookies = await jar.getCookies(CRUMB_URL, { expire: true });
    return cookies.find((c: any) => c?.key === "crumb")?.value ?? null;
  } catch {
    return null;
  }
}

/** Flat {field, operator, operands} → Yahoo's recursive operator tree:
 *  a leaf is {operator, operands:[field, ...values]}, groups nest under and/or. */
const leaf = (c: any) => ({ operator: String(c.operator).toLowerCase(), operands: [c.field, ...c.operands] });

function buildQuery(criteria: any[] = [], anyOf: any[] = []) {
  const parts = criteria.map(leaf);
  if (anyOf.length) parts.push({ operator: "or", operands: anyOf.map(leaf) });
  return { operator: "and", operands: parts };
}

/** Yahoo's custom screener is a POST with a JSON body; yahoo-finance2 only
 *  implements the predefined GET, so reuse its cookie jar + crumb and POST.
 *  ponytail: one warm-up predefined call fills the jar instead of re-implementing
 *  consent/crumb handling. */
async function customScreen(yf: YF, a: any): Promise<unknown> {
  let crumb = await readCrumb(yf);
  if (!crumb) {
    await yf.screener({ scrIds: "day_gainers", count: 1 });
    crumb = await readCrumb(yf);
  }
  if (!crumb) throw new Error("Yahoo crumb unavailable — could not authenticate the screener request.");
  const lang = a.lang ?? "en-US";
  const region = a.region ?? "US";
  const body = {
    offset: a.offset ?? 0,
    size: a.count ?? 25,
    ...(a.sortField ? { sortField: a.sortField, sortType: a.sortType === "ASC" ? "asc" : "desc" } : {}),
    quoteType: String(a.quoteType ?? "equity").toLowerCase(),
    query: buildQuery(a.criteria, a.anyOf),
    userId: "",
    userIdType: "guid",
  };
  const params = new URLSearchParams({
    corsDomain: "finance.yahoo.com",
    formatted: "false",
    lang,
    region,
    crumb,
  });
  const url = `${SCREEN_URL}?${params}`;
  const jar = (yf as any)._opts.cookieJar;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: await jar.getCookieString(url, { allPaths: true }),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Yahoo screener ${res.status}: ${text.slice(0, 500)}`);
  const json = JSON.parse(text);
  return json?.finance?.result?.[0] ?? json;
}

/** One tool = name + schema + the yf call. Every result JSON-stringified;
 *  errors come back as text for the agent to read, never a throw. */
function yfTool(yf: YF, name: string, schema: z.ZodTypeAny, call: (a: any, yf: YF) => Promise<unknown>): StructuredTool {
  return tool(
    async (args: any) => {
      try {
        return (JSON.stringify(await call(args, yf)) ?? "null");
      } catch (e: any) {
        // One readable line — never a multi-KB ajv dump in the model's context.
        const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        return msg.replace(/\s+/g, " ").slice(0, 400);
      }
    },
    { name, description: desc(name), schema },
  ) as unknown as StructuredTool;
}

/** A queryOptions bound → epoch ms (Yahoo takes epoch seconds; ISO strings
 *  are accepted too). Null when the value isn't a date the model meant. */
function rangeMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v; // epoch seconds
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

/** period1 > period2 is a model mistake, not a Yahoo failure — Yahoo answers
 *  with an empty series and the agent re-asks the same range forever. Fail fast
 *  with a NAMED error (yfTool returns `name: message`) so the next call carries
 *  corrected args instead of the same ones. */
function assertRange(q: Record<string, unknown> | undefined): void {
  const p1 = rangeMs(q?.period1);
  const p2 = rangeMs(q?.period2);
  if (p1 == null || p2 == null || p1 <= p2) return;
  const e = new Error(
    `period1 (${String(q?.period1)}) is after period2 (${String(q?.period2)}) — period1 must be the earlier bound; swap them.`,
  );
  e.name = "InvalidRange";
  throw e;
}

/** period1/period2 → epoch seconds. The model sends yyyy-mm-dd (the tool
 *  descriptions say so); epoch numbers still pass through untouched. */
function normalizeRange(q: Record<string, unknown>): Record<string, unknown> {
  const out = { ...q };
  for (const k of ["period1", "period2"]) {
    const ms = rangeMs(out[k]);
    if (ms != null) out[k] = Math.floor(ms / 1000);
  }
  return out;
}

/** Chart-only keys are meaningless on quote/quoteSummary/search… — Yahoo's
 *  schema rejects them with a giant ajv dump. Drop them silently. */
const CHART_ONLY = ["period1", "period2", "interval", "events"];
function stripChartOpts(q: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!q) return q;
  const out = { ...q };
  for (const k of CHART_ONLY) delete out[k];
  return out;
}

export function yahooFinanceTools(): StructuredTool[] {
  const yf = new YahooFinance({ suppressNotices: ["yahooSurvey"], validation: { logErrors: false }, versionCheck: false });
  return [
    yfTool(yf, "quote", z.object({ query: SymOrList, queryOptions: Opts }), (a, yf) => yf.quote(a.query, stripChartOpts(a.queryOptions))),
    yfTool(yf, "search", z.object({ query: z.string().describe("Search term, company name, or symbol, e.g. \"Apple\" or \"AAPL\"."), queryOptions: Opts }), (a, yf) => yf.search(a.query, stripChartOpts(a.queryOptions))),
    yfTool(yf, "quoteSummary", z.object({ symbol: Sym, queryOptions: Opts }), (a, yf) => yf.quoteSummary(a.symbol, stripChartOpts(a.queryOptions))),
    yfTool(yf, "chart", z.object({ symbol: Sym, queryOptions: z.record(z.string(), z.unknown()).describe("Chart options; include period1 as a yyyy-mm-dd date (e.g. \"2025-04-25\"), period2 optional (default: today), interval, events. period1 must be before period2.") }), (a, yf) => {
      assertRange(a.queryOptions);
      return yf.chart(a.symbol, normalizeRange(a.queryOptions) as any);
    }),
    yfTool(yf, "historical", z.object({ symbol: Sym, queryOptions: z.record(z.string(), z.unknown()).describe("Historical options; include period1 as a yyyy-mm-dd date (e.g. \"2025-04-25\"), period2 optional. period1 must be before period2.") }), (a, yf) => {
      assertRange(a.queryOptions);
      return yf.historical(a.symbol, normalizeRange(a.queryOptions) as any);
    }),
    yfTool(yf, "options", z.object({ symbol: Sym, queryOptions: Opts }), (a, yf) => yf.options(a.symbol, stripChartOpts(a.queryOptions))),
    yfTool(yf, "trendingSymbols", z.object({ region: z.string().describe("Region code, e.g. \"US\", \"GB\", \"IN\"."), queryOptions: Opts }), (a, yf) => yf.trendingSymbols(a.region, stripChartOpts(a.queryOptions))),
    yfTool(yf, "screener", ScreenerSchema, async (a, yf) => {
      if (Array.isArray(a.criteria) && a.criteria.length) return customScreen(yf, a);
      // Predefined screens (day_gainers…) are US-only — Yahoo silently drops
      // `region` on scrIds, so an IN request comes back with US names. Fail
      // fast with the fix instead of letting the agent trust bad data.
      const region = String(a.region ?? "US").toUpperCase();
      if (a.scrId && region !== "US") {
        const e = new Error(
          `predefined screen "${a.scrId}" is US-only — Yahoo ignores region on scrIds (that is why you got US names). ` +
            `For ${region} build a custom screen: criteria [{"field":"exchange","operator":"EQ","operands":["NSI"]}] plus your filters ` +
            `(NSI=NSE; sort with sortField/sortType).`,
        );
        e.name = "RegionUnsupported";
        throw e;
      }
      const opts: any = { ...(a.queryOptions ?? {}) };
      if (a.count != null) opts.count = a.count;
      if (a.region) opts.region = a.region;
      if (a.lang) opts.lang = a.lang;
      return typeof a.scrId === "string" ? yf.screener(a.scrId, opts) : yf.screener(opts);
    }),
    yfTool(yf, "recommendationsBySymbol", z.object({ query: SymOrList, queryOptions: Opts }), (a, yf) => yf.recommendationsBySymbol(a.query, stripChartOpts(a.queryOptions) as any)),
    yfTool(yf, "insights", z.object({ symbol: Sym, queryOptions: Opts }), (a, yf) => yf.insights(a.symbol, stripChartOpts(a.queryOptions))),
    yfTool(yf, "fundamentalsTimeSeries", z.object({ symbol: Sym, queryOptions: z.record(z.string(), z.unknown()).describe("Fundamentals options; must include period1 as a yyyy-mm-dd date (e.g. \"2024-01-01\") and module.") }), (a, yf) => yf.fundamentalsTimeSeries(a.symbol, normalizeRange(a.queryOptions) as any)),
  ];
}
