/**
 * web_search / web_read — the agent's web tools.
 *
 * Both tools are thin shells over `web/`: the provider ladder, the 15-minute
 * cache, the egress governor and the normalized output shape all live there
 * (ported from OpenClaw, MIT). This file only carries the langchain tool
 * wrappers and their schemas.
 *
 * There is no DuckDuckGo/Jina special case any more: DuckDuckGo is one
 * provider among many (explicit-select only, as in OpenClaw) and Jina is gone
 * entirely — OpenClaw doesn't use it either, and it was the source of the
 * `AbuseAlleviationError` domain 403s on web_read.
 */
import { tool } from "langchain";
import { z } from "zod";
import type { StructuredTool } from "@langchain/core/tools";
import { resolvePin, runSearch, searchConfigured, WebSearchSetupError, type WebSearchConfig } from "./web/runtime.js";
import { readPage, DEFAULT_MAX_CHARS } from "./web/fetch.js";

export type { WebSearchConfig };
export { searchConfigured, resolvePin };

/** Provider failures are RESULTS, not crashes — the model reads why and
 *  carries on. OpenClaw's closed `kind:"error"` branch. */
function errorResult(provider: string, message: string): string {
  return JSON.stringify({
    kind: "error",
    provider,
    error: "provider_error",
    message,
    externalContent: { untrusted: true, source: "web_search", wrapped: true, provider },
  });
}

export function webSearchTool(cfg: WebSearchConfig = {}): StructuredTool {
  return tool(
    async ({ query, count, freshness, date_after, date_before, country, language, domain_filter, topic }) => {
      // topic=news predates the freshness param — fold it into one filter.
      const effFreshness = freshness ?? (topic === "news" ? "week" : undefined);
      try {
        return await runSearch(
          {
            query,
            count,
            ...(effFreshness ? { freshness: effFreshness } : {}),
            ...(date_after ? { date_after } : {}),
            ...(date_before ? { date_before } : {}),
            ...(country ? { country } : {}),
            ...(language ? { language } : {}),
            ...(domain_filter?.length ? { domain_filter } : {}),
          },
          cfg,
        );
      } catch (e: any) {
        const msg = e?.message || String(e);
        if (e instanceof WebSearchSetupError) return errorResult("none", msg);
        return errorResult("unknown", msg);
      }
    },
    {
      name: "web_search",
      description:
        "Search the open web with the configured provider. Returns JSON: " +
        "{kind:\"results\", provider, query, results:[{title,url,content,published,siteName}]} — " +
        "`provider` names the search backend that served it. Use freshness/date_after/date_before " +
        "for recency, topic:\"news\" for news. " +
        "kind:\"unavailable\" = the search lane is cooling down (retry_after_s) — do not retry it, use web_read instead.",
      schema: z.object({
        query: z.string().describe("Search query."),
        count: z.number().int().min(1).max(20).default(5).describe("How many results (default 5)."),
        topic: z.enum(["general", "news"]).optional().describe("news = recent news; omit for general web."),
        freshness: z
          .enum(["day", "week", "month", "year"])
          .optional()
          .describe("Only results newer than this window."),
        date_after: z.string().optional().describe("Published on/after YYYY-MM-DD."),
        date_before: z.string().optional().describe("Published before YYYY-MM-DD."),
        country: z.string().optional().describe("2-letter country code, e.g. US, IN."),
        language: z.string().optional().describe("ISO 639-1 language code, e.g. en."),
        domain_filter: z
          .array(z.string())
          .optional()
          .describe("Restrict to these domains; prefix with - to exclude."),
      }),
    },
  );
}

export function webReadTool(cfg: WebSearchConfig = {}): StructuredTool {
  return tool(
    async ({ url, max_chars }) => {
      try {
        const page = await readPage(url, cfg, max_chars ?? DEFAULT_MAX_CHARS);
        return page.text;
      } catch (e: any) {
        return `Read failed: ${e?.message || e}`;
      }
    },
    {
      name: "web_read",
      description:
        "Read one URL as plain text (direct fetch + readability; a configured extract provider " +
        "is used for JS-heavy or blocked pages). Returns `URL:` / `Title:` headers then the page text.",
      schema: z.object({
        url: z.string().describe("Full http(s) URL to read."),
        max_chars: z
          .number()
          .int()
          .min(500)
          .max(100_000)
          .optional()
          .describe(`Max characters returned (default ${DEFAULT_MAX_CHARS}).`),
      }),
    },
  );
}
