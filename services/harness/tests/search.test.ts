import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDdgLiteResults, parseDdgResults, tavilyHeaders, webReadTool, webSearchTool } from "../tools/search.js";

const html = `
  <div>
    <a rel="nofollow" class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=abc">Ex &amp; A</a>
    <a class="result__snippet" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=abc">first <b>snippet</b></a>
    <a rel="nofollow" class="result__a" href="https://example.com/b">Second</a>
    <a class="result__snippet" href="https://example.com/b">second snippet &amp; more</a>
  </div>`;

describe("DuckDuckGo free search", () => {
  it("parses results: unwraps uddg redirects, decodes entities, pairs snippets", () => {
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

describe("web tool dispatch — key → Tavily, no key → free lanes", () => {
  afterEach(() => vi.restoreAllMocks());

  it("search hits DuckDuckGo without a key, Tavily with one", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("<a class=\"result__a\" href=\"https://x.com/a\">t</a>", { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ title: "t", url: "u", content: "c", score: 1 }] }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const free = await (webSearchTool().invoke as any)({ query: "q", max_results: 5 });
    expect(fetchMock.mock.calls[0][0]).toContain("duckduckgo.com");
    expect(JSON.parse(free).results[0].url).toBe("https://x.com/a");

    await (webSearchTool("tvly-1").invoke as any)({ query: "q", max_results: 5 });
    expect(fetchMock.mock.calls[1][0]).toContain("tavily.com");
  });

  it("read hits Jina without a key, Tavily with one", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("Title: X\n\nMarkdown Content: hello", { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ url: "u", raw_content: "c" }] }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const free = await (webReadTool().invoke as any)({ url: "https://example.com" });
    expect(fetchMock.mock.calls[0][0]).toContain("r.jina.ai");
    expect(free).toContain("Markdown Content: hello");

    await (webReadTool("tvly-1").invoke as any)({ url: "https://example.com" });
    expect(fetchMock.mock.calls[1][0]).toContain("tavily.com");
  });
});

describe("Tavily auth", () => {
  it("Bearer with a key, trimmed", () => {
    expect(tavilyHeaders("  tvly-1  ")).toEqual({
      "content-type": "application/json",
      authorization: "Bearer tvly-1",
    });
  });

  it("exposes the expected tool names", () => {
    expect(webSearchTool().name).toBe("web_search");
    expect(webReadTool().name).toBe("web_read");
  });
});
