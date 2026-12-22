import { describe, it, expect } from "vitest";
import { KeyPool } from "../keypool.js";
import { DEFAULT_DAILY_REQUESTS } from "../config.js";

describe("default model with no keys", () => {
  it("has no default model because nothing is runnable", () => {
    const pool = new KeyPool({
      serverKeys: {},
      dailyCaps: DEFAULT_DAILY_REQUESTS,
    });
    expect(pool.getDefaultModel({})).toBe("");
  });
});

describe("custom keyless providers (Ollama-style)", () => {
  it("scores into the default model instead of NaN-ing out to \"\"", () => {
    // No daily cap exists for custom providers — providerQuota must not return
    // NaN (it poisoned every score and getDefaultModel returned "").
    const pool = new KeyPool({ serverKeys: {}, dailyCaps: DEFAULT_DAILY_REQUESTS });
    const keys = {
      __custom: JSON.stringify([
        { id: "mygw", name: "GW", baseURL: "http://localhost:11434/v1", models: ["hf.co/org/repo:Q4_K_M", "llama3.2"] },
      ]),
    };
    // Model ids containing "/" route back to the custom provider (first
    // segment only), not to a phantom "hf.co" provider.
    expect(pool.getDefaultModel(keys)).toBe("mygw/hf.co/org/repo:Q4_K_M");
  });
});
