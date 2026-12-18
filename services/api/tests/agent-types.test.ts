import { describe, expect, it } from "vitest";
import { getAgentTypes, isValidAgentType } from "../agent-types.js";

describe("agent types", () => {
  it("reads the schema list — descriptions and the inputs each type needs", () => {
    const types = getAgentTypes();
    expect(types.map((t) => t.id)).toEqual([
      "screener",
      "equity-analyst",
      "macro-analyst",
      "sector-analyst",
      "portfolio-manager",
      "investor-clone",
    ]);
    expect(types.find((t) => t.id === "screener")!.description).toBe("Screen / filter stocks");
    // Every type declares what a run of it needs — that is what the New Run
    // form renders, so a type with no fields would render no form at all.
    for (const t of types) expect(t.inputs.length).toBeGreaterThan(0);
    expect(types.find((t) => t.id === "equity-analyst")!.inputs.map((i) => i.key)).toEqual(["entity", "focus"]);
    expect(types.find((t) => t.id === "screener")!.inputs.map((i) => i.kind)).toEqual(["select", "text"]);
    expect(isValidAgentType("investor-clone")).toBe(true);
    expect(isValidAgentType("crypto")).toBe(false);
    expect(isValidAgentType(undefined)).toBe(false);
  });
});
