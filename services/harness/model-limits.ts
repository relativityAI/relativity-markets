/**
 * Per-model limits from config/models.yaml — the ONE source of truth for a
 * model's context window and max output. The context meter, the summarizer's
 * trigger and the gateway's output cap all read this; models without fields
 * fall back to the callers' conservative defaults.
 *
 * Filled from provider docs (Nov 2026). Leave a field out rather than guess.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export interface ModelLimits {
  contextLimit: number;
  maxOutput: number;
}

let cache: Map<string, ModelLimits> | null = null;

function catalogFile(): string | null {
  // harness/ → services/config/models.yaml; walk up like config.ts does.
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const file = join(dir, "config", "models.yaml");
    if (existsSync(file)) return file;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function load(): Map<string, ModelLimits> {
  if (cache) return cache;
  cache = new Map();
  try {
    const file = catalogFile();
    if (file) {
      const y = (parse(readFileSync(file, "utf8")) ?? {}) as { models?: Array<Record<string, unknown>> };
      for (const m of y.models ?? []) {
        const contextLimit = Number(m.context_limit ?? 0);
        const maxOutput = Number(m.max_output ?? 0);
        if (contextLimit > 0 || maxOutput > 0) {
          cache.set(String(m.id), { contextLimit, maxOutput });
        }
      }
    }
  } catch (e: any) {
    console.warn("[model-limits] models.yaml unreadable — limits fall back:", e?.message || e);
  }
  return cache;
}

/** Match by full catalog id ("opencode/deepseek-v4.1-flash") or by the
 *  provider-local name a BaseChatModel instance carries ("deepseek-flash"). */
export function modelLimits(modelIdOrName: string): ModelLimits | undefined {
  const key = String(modelIdOrName || "").trim();
  if (!key) return undefined;
  const all = load();
  const direct = all.get(key);
  if (direct) return direct;
  for (const [id, limits] of all) {
    if (id.endsWith(`/${key}`)) return limits;
  }
  return undefined;
}
