/**
 * The harness's persistence port, wired to SQLite.
 *
 * `db/` reaching INTO `harness/` (type-only, for the port) is the direction
 * the seam allows: persistence implements the contract the harness declares.
 * Composition roots — `api/index.ts`, `api/runs.ts`, the workflow node, the
 * scripts and the harness tests — import this one object and pass it down.
 */
import type { HarnessStore } from "../harness/ports.js";
import {
  deleteAgentCardRow,
  deletePluginRow,
  getAgentCardRow,
  getMeta,
  getPluginRowSync,
  getPortfolioRow,
  insertAgentCardRow,
  insertBuilderSessionTurn,
  listAgentCardRows,
  listPluginRows,
  listPluginRowsSync,
  listRunsMissingPlugins,
  setMeta,
  setRunPluginIds,
  updateAgentCardRow,
  upsertPluginRow,
} from "./repo.js";

export const harnessStore: HarnessStore = {
  getMeta,
  setMeta,
  listPluginRowsSync,
  getPluginRowSync,
  listPluginRows,
  upsertPluginRow,
  deletePluginRow,
  listRunsMissingPlugins,
  setRunPluginIds,
  getPortfolioRow,
  insertBuilderSessionTurn,
  listAgentCardRows,
  getAgentCardRow,
  insertAgentCardRow,
  updateAgentCardRow,
  deleteAgentCardRow,
};
