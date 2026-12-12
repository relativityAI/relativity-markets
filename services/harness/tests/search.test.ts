import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseDdgLiteResults, parseDdgResults } from "../tools/search-parsers.js";
import { webReadTool, webSearchTool } from "../tools/search.js";
import { resetWebRuntimeForTests, resolveSearchProviders, runSearch, searchConfigured, WebSearchSetupError } from "../tools/web/runtime.js";
import { resetReadCacheForTests } from "../tools/web/fetch.js";
import { SEARCH_PROVIDERS } from "../tools/web/providers.js";

const html = `
  <div>
    <a rel="nofollow" class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=abc">Ex &amp; A</a>
    <a class="result__snippet" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=abc">first <b>snippet</b></a>
    <a rel="nofollow" class="result__a" href="https://example.com/b">Second</a>
    <a class="result__snippet" href="https://example.com/b">second snippet &amp; more</a>
  </div>`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  resetWebRuntimeForTests();
  resetReadCacheForTests();
});
afterEach(() => vi.restoreAllMocks());

describe("DuckDuckGo parsing", () => {
  it("unwraps uddg redirects, decodes entities, pairs snippets", () => {
    expect(parseDdgResults(html, 10)).toEqual([
      { title: "Ex & A", url: "https://example.com/a", content: "first snippet" },
      { title: "Second", url: "https://example.com/b", content: "second snippet & more" },
    ]);
  });

  it("respects max", () => {
    expect(parseDdgResults(html, 1)).toHaveLength(1);
  });

  it("parses the lite endpoint's table markup", () => {
    const lite = `
      <a rel="nofollow" class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fx.com%2Fone">One</a>
      <td class="result-snippet">first snippet</td>
      <a rel="nofollow" class="result-link" href="https://x.com/two">Two &amp; Co</a>
      <td class="result-snippet">second snippet</td>`;
    expect(parseDdgLiteResults(lite, 10)).toEqual([
      { title: "One", url: "https://x.com/one", content: "first snippet" },
      { title: "Two & Co", url: "https://x.com/two", content: "second snippet" },
    ]);
  });
});

describe("provider selection", () => {
  it("auto-detect picks credentialed providers first, DuckDuckGo last", () => {
    // brave (10) has a key, duckduckgo (100) is key-free: brave leads, and
    // DuckDuckGo trails so a keyed provider always wins the ladder.
    const got = resolveSearchProviders({ keys: { brave: "k" }, env: {} });
    expect(got[0]?.id).toBe("brave");
    expect(got[got.length - 1]?.id).toBe("duckduckgo");
  });

  it("still searches with no keys at all — DuckDuckGo is the default", () => {
    expect(resolveSearchProviders({ env: {} }).map((p) => p.id)).toEqual(["duckduckgo"]);
    expect(searchConfigured({ env: {} })).toBe(true);
    // …and a pin reaches a key-free provider directly.
    expect(resolveSearchProviders({ provider: "duckduckgo", env: {} }).map((p) => p.id)).toEqual(["duckduckgo"]);
  });

  it("falls back to the env var when the key store is empty", () => {
    const got = resolveSearchProviders({ env: { TAVILY_API_KEY: "env-key" } });
    expect(got[0]?.id).toBe("tavily");
    expect(got.some((p) => p.id === "duckduckgo")).toBe(true);
  });

  it("an unknown pin resolves to nothing instead of silently auto-detecting", () => {
    expect(resolveSearchProviders({ provider: "brvae", keys: { brave: "k" }, env: {} })).toEqual([]);
  });
});

describe("the ladder", () => {
  it("tags the serving provider in the result", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ results: [{ title: "t", url: "https://x.com/a", snippet: "s" }] })));
    const out = JSON.parse(await runSearch({ query: "q", count: 5 }, { keys: { tavily: "k" }, env: {} }));
    expect(out.provider).toBe("tavily");
    expect(out.kind).toBe("results");
    expect(out.results[0]).toMatchObject({ title: "t", url: "https://x.com/a" });
    expect(out.externalContent).toMatchObject({ untrusted: true, source: "web_search" });
  });

  it("falls through to the next provider when one fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ message: "nope" }, 401)) // brave rejects the key
      .mockResolvedValueOnce(json({ results: [{ title: "t", url: "https://x.com/a" }] })); // tavily serves
    vi.stubGlobal("fetch", fetchMock);
    const out = JSON.parse(
      await runSearch({ query: "q", count: 5 }, { keys: { brave: "bad", tavily: "k" }, env: {} }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(out.provider).toBe("tavily");
  });

  it("reports the FIRST provider's error when every candidate fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json({ message: "denied" }, 401)),
    );
    await expect(runSearch({ query: "q", count: 5 }, { keys: { brave: "a", tavily: "b" }, env: {} })).rejects.toThrow(
      /brave/i,
    );
  });

  it("an explicit pin fails fast instead of substituting another provider", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ message: "denied" }, 401));
    vi.stubGlobal("fetch", fetchMock);
    await expect(runSearch({ query: "q", count: 5 }, { provider: "tavily", keys: { tavily: "k", brave: "x" }, env: {} })).rejects.toThrow(
      /tavily/i,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves repeats from the 15-minute cache", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ results: [{ title: "t", url: "https://x.com/a" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const cfg = { keys: { tavily: "k" }, env: {} };
    const first = JSON.parse(await runSearch({ query: "same query", count: 5 }, cfg));
    const second = JSON.parse(await runSearch({ query: "same query", count: 5 }, cfg));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.cached).toBeUndefined();
    expect(second.cached).toBe(true);
    expect(second.provider).toBe("tavily");
  });

  it("throws the setup error when the pin names no provider", async () => {
    await expect(
      runSearch({ query: "q", count: 5 }, { provider: "not-a-provider", env: {} }),
    ).rejects.toBeInstanceOf(WebSearchSetupError);
  });
});

