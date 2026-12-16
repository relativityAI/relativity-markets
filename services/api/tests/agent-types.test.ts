import { describe, expect, it } from "vitest";
import { getAgentTypes, isValidAgentType } from "../agent-types.js";

describe("agent types", () => {
  it("reads the schema list and validates membership", () => {
    expect(getAgentTypes()).toEqual([
      { id: "screener", description: "Screen / filter stocks" },
      { id: "equity-analyst", description: "Analyses publicly traded companies" },
      { id: "macro-analyst", description: "Studies economies, interest rates and global markets" },
      { id: "sector-analyst", description: "Specialises in a particular industry" },
      { id: "portfolio-manager", description: "Portfolio constructions, allocation, rebalancing" },
      { id: "investor-clone", description: "Modelled after famous investors" },
    ]);
    expect(isValidAgentType("investor-clone")).toBe(true);
    expect(isValidAgentType("crypto")).toBe(false);
    expect(isValidAgentType(undefined)).toBe(false);
  });
});
