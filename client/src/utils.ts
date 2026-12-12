export function formatSeconds(s: number): string {
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ${m % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Web-search provider key names — must match `keyName` on every entry in
 *  services/harness/tools/web/providers.ts (the server is the source of
 *  truth; GET /web/providers returns the live list for the navbar). A search
 *  key is not a model key: storing one must not silence the "add an LLM key"
 *  setup nag. `mcpkey_*` is the same story for custom MCP credentials. */
const SEARCH_KEY_NAMES = new Set([
    "brave", "minimax", "gemini", "grok", "kimi", "perplexity", "firecrawl",
    "exa", "tavily", "parallel", "deepseek", "duckduckgo", "parallel-free",
    "firecrawl-free", "ollama", "searxng",
]);

export function hasRequiredKeys(settings: { llm_keys?: Record<string, string> }): { hasLlm: boolean } {
    const keys = settings.llm_keys || {};
    const hasLlm = Object.entries(keys).some(
        ([name, value]) => Boolean(value) && !SEARCH_KEY_NAMES.has(name) && !name.startsWith("mcpkey_"),
    );
    return { hasLlm };
}

export function agentDisplayName(raw: string | undefined, agents: any[]): string {
    if (!raw) return "";
    const hit = agents.find((a) => a.name === raw || a._id === raw || a.id === raw);
    return hit?.name || raw;
}
