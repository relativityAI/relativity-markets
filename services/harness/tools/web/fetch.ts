/**
 * web_read — the page reader (OpenClaw's `web_fetch`, ported, MIT).
 *
 * Chain: direct HTTP GET + local HTML→text → provider rescue (Tavily Extract,
 * Firecrawl Scrape) when the fetch fails or the page is thin/JS-only →
 * basic cleanup. No browser automation (deliberately out of scope), and no
 * Jina: OpenClaw doesn't use Jina either, which is what took the
 * `AbuseAlleviationError` domain 403s with it.
 *
 * Same governor surface as search: a 15-minute, 100-entry process cache keyed
 * on url + maxChars.
 */
import type { WebSearchConfig } from "./runtime.js";

export const READ_CACHE_TTL_MS = 15 * 60_000;
const READ_CACHE_MAX = 100;
/** OpenClaw defaults: 30s, 3 redirects, 750kB response, 20k inline chars. */
const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BYTES = 750_000;
export const DEFAULT_MAX_CHARS = 20_000;
/** Below this the page is a JS shell (or a block page) — try a provider. */
const THIN_CHARS = 2_000;

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

/**
 * ponytail: loopback/link-local/metadata only — no DNS pinning, so this is
 * hostname/literal matching, not a full SSRF guard. Upgrade path: port
 * OpenClaw's `src/infra/net/ssrf.ts` if a run ever needs to fetch URLs that
 * resolve through untrusted DNS. Private LAN targets stay allowed on purpose:
 * a self-hosted install may read its own internal pages.
 */
const BLOCKED_HOST =
  /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|169\.254\.\d+\.\d+|169\.254\.169\.254|metadata\.google\.internal)$/i;

export function assertFetchableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid URL: must be http or https");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Invalid URL: must be http or https");
  }
  if (BLOCKED_HOST.test(url.hostname)) {
    throw new Error(`Refusing to fetch ${url.hostname} — internal addresses are blocked`);
  }
  return url;
}

/* ── HTML → readable text ──────────────────────────────────────────────── */

/** Strip a document down to readable prose: scripts/styles/comments out,
 *  block tags become newlines, entities decoded, blank runs collapsed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(br|hr)\s*\/?>/gi, "\n")
    .replace(
      /<\/(p|div|section|article|li|ul|ol|tr|h[1-6]|blockquote|pre|table|thead|tbody|figure|figcaption|header|footer|nav|aside|main|form)>/gi,
      "\n",
    )
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<td\b[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractTitle(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? htmlToText(m[1]).slice(0, 200) || undefined : undefined;
}

/* ── Direct fetch ──────────────────────────────────────────────────────── */

interface DirectResult {
  url: string;
  status: number;
  contentType: string;
  text: string;
  title?: string;
}

async function directFetch(target: URL): Promise<DirectResult> {
  const res = await fetch(target, {
    headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const contentType = res.headers.get("content-type") ?? "";
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_RESPONSE_BYTES * 4) throw new Error(`Response too large (${declared} bytes)`);
  const raw = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}${raw ? `: ${htmlToText(raw).slice(0, 300)}` : ""}`);
  const text = raw.slice(0, MAX_RESPONSE_BYTES);
  const isHtml = /html|xml/i.test(contentType) || /^\s*<(!doctype|html)/i.test(text);
  return {
    url: res.url || target.toString(),
    status: res.status,
    contentType,
    text: isHtml ? htmlToText(text) : text,
    title: isHtml ? extractTitle(text) : undefined,
  };
}

/* ── Provider rescue (only when direct fails or the page is thin) ──────── */

async function rescue(url: string, cfg: WebSearchConfig): Promise<string | null> {
  const keys = cfg.keys ?? {};
  const env = cfg.env ?? process.env;

  const tavilyKey = (keys["tavily"] || env.TAVILY_API_KEY || "").trim();
  if (tavilyKey) {
    try {
      const r = await fetch("https://api.tavily.com/extract", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tavilyKey}` },
        body: JSON.stringify({ urls: [url] }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await r.json().catch(() => null);
      if (r.ok) {
        const failed = body?.failed_results?.[0];
        if (!failed) {
          const got = body?.results?.[0];
          const content = String(got?.raw_content ?? "");
          if (content.trim()) return content;
        }
      }
    } catch {
      // fall through to the next rescue lane
    }
  }

  const firecrawlKey = (keys["firecrawl"] || env.FIRECRAWL_API_KEY || "").trim();
  if (firecrawlKey) {
    try {
      const r = await fetch("https://api.firecrawl.dev/v1/scrape", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${firecrawlKey}` },
        body: JSON.stringify({ url, formats: ["markdown"] }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await r.json().catch(() => null);
      const md = body?.data?.markdown ?? body?.markdown;
      if (r.ok && typeof md === "string" && md.trim()) return md;
    } catch {
      // last lane — the caller reports the original failure
    }
  }
  return null;
}

/* ── Cache ─────────────────────────────────────────────────────────────── */

type ReadEntry = { value: string; expiresAt: number };
const readCache = new Map<string, ReadEntry>();

function readCacheGet(key: string): string | undefined {
  const e = readCache.get(key);
  if (!e) return undefined;
  if (Date.now() >= e.expiresAt) {
    readCache.delete(key);
    return undefined;
  }
  return e.value;
}

function readCacheSet(key: string, value: string): void {
  if (READ_CACHE_TTL_MS <= 0) return;
  while (readCache.size >= READ_CACHE_MAX) {
    const oldest = readCache.keys().next().value;
    if (oldest === undefined) break;
    readCache.delete(oldest);
  }
  readCache.set(key, { value, expiresAt: Date.now() + READ_CACHE_TTL_MS });
}

export function resetReadCacheForTests(): void {
  readCache.clear();
}

/* ── The tool body ─────────────────────────────────────────────────────── */

export interface ReadPage {
  /** Model-facing body: `URL:` header, title, then the text. */
  text: string;
  /** Which lane served it — direct fetch or a rescue provider. */
  via: string;
}

export async function readPage(rawUrl: string, cfg: WebSearchConfig, maxChars = DEFAULT_MAX_CHARS): Promise<ReadPage> {
  const url = assertFetchableUrl(rawUrl);
  const key = `${url.toString()}|${maxChars}`;
  const hit = readCacheGet(key);
  if (hit) return { text: hit, via: "cache" };

  let direct: DirectResult | null = null;
  let directError: unknown;
  try {
    direct = await directFetch(url);
  } catch (e) {
    directError = e;
  }

  const thin = !direct || direct.text.trim().length < THIN_CHARS;
  let body = direct?.text ?? "";
  let via = "direct";

  if (thin) {
    const rescued = await rescue(url.toString(), cfg);
    // Only take the rescue when it actually has MORE than the direct page.
    if (rescued && rescued.trim().length > body.trim().length) {
      body = rescued;
      via = "tavily/firecrawl";
    }
  }
  if (!body.trim()) {
    throw new Error(
      `Read failed: ${directError instanceof Error ? directError.message : directError || `HTTP ${direct?.status ?? "?"}`}`,
    );
  }

  const header = `URL: ${url.toString()}${direct?.title ? `\nTitle: ${direct.title}` : ""}\n\n`;
  const out = `${header}${body}`.slice(0, maxChars);
  readCacheSet(key, out);
  return { text: out, via };
}
