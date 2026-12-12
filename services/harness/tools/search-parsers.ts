/**
 * DuckDuckGo HTML parsers — the two key-free result-page layouts.
 *
 * Split out of the old search.ts so the DDG provider can use them without
 * dragging the tool wrappers along. Kept verbatim: they are the one part of
 * the previous implementation that was tested and correct.
 */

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
