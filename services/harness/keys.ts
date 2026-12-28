/**
 * CLI key loading — one record, three sources, OpenClaw order (store first,
 * same precedence `credentialFor` uses for web-search credentials):
 *
 *   1. DB      — the keys the UI saved for the default user (LOCAL_USER_ID).
 *                CLI runs talk to the same local SQLite file, so "set once in
 *                Settings" works in the terminal too. Wins per provider.
 *   2. env     — ENV_KEYS (OPENAI_API_KEY, TAVILY_API_KEY, …). Fills gaps;
 *                also the only source when the DB is unreadable.
 *   3. file    — harness.keys.json beside harness.config.json (gitignored).
 *                Headless/CI fallback: {"openai": "sk-…", "tavily": "tvly-…"}.
 *
 * Light module: no LangChain imports — safe to load at CLI boot.
 */
// dotenv BEFORE model.ts: ENV_KEYS snapshots process.env at module load, so
// .env must be loaded first or its vars never reach the CLI key record.
import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ENV_KEYS } from "./model.js";

const FILENAME = "harness.keys.json";

export interface KeySources {
  /** Stored DB keys were read (and contributed at least one key). */
  db: boolean;
  userId: string | null;
  /** Provider ids supplied by env vars. */
  env: string[];
  /** The keys file that was read, if any. */
  file: string | null;
}

export interface LoadedKeys {
  keys: Record<string, string>;
  sources: KeySources;
  /** Non-secret user prefs (web_search_provider, mcp_servers, …). */
  prefs: Record<string, string>;
}

/** The keys file: cwd first, else the package root (same walk as run-config). */
function findKeysFile(cwd: string = process.cwd()): string | null {
  const direct = join(cwd, FILENAME);
  if (existsSync(direct)) return direct;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
    if (existsSync(join(dir, "package.json"))) {
      const f = join(dir, FILENAME);
      return existsSync(f) ? f : null;
    }
  }
  return null;
}

function readFileKeys(): { keys: Record<string, string>; file: string | null } {
  const file = findKeysFile();
  if (!file) return { keys: {}, file: null };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { keys: {}, file };
    const keys: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k === "_help") continue;
      if (typeof v === "string" && v.trim()) keys[k] = v;
    }
    return { keys, file };
  } catch {
    return { keys: {}, file };
  }
}

/** Resolve the default user id — the same one the UI writes keys for. */
export function defaultUserId(): string {
  return process.env.LOCAL_USER_ID || "local";
}

/**
 * Load the merged key record for CLI runs. Never throws: a missing DB or a
 * broken keys file degrades to whatever the other sources carry.
 */
export async function loadCliKeys(opts: { userId?: string } = {}): Promise<LoadedKeys> {
  const keys: Record<string, string> = {};
  const sources: KeySources = { db: false, userId: null, env: [], file: null };
  let prefs: Record<string, string> = {};

  // 3. file (base layer)
  const fileResult = readFileKeys();
  Object.assign(keys, fileResult.keys);
  sources.file = fileResult.file;

  // 2. env (fills gaps — and every provider when the DB has nothing)
  for (const [k, v] of Object.entries(ENV_KEYS)) {
    if (v && v.trim()) {
      keys[k] = v;
      sources.env.push(k);
    }
  }

  // 1. DB (the UI's store — wins per provider; store-first, OpenClaw order)
  try {
    const userId = opts.userId || defaultUserId();
    const { fetchUserKeys } = await import("../api/provision.js");
    const { llmKeys, prefs: userPrefs } = await fetchUserKeys(userId);
    prefs = userPrefs ?? {};
    let contributed = 0;
    for (const [k, v] of Object.entries(llmKeys)) {
      if (typeof v === "string" && v.trim()) {
        keys[k] = v;
        contributed++;
      }
    }
    if (contributed) {
      sources.db = true;
      sources.userId = userId;
    }
  } catch {
    // headless / no DB — env + file still work
  }

  return { keys, sources, prefs };
}

/** One-line summary for the CLI config block — names only, never values. */
export function describeKeySources(s: KeySources): string {
  const parts: string[] = [];
  if (s.db) parts.push(`db(${s.userId})`);
  if (s.env.length) parts.push(`env: ${s.env.join(", ")}`);
  if (s.file) parts.push("file: harness.keys.json");
  return parts.length ? parts.join(" · ") : "none — set keys in Settings or env";
}
