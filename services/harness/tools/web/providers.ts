/**
 * Web-search provider registry — ported from OpenClaw (MIT).
 *
 * One object per provider: identity + credential contract + a `search()`
 * that returns OpenClaw's normalized payload. Request bodies, auth headers
 * and response mappings are taken from OpenClaw's own provider sources
 * (the `extensions/` provider folders), not guessed at.
 *
 * Ordering is CODE, not config — `autoDetectOrder` ascending, ties by id
 * (OpenClaw has no `providerOrder` key either; the only user control is
 * pinning one provider or letting auto-detect pick).
 *
 * `requiresCredential: false` marks a key-free provider. Those never win
 * auto-detection — they run only when pinned explicitly, which is what stops
 * an unconfigured install from quietly burning the shared egress IP on
 * DuckDuckGo.
 */
import { randomUUID } from "node:crypto";
import { parseDdgLiteResults, parseDdgResults } from "../search-parsers.js";

export interface SearchArgs {
  query: string;
  count: number;
  freshness?: "day" | "week" | "month" | "year";
  date_after?: string;
  date_before?: string;
  country?: string;
  language?: string;
  domain_filter?: string[];
}

export interface SearchHit {
  title: string;
  url: string;
  content?: string;
  published?: string;
  siteName?: string;
}

export type SearchPayload =
  | { kind: "results"; results: SearchHit[] }
  | { kind: "answer"; content: string; citations?: { url: string; title?: string }[] };

export interface ProviderCtx {
  /** Resolved credential: an API key, or a base URL for SearXNG/Ollama. */
  key?: string;
}

export interface SearchProvider {
  id: string;
  label: string;
  hint: string;
  /** llm_keys entry holding this provider's secret (or base URL). */
  keyName: string;
  /** Env vars consulted when the key store has nothing. */
  envVars: string[];
  /** false = key-free; excluded from auto-detect, explicit pin only. */
  requiresCredential: boolean;
  autoDetectOrder: number;
  signupUrl?: string;
  search: (args: SearchArgs, ctx: ProviderCtx) => Promise<SearchPayload>;
}

/* ── Shared HTTP + mapping helpers ─────────────────────────────────────── */

const TIMEOUT_MS = 20_000;

async function send(url: string, init: RequestInit, label: string): Promise<{ res: Response; text: string }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  return { res, text };
}

async function call(url: string, init: RequestInit, label: string): Promise<any> {
  const { res, text } = await send(url, init, label);
  if (!res.ok) {
    // Bodies only — credentials live in headers and are never echoed back.
    throw new Error(`${label} HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ""}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} returned a non-JSON body`);
  }
}

const post = (url: string, body: unknown, headers: Record<string, string>, label: string) =>
  call(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...headers }, body: JSON.stringify(body) }, label);

const get = (url: string, headers: Record<string, string>, label: string) => call(url, { headers }, label);

