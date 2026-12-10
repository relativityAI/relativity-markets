/**
 * Company names in the dataset carry their legal tails ("… Common Stock",
 * "… Class C", depositary and par-value clauses). Lists and peer tiles show
 * the name a person would say out loud; the ticker beside it keeps the rest.
 */
import { describe, it, expect } from "vitest";
import { shortCompanyName } from "@/lib/utils";

describe("shortCompanyName", () => {
  it("drops the US listing tails", () => {
    expect(shortCompanyName("Apple Inc. Common Stock")).toBe("Apple Inc.");
    expect(shortCompanyName("Dell Technologies Inc. Class C Common Stock")).toBe("Dell Technologies Inc.");
    expect(shortCompanyName("Everpure Inc. Class A common stock")).toBe("Everpure Inc.");
  });

  it("drops depositary, voting-share and par-value clauses", () => {
    expect(shortCompanyName("Zepp Health Corporation American depositary shares each representing sixteen Class A ordinary shares")).toBe("Zepp Health Corporation");
    expect(shortCompanyName("Xanadu Quantum Technologies Limited Class B Subordinate Voting Shares")).toBe("Xanadu Quantum Technologies Limited");
    expect(shortCompanyName("Omnicell Inc. Common Stock ($0.001 par value)")).toBe("Omnicell Inc.");
  });

  it("keeps a name that is already short, and never returns empty", () => {
    expect(shortCompanyName("Infosys Limited")).toBe("Infosys Limited");
    expect(shortCompanyName("", "TCS")).toBe("TCS");
  });
});
