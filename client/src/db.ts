import axios from "axios";
import { supabase, SUPABASE_AUTH } from "@/lib/supabase";
import { fetchFeed } from "@/lib/feed";
import { cachedJson } from "@/lib/marketCache";
import type { ReportDocument } from "@/lib/reportContract";
import type { TraceEvent } from "@/lib/traceTypes";
import type { PortfolioData } from "@/lib/portfolio/types";

export const API_BASE = import.meta.env.VITE_RELATIVITY_API || "/api";

// Attach the Supabase auth token only in cloud mode — keys are stored server-side.
axios.interceptors.request.use(async (config) => {
    if (!SUPABASE_AUTH) return config; // local mode: server treats the request as the default user
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
});

/** A cron job (cron_jobs table): a payload (agentTurn | command) on a
 *  schedule (at | every | cron). `state` is the persisted scheduler state:
 *  next run, run reservation, last outcome and the failure streak the
 *  backoff ladder reads. */
export interface CronJobRow {
    id: string;
    user_id: string;
    enabled: boolean;
    schedule: ScheduleSpec;
    payload: PayloadSpec;
    state: {
        nextRunAtMs: number | null;
        runningAtMs: number | null;
        lastRunAtMs: number | null;
        lastRunId: string | null;
        lastStatus: string | null;
        lastError: string | null;
        lastDurationMs: number | null;
        consecutiveErrors: number;
    };
    created_at: string;
}

export type ScheduleSpec =
    | { kind: "at"; atMs: number }
    | { kind: "every"; intervalMs: number }
    | { kind: "cron"; expression: string; timezone?: string };

export type PayloadSpec =
    | {
          kind: "agentTurn";
          symbol: string;
          share_name?: string;
          source: string;
          plugin_ids?: string[];
          skills?: string[];
          model?: string | null;
          system_prompt?: string | null;
          max_steps?: number | null;
          /** Per-run MCP allowlist (server names), same as a single run. */
          mcp_enabled?: string[];
          /** Agent card this schedule rides — absent = the built-in default. */
          agent_id?: string;
          /** The agent type's own inputs (a portfolio run carries the
           *  portfolio id here). */
          inputs?: Record<string, string>;
      }
    | { kind: "command"; command: string; timeoutMs?: number }
    /** One fire = one batch run over a whole watchlist (stock × linked agent). */
    | { kind: "watchlistBatch"; watchlist_id: string; agent_ids?: string[] };

