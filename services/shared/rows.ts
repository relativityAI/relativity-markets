/**
 * Row shapes shared across the seam: the harness's plugin store and portfolio
 * tools speak in these records, `db/repo.ts` maps SQLite rows into them, and
 * nothing below `db/` may import `db/` itself. Keeping the definitions here
 * (package-neutral) is what lets `services/harness/` stay importable without
 * the web API or the persistence layer — see `harness/ports.ts`.
 */

/** Where a plugin's files live: vendored Relativity pack, user import, or the
 *  relativity-hub cache (synced read-only at boot — never edited in place). */
export type PluginOrigin = "relativity" | "custom" | "hub";

export interface PluginRow {
  id: string;
  name: string;
  display_name: string;
  description: string;
  origin: PluginOrigin;
  verified: number;
  listed_date: string | null;
  version: string | null;
  version_date: string | null;
  license: string | null;
  safety: string | null;
  sources: { label: string; url: string }[];
  categories: string[];
  developer_url: string | null;
  install_source: string | null;
  /** Optional ISO-2 country the plugin targets (""/null = all countries). */
  country: string | null;
  /** Custom image URL (""/null = the generated avatar). */
  avatar: string | null;
  created_at?: string;
  updated_at?: string;
}

/** One JSON payload per portfolio (`data`: trades, dividends, benchmarks,
 *  interviews, navSeries). Everything derived — holdings, XIRR, P&L — is
 *  computed client-side from that payload. */
export interface PortfolioRow {
  id: string;
  user_id: string;
  name: string;
  data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

/** An agent card row: the whole card as one JSON column (see harness/agents). */
export interface AgentCardRow {
  id: string;
  user_id: string;
  card: string;
  created_at: string;
  updated_at: string;
}
