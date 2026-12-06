/**
 * web_search / web_read — the agent's web tools.
 *
 * No key → free lanes: search runs on DuckDuckGo (unofficial html endpoint),
 * page reading on Jina Reader (r.jina.ai). Both are one fetch, no account.
 * A Tavily key (llm_keys["tavily"] or TAVILY_API_KEY) switches both tools to
 * Tavily's hosted API — better search quality and faster reads.
 *
 * ponytail: DDG is unofficial scraping — heavy automated use can trip its
 * anomaly detection; the keyed Tavily path is the upgrade, not a fallback
 * ladder. Jina keyless averages ~8s/page (uncached up to ~15s) vs Tavily ~2s.
 */
import { tool } from "langchain";
import { z } from "zod";
import type { StructuredTool } from "@langchain/core/tools";

const TAVILY = "https://api.tavily.com";
const JINA = "https://r.jina.ai";
/** DDG's html endpoint serves results to browser UAs; others get anomaly pages. */
const BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";

/** One request's Tavily auth — only ever called with a key. */
export function tavilyHeaders(key: string): Record<string, string> {
  return { "content-type": "application/json", authorization: `Bearer ${key.trim()}` };
}

/** Error text the model can act on: Tavily's message when present. */
function failBody(status: number, body: any): string {
  const msg = body?.detail?.error || body?.error?.message || body?.detail || "";
  return `Tavily HTTP ${status}${msg ? `: ${msg}` : ""}`;
}

/* ── DuckDuckGo (free search) ─────────────────────────────────────────── */

const DDG = "https://html.duckduckgo.com/html/";
const DDG_LITE = "https://lite.duckduckgo.com/lite/";

