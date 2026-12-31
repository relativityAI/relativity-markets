/**
 * Ports — the persistence the harness needs from the layer below it.
 *
 * `services/harness/` must stay importable on its own: no `../api/`, no
 * `../db/`. Everything SQLite-shaped arrives as a parameter built by the
 * composition root (`db/harness-store.ts` hands over one object; api routes,
 * the engine's tool context and the tests pass it in). Type-only module — it
 * costs nothing at runtime.
 */
import type { AgentCardRow, PluginRow, PortfolioRow } from "../shared/rows.js";

/** `app_meta` key/value (hub sync state, feature flags). */
export interface MetaStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

/** Plugin metadata rows (files stay on disk — see harness/plugins.ts). */
export interface PluginStore {
  listPluginRowsSync(): PluginRow[];
  getPluginRowSync(id: string): PluginRow | null;
  listPluginRows(): Promise<PluginRow[]>;
  upsertPluginRow(row: Record<string, any>): Promise<PluginRow>;
  deletePluginRow(id: string): Promise<void>;
  listRunsMissingPlugins(): { id: string; skill_ids: string[] | null; agent_name: string }[];
  setRunPluginIds(id: string, pluginIds: string[]): void;
}

/** One portfolio row by owner + id. */
export interface PortfolioStore {
  getPortfolioRow(userId: string, id: string): Promise<PortfolioRow | null>;
}

/** The builder chat's persisted turns. */
export interface DraftStore {
  insertBuilderSessionTurn(
    sessionId: string,
    userId: string,
    turnIndex: number,
    userMessage: string,
    draft: unknown,
    annotations: unknown,
    sources: unknown,
  ): void;
}

/** Agent cards — one JSON column per row (see harness/agents/store.ts). */
export interface AgentCardStore {
  listAgentCardRows(userId: string): Promise<AgentCardRow[]>;
  getAgentCardRow(userId: string, id: string): Promise<AgentCardRow | null>;
  insertAgentCardRow(row: Record<string, any>): Promise<void>;
  updateAgentCardRow(userId: string, id: string, patch: Record<string, any>): Promise<void>;
  deleteAgentCardRow(userId: string, id: string): Promise<void>;
}

/** Everything the harness asks of SQLite, in one object. */
export interface HarnessStore extends MetaStore, PluginStore, PortfolioStore, DraftStore, AgentCardStore {}
