/**
 * Where the on-disk datasets live — package-neutral, so the API and the
 * harness resolve the same paths without `harness/` importing `api/config.ts`.
 *
 * `SERVICES_ROOT`: the services/ dir, derived from this file's location by
 * default (shared/ sits one level below it, exactly like api/ did). The cloud
 * feed runner and Trigger.dev task set it explicitly (their bundle flattens
 * module-relative paths), pointing at the copied services/ tree inside the
 * build directory — the same env the harness's own path lookups already read
 * (harness/skills.ts, harness/agents/store.ts, harness/model-limits.ts).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const servicesRoot = process.env.SERVICES_ROOT || path.resolve(here, "..");

/** Equity/source CSVs behind `searchStocks` / `isNseSymbol`. */
export const assetsDir = path.join(servicesRoot, "assets");

/** Sector/industry/index CSVs behind `getGroup` / `listLevel` / `searchEntities`. */
export const taxonomyDir = path.join(servicesRoot, "taxonomy", "data");