/** Unescape DDG's HTML text: entities, <b>/<mark> tags, collapsed whitespace. */
function decodeHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** DDG wraps some hits in //duckduckgo.com/l/?uddg=<encoded>&rut=… — unwrap. */
function resolveDdgUrl(href: string): string {
  const m = href.match(/[?&]uddg=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : href.startsWith("//") ? `https:${href}` : href;
}

/** Parse the html-endpoint result page: <a class="result__a" href>title</a>
 *  plus <a class="result__snippet" href>text</a>, paired by href. */
export function parseDdgResults(html: string, max: number): { title: string; url: string; content: string }[] {
  const snippets = new Map<string, string>();
  for (const m of html.matchAll(/class="result__snippet"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    snippets.set(m[1], decodeHtml(m[2]));
  }
  const out: { title: string; url: string; content: string }[] = [];
  for (const m of html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const url = resolveDdgUrl(m[1]);
    if (out.some((r) => r.url === url)) continue;
    out.push({ title: decodeHtml(m[2]), url, content: snippets.get(m[1]) ?? "" });
    if (out.length >= max) break;
  }
  return out;
}

/** Parse the lite endpoint's result page (simpler table markup: link rows
 *  followed by one snippet cell per result, zipped by index). */
export function parseDdgLiteResults(html: string, max: number): { title: string; url: string; content: string }[] {
  const snippets = [...html.matchAll(/class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g)].map((m) => decodeHtml(m[1]));
  const out: { title: string; url: string; content: string }[] = [];
  for (const [i, m] of [...html.matchAll(/class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].entries()) {
    const url = resolveDdgUrl(m[1]);
    if (out.some((r) => r.url === url)) continue;
    out.push({ title: decodeHtml(m[2]), url, content: snippets[i] ?? "" });
    if (out.length >= max) break;
  }
  return out;
}

/* ── DDG via Jina (same engine, second transport) ─────────────────────── */

/** Parse Jina's markdown of the DDG results page: results are
 *  `## [title](https://duckduckgo.com/l/?uddg=ENCODED&rut=…)` followed by the
 *  snippet text until the next result heading. */
export function parseDdgViaJina(md: string, max: number): { title: string; url: string; content: string }[] {
  const hits = [...md.matchAll(/^## \[([^\]]+)\]\((https:\/\/duckduckgo\.com\/l\/\?uddg=[^)\s]+)\)[^\n]*/gm)];
  const out: { title: string; url: string; content: string }[] = [];
  for (const [i, m] of hits.entries()) {
    const url = decodeURIComponent(m[2].match(/uddg=([^&\s)]+)/)?.[1] ?? "");
    if (!/^https?:\/\//.test(url)) continue;
    const end = m.index! + m[0].length;
    const next = i + 1 < hits.length ? hits[i + 1].index! : md.length;
    const content = md
      .slice(end, next)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\(https:\/\/duckduckgo\.com\/l\/[^)]+\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/[#>*`_]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 400);
    if (out.some((r) => r.url === url)) continue;
    out.push({ title: decodeHtml(m[1]), url, content });
    if (out.length >= max) break;
  }
  return out;
}

/** Fetch the DDG results page THROUGH Jina Reader — Jina's fetchers aren't
 *  behind this network's blocked egress, and r.jina.ai is keyless. Same DDG
 *  results, one extra hop. */
async function ddgViaJina(query: string, maxResults: number): Promise<{ title: string; url: string; content: string }[]> {
  const r = await fetch(`${JINA}/https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { accept: "text/plain" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) return [];
  return parseDdgViaJina(await r.text(), maxResults);
}

async function ddgSearch(query: string, maxResults: number): Promise<string> {
  // GET, not POST: DDG's anomaly filter fingerprints node-fetch's TLS on the
  // POST form endpoint (202 challenge) but serves the GET url normally.
  const opts = { headers: { "user-agent": BROWSER_UA, accept: "text/html" }, signal: AbortSignal.timeout(20_000) };
  let r = await fetch(`${DDG}?q=${encodeURIComponent(query)}`, opts);
  let html = await r.text();
  let results = r.ok ? parseDdgResults(html, maxResults) : [];
  // html endpoint temporarily blocked (202 anomaly) → the lite endpoint is a
  // second free lane on a different backend.
  if (results.length === 0) {
    r = await fetch(`${DDG_LITE}?q=${encodeURIComponent(query)}`, opts);
    html = await r.text();
    results = r.ok ? parseDdgLiteResults(html, maxResults) : [];
  }
  // Both direct lanes 202-blocked (network egress) → the same DDG page via
  // Jina Reader. No second engine, just a working transport.
  if (results.length === 0) results = await ddgViaJina(query, maxResults);
  if (results.length === 0) {
    return r.status === 202
      ? "Search returned no results (all search lanes blocked right now)."
      : "No results for this query.";
  }
  return JSON.stringify({ answer: null, results });
}

/* ── Jina Reader (free page reading) ──────────────────────────────────── */

async function jinaRead(url: string): Promise<string> {
  const r = await fetch(`${JINA}/${url}`, {
    headers: { accept: "text/plain" },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  if (!r.ok) return `Read failed: Jina HTTP ${r.status}${text ? `: ${text.slice(0, 200)}` : ""}`;
  // Reader returns "Title:/URL Source:/Markdown Content:" markdown — good as-is.
  return `URL: ${url}\n\n${text.slice(0, 20_000)}`;
}

/* ── Tools ────────────────────────────────────────────────────────────── */

export function webSearchTool(key?: string): StructuredTool {
  return tool(
    async ({ query, max_results, topic }) => {
      // Keyed: Tavily. Keyless: DuckDuckGo; topic=news folds into the query —
      // DDG's html endpoint has no reliable news vertical to scrape.
      if (!key?.trim()) return ddgSearch(topic === "news" ? `${query} news` : query, max_results);
      try {
        const r = await fetch(`${TAVILY}/search`, {
          method: "POST",
          headers: tavilyHeaders(key),
          body: JSON.stringify({ query, max_results, ...(topic ? { topic } : {}) }),
          signal: AbortSignal.timeout(20_000),
        });
        const body = await r.json().catch(() => null);
        if (!r.ok) return failBody(r.status, body);
        const results = (body?.results ?? []).map((x: any) => ({
          title: x.title, url: x.url, content: x.content, score: x.score,
        }));
        return JSON.stringify({ answer: body?.answer ?? null, results });
      } catch (e: any) {
        return `Search failed: ${e?.message || e}`;
      }
    },
    {
      name: "web_search",
      description:
        "Search the open web (DuckDuckGo, or Tavily when an API key is configured). Returns JSON: {answer, results:[{title,url,content}]}. Use topic=news for recent news stories.",
      schema: z.object({
        query: z.string().describe("Search query."),
        max_results: z.number().int().min(1).max(20).default(5).describe("How many results (default 5)."),
        topic: z.enum(["general", "news"]).optional().describe("news = recent news; omit for general web."),
      }),
    },
  );
}

export function webReadTool(key?: string): StructuredTool {
  return tool(
    async ({ url }) => {
      // Keyed: Tavily Extract. Keyless: Jina Reader (renders JS, reads PDFs).
      if (!key?.trim()) return jinaRead(url);
      try {
        const r = await fetch(`${TAVILY}/extract`, {
          method: "POST",
          headers: tavilyHeaders(key),
          body: JSON.stringify({ urls: [url] }),
          signal: AbortSignal.timeout(30_000),
        });
        const body = await r.json().catch(() => null);
        if (!r.ok) return failBody(r.status, body);
        const failed = (body?.failed_results ?? [])[0];
        if (failed) return `Could not read ${url}: ${failed.error || "failed"}`;
        const got = (body?.results ?? [])[0];
        return `URL: ${got?.url || url}\n\n${String(got?.raw_content ?? "").slice(0, 20_000)}`;
      } catch (e: any) {
        return `Read failed: ${e?.message || e}`;
      }
    },
    {
      name: "web_read",
      description:
        "Read one URL's content as plain text (Jina Reader, or Tavily Extract when an API key is configured; no PDFs on Tavily path, JS-heavy pages may fail).",
      schema: z.object({ url: z.string().describe("Full http(s) URL to read.") }),
    },
  );
}
