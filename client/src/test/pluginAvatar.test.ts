import { describe, it, expect } from "vitest";
import { pluginAvatarSvg, pluginSeed } from "@/lib/pluginIdentity";

// The list rows fall back to `system_prompt` as the avatar seed — a whole
// prompt, far past DiceBear's 1024-char seed cap (OptionsValidationError
// crashed the route outright).
const LONG_PROMPT = "You are a rigorous equity research analyst. ".repeat(60);

describe("pluginAvatarSvg", () => {
    it("renders a seed longer than DiceBear's 1024-char cap without throwing", () => {
        expect(LONG_PROMPT.length).toBeGreaterThan(1024);
        const svg = pluginAvatarSvg(LONG_PROMPT);
        expect(svg).toContain("<svg");
    });

    it("is deterministic for the same long seed", () => {
        expect(pluginAvatarSvg(LONG_PROMPT)).toBe(pluginAvatarSvg(LONG_PROMPT));
    });

    it("keeps short seeds verbatim", () => {
        expect(pluginAvatarSvg("my-plugin")).toContain("<svg");
        // Deterministic per seed: two different seeds still differ.
        expect(pluginAvatarSvg("my-plugin")).not.toBe(pluginAvatarSvg("other-plugin"));
    });

    it("pluginSeed falls back cleanly", () => {
        expect(pluginSeed(null)).toBe("plugin");
        expect(pluginSeed("  ")).toBe("plugin");
        expect(pluginSeed({ name: "Foo" })).toBe("Foo");
    });
});
