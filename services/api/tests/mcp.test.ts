import { describe, it, expect } from "vitest";
import { parseMcpPrefs, runMcpEntries, defaultMcpEnabled, mcpKeyContext } from "../mcp.js";
import type { McpSourceConfig } from "../../harness/tools/sources.js";

const configured: McpSourceConfig[] = [
  { name: "tradingview", urlEnv: "MCP_TRADINGVIEW_URL", required: false },
];
const prefs = (v: unknown) => ({ mcp_servers: JSON.stringify(v) });

describe("MCP prefs", () => {
  it("treats a missing or malformed value as no preferences", () => {
    expect(parseMcpPrefs(undefined)).toEqual([]);
    expect(parseMcpPrefs({ mcp_servers: "not json" })).toEqual([]);
    expect(parseMcpPrefs({ mcp_servers: "{}" })).toEqual([]);
  });

  it("appends user-added servers without letting them shadow a configured one", () => {
    const entries = runMcpEntries(
      configured,
      prefs([
        { name: "tradingview", url: "http://elsewhere/mcp", custom: true },
        { name: "notes", url: "https://example.com/mcp", custom: true },
        { name: "no-url", custom: true },
      ]),
    );
    expect(entries.map((e) => e.name)).toEqual(["tradingview", "notes"]);
    expect(entries[0].url).toBeUndefined();
    expect(entries[1]).toMatchObject({ name: "notes", url: "https://example.com/mcp", required: false });
  });

  it("drops disabled servers from the default allowlist, and only then", () => {
    expect(defaultMcpEnabled(configured, {})).toBeUndefined();
    expect(defaultMcpEnabled(configured, prefs([{ name: "tradingview" }]))).toBeUndefined();
    const off = prefs([
      { name: "tradingview", enabled: false },
      { name: "notes", url: "https://example.com/mcp", custom: true, enabled: false },
    ]);
    const entries = runMcpEntries(configured, off);
    expect(defaultMcpEnabled(entries, off)).toEqual([]);
    // Everything preconfigured off → only the user's own server is left.
    expect(defaultMcpEnabled(entries, prefs([{ name: "tradingview", enabled: false }, { name: "notes", url: "https://x/mcp", custom: true }]))).toEqual(["notes"]);
  });
});

describe("MCP credentials", () => {
  it("binds a stored custom key as the connection's keyFrom", () => {
    const entries = runMcpEntries(
      configured,
      prefs([{ name: "notes", url: "https://example.com/mcp", custom: true, keyName: "mcpkey_notes" }]),
    );
    expect(entries[1]).toMatchObject({ name: "notes", keyFrom: "mcpkey_notes" });
    // No stored key → no credential bound.
    const bare = runMcpEntries(configured, prefs([{ name: "bare", url: "https://x/mcp", custom: true }]));
    expect(bare[1].keyFrom).toBeUndefined();
  });

  it("builds the run context from keyFrom → the llm_keys entry of the same name", () => {
    const entries = runMcpEntries(
      configured,
      prefs([{ name: "notes", url: "https://example.com/mcp", custom: true, keyName: "mcpkey_notes" }]),
    );
    expect(mcpKeyContext(entries, { mcpkey_notes: "secret" })).toEqual({ mcpkey_notes: "secret" });
    // Stored key removed → the ctx field is present but empty (skip, not keyless connect).
    expect(mcpKeyContext(entries, {}).mcpkey_notes).toBeUndefined();
    // No keyFrom → nothing bound, regardless of keys lying around.
    expect(mcpKeyContext(configured, { mcpkey_notes: "secret" })).toEqual({});
  });
});