/** Bare hostname — OpenClaw's `resolveSiteName`. */
function siteName(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

/** One row → SearchHit, tolerant of the field-name drift between providers. */
function hit(r: any): SearchHit | null {
  const url = str(r?.url) ?? str(r?.link) ?? str(r?.href);
  if (!url) return null;
  const title = str(r?.title) ?? str(r?.name) ?? url;
  const content = str(r?.content) ?? str(r?.snippet) ?? str(r?.description) ?? str(r?.summary) ?? str(r?.text);
  const published = str(r?.published) ?? str(r?.publishedDate) ?? str(r?.published_date) ?? str(r?.publish_date) ?? str(r?.date) ?? str(r?.page_age);
  const site = str(r?.siteName) ?? str(r?.site_name) ?? siteName(url);
  return {
    title,
    url,
    ...(content ? { content } : {}),
    ...(published ? { published } : {}),
    ...(site ? { siteName: site } : {}),
  };
}

const hits = (rows: any[]): SearchHit[] => rows.map(hit).filter((h): h is SearchHit => h !== null);

/** Several plausible row containers across provider versions. */
const rowsOf = (body: any): any[] =>
  (Array.isArray(body?.results) && body.results) ||
  (Array.isArray(body?.organic) && body.organic) ||
  (Array.isArray(body?.search_results) && body.search_results) ||
  (Array.isArray(body?.data) && body.data) ||
  (Array.isArray(body?.web?.results) && body.web.results) ||
  [];

const FRESHNESS_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

/** `date_after` wins; else the freshness window as an ISO start date. */
function since(args: SearchArgs): string | undefined {
  if (args.date_after) return args.date_after;
  if (args.freshness) {
    const days = FRESHNESS_DAYS[args.freshness] ?? 7;
    return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  }
  return undefined;
}

const bearer = (key?: string) => ({ authorization: `Bearer ${key ?? ""}` });
const clamp = (n: number, max: number) => Math.max(1, Math.min(n, max));

/* ── DuckDuckGo (key-free, explicit only) ──────────────────────────────── */

const DDG = "https://html.duckduckgo.com/html/";
const DDG_LITE = "https://lite.duckduckgo.com/lite/";
/** DDG's html endpoint serves results to browser UAs; others get anomaly pages. */
const BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";
/** Bot-challenge markup — with no results this is a block, not an empty SERP. */
const CHALLENGE = /g-recaptcha|are you a human|id=["']challenge-form|name=["']challenge/i;

async function ddgSearch(args: SearchArgs): Promise<SearchPayload> {
  const q = encodeURIComponent(args.query);
  const opts = { headers: { "user-agent": BROWSER_UA, accept: "text/html" }, signal: AbortSignal.timeout(TIMEOUT_MS) };
  let r = await fetch(`${DDG}?q=${q}`, opts);
  let html = r.ok ? await r.text() : "";
  let results = r.ok ? parseDdgResults(html, args.count) : [];
  if (results.length === 0) {
    r = await fetch(`${DDG_LITE}?q=${q}`, opts);
    html = r.ok ? await r.text() : "";
    results = r.ok ? parseDdgLiteResults(html, args.count) : [];
  }
  if (results.length === 0) {
    // Empty from a THROTTLED response is not "no results" — it's a block,
    // and reporting it as an empty success is exactly the bug this replaced.
    if (r.status === 202 || r.status === 403) throw new Error(`DuckDuckGo is throttling this IP (HTTP ${r.status})`);
    if (CHALLENGE.test(html)) throw new Error("DuckDuckGo returned a bot-detection challenge");
    // Neither endpoint served a page: this is a failure, not an empty SERP.
    if (!r.ok) throw new Error(`DuckDuckGo HTTP ${r.status}`);
  }
  return { kind: "results", results };
}

/* ── Parallel Free: key-free, but a JSON-RPC MCP endpoint ──────────────── */

const MCP_URL = "https://search.parallel.ai/mcp";
const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "user-agent": "relativity-markets/1.0",
};

/** One JSON-RPC call; the free endpoint answers either JSON or SSE. */
async function mcpCall(body: Record<string, unknown>, sessionId?: string): Promise<{ json: any; sessionId?: string }> {
  const { res, text } = await send(
    MCP_URL,
    {
      method: "POST",
      headers: { ...MCP_HEADERS, ...(sessionId ? { "mcp-session-id": sessionId, "mcp-protocol-version": "2025-06-18" } : {}) },
      body: JSON.stringify(body),
    },
    "Parallel (free)",
  );
  if (!res.ok) throw new Error(`Parallel MCP HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ""}`);
  const sid = res.headers.get("mcp-session-id") ?? sessionId;
  // SSE frames are `data: <json>` lines — take the one carrying this id.
  const frames = text
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter(Boolean);
  const raw = frames.length ? frames[frames.length - 1] : text;
  let json: any;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("Parallel MCP returned an unparseable response");
  }
  if (json?.error) throw new Error(`Parallel MCP: ${json.error?.message || JSON.stringify(json.error)}`);
  return { json, sessionId: sid };
}

