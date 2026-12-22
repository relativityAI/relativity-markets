import { describe, expect, it } from "vitest";
import { verdictRamp } from "@/components/WatchlistPanel";

/** The radar's one ink follows the stock's mean verdict band: red (poor)
 *  → yellow (mixed) → green (strong), clamped at both ends. */
describe("verdictRamp", () => {
    it("runs red through yellow to green over the mean band", () => {
        expect(verdictRamp(0)).toBe("#ff1744");
        expect(verdictRamp(0.5)).toBe("#ffd740");
        expect(verdictRamp(1)).toBe("#00e676");
    });

    it("clamps outside 0…1 instead of wandering off the ramp", () => {
        expect(verdictRamp(-3)).toBe("#ff1744");
        expect(verdictRamp(4)).toBe("#00e676");
    });
});
