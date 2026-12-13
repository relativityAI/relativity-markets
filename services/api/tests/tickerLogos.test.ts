import { describe, it, expect } from "vitest";
import { isNseSymbol } from "../discovery.js";
import { tickerLogoUrl, tickerLogoDataUri } from "../tickerLogos.js";

// dharun's exact "not found" payload: blue square + <text>NO</text>.
const PLACEHOLDER = '<svg viewBox="0 0 18 18"><path fill="#2248ff"/><text x="9" y="9">NO</text></svg>';
const REAL_LOGO = '<svg viewBox="0 0 18 18"><path fill="#2248ff"/><path d="M0 0h18v18H0z"/></svg>';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function withFetch(handler: (url: string) => Response | null, fn: () => Promise<void>): Promise<void> {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) =>
    handler(String(input)) ?? new Response("nope", { status: 404 })) as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = orig;
  });
}

const ok = (body: string, type: string) =>
  new Response(body, { status: 200, headers: { "content-type": type } });

describe("logo source fallback", () => {
  it("returns the first source that actually serves the image", async () => {
    expect(isNseSymbol("RELIANCE")).toBe(true);
    expect(isNseSymbol("NVDA")).toBe(false);

    await withFetch(() => ok(REAL_LOGO, "image/svg+xml"), async () => {
      expect(await tickerLogoUrl("NVDA")).toBe("https://logoapi.sh/ticker/NVDA.svg");
      expect(await tickerLogoUrl("BRK.B")).toBe("https://logoapi.sh/ticker/BRK.B.svg");
      // logoapi.sh carries most NSE names, so it wins there too.
      expect(await tickerLogoUrl("RELIANCE")).toBe("https://logoapi.sh/ticker/RELIANCE.svg");
      expect(await tickerLogoUrl("RELIANCE.NS")).toBe("https://logoapi.sh/ticker/RELIANCE.svg");
      expect(await tickerLogoUrl("")).toBe(null);
    });
  });

  it("falls through to the next host when the first misses", async () => {
    await withFetch(
      (url) =>
        url.includes("logoapi")
          ? null // honest 404
          : url.includes("financialmodelingprep")
            ? ok(PNG.toString("binary"), "image/png")
            : ok(REAL_LOGO, "image/svg+xml"),
      async () => {
        expect(await tickerLogoUrl("TDPOWERSYS")).toBe(
          "https://images.financialmodelingprep.com/symbol/TDPOWERSYS.NS.png",
        );
        expect(await tickerLogoUrl("NVDA")).toBe(
          "https://images.financialmodelingprep.com/symbol/NVDA.png",
        );
      },
    );
  });

  it("treats dharun's initials placeholder as a miss", async () => {
    await withFetch(
      (url) => (url.includes("dharun") ? ok(PLACEHOLDER, "image/svg+xml") : null),
      async () => {
        expect(await tickerLogoUrl("RELIANCE")).toBe(null);
        expect(await tickerLogoDataUri("RELIANCE")).toBe(null);
      },
    );
  });

  it("rotates the source order for ?alt=1", async () => {
    await withFetch(
      (url) => (url.includes("financialmodelingprep") ? ok(PNG.toString("binary"), "image/png") : null),
      async () => {
        expect(await tickerLogoUrl("NVDA", true)).toBe("https://images.financialmodelingprep.com/symbol/NVDA.png");
      },
    );
  });
});

describe("pdf data uri", () => {
  it("embeds the .png variant as a data URI", async () => {
    const urls: string[] = [];
    await withFetch((url) => {
      urls.push(url);
      return url.endsWith(".png") ? ok(PNG.toString("binary"), "image/png") : ok(REAL_LOGO, "image/svg+xml");
    }, async () => {
      const uri = await tickerLogoDataUri("NVDA");
      expect(uri).toMatch(/^data:image\/png;base64,/);
      expect(urls).toEqual([
        "https://logoapi.sh/ticker/NVDA.svg",
        "https://logoapi.sh/ticker/NVDA.png",
      ]);
    });
  });
});
