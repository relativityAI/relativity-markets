import type { McpSource } from "@/db";
import tavilyLogo from "@/assets/tavily-color.svg";
import yahooLogo from "@/assets/yahoo_finance.png";
import nseLogo from "@/assets/nse_logo.png";
import duckduckgoLogo from "@/assets/duckduckgo.png";
import jinaLogo from "@/assets/jina.png";
import searxngLogo from "@/assets/searxng.svg";
import deepseekLogo from "@/assets/llm_deepseek.svg";
import grokLogo from "@/assets/llm_grok.svg";
import braveLogo from "@/assets/web_brave.svg";
import minimaxLogo from "@/assets/web_minimax.svg";
import geminiLogo from "@/assets/web_gemini.svg";
import kimiLogo from "@/assets/web_kimi.svg";
import perplexityLogo from "@/assets/web_perplexity.svg";
import ollamaLogo from "@/assets/web_ollama.svg";
import firecrawlLogo from "@/assets/web_firecrawl.png";
import exaLogo from "@/assets/web_exa.svg";
import parallelLogo from "@/assets/web_parallel.svg";

/** Server-name → logo (navbar chips, MCP rows and the Web Search drawer share
 *  one map). `yfinance` is the built-in market-data tool, not an MCP server —
 *  the navbar shows it alongside the probed ones. Every web-search provider
 *  id is keyed too, so the provider table renders the same mark everywhere. */
export const MCP_LOGOS: Record<string, string> = {
    // Web-search providers (services/harness/tools/web/providers.ts ids).
    brave: braveLogo,
    minimax: minimaxLogo,
    gemini: geminiLogo,
    grok: grokLogo,
    kimi: kimiLogo,
    perplexity: perplexityLogo,
    firecrawl: firecrawlLogo,
    "firecrawl-free": firecrawlLogo,
    exa: exaLogo,
    tavily: tavilyLogo,
    parallel: parallelLogo,
    "parallel-free": parallelLogo,
    deepseek: deepseekLogo,
    duckduckgo: duckduckgoLogo,
    ollama: ollamaLogo,
    searxng: searxngLogo,
    // Built-ins / legacy source ids.
    yfinance: yahooLogo,
    nse: nseLogo,
    jina: jinaLogo,
};

/** The one truth for a server chip: user intent × live probe. */
export type McpServerState = "disabled" | "active" | "down" | "needs-key" | "needs-auth";

export function mcpServerState(s: Pick<McpSource, "enabled" | "status">): McpServerState {
    if (!s.enabled) return "disabled";
    if (s.status === "up") return "active";
    if (s.status === "needs-key") return "needs-key";
    if (s.status === "needs-auth") return "needs-auth";
    return "down";
}

/** Dot color per state — the one palette so Settings, Run and navbar agree. */
export const MCP_STATE_DOT: Record<McpServerState, string> = {
    active: "var(--signal-positive)",
    down: "var(--signal-negative)",
    "needs-key": "#C49A6C",
    "needs-auth": "#C49A6C",
    disabled: "var(--ink-tertiary)",
};

export const MCP_STATE_LABEL: Record<McpServerState, string> = {
    active: "Active",
    down: "Down",
    "needs-key": "Needs key",
    "needs-auth": "Needs auth",
    disabled: "Disabled",
};

/**
 * Non-blocking hint: a required server switched off for this run.
 * Returns the warning text, or null when everything required is on.
 */
export function requiredIssue(sources: McpSource[], enabled: string[]): string | null {
    const off = sources.filter((s) => s.required && !enabled.includes(s.name));
    if (!off.length) return null;
    const names = off.map((s) => s.label).join(", ");
    return `${names} ${off.length > 1 ? "are" : "is"} off this run — the agent proceeds without ${off.length > 1 ? "them" : "it"}.`;
}