async function parallelFreeSearch(args: SearchArgs): Promise<SearchPayload> {
  await mcpCall({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "relativity-markets", version: "1.0" } },
  });
  const { json, sessionId } = await mcpCall({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "web_search",
      // The free endpoint requires a non-empty objective and a session id.
      arguments: { objective: args.query, search_queries: [args.query], session_id: randomUUID() },
    },
  });
  const result = json?.result;
  if (result?.isError) throw new Error(`Parallel MCP: ${JSON.stringify(result.content).slice(0, 300)}`);
  const payload =
    result?.structuredContent ??
    (Array.isArray(result?.content)
      ? result.content.map((c: any) => c?.text ?? "").find((t: string) => t.trim().startsWith("{"))
      : undefined);
  const parsed = typeof payload === "string" ? JSON.parse(payload) : payload;
  if (!parsed || !Array.isArray(parsed.results)) throw new Error("Parallel MCP returned no results payload");
  void sessionId;
  return { kind: "results", results: hits(parsed.results).slice(0, clamp(args.count, 40)) };
}

/* ── The registry ──────────────────────────────────────────────────────── */

export const SEARCH_PROVIDERS: SearchProvider[] = [
  {
    id: "brave",
    label: "Brave Search",
    hint: "Independent index · country/language/freshness/date filters",
    keyName: "brave",
    envVars: ["BRAVE_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 10,
    signupUrl: "https://brave.com/search/api/",
    search: async (a, c) => {
      const p = new URL("https://api.search.brave.com/res/v1/web/search");
      p.searchParams.set("q", a.query);
      p.searchParams.set("count", String(clamp(a.count, 10)));
      if (a.country) p.searchParams.set("country", a.country.toUpperCase());
      if (a.language) p.searchParams.set("search_lang", a.language);
      // Brave spells recency as pd/pw/pm/py, or `starttoend` for a range.
      if (a.freshness) {
        p.searchParams.set("freshness", { day: "pd", week: "pw", month: "pm", year: "py" }[a.freshness]);
      } else if (a.date_after || a.date_before) {
        p.searchParams.set("freshness", `${a.date_after || "1970-01-01"}to${a.date_before || new Date().toISOString().slice(0, 10)}`);
      }
      const body = await get(p.toString(), { accept: "application/json", "x-subscription-token": c.key ?? "" }, "Brave");
      const results: SearchHit[] = (body?.web?.results ?? []).map((r: any) => {
        const url = String(r.url);
        return {
          title: String(r.title ?? url),
          url,
          ...(r.description ? { content: String(r.description) } : {}),
          ...(r.page_age ? { published: String(r.page_age) } : {}),
          ...(siteName(url) ? { siteName: siteName(url)! } : {}),
        };
      });
      return { kind: "results", results };
    },
  },
  {
    id: "minimax",
    label: "MiniMax",
    hint: "MiniMax Token Plan search endpoint",
    keyName: "minimax",
    envVars: ["MINIMAX_CODE_PLAN_KEY", "MINIMAX_CODING_API_KEY", "MINIMAX_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 15,
    signupUrl: "https://www.minimax.io/platform",
    search: async (a, c) => {
      // The endpoint takes only `q`; count is applied client-side.
      const body = await post(
        "https://api.minimax.io/v1/coding_plan/search",
        { q: a.query },
        bearer(c.key),
        "MiniMax",
      );
      const organic = Array.isArray(body?.organic) ? body.organic : [];
      return { kind: "results", results: hits(organic).slice(0, clamp(a.count, 10)) };
    },
  },
  {
    id: "gemini",
    label: "Gemini",
    hint: "Google Search grounding — one synthesized answer with citations",
    keyName: "gemini",
    envVars: ["GEMINI_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 20,
    signupUrl: "https://aistudio.google.com/apikey",
    search: async (a, c) => {
      const model = process.env.GEMINI_MODEL || "gemini-3.6-flash";
      // "day" can't be expressed as a Gemini time range — it goes in the
      // prompt as a recency instruction, exactly as OpenClaw does it.
      const prompt =
        a.freshness === "day"
          ? `${a.query}\n\nSearch recency instruction: Prioritize web sources published in the last 24 hours.`
          : a.query;
      const timeRangeFilter =
        a.freshness && a.freshness !== "day"
          ? {
              startTime: `${since(a)!}T00:00:00Z`,
              endTime: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
            }
          : undefined;
      const body = await post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          contents: [{ parts: [{ text: prompt }] }],
          tools: [{ google_search: timeRangeFilter ? { timeRangeFilter } : {} }],
        },
        { "x-goog-api-key": c.key ?? "" },
        "Gemini",
      );
      const cand = body?.candidates?.[0];
      const text = (cand?.content?.parts ?? []).map((p: any) => p?.text ?? "").filter(Boolean).join("\n").trim();
      const citations = ((cand?.groundingMetadata?.groundingChunks ?? []) as any[])
        .flatMap((ch) => (typeof ch?.web?.uri === "string" ? [{ url: ch.web.uri, title: typeof ch.web.title === "string" ? ch.web.title : undefined }] : []))
        .filter((x) => /^https?:\/\//.test(x.url));
      if (!text) {
        const why = cand?.finishReason || body?.promptFeedback?.blockReason || "no content";
        throw new Error(`Gemini search returned no final answer (${why})`);
      }
      return { kind: "answer", content: text, citations };
    },
  },
  {
    id: "grok",
    label: "Grok",
    hint: "xAI web grounding — one synthesized answer with citations",
    keyName: "grok",
    envVars: ["XAI_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 30,
    signupUrl: "https://console.x.ai",
    search: async (a, c) => {
      const body = await post(
        "https://api.x.ai/v1/responses",
        {
          model: process.env.XAI_MODEL || "grok-4",
          input: [{ role: "user", content: a.query }],
          tools: [{ type: "web_search" }],
          store: false,
        },
        bearer(c.key),
        "Grok",
      );
      const text = (body?.output ?? [])
        .flatMap((o: any) => (o?.type === "message" ? (o.content ?? []) : o?.type === "output_text" ? [o] : []))
        .map((b: any) => (typeof b?.text === "string" ? b.text : ""))
        .join("")
        .trim();
      if (!text) throw new Error("xAI web search failed: no answer text returned");
      const raw: string[] = Array.isArray(body?.citations)
        ? body.citations
        : (body?.output ?? [])
            .flatMap((o: any) => o?.annotations ?? [])
            .filter((an: any) => an?.type === "url_citation")
            .map((an: any) => String(an?.url ?? an?.url_citation?.url ?? ""));
      const citations = raw
        .filter((u) => /^https?:\/\//.test(u) && u.length <= 2048)
        .slice(0, 20)
        .map((url) => ({ url }));
      return { kind: "answer", content: text, citations };
    },
  },
  {
    id: "kimi",
    label: "Kimi",
    hint: "Moonshot search endpoint — structured results",
    keyName: "kimi",
    envVars: ["KIMI_API_KEY", "MOONSHOT_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 40,
    signupUrl: "https://platform.moonshot.ai/console/api-keys",
    search: async (a, c) => {
      const body = await post(
        "https://api.moonshot.ai/v1/tools/search",
        { text_query: a.query, limit: clamp(a.count, 10) },
        bearer(c.key),
        "Kimi",
      );
      if (!Array.isArray(body?.search_results)) throw new Error("Kimi API error: malformed response");
      // Kimi dates are YYYY-MM-DD only — anything else is dropped upstream.
      const rows = body.search_results
        .slice(0, clamp(a.count, 10))
        .map((r: any) => ({ ...r, date: /^\d{4}-\d{2}-\d{2}$/.test(String(r?.date ?? "")) ? r.date : undefined }));
      return { kind: "results", results: hits(rows) };
    },
  },
  {
    id: "perplexity",
    label: "Perplexity",
    hint: "Search API — structured results with dates and domain filters",
    keyName: "perplexity",
    envVars: ["PERPLEXITY_API_KEY", "OPENROUTER_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 50,
    signupUrl: "https://www.perplexity.ai/settings/api",
    search: async (a, c) => {
      // ISO → the M/D/YYYY the Search API wants.
      const md = (iso?: string) => {
        if (!iso) return undefined;
        const [y, m, d] = iso.split("-");
        return `${Number(m)}/${Number(d)}/${y}`;
      };
      const body = await post(
        "https://api.perplexity.ai/search",
        {
          query: a.query,
          max_results: clamp(a.count, 10),
          ...(a.country ? { country: a.country } : {}),
          ...(a.language ? { search_language_filter: [a.language] } : {}),
          ...(a.freshness ? { search_recency_filter: a.freshness } : {}),
          ...(md(a.date_after) ? { search_after_date_filter: md(a.date_after) } : {}),
          ...(md(a.date_before) ? { search_before_date_filter: md(a.date_before) } : {}),
          ...(a.domain_filter?.length ? { search_domain_filter: a.domain_filter } : {}),
        },
        bearer(c.key),
        "Perplexity",
      );
      return { kind: "results", results: hits(Array.isArray(body?.results) ? body.results : []).slice(0, clamp(a.count, 10)) };
    },
  },
  {
    id: "firecrawl",
    label: "Firecrawl",
    hint: "Search over Firecrawl's own crawl index",
    keyName: "firecrawl",
    envVars: ["FIRECRAWL_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 60,
    signupUrl: "https://firecrawl.dev",
    search: (a, c) => firecrawlSearch(a, c.key),
  },
  {
    id: "exa",
    label: "Exa",
    hint: "Neural + keyword search with highlights and page text",
    keyName: "exa",
    envVars: ["EXA_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 65,
    signupUrl: "https://exa.ai",
    search: async (a, c) => {
      const body = await post(
        "https://api.exa.ai/search",
        {
          query: a.query,
          numResults: clamp(a.count, 100),
          type: "auto",
          contents: { highlights: true },
          ...(since(a) ? { startPublishedDate: since(a) } : {}),
          ...(a.date_before ? { endPublishedDate: a.date_before } : {}),
        },
        { "x-api-key": c.key ?? "", "x-exa-integration": "relativity" },
        "Exa",
      );
      const results = (body?.results ?? []).map((r: any) => {
        const url = String(r.url);
        const description =
          (Array.isArray(r.highlights) ? r.highlights.filter((h: any) => typeof h === "string").join("\n") : "") ||
          str(r.summary) ||
          str(r.text) ||
          "";
        return {
          title: String(r.title ?? url),
          url,
          ...(description ? { content: description } : {}),
          ...(r.publishedDate ? { published: String(r.publishedDate) } : {}),
          ...(siteName(url) ? { siteName: siteName(url)! } : {}),
        };
      });
      return { kind: "results", results };
    },
  },
  {
    id: "tavily",
    label: "Tavily",
    hint: "Structured results + news topic; also powers web_read rescue",
    keyName: "tavily",
    envVars: ["TAVILY_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 70,
    signupUrl: "https://app.tavily.com",
    search: async (a, c) => {
      const include = a.domain_filter?.filter((d) => !d.startsWith("-")) ?? [];
      const exclude = a.domain_filter?.filter((d) => d.startsWith("-")).map((d) => d.slice(1)) ?? [];
      const body = await post(
        "https://api.tavily.com/search",
        {
          query: a.query,
          max_results: clamp(a.count, 20),
          search_depth: "basic",
          ...(a.freshness ? { time_range: a.freshness } : {}),
          ...(include.length ? { include_domains: include } : {}),
          ...(exclude.length ? { exclude_domains: exclude } : {}),
        },
        { ...bearer(c.key), "x-client-source": "relativity" },
        "Tavily",
      );
      return { kind: "results", results: hits(Array.isArray(body?.results) ? body.results : []) };
    },
  },
  {
    id: "parallel",
    label: "Parallel",
    hint: "Paid Parallel Search API — higher limits, objective tuning",
    keyName: "parallel",
    envVars: ["PARALLEL_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 75,
    signupUrl: "https://www.parallel.ai",
    search: async (a, c) => {
      const body = await post(
        "https://api.parallel.ai/v1/search",
        { search_queries: [a.query.slice(0, 200)], advanced_settings: { max_results: clamp(a.count, 40) } },
        { "x-api-key": c.key ?? "" },
        "Parallel",
      );
      return { kind: "results", results: hits(Array.isArray(body?.results) ? body.results : []) };
    },
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    hint: "DeepSeek's tools/search endpoint — $0.75 per 1k searches",
    keyName: "deepseek",
    envVars: ["DEEPSEEK_API_KEY"],
    requiresCredential: true,
    autoDetectOrder: 80,
    signupUrl: "https://platform.deepseek.com",
    search: async (a, c) => {
      // The endpoint rejects oversized queries outright rather than truncating.
      if ([...a.query].length > 128) throw new Error("DeepSeek query must be 128 characters or fewer");
      const body = await post(
        "https://api.deepseek.com/v1/tools/search",
        { query: a.query, count: clamp(a.count, 10), need_content: false },
        bearer(c.key),
        "DeepSeek",
      );
      if (!Array.isArray(body?.results)) throw new Error("DeepSeek API error: malformed response");
      return { kind: "results", results: hits(body.results).slice(0, clamp(a.count, 10)) };
    },
  },
  {
    id: "duckduckgo",
    label: "DuckDuckGo",
    hint: "Key-free, unofficial HTML endpoint — throttles under load",
    keyName: "duckduckgo",
    envVars: [],
    requiresCredential: false,
    autoDetectOrder: 100,
    signupUrl: "https://duckduckgo.com",
    search: (a) => ddgSearch(a),
  },
  {
    id: "parallel-free",
    label: "Parallel (Free)",
    hint: "Key-free Parallel Search MCP — dense excerpts, no account",
    keyName: "parallel-free",
    envVars: [],
    requiresCredential: false,
    autoDetectOrder: 110,
    signupUrl: "https://www.parallel.ai",
    search: (a) => parallelFreeSearch(a),
  },
  {
    id: "firecrawl-free",
    label: "Firecrawl (Keyless)",
    hint: "Key-free Firecrawl search — per-IP daily cap",
    keyName: "firecrawl-free",
    envVars: [],
    requiresCredential: false,
    autoDetectOrder: 115,
    signupUrl: "https://firecrawl.dev",
    search: (a) => firecrawlSearch(a, undefined),
  },
  {
    id: "ollama",
    label: "Ollama Web Search",
    hint: "Key-free — your local Ollama host (or ollama.com with a key)",
    keyName: "ollama",
    envVars: ["OLLAMA_BASE_URL"],
    requiresCredential: false,
    autoDetectOrder: 120,
    signupUrl: "https://ollama.com",
    search: async (a, c) => {
      const base = (c.key || process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/$/, "");
      const body = { query: a.query, max_results: clamp(a.count, 10) };
      // Local builds ship the experimental path first; a 404 falls back.
      let payload: any;
      try {
        payload = await post(`${base}/api/experimental/web_search`, body, c.key ? bearer(c.key) : {}, "Ollama");
      } catch {
        payload = await post(`${base}/api/web_search`, body, c.key ? bearer(c.key) : {}, "Ollama");
      }
      const rows = Array.isArray(payload?.results) ? payload.results : [];
      // Ollama's snippet is capped at 300 chars upstream — keep it that way.
      return {
        kind: "results",
        results: hits(rows.map((r: any) => ({ ...r, content: str(r?.content)?.slice(0, 300) }))).slice(0, clamp(a.count, 10)),
      };
    },
  },
  {
    id: "searxng",
    label: "SearXNG",
    hint: "Self-hosted metasearch — unlimited; the key field holds the instance URL",
    keyName: "searxng",
    envVars: ["SEARXNG_BASE_URL"],
    requiresCredential: true,
    autoDetectOrder: 200,
    signupUrl: "https://docs.searxng.org",
    search: async (a, c) => {
      const base = String(c.key ?? "").replace(/\/$/, "");
      if (!base) throw new Error("SearXNG needs an instance URL (Settings → Web Search)");
      const p = new URL(`${base}/search`);
      p.searchParams.set("q", a.query);
      p.searchParams.set("format", "json");
      if (a.language) p.searchParams.set("language", a.language);
      const body = await get(p.toString(), { accept: "application/json" }, "SearXNG");
      const results = hits(Array.isArray(body?.results) ? body.results : []).slice(0, clamp(a.count, 10));
      // 0 rows with unresponsive engines means upstream CAPTCHA/rate-limit,
      // not "nobody wrote about this" — say so and let the ladder move on.
      const dead = Array.isArray(body?.unresponsive_engines) ? body.unresponsive_engines : [];
      if (results.length === 0 && dead.length > 0) {
        throw new Error(`SearXNG engines unresponsive: ${dead.slice(0, 5).join(", ")}`);
      }
      return { kind: "results", results };
    },
  },
];

/** Firecrawl's search is one implementation behind two registry ids. */
async function firecrawlSearch(a: SearchArgs, key?: string): Promise<SearchPayload> {
  const include = a.domain_filter?.filter((d) => !d.startsWith("-")) ?? [];
  const exclude = a.domain_filter?.filter((d) => d.startsWith("-")).map((d) => d.slice(1)) ?? [];
  if (include.length && exclude.length) throw new Error("Firecrawl accepts include or exclude domains, not both");
  const body = await post(
    "https://api.firecrawl.dev/v2/search",
    {
      query: a.query,
      limit: clamp(a.count, 100),
      ...(include.length ? { includeDomains: include } : {}),
      ...(exclude.length ? { excludeDomains: exclude } : {}),
      ...(a.date_after || a.date_before
        ? { tbs: [a.date_after ? `cd_min:${a.date_after}` : "", a.date_before ? `cd_max:${a.date_before}` : ""].filter(Boolean).join(",") }
        : {}),
    },
    key ? bearer(key) : {},
    "Firecrawl",
  );
  if (body?.success === false) throw new Error(`Firecrawl: ${body?.error || "search failed"}`);
  // v2 wraps rows in `data`; older shapes used `results` — take whichever is an array.
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.results) ? body.results : rowsOf(body);
  return { kind: "results", results: hits(rows).slice(0, clamp(a.count, 100)) };
}

/** Registry metadata for the UI — no secrets, no code paths. */
export function providerCatalogue(): {
  id: string;
  label: string;
  hint: string;
  keyName: string;
  requiresCredential: boolean;
  autoDetectOrder: number;
  signupUrl?: string;
  envVars: string[];
}[] {
  return SEARCH_PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    hint: p.hint,
    keyName: p.keyName,
    requiresCredential: p.requiresCredential,
    autoDetectOrder: p.autoDetectOrder,
    ...(p.signupUrl ? { signupUrl: p.signupUrl } : {}),
    envVars: p.envVars,
  }));
}