describe("provider wiring", () => {
  /** Minimal response each provider's mapper accepts — one per backend. */
  const fixtures: Record<string, () => Response> = {
    brave: () => json({ web: { results: [{ title: "T", url: "https://a.com", description: "D", page_age: "2026-12-01" }] } }),
    minimax: () => json({ organic: [{ title: "T", url: "https://a.com", snippet: "S" }] }),
    gemini: () =>
      json({ candidates: [{ content: { parts: [{ text: "answer" }] }, groundingMetadata: { groundingChunks: [{ web: { uri: "https://a.com", title: "T" } }] } }] }),
    grok: () => json({ output: [{ type: "message", content: [{ type: "output_text", text: "answer" }] }], citations: ["https://a.com"] }),
    kimi: () => json({ search_results: [{ title: "T", url: "https://a.com", snippet: "S", date: "2026-12-01" }] }),
    perplexity: () => json({ results: [{ title: "T", url: "https://a.com", snippet: "S", date: "2026-12-01" }] }),
    firecrawl: () => json({ data: [{ url: "https://a.com", title: "T", description: "D" }] }),
    exa: () => json({ results: [{ title: "T", url: "https://a.com", highlights: ["H"], publishedDate: "2026-12-01" }] }),
    tavily: () => json({ results: [{ title: "T", url: "https://a.com", content: "C" }] }),
    parallel: () => json({ results: [{ url: "https://a.com", title: "T", excerpts: ["E"] }] }),
    deepseek: () => json({ results: [{ url: "https://a.com", title: "T", summary: "S", date: "2026-12-01" }] }),
    "firecrawl-free": () => json({ data: [{ url: "https://a.com", title: "T", description: "D" }] }),
    ollama: () => json({ results: [{ title: "T", url: "https://a.com", content: "C" }] }),
    searxng: () => json({ results: [{ title: "T", url: "https://a.com", content: "C" }] }),
    "parallel-free": () =>
      json({ result: { structuredContent: { results: [{ url: "https://a.com", title: "T" }] } } }),
    duckduckgo: () =>
      new Response(`<a class="result__a" href="https://a.com">T</a><a class="result__snippet" href="https://a.com">S</a>`, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  };

  const hosts: Record<string, string> = {
    brave: "api.search.brave.com",
    minimax: "api.minimax.io",
    gemini: "generativelanguage.googleapis.com",
    grok: "api.x.ai",
    kimi: "api.moonshot.ai",
    perplexity: "api.perplexity.ai",
    firecrawl: "api.firecrawl.dev",
    exa: "api.exa.ai",
    tavily: "api.tavily.com",
    parallel: "api.parallel.ai",
    deepseek: "api.deepseek.com",
    duckduckgo: "html.duckduckgo.com",
    "parallel-free": "search.parallel.ai",
    "firecrawl-free": "api.firecrawl.dev",
    ollama: "127.0.0.1:11434",
    searxng: "searx.local",
  };

  it.each(Object.keys(hosts))("%s hits its documented endpoint", async (id) => {
    const provider = SEARCH_PROVIDERS.find((p) => p.id === id);
    expect(provider, `missing provider ${id}`).toBeTruthy();
    const fixture = fixtures[id];
    expect(fixture, `missing fixture for ${id}`).toBeTruthy();
    // parallel-free does an MCP handshake first — both calls get the fixture.
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => fixture()));
    const payload = await provider!.search(
      { query: "q", count: 5 },
      // SearXNG and Ollama use the credential slot for a base URL.
      {
        key:
          id === "searxng"
            ? "http://searx.local:8888"
            : id === "ollama"
              ? "http://127.0.0.1:11434"
              : "test-key",
      },
    );
    const first = String(vi.mocked(fetch).mock.calls[0]?.[0] ?? "");
    expect(first).toContain(hosts[id]);
    expect(payload.kind === "results" ? payload.results.length : payload.content.length).toBeGreaterThan(0);
  });

  it("every provider is declared exactly once, in auto-detect order", () => {
    const ids = SEARCH_PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const orders = SEARCH_PROVIDERS.map((p) => p.autoDetectOrder);
    expect([...orders].sort((a, b) => a - b)).toEqual(orders);
    // Key-free providers must be excluded from auto-detect — that is what
    // keeps an unconfigured install off DuckDuckGo.
    expect(SEARCH_PROVIDERS.filter((p) => !p.requiresCredential).map((p) => p.id)).toEqual([
      "duckduckgo",
      "parallel-free",
      "firecrawl-free",
      "ollama",
    ]);
  });
});

describe("web_read", () => {
  it("fetches the URL directly and never goes through Jina", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("<html><head><title>Page</title></head><body><p>hello world</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const out = await (webReadTool().invoke as any)({ url: "https://example.com/a" });
    expect(String(fetchMock.mock.calls[0][0])).toContain("example.com");
    expect(fetchMock.mock.calls.flat().join(" ")).not.toContain("jina.ai");
    expect(out).toContain("URL: https://example.com/a");
    expect(out).toContain("hello world");
  });

  it("refuses internal addresses", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const out = await (webReadTool().invoke as any)({ url: "http://localhost:5173/secret" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(out).toMatch(/Read failed:.*blocked/i);
  });
});
