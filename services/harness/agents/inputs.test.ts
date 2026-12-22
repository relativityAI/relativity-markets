import { describe, expect, it } from "vitest";
import { RUN_INPUT_ERROR, formatRunInputs, getAgentInputs, validateRunInputs } from "./schema.js";

describe("agent type inputs", () => {
  it("keeps only the type's own keys and rejects a missing requirement", () => {
    expect(validateRunInputs("macro-analyst", { region: " India ", topic: "rates", junk: "x" })).toEqual({
      region: "India",
      topic: "rates",
    });

    // The screener's universe is an entity — it rides `symbol`, never inputs —
    // so only its optional criteria field survives validation.
    expect(validateRunInputs("screener", { criteria: "ROE > 15%" })).toEqual({ criteria: "ROE > 15%" });
    expect(validateRunInputs("screener", {})).toEqual({});
    expect(validateRunInputs("screener", { market: "NSE" })).toEqual({});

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
    // The screener's universe rides `symbol`, so only its criteria is spelled out.
    expect(formatRunInputs("screener", { criteria: "ROE > 15%" })).toBe(
      "\n\nRun inputs:\n- Screen criteria: ROE > 15%",
    );
    // The entity rides `symbol`, so it is never spelled out here.
    expect(formatRunInputs("equity-analyst", { focus: "margins" })).toBe("\n\nRun inputs:\n- Focus: margins");
    expect(formatRunInputs("equity-analyst", null)).toBe("");
    expect(formatRunInputs("equity-analyst", {})).toBe("");
  });
});
