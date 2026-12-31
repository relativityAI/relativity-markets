/**
 * Taxonomy tools — group-run support.
 *
 * list_constituents  — one taxonomy key → its constituents (renamed resolve_group)
 * list_groups        — list available groups for a market (US or IN)
 * search_groups      — search groups by name
 *
 * Reuses the shared in-memory taxonomy loader (one parse of the CSVs per
 * process) — `services/shared/taxonomy.ts`, not the API's.
 */
import { tool } from "langchain";
import { z } from "zod";
import type { StructuredTool } from "@langchain/core/tools";
import { getGroup, listLevel, searchEntities, allGroups } from "../../shared/taxonomy.js";
import type { GroupLevel } from "../../shared/taxonomy.js";

export function listConstituentsTool(): StructuredTool {
  return tool(
    async ({ key }) => {
      const k = String(key).trim();
      const g = getGroup(k);
      if (!g) {
        return {
          error: `no group for key ${k}`,
          hint: "Group keys look like IN:SECTOR:IN01, IN:BASIC_INDUSTRY:IN010101001 or US:SECTOR:technology. They are only valid when the run's entity is a sector/industry group, not a single stock.",
        };
      }
      return {
        key: g.key,
        name: g.name,
        market: g.market,
        level: g.level,
        path: g.path,
        ...(g.symbol ? { symbol: g.symbol } : {}),
        constituents: g.constituents.map((c) => ({ symbol: c.symbol, name: c.name, source: c.source })),
      };
    },
    {
      name: "list_constituents",
      description:
        "Resolve a group key (sector/industry/index) to its name, breadcrumb path and constituent stocks. " +
        "Use this FIRST on group runs (when the symbol is a group key like IN:SECTOR:IN01 or IN:INDEX:nifty-50) " +
        "to see what the universe covers. Index groups return a `symbol` (^NSEI, ^GSPC) and no constituents.",
      schema: z.object({
        key: z.string().describe("Group key, e.g. IN:SECTOR:IN01, IN:INDEX:nifty-50, US:SECTOR:technology"),
      }),
    },
  );
}

export function listGroupsTool(): StructuredTool {
  return tool(
    async ({ market, level }) => {
      const m = market ? market.toUpperCase() : undefined;
      const groups = listLevel(m, (level as GroupLevel) || "sector");
      return {
        market: m || "all",
        level: level || "sector",
        count: groups.length,
        groups: groups.map((g) => ({
          key: g.key,
          name: g.name,
          level: g.level,
          count: g.count,
          children: (g as any).children,
        })),
      };
    },
    {
      name: "list_groups",
      description:
        "List available groups (sectors, industries, sub-industries, indices) for a market. " +
        "Group taxonomies differ by market — pass market='US' or market='IN'. " +
        "Returns group keys, names and constituent counts. Use this to discover valid group keys before calling list_constituents.",
      schema: z.object({
        market: z.string().describe("Market: 'US' or 'IN'. Omit for all markets."),
        level: z.string().optional().describe("Group level: 'sector' (default), 'industry_group', 'industry', 'basic_industry', 'sub_industry', 'index'"),
      }),
    },
  );
}

export function searchGroupsTool(): StructuredTool {
  return tool(
    async ({ query, market }) => {
      const m = market ? market.toUpperCase() : undefined;
      const hits = searchEntities(query, m);
      return {
        query,
        market: m || "all",
        count: hits.length,
        results: hits.slice(0, 20).map((h) => ({
          key: h.key ?? h.symbol ?? "",
          name: h.name ?? "",
          kind: h.type ?? "",
          market: h.source ?? "",
        })),
      };
    },
    {
      name: "search_groups",
      description:
        "Search for groups (sectors, industries, indices) by name fragment. " +
        "Pass market='US' or market='IN' to scope. Returns matching group keys and names. " +
        "Use this to find the right group key when you don't know the exact taxonomy.",
      schema: z.object({
        query: z.string().describe("Search term, e.g. 'semiconductor', 'banking', 'pharma'"),
        market: z.string().optional().describe("Market: 'US' or 'IN'. Omit for all markets."),
      }),
    },
  );
}
