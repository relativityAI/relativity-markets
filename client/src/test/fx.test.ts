import { describe, it, expect, vi } from "vitest";
import { loadFx, usdInrAt, convert, fxReady, FX_SOURCE_URL } from "@/lib/portfolio/fx";

/** Frankfurter v2 shape, with a weekend gap (12-12..12-14) to prove the fill. */
const SERIES = [
  { date: "2026-12-10", base: "USD", quote: "INR", rate: 90 },
  { date: "2026-12-11", base: "USD", quote: "INR", rate: 91 },
  { date: "2026-12-15", base: "USD", quote: "INR", rate: 92 },
];

describe("fx (frankfurter)", () => {
  it("loads once, forward-fills gaps, converts both ways", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => SERIES })),
    );
    expect(fxReady()).toBe(false);
    await loadFx();
    expect(fxReady()).toBe(true);

    expect(usdInrAt("2026-12-11")).toBe(91);
    // Saturday inside the gap carries Friday's rate.
    expect(usdInrAt("2026-12-13")).toBe(91);
    expect(usdInrAt("2026-12-15")).toBe(92);
    // Before the series starts: anchors at the first known rate (never a
    // wrong-unit raw number, never the newest rate for an old date).
    expect(usdInrAt("2026-12-01")).toBe(90);

    expect(convert(100, "USD", "INR", "2026-12-11")).toBeCloseTo(9100, 6);
    expect(convert(9100, "INR", "USD", "2026-12-11")).toBeCloseTo(100, 6);
    expect(convert(50, "USD", "USD", "2026-12-11")).toBe(50); // same ccy: untouched
    expect(convert(50, "INR", "INR", "2026-12-11")).toBe(50);

    expect(FX_SOURCE_URL).toBe("https://frankfurter.dev/");
    // One fetch only — a second load is a no-op.
    expect(fetch).toHaveBeenCalledTimes(1);
    await loadFx();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