const LABEL_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function labelOrdinal(n: number): string {
    const s = ["th", "st", "nd", "rd"];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** How a schedule reads on a badge: "Once · Dec 1, 9:00 AM", "Every 30 min",
 *  "Daily at 9:00 AM" — plain cron shapes humanized, anything else verbatim. */
export function scheduleLabel(schedule: ScheduleSpec): string {
    if (schedule.kind === "at") {
        const d = new Date(schedule.atMs);
        return `Once · ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
    }
    if (schedule.kind === "every") {
        const ms = schedule.intervalMs;
        if (ms % 86_400_000 === 0) return `Every ${ms / 86_400_000} day${ms > 86_400_000 ? "s" : ""}`;
        if (ms % 3_600_000 === 0) return `Every ${ms / 3_600_000} hour${ms > 3_600_000 ? "s" : ""}`;
        if (ms % 60_000 === 0) return `Every ${ms / 60_000} min`;
        return `Every ${Math.round(ms / 1000)} s`;
    }
    const parts = schedule.expression.trim().split(/\s+/);
    const [min, hour, dom, mon, dow] = parts;
    const hh = Number(hour);
    const mm = Number(min);
    const time =
        parts.length === 5 && Number.isInteger(hh) && Number.isInteger(mm) && hh >= 0 && hh < 24 && mm >= 0 && mm < 60
            ? `${hh % 12 || 12}:${String(mm).padStart(2, "0")} ${hh >= 12 ? "PM" : "AM"}`
            : null;
    if (time && dom === "*" && mon === "*" && dow === "*") return `Daily at ${time}`;
    if (time && dom === "*" && mon === "*" && /^\d$/.test(dow)) return `Weekly (${LABEL_WEEKDAYS[Number(dow)]}) at ${time}`;
    // Ranges and lists: "1-5" (the weekday preset), "1,3", "0-2"… — the
    // shapes the friendly presets compile into, spelled out in words.
    if (time && dom === "*" && mon === "*" && /^[\d,-]+$/.test(dow)) {
        const days = [
            ...new Set(
                dow.split(",").flatMap((part) => {
                    const [a, b] = part.split("-").map(Number);
                    return Number.isFinite(b) ? Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i) : [a];
                }),
            ),
        ]
            .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
            .sort((x, y) => x - y);
        if (days.length === 7) return `Daily at ${time}`;
        if (days.join(",") === "1,2,3,4,5") return `Every weekday at ${time}`;
        if (days.length) return `${days.map((d) => LABEL_WEEKDAYS[d]).join(", ")} at ${time}`;
    }
    if (time && /^\d+$/.test(dom) && mon === "*" && dow === "*") return `Monthly on the ${labelOrdinal(Number(dom))} at ${time}`;
    return schedule.expression;
}

/** Tool, type and agent ids read as prose: `quoteSummary` → "Quote summary",
 *  `warren-buffett` → "Warren buffett". Shared by every surface that has to
 *  spell an id out loud. */
export function humanize(value: string): string {
    return value
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[_-]+/g, " ")
        .replace(/^./, (c) => c.toUpperCase());
}

/** The name a schedule row shows: agent turns name their stock, commands
 *  name themselves, watchlist batches read as what they are. */
export function payloadName(payload: PayloadSpec): string {
    if (payload.kind === "agentTurn") return payload.share_name || payload.symbol;
    if (payload.kind === "watchlistBatch") return "Watchlist batch";
    return payload.command;
}

/** A named watchlist and its watched symbols (persisted in SQLite). */
export interface WatchlistItem {
    symbol: string;
    source?: string;
    name?: string;
}

export interface WatchlistRow {
    id: string;
    user_id: string;
    name: string;
    items: WatchlistItem[];
    created_at: string;
    updated_at: string;
}

/** The local API restarts under `tsx watch`; a write in that window should
 *  retry briefly instead of reporting a lost change. */
async function retryWatchlistWrite<T>(write: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await write();
        } catch (e: any) {
            const status = e?.response?.status;
            const retryable = !status || status >= 500 || status === 429;
            if (!retryable || attempt >= 2) throw e;
            await new Promise((resolve) => setTimeout(resolve, 600));
        }
    }
}

/** Watchlists — persisted per user, CRUD via /watchlists. */
export const WatchlistService = {
    async list(): Promise<WatchlistRow[]> {
        const response = await axios.get(`${API_BASE}/watchlists`);
        return response.data as WatchlistRow[];
    },

    async create(name: string, items: WatchlistItem[] = []): Promise<WatchlistRow> {
        return retryWatchlistWrite(async () => {
            const response = await axios.post(`${API_BASE}/watchlists`, { name, items });
            return response.data as WatchlistRow;
        });
    },

    async update(id: string, patch: { name?: string; items?: WatchlistItem[] }): Promise<WatchlistRow> {
        return retryWatchlistWrite(async () => {
            const response = await axios.put(`${API_BASE}/watchlists/${encodeURIComponent(id)}`, patch);
            return response.data as WatchlistRow;
        });
    },

    async delete(id: string): Promise<void> {
        await retryWatchlistWrite(async () => {
            await axios.delete(`${API_BASE}/watchlists/${encodeURIComponent(id)}`);
        });
    },
};

/** Watchlist agents (linked global cards) + batch runs — CRUD for the
 *  per-list "run every agent on every stock" feature. */
export const WatchlistBatchService = {
    async agents(id: string): Promise<AgentCardSummary[]> {
        const response = await axios.get(`${API_BASE}/watchlists/${encodeURIComponent(id)}/agents`);
        return response.data;
    },

    async linkAgent(id: string, agentId: string): Promise<{ ok: boolean }> {
        const response = await axios.post(`${API_BASE}/watchlists/${encodeURIComponent(id)}/agents`, { agent_id: agentId });
        return response.data;
    },

    async unlinkAgent(id: string, agentId: string): Promise<{ ok: boolean }> {
        const response = await axios.delete(
            `${API_BASE}/watchlists/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}`,
        );
        return response.data;
    },

    /** Fan out stock × agent — returns 202 with the batch id. */
    async start(id: string, agentIds?: string[]): Promise<{ id: string; total: number }> {
        const response = await axios.post(`${API_BASE}/watchlists/${encodeURIComponent(id)}/batch-runs`, {
            ...(agentIds?.length ? { agent_ids: agentIds } : {}),
        });
        return response.data;
    },
};

/** A portfolio row — one JSON payload (`data`) per row, like WatchlistRow. */
export interface PortfolioRow {
    id: string;
    user_id: string;
    name: string;
    data: PortfolioData;
    created_at: string;
    updated_at: string;
}

/** Portfolios — persisted per user, CRUD via /portfolios. The server seeds
 *  "My Portfolio" on first list; saves are full-payload replaces (the
 *  Watchlist's retry window covers local API restarts the same way). */
export const PortfolioService = {
    async list(): Promise<PortfolioRow[]> {
        const response = await axios.get(`${API_BASE}/portfolios`);
        return response.data as PortfolioRow[];
    },

    async create(name: string, data: PortfolioData): Promise<PortfolioRow> {
        return retryWatchlistWrite(async () => {
            const response = await axios.post(`${API_BASE}/portfolios`, { name, data });
            return response.data as PortfolioRow;
        });
    },

    async update(id: string, patch: { name?: string; data?: PortfolioData }): Promise<PortfolioRow> {
        return retryWatchlistWrite(async () => {
            const response = await axios.put(`${API_BASE}/portfolios/${encodeURIComponent(id)}`, patch);
            return response.data as PortfolioRow;
        });
    },

    async delete(id: string): Promise<void> {
        await retryWatchlistWrite(async () => {
            await axios.delete(`${API_BASE}/portfolios/${encodeURIComponent(id)}`);
        });
    },
};

/**
 * Plugin service — plugins are directories on disk; these endpoints carry
 * their metadata (editable for custom plugins) and their files.
 */
export interface PluginSource {
    label: string;
    url: string;
}

export interface PluginSummary {
    id: string;
    name: string;
    display_name: string;
    description: string;
    origin: "relativity" | "custom" | "hub";
    verified: 0 | 1;
    listed_date: string | null;
    version: string | null;
    version_date: string | null;
    license: string | null;
    safety: string | null;
    sources: PluginSource[];
    categories: string[];
    developer_url: string | null;
    install_source: string | null;
    /** Optional ISO-2 country the plugin targets (""/null = all countries). */
    country: string | null;
    /** Custom avatar image URL (""/null = the generated avatar). */
    avatar: string | null;
    /** Which run-form category this plugin serves: "equity" | "industry" (null = any). */
    agent_category: string | null;
    skill_count: number;
    created_at?: string | null;
    updated_at?: string | null;
}

export interface PluginDetail extends PluginSummary {
    skills: SkillSummary[];
}

/** The library table: one row per skill with its owning plugin denormalized. */
/** Hub sync status (GET /hub) — cache age + last failure for the badge. */
export interface HubState {
    generatedAt: string | null;
    syncedAt: string | null;
    skills: number;
    error: string | null;
}

export interface PluginSkillRow {
    id: string;
    name: string;
    description: string;
    category: string;
    /** Upstream file URL for this skill (GitHub blob link), when the plugin has one. */
    source_url: string | null;
    plugin: Pick<
        PluginSummary,
        "id" | "display_name" | "origin" | "verified" | "country" | "avatar" | "version_date" | "sources" | "install_source"
    > & { updated_at?: string | null };
}

/** One MCP server for the New Run toggles and the Settings MCP list. */
export interface McpSource {
    name: string;
    label: string;
    required: boolean;
    /** Resolved url; blank when the config points at an unset env var. */
    url: string;
    /** Env var the url lives in ("" for literal and user-added urls). */
    urlEnv: string;
    /** Off in Settings → the run's toolbox skips it. */
    enabled: boolean;
    /** True when the user added it in Settings. */
    custom: boolean;
    /** Tool names the run will see (live probe narrowed by the allow-list). */
    tools: string[];
    /** Live probe: up | down (unreachable) | needs-key | needs-auth | no-url. */    status: "up" | "down" | "needs-key" | "needs-auth" | "no-url";
    error?: string | null;
    /** Epoch ms of the last probe. */
    lastChecked?: number | null;
    /** llm_keys name holding this server's API key (null = keyless server). */
    keyName?: string | null;
    /** Whether that stored key is set. */
    hasKey?: boolean;
}

/** GET /mcp-sources — the catalog of servers a run can reach. */
export interface McpCatalog {
    servers: McpSource[];
}

export const PluginService = {
    async list(): Promise<PluginSummary[]> {
        const response = await axios.get(`${API_BASE}/plugins`);
        return response.data;
    },

    /** Every skill of every plugin, denormalized (the library table). */
    async listSkills(): Promise<PluginSkillRow[]> {
        const response = await axios.get(`${API_BASE}/plugins/skills`);
        return response.data;
    },

    /** Hub sync status — staleness badge only; skills always serve from cache. */
    async hub(): Promise<HubState> {
        const response = await axios.get(`${API_BASE}/hub`);
        return response.data;
    },

    async read(id: string): Promise<PluginDetail> {
        const response = await axios.get(`${API_BASE}/plugins/${encodeURIComponent(id)}`);
        return response.data;
    },

    /** Metadata edit — the API rejects Relativity (read-only) plugins. */
    async updateMeta(id: string, meta: Partial<Omit<PluginSummary, "id" | "origin" | "skill_count">>): Promise<PluginSummary> {
        const response = await axios.put(`${API_BASE}/plugins/${encodeURIComponent(id)}`, { meta });
        return response.data;
    },

    async remove(id: string): Promise<{ deleted: boolean }> {
        const response = await axios.delete(`${API_BASE}/plugins/${encodeURIComponent(id)}`);
        return response.data;
    },

    /** Paths only — the file tree. Contents load one at a time via readFile:
     *  a big plugin is thousands of files, and shipping them all made the
     *  knowledge page wait on tens of megabytes before drawing anything. */
    async readTree(id: string): Promise<{ paths: string[]; skipped: string[] }> {
        const response = await axios.get(`${API_BASE}/plugins/${encodeURIComponent(id)}/files`, { params: { tree: 1 } });
        return response.data;
    },

    /** One file's content; null when the path no longer exists. */
    async readFile(id: string, path: string): Promise<string | null> {
        try {
            const response = await axios.get(`${API_BASE}/plugins/${encodeURIComponent(id)}/files`, { params: { path } });
            const files = response.data?.files as Record<string, string> | undefined;
            return files?.[path] ?? null;
        } catch (e) {
            if (axios.isAxiosError(e) && e.response?.status === 404) return null;
            throw e;
        }
    },

    /** Merge-write files into a custom plugin; `deleted` removes paths.
     *  Resolves with just the paths that were written. */
    async writeFiles(id: string, files: Record<string, string>, deleted: string[] = []): Promise<{ files: Record<string, string>; skipped: string[] }> {
        const response = await axios.put(`${API_BASE}/plugins/${encodeURIComponent(id)}/files`, { files, deleted });
        return response.data;
    },

    async importUrl(url: string): Promise<PluginSummary & { warning?: string }> {
        const response = await axios.post(`${API_BASE}/plugins/import-url`, { url });
        return response.data;
    },

    async importZip(file: File): Promise<PluginSummary & { warning?: string }> {
        const form = new FormData();
        form.append("file", file);
        const response = await axios.post(`${API_BASE}/plugins/import`, form, {
            headers: { "Content-Type": "multipart/form-data" },
        });
        return response.data;
    },

    async mcpSources(refresh = false): Promise<McpCatalog> {
        const response = await axios.get(`${API_BASE}/mcp-sources`, { params: refresh ? { refresh: 1 } : undefined });
        // Tolerate an older API still serving the bare array (stale
        // container): a shape mismatch must degrade, never crash the page.
        const data: unknown = response.data;
        return Array.isArray(data) ? { servers: data } : (data as McpCatalog);
    },

    /** Test-connection before saving a custom server — one fresh probe. */
    async testMcpSource(url: string, key?: string): Promise<{ status: "up" | "down" | "needs-auth"; error?: string; tools: string[] }> {
        const response = await axios.post(`${API_BASE}/mcp-sources/test`, { url, ...(key ? { key } : {}) });
        return response.data;
    },
};

/** One field the New Run form renders for an agent type (GET /agent-types).
 *  `entity` is the company/sector picker — its value rides the run's symbol;
 *  every other kind is a plain value in the run's `inputs`. */
export interface AgentInputSpec {
    key: string;
    kind: "entity" | "text" | "select" | "portfolio";
    label: string;
    hint?: string;
    placeholder?: string;
    options?: string[];
    required?: boolean;
}

/** Agent types + one-line descriptions + their inputs for the card picker
 *  (GET /agent-types). */
export interface AgentTypeMeta {
    id: string;
    description: string;
    inputs?: AgentInputSpec[];
}
/** Client-side mirror of the server's type ids — the picker's options exist
 *  even before /agent-types answers. */
export const AGENT_TYPE_IDS = ["screener", "equity-analyst", "macro-analyst", "sector-analyst", "portfolio-manager", "investor-clone"] as const;
export type AgentTypeId = (typeof AGENT_TYPE_IDS)[number];
export const agentTypeLabel = (id: string) => id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
export async function listAgentTypes(): Promise<AgentTypeMeta[]> {
    const response = await axios.get(`${API_BASE}/agent-types`);
    return response.data;
}

// ── Taxonomy: sectors, industries, groups ───────────────────────────────────

export type EntityLevel = "sector" | "industry_group" | "industry" | "basic_industry" | "sub_industry" | "index";

/** One row of /entities/search — a stock or a sector/industry group. */
export interface EntityHit {
    type: "stock" | "group";
    symbol?: string;
    key?: string;
    name: string;
    source: "NSE" | "SEC";
    level?: EntityLevel;
    sub?: string;
    count?: number;
    exchange?: string;
}

export interface GroupConstituent {
    symbol: string;
    name: string;
    source: "NSE" | "SEC";
    /** Listing venue where the dataset knows it (NYSE/NASDAQ…); India is NSE. */
    exchange?: string;
}

export interface GroupDetail {
    key: string;
    market: "NSE" | "SEC";
    level: EntityLevel;
    code: string;
    name: string;
    path: string[];
    count: number;
    constituents: GroupConstituent[];
}

export interface SectorRow extends GroupDetail {
    children: number;
}

/** One row of /stocks/:symbol/groups — a group the stock belongs to,
 *  without its members (fetch those through group() when one is selected). */
export interface StockGroup {
    key: string;
    market: "NSE" | "SEC";
    level: EntityLevel;
    code: string;
    name: string;
    path: string[];
    count: number;
    /** Index groups only — the Yahoo symbol to chart (^NSEI, ^GSPC). */
    symbol?: string;
}

export const TaxonomyService = {
    async search(query: string, market?: string, signal?: AbortSignal): Promise<EntityHit[]> {
        const response = await axios.get(`${API_BASE}/entities/search`, {
            params: { query, ...(market ? { market } : {}) },
            signal,
        });
        return response.data as EntityHit[];
    },

    async group(key: string): Promise<GroupDetail> {
        const response = await axios.get(`${API_BASE}/groups/${encodeURIComponent(key)}`);
        return response.data as GroupDetail;
    },

    /** The group page's fundamentals table — the group's constituents (an
     *  index resolves its members here) plus market cap, P/E, EPS, revenue,
     *  sector and industry for the first N of them. */
    async fundamentals(key: string): Promise<{ constituents: GroupConstituent[]; rows: FundamentalsRow[] }> {
        const response = await axios.get(`${API_BASE}/groups/${encodeURIComponent(key)}/fundamentals`);
        const data = response.data as { constituents?: GroupConstituent[]; rows?: FundamentalsRow[] };
        return { constituents: data.constituents ?? [], rows: data.rows ?? [] };
    },

    /** Every group, members stripped — the universe picker's browse list. */
    async browse(): Promise<StockGroup[]> {
        const response = await axios.get(`${API_BASE}/groups`);
        return response.data as StockGroup[];
    },

    async sectors(market?: string, level?: string): Promise<SectorRow[]> {
        const response = await axios.get(`${API_BASE}/sectors`, {
            params: { ...(market ? { market } : {}), level: level || "sector" },
        });
        return response.data as SectorRow[];
    },

    /** Every group this stock belongs to, shallow → deep (the Peers toggle). */
    async groupsFor(symbol: string, source?: string, signal?: AbortSignal): Promise<StockGroup[]> {
        const response = await axios.get(
            `${API_BASE}/stocks/${encodeURIComponent(symbol)}/groups`,
            { params: source ? { source } : {}, signal },
        );
        return response.data as StockGroup[];
    },
};

/** Batched change-pct for search rows — symbol keyed, absent when no quote. */
export async function fetchQuoteChanges(symbols: string[]): Promise<Record<string, number>> {
    if (!symbols.length) return {};
    const response = await axios.get(`${API_BASE}/market/quotes`, {
        params: { symbols: symbols.join(",") },
    });
    return response.data as Record<string, number>;
}

/** One index row of /market/movements — % move over each window. */
export interface MovementRow {
    symbol: string;
    price: number;
    d1: number | null;
    w1: number | null;
    m1: number | null;
    m3: number | null;
}

/** One row of /market/movers — a day gainer, loser or most-active. */
export interface MoverRow {
    symbol: string;
    name: string;
    price: number | null;
    change_pct: number | null;
    volume: number | null;
    market_cap: number | null;
}

export interface MoversFeed {
    region: string;
    gainers: MoverRow[];
    losers: MoverRow[];
    actives: MoverRow[];
    fetched_at: string;
}

// Homepage market data — cached in-module so flipping back to home doesn't
// refetch what Yahoo just answered. Its numbers are delayed, never live, so
// the TTLs mirror the server's own caches (movements 5 min, movers 5 min).
/** Market quotes move at Yahoo's cadence (never live) — 15 minutes of
 *  patience keeps every reload off the wire entirely. */
const MARKET_TTL_MS = 15 * 60_000;

export const MarketService = {
    /** % moves for a fixed basket — one round trip, server-side cached. */
    async movements(symbols: string[]): Promise<MovementRow[]> {
        if (!symbols.length) return [];
        // v2: the old key is holding a two-row partial from before the server
        // learned Yahoo's 20-symbol cap — unreachable, it expires on its own.
        return cachedJson(`movements:v2:${symbols.join(",")}`, MARKET_TTL_MS, async () => {
            const response = await axios.get(`${API_BASE}/market/movements`, {
                params: { symbols: symbols.join(",") },
            });
            const rows = response.data as MovementRow[];
            // A short basket is Yahoo flapping, not a flat market — the
            // server won't cache it and neither must this cache, or one bad
            // roll pins a half board for the whole TTL.
            if (rows.length < symbols.length) throw new Error("movements: partial");
            return rows;
        });
    },

    /** The day's gainers / losers / most actives for one market. */
    async movers(region: "us" | "in"): Promise<MoversFeed> {
        return cachedJson(`movers:${region}`, MARKET_TTL_MS, async () => {
            const response = await axios.get(`${API_BASE}/market/movers`, { params: { region } });
            const feed = response.data as MoversFeed;
            // Same rule as movements: an empty feed is a Yahoo flap, never
            // cached — the next visit asks again.
            if (!feed.gainers.length && !feed.losers.length && !feed.actives.length) {
                throw new Error("movers: empty");
            }
            return feed;
        });
    },
};

/** One industry's fundamentals — the group page's table. */
export interface FundamentalsRow {
    symbol: string;
    name: string;
    source: "NSE" | "SEC";
    market_cap: number | null;
    trailing_pe: number | null;
    forward_pe: number | null;
    trailing_eps: number | null;
    total_revenue: number | null;
    sector: string;
    industry: string;
}

/** Display label for a run's plugin selection — legacy rows fall back to the
 *  stored agent_name (shown with a "Legacy" chip on the client). */
export function runPluginLabel(
    pluginIds: string[] | null | undefined,
    plugins: PluginSummary[],
    fallback?: string | null,
): string {
    if (pluginIds?.length) {
        const names = pluginIds.map((id) => plugins.find((p) => p.id === id)?.display_name ?? id);
        return names.join(", ");
    }
    return fallback || "";
}

/** The schedule calendars cache jobs at mount — every write pokes them to refetch. */
function notifyCronJobsChanged() {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("cron-jobs-changed"));
}

/** One agent card — a saved configuration a run rides (GET /agents).
 *  `built_in` marks the shipped default, which the API refuses to edit. */
export interface AgentCardSummary {
    id: string;
    name: string;
    type: string;
    /** One-line "what it does" summary shown on the library card. */
    description?: string;
    icon: string;
    skills: string[];
    llm: string;
    instructions: string;
    tools: string[];
    max_rpm: number | null;
    max_retry_limit: number | null;
    subagents: Record<string, unknown>[];
    allow_code_execution: boolean;
    permissions: Record<string, unknown>[];
    todo_list: boolean;
    built_in: boolean;
}

/** One verdict point on an agent's per-stock timeline. */
export interface AgentInsightPoint {
    date: string;
    verdict: string;
}

/** Price move from the close at the latest verdict to the latest close. */
export interface AgentInsightPrice {
    at: number;
    current: number;
    change_pct: number;
    from_date: string;
    to_date: string;
}

/** The window a rating accuracy score is read over: after the verdict. */
export type AgentHorizon = "1w" | "1m" | "3m";

/** How well a set of verdicts lined up with what the stock did next.
 *  `ic` is the rank correlation (−1 backwards … +1 perfect); `hit_rate`
 *  is the share of directional calls that landed. null = not enough
 *  verdicts to say anything honest. */
export interface AgentAccuracy {
    ic: number | null;
    hit_rate: number | null;
    hits: number;
    calls: number;
    n: number;
}

/** One stock's insight row: latest verdict + the history behind its plot. */
export interface AgentInsightStock {
    symbol: string;
    share_name: string;
    source: string | null;
    last_verdict: string | null;
    last_verdict_date: string | null;
    history: AgentInsightPoint[];
    price: AgentInsightPrice | null;
    accuracy: Record<AgentHorizon, AgentAccuracy>;
}

export interface AgentInsights {
    stocks_analyzed: number;
    stocks: AgentInsightStock[];
    /** The agent's verdicts pooled across stocks, per horizon. */
    accuracy: Record<AgentHorizon, AgentAccuracy>;
}

export const AgentService = {
    /** Built-ins first (default, then recommended), then the user's saved agents. */
    async list(): Promise<AgentCardSummary[]> {
        const response = await axios.get(`${API_BASE}/agents`);
        return response.data;
    },

    /** Per-stock verdict history + price move since the latest verdict. */
    async insights(id: string): Promise<AgentInsights> {
        const response = await axios.get(`${API_BASE}/agents/${encodeURIComponent(id)}/insights`);
        return response.data;
    },

    /** The prompt this agent would open with — the editor's read-only
     *  "Agent default" preview (task template + run inputs). */
    async defaultPrompt(
        id: string,
        o: { entity?: string; skills?: string[]; inputs?: Record<string, string> },
    ): Promise<{ prompt: string }> {
        const q = new URLSearchParams();
        if (o.entity) q.set("entity", o.entity);
        if (o.skills?.length) q.set("skills", o.skills.join(","));
        if (o.inputs && Object.keys(o.inputs).length) q.set("inputs", JSON.stringify(o.inputs));
        const qs = q.toString();
        const response = await axios.get(`${API_BASE}/agents/${encodeURIComponent(id)}/default-prompt${qs ? `?${qs}` : ""}`);
        return response.data;
    },

    async create(input: Partial<Omit<AgentCardSummary, "id" | "built_in">>): Promise<AgentCardSummary> {
        const response = await axios.post(`${API_BASE}/agents`, input);
        return response.data;
    },

    /** Merge-patch — built-in ids answer 403. */
    async update(id: string, patch: Partial<Omit<AgentCardSummary, "id" | "built_in">>): Promise<AgentCardSummary> {
        const response = await axios.put(`${API_BASE}/agents/${encodeURIComponent(id)}`, patch);
        return response.data;
    },

    async remove(id: string): Promise<{ ok: boolean }> {
        const response = await axios.delete(`${API_BASE}/agents/${encodeURIComponent(id)}`);
        return response.data;
    },
};

export const AnalysisService = {
    async listAnalyses() {
        const response = await axios.get(`${API_BASE}/analysis`);
        return response.data;
    },

    async readAnalysis(id: string) {
        const response = await axios.get(`${API_BASE}/analysis/${encodeURIComponent(id)}`);
        return response.data;
    },

    /** Re-launch a failed run in place — the result page's Retry. */
    async retryAnalysis(id: string): Promise<{ ok: boolean }> {
        const response = await axios.post(`${API_BASE}/analysis/${encodeURIComponent(id)}/retry`);
        return response.data;
    },

    /** Continue a failed/canceled run from its checkpoint — one bounded
     *  "write the report now" round; evidence already gathered is kept. */
    async resumeAnalysis(id: string): Promise<{ ok: boolean }> {
        const response = await axios.post(`${API_BASE}/analysis/${encodeURIComponent(id)}/resume`);
        return response.data;
    },

    /** Start a fresh run with the same settings — the result page's Rerun.
     *  Resolves with the new run's id so the caller can navigate to it. */
    async rerunAnalysis(id: string): Promise<{ id: string; status: string }> {
        const response = await axios.post(`${API_BASE}/analysis/${encodeURIComponent(id)}/rerun`);
        return response.data;
    },

    /** Stop a run that is still pending/running. */
    async cancelAnalysis(id: string): Promise<{ canceled: boolean }> {
        const response = await axios.post(`${API_BASE}/analysis/${encodeURIComponent(id)}/cancel`);
        return response.data;
    },

    /** Auth is a Bearer token, so a plain <a href> cannot download — fetch as a blob. */
    async downloadArtifact(analysisId: string, artifactId: string): Promise<Blob> {
        const response = await axios.get(
            `${API_BASE}/analysis/${encodeURIComponent(analysisId)}/artifact/${encodeURIComponent(artifactId)}`,
            { responseType: "blob" },
        );
        return response.data as Blob;
    },

    /** Start a fresh run from a card/panel — same contract as the New Run
     *  form's POST /analysis (agent_id + symbol + source + inputs). */
    async startRun(body: {
        symbol: string;
        source?: string;
        share_name?: string;
        agent_id?: string;
        inputs?: Record<string, string>;
    }): Promise<{ id: string; status: string }> {
        const response = await axios.post(`${API_BASE}/analysis`, body);
        return response.data;
    },

    async createAnalysis() {
        return { id: null };
    },

    async deleteAnalysis(id: string) {
        const response = await axios.delete(`${API_BASE}/analysis/${encodeURIComponent(id)}`);
        return response.data;
    },

    /** Start an analysis run; resolves with the run id. */
    async runAnalysis(config: {
        symbol: string;
        /** Agent card this run rides — the server defaults to the built-in one. */
        agent_id?: string;
        /** Selected plugins — at least one (server enforces) when no agent_id. */
        plugin_ids?: string[];
        /** Chosen skills (subset of the selected plugins' skills); absent = all. */
        skills?: string[];
        model?: string;
        source?: string;
        share_name?: string;
        /** Per-run MCP allowlist (server names); omitted = all configured. */
        mcp_enabled?: string[];
        /** New Run's yfinance toggle; omitted = on (the default toolbox). */
        yahoo_enabled?: boolean;
        max_steps?: number;
        /** Named system prompt (agent.yaml prompts.<name>); omitted = default. */
        system_prompt?: string;
        /** Full prompt override — replaces the composed "Analyze <symbol>"
         *  prompt (the portfolio page ships its snapshot this way). */
        prompt?: string;
        /** The agent type's own inputs, keyed by the spec's `key` — the
         *  server validates them against that same spec. */
        inputs?: Record<string, string>;
        /** Prior turns of a portfolio chat (pre-formatted text, ≤8 KB) —
         *  the server appends it to the prompt as a thread. */
        history?: string;
    }) {
        const response = await axios.post(`${API_BASE}/analysis`, config);
        return response.data as {
            id: string;
            status: string;
            document: ReportDocument;
            errors?: string[];
        };
    },

    /** Create an alert rule: run config + frequency + anchor date +
     *  wall-clock time in an IANA timezone. */
    async createCronJob(config: { schedule: ScheduleSpec; payload: PayloadSpec }) {
        const response = await axios.post(`${API_BASE}/cron/jobs`, config);
        notifyCronJobsChanged();
        return response.data as CronJobRow;
    },

    async listCronJobs() {
        const response = await axios.get(`${API_BASE}/cron/jobs`);
        return response.data as CronJobRow[];
    },

    /** Job occurrences (UTC instants) inside a YYYY-MM-DD window — what the
     *  schedule calendars render. */
    async listCronOccurrences(from: string, to: string) {
        const response = await axios.get(`${API_BASE}/cron/jobs/occurrences`, { params: { from, to } });
        return response.data as { job_id: string; at: number }[];
    },

    async setCronJobEnabled(id: string, enabled: boolean) {
        const response = await axios.patch(`${API_BASE}/cron/jobs/${encodeURIComponent(id)}`, { enabled });
        notifyCronJobsChanged();
        return response.data as CronJobRow;
    },

    /** Edit a job's cadence (and/or payload) in place — PATCH /cron/jobs/:id. */
    async updateCronJob(id: string, patch: { schedule?: ScheduleSpec; payload?: PayloadSpec }) {
        const response = await axios.patch(`${API_BASE}/cron/jobs/${encodeURIComponent(id)}`, patch);
        notifyCronJobsChanged();
        return response.data as CronJobRow;
    },

    async deleteCronJob(id: string) {
        const response = await axios.delete(`${API_BASE}/cron/jobs/${encodeURIComponent(id)}`);
        notifyCronJobsChanged();
        return response.data;
    },

    /** Manual trigger (cron.run): dispatched through the engine, so it lands
     *  in the job's run history like a scheduled fire. */
    async runCronJob(id: string) {
        const response = await axios.post(`${API_BASE}/cron/jobs/${encodeURIComponent(id)}/run`);
        return response.data as { ok: boolean; alreadyRunning?: boolean };
    },

    async getAvailableSources() {
        const response = await axios.get(`${API_BASE}/sources`);
        return response.data;
    },

    async getAvailableModels() {
        const response = await axios.get(`${API_BASE}/models`);
        return response.data;
    },

    async validateModel(modelId: string): Promise<{ valid: boolean; error?: string }> {
        const response = await axios.post(`${API_BASE}/models/validate`, { model_id: modelId });
        return response.data;
    },

    async getDefaultModel(): Promise<{ model_id: string }> {
        const response = await axios.get(`${API_BASE}/models/default`);
        return response.data;
    }
};

/**
 * Portfolio chat — its own resource, deliberately separate from
 * `AnalysisService`: a conversation is saved as a session of messages and
 * never becomes a research run.
 */
export interface ChatSession {
    id: string;
    user_id: string;
    portfolio_id: string;
    /** First question, trimmed — the session menu's label. */
    title: string;
    created_at: string;
    updated_at: string;
    message_count?: number;
}

/** One thread line. An assistant row carries its trace, so a reopened thread
 *  replays the same reasoning/tool steps the live turn showed. */
export interface ChatMessage {
    id: string;
    session_id: string;
    user_id: string;
    seq: number;
    role: "user" | "assistant";
    text: string;
    /** pending → running → complete | error (assistant rows only). */
    status: "pending" | "running" | "complete" | "error";
    error: string | null;
    trace: TraceEvent[];
    model: string | null;
    agent_id: string | null;
    created_at: string;
    updated_at: string;
}

export const ChatService = {
    /** Threads for one portfolio, newest activity first. */
    async listSessions(portfolioId: string): Promise<ChatSession[]> {
        const response = await axios.get(`${API_BASE}/chat/sessions`, { params: { portfolio: portfolioId } });
        return response.data;
    },

    async createSession(portfolioId: string): Promise<ChatSession> {
        const response = await axios.post(`${API_BASE}/chat/sessions`, { portfolio_id: portfolioId });
        return response.data;
    },

    async getSession(id: string): Promise<{ session: ChatSession; messages: ChatMessage[] }> {
        const response = await axios.get(`${API_BASE}/chat/sessions/${encodeURIComponent(id)}`);
        return response.data;
    },

    async deleteSession(id: string): Promise<{ deleted: boolean }> {
        const response = await axios.delete(`${API_BASE}/chat/sessions/${encodeURIComponent(id)}`);
        return response.data;
    },

    /**
     * Send one message: the server stores it plus a pending assistant row and
     * starts the turn in the background — poll `getSession` until the
     * assistant row leaves pending/running.
     */
    async sendMessage(
        sessionId: string,
        body: { text: string; agent_id?: string; model?: string },
    ): Promise<{ user_message: ChatMessage; assistant_message: ChatMessage }> {
        const response = await axios.post(`${API_BASE}/chat/sessions/${encodeURIComponent(sessionId)}/messages`, body);
        return response.data;
    },
};

/**
 * Skill library — built-ins plus the user's own custom skills.
 * A SkillSummary is the list payload (no markdown); readSkill returns the
 * full document for editors. Mirrors the API's SkillDefinition.
 */
export interface SkillSummary {
    id: string;
    name: string;
    description: string;
    category: string;
    version: number;
    source: "builtin" | "custom";
    /** Full-definition fields the list payload carries (API SkillDefinition). */
    purpose?: string;
    anchors?: { label: string; weight?: number }[];
    /** User labels from frontmatter metadata.tags — search + display. */
    tags?: string[];
    /** ISO created-at from the skill file's birthtime. */
    created_at?: string;
}

export const SkillService = {
    async listSkills(): Promise<SkillSummary[]> {
        const response = await axios.get(`${API_BASE}/skills`);
        return response.data;
    },

    async readSkill(id: string): Promise<SkillSummary & { markdown: string; files?: Record<string, string> }> {
        const response = await axios.get(`${API_BASE}/skills/${encodeURIComponent(id)}`);
        return response.data;
    },

    async validateMarkdown(markdown: string, fallbackName?: string): Promise<{ valid: boolean; issues: { line: number; message: string; severity: string }[]; fixed?: string | null }> {
        const response = await axios.post(`${API_BASE}/skills/validate`, { markdown, fallbackName });
        return response.data;
    },

    async saveSkill(markdown: string, files?: Record<string, string>): Promise<{ skill: SkillSummary; issues: { line: number; message: string; severity: string }[] }> {
        const response = await axios.post(`${API_BASE}/skills`, files ? { markdown, files } : { markdown });
        return response.data;
    },

    async updateSkill(id: string, markdown: string, files?: Record<string, string>): Promise<{ skill: SkillSummary; issues: { line: number; message: string; severity: string }[] }> {
        const response = await axios.put(`${API_BASE}/skills/${encodeURIComponent(id)}`, files ? { markdown, files } : { markdown });
        return response.data;
    },

    async deleteSkill(id: string): Promise<{ deleted: boolean }> {
        const response = await axios.delete(`${API_BASE}/skills/${encodeURIComponent(id)}`);
        return response.data;
    },

    async draftSkill(params: {
        messages: { role: string; content: string }[];
        requirements: string;
        current_draft: string;
        web_search?: boolean;
        model_id?: string;
    }): Promise<{ message: string; valid?: boolean; skill_markdown?: string; issues?: { line: number; message: string; severity: string }[]; search_results?: { query: string; title: string; url: string }[] }> {
        const response = await axios.post(`${API_BASE}/skills/draft`, params);
        return response.data;
    }
};

export const ToolService = {
    async getCatalog(): Promise<{ name: string; description: string }[]> {
        const response = await axios.get(`${API_BASE}/tool-catalog`);
        return response.data;
    }
};

/** One web-search backend as GET /web/providers reports it — no secrets. */
export interface WebSearchProviderInfo {
    id: string;
    label: string;
    hint: string;
    keyName: string;
    requiresCredential: boolean;
    autoDetectOrder: number;
    signupUrl?: string;
    envVars: string[];
    /** Has a usable credential (user store or server env). Always true for key-free providers. */
    configured: boolean;
}

export interface WebSearchProviders {
    /** Explicit pin; "" = auto-detect. */
    provider: string;
    /** Would a web_search call actually run? False ⇒ the tool is omitted from runs. */
    ready: boolean;
    /** Credentialed providers in auto-detect order. */
    autoDetect: string[];
    providers: WebSearchProviderInfo[];
}

export const SettingsService = {
    async getSettings() {
        const response = await axios.get(`${API_BASE}/user/settings`);
        return response.data as { llm_keys: Record<string, string>; prefs: Record<string, string> };
    },

    async updateSettings(payload: { llm_keys?: Record<string, string> | null; prefs?: Record<string, string> }) {
        const response = await axios.put(`${API_BASE}/user/settings`, payload);
        return response.data;
    },

    async deleteLLMKey(keyName: string) {
        const response = await axios.delete(`${API_BASE}/user/settings/llm-key/${encodeURIComponent(keyName)}`);
        return response.data;
    },

    /** The web-search provider registry: every backend it knows, which have a
     *  credential, and whether a search would actually run right now. Read by
     *  the Settings → Web Search drawer and the navbar's setup tag. Goes
     *  through axios so the auth interceptor attaches the token. */
    async getWebProviders(): Promise<WebSearchProviders> {
        const response = await axios.get(`${API_BASE}/web/providers`);
        return response.data;
    },

    /** Curated model ids (+ counts) per provider — the Settings table's count
     *  line and the model list inside the key popup. */
    async getModelCatalog(): Promise<{ counts: Record<string, number>; models: Record<string, string[]> }> {
        const response = await axios.get(`${API_BASE}/models/catalog`);
        return response.data;
    }
};

// ── Workflows + opportunity cards ────────────────────────────────────────────

export interface WorkflowSummary {
    slug: string;
    name: string;
    description: string | null;
    schedule: string | null;
    builtin?: boolean;
    nodes: { id: string; kind: string; label: string | null; after?: string[]; format?: string | null }[];
}

/** One node of a full definition (GET /workflows/:slug) — config included. */
export interface WorkflowNode {
    id: string;
    kind: "input" | "agent" | "output";
    label?: string;
    after?: string[];
    config: Record<string, any>;
}

export interface WorkflowDef {
    slug: string;
    name: string;
    description?: string | null;
    schedule?: string | null;
    nodes: WorkflowNode[];
    builtin?: boolean;
    /** Client-only: opened via New workflow, POSTed on first save. */
    isNew?: boolean;
}

export interface WorkflowStep {
    id: string;
    seq: number;
    node_id: string;
    /** Legacy rows (pre-DAG) say agent-run/card — the timeline handles both. */
    kind: "input" | "agent" | "output" | "agent-run" | "card";
    label: string;
    status: string;
    config?: Record<string, any>;
    entity: string | null;
    analysis_run_id: string | null;
    output: Record<string, any> | null;
    error: string | null;
    started_at: string | null;
    finished_at: string | null;
    /** Detail reads: the linked run's display fields + report excerpt. */
    share_name?: string | null;
    agent_name?: string | null;
    run_status?: string | null;
    verdict?: string | { label?: string } | null;
    excerpt?: string | null;
}

export interface WorkflowRun {
    id: string;
    workflow_slug: string;
    name: string;
    status: string;
    trigger: string;
    total_steps: number;
    error: string | null;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
    /** List payload only: { done, total } instead of step rows. */
    steps?: { done: number; total: number };
    /** Collective metrics — every child agent run's tokens, summed. */
    tokens?: { tokens_in: number; tokens_out: number; runs: number };
    /** The per-node config the run was started with — Rerun re-fires it. */
    context?: Record<string, Record<string, unknown>>;
}

export interface OpportunityCard {
    id: string;
    kind: "sector" | "stock" | "portfolio";
    workflow_run_id: string | null;
    analysis_run_id: string | null;
    title: string;
    one_liner: string;
    payload: {
        entity?: string;
        name?: string;
        source?: string | null;
        /** Cloud feed cards — set by the feed read path. */
        cloud?: boolean;
        market?: string;
        trade_date?: string;
        score?: number | null;
        rank?: number | null;
        /** The agent's one-line reasoning (feed cards). */
        rationale?: string | null;
        /** The Supabase run this card came from — the drill-down entry. */
        run_id?: string | null;
    };
    created_at: string;
    verdict?: string | { label?: string } | null;
    run_status?: string | null;
    agent_name?: string | null;
    agent_id?: string | null;
    symbol?: string | null;
    share_name?: string | null;
    source?: string | null;
}

/** Cloud feed status — last-updated stamp, stale notice, kill switch. */
export interface OpportunityFeedStatus {
    configured: boolean;
    kill_switch: boolean;
    last_published_at: string | null;
    stale: boolean;
    cards: number;
}

/**
 * The server serves LangGraph definitions verbatim — `nodes` (each naming a
 * registered function) plus `edges`.  The UI still reads its own view model:
 * a flat node list with `after` derived from the edges, and the run form's
 * `input` block rendered as the first node.  One function converts; nothing
 * else in the client knows about edges.
 */
function toWorkflowView(raw: any): WorkflowDef {
    const after = new Map<string, string[]>();
    const add = (from: string, to: string) => {
        const list = after.get(to) ?? [];
        list.push(from);
        after.set(to, list);
    };
    // START reads as the input node, so the first real step still names its
    // parent — that is what `after` has always meant to this UI.
    const root = raw.input ? "input" : null;
    for (const e of raw.edges ?? []) {
        if (e.target === "END") continue;
        if (e.source === "START") {
            if (root) add(root, e.target);
            continue;
        }
        add(e.source, e.target);
    }

    const nodes: WorkflowNode[] = [];
    if (raw.input) {
        // The DSL nests the input's own config ({ label, config: { entity } });
        // legacy defs were flat. Flatten either shape, so the form reads
        // `input.config.entity` — never `config.config.entity`.
        const { label, config: inner, ...rest } = raw.input;
        nodes.push({
            id: "input",
            kind: "input",
            label: label || "Input",
            after: [],
            config: { ...(inner ?? {}), ...rest },
        });
    }
    for (const n of raw.nodes ?? []) {
        const { name, description, function: fn, ...config } = n;
        nodes.push({ id: name, kind: fn, label: description || name, after: after.get(name) ?? [], config });
    }
    return {
        slug: raw.slug,
        name: raw.name,
        description: raw.description ?? null,
        schedule: raw.schedule ?? null,
        builtin: raw.builtin,
        nodes,
    };
}

export const WorkflowService = {
    async list(): Promise<WorkflowSummary[]> {
        const response = await axios.get(`${API_BASE}/workflows`);
        return (response.data as any[]).map((raw) => {
            const view = toWorkflowView(raw);
            return {
                slug: view.slug,
                name: view.name,
                description: view.description ?? null,
                schedule: view.schedule ?? null,
                builtin: view.builtin,
                nodes: view.nodes.map((n) => ({
                    id: n.id,
                    kind: n.kind,
                    label: n.label ?? null,
                    after: n.after,
                    format: n.kind === "output" ? (n.config.format ?? null) : null,
                })),
            };
        });
    },

    /** Fire a workflow run — resolves as soon as the graph is queued.
     *  `config` = the run dialog's per-node picks ({ nodeId: { group, agent } }). */
    async run(slug: string, config?: Record<string, Record<string, unknown>>): Promise<{ id: string; status: string }> {
        const response = await axios.post(`${API_BASE}/workflows/${encodeURIComponent(slug)}/run`, config ? { config } : {});
        return response.data;
    },

    /** One workflow's full definition. */
    async get(slug: string): Promise<WorkflowDef> {
        const response = await axios.get(`${API_BASE}/workflows/${encodeURIComponent(slug)}`);
        return toWorkflowView(response.data);
    },

    async runs(): Promise<WorkflowRun[]> {
        const response = await axios.get(`${API_BASE}/workflow-runs`);
        return response.data;
    },

    /** One run + its steps (the decisions timeline). */
    async read(id: string): Promise<WorkflowRun & { steps: WorkflowStep[] }> {
        const response = await axios.get(`${API_BASE}/workflow-runs/${encodeURIComponent(id)}`);
        return response.data;
    },

    async abort(id: string): Promise<{ aborted: boolean }> {
        const response = await axios.post(`${API_BASE}/workflow-runs/${encodeURIComponent(id)}/abort`);
        return response.data;
    },

    /** Delete a finished flow run (steps + its child agent runs). */
    async deleteRun(id: string): Promise<void> {
        await axios.delete(`${API_BASE}/workflow-runs/${encodeURIComponent(id)}`);
    },
};

export const OpportunityService = {
    /** The feed. kind: "sector" | "stock" | "portfolio" — absent = all.
     *  Reads Supabase straight from the browser with the public anon key
     *  (lib/feed.ts) — there is no /opportunities route any more. */
    async list(kind?: "sector" | "stock" | "portfolio"): Promise<OpportunityCard[]> {
        const { cards } = await fetchFeed();
        return kind ? cards.filter((c) => c.kind === kind) : cards;
    },

    /** Cloud feed status (last-updated, stale, kill switch). */
    async status(): Promise<{ cloud: OpportunityFeedStatus }> {
        const { status } = await fetchFeed();
        return { cloud: status };
    },
};
