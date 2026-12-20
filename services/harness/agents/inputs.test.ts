import { describe, expect, it } from "vitest";
import { RUN_INPUT_ERROR, formatRunInputs, getAgentInputs, validateRunInputs } from "./schema.js";

describe("agent type inputs", () => {
  it("keeps only the type's own keys and rejects a missing requirement", () => {
    expect(validateRunInputs("macro-analyst", { region: " India ", topic: "rates", junk: "x" })).toEqual({
      region: "India",
      topic: "rates",
    });

    // The screener asks for nothing: its market and criteria are both optional.
    expect(validateRunInputs("screener", { market: "NSE" })).toEqual({ market: "NSE" });
    expect(validateRunInputs("screener", {})).toEqual({});

    expect(() => validateRunInputs("screener", { criteria: "ROE > 15%", market: "ASX" })).toThrow(/must be one of/);

    // A required field still rejects when it is missing — portfolio keeps its own.
    let err: any;
    try {
      validateRunInputs("portfolio-manager", { objective: "income" });
    } catch (e) {
      err = e;
    }
    expect(err?.code).toBe(RUN_INPUT_ERROR);
    expect(err?.message).toMatch(/Portfolio is required/);

    // An unknown type declares no inputs, so nothing is required of it.
    expect(getAgentInputs("crypto")).toEqual([]);
    expect(validateRunInputs("crypto", { whatever: 1 })).toBeNull();
  });

  it("formats the inputs as the run prompt's block", () => {
    expect(formatRunInputs("screener", { market: "NSE", criteria: "ROE > 15%" })).toBe(
      "\n\nRun inputs:\n- Market: NSE\n- Screen criteria: ROE > 15%",
    );
    // The entity rides `symbol`, so it is never spelled out here.
    expect(formatRunInputs("equity-analyst", { focus: "margins" })).toBe("\n\nRun inputs:\n- Focus: margins");
    expect(formatRunInputs("equity-analyst", null)).toBe("");
    expect(formatRunInputs("equity-analyst", {})).toBe("");
  });
});
