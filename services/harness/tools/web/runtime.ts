/**
 * web_search runtime — OpenClaw's provider model, ported (MIT).
 *
 * One tool, N providers. A provider is a plain object in `providers.ts`
 * carrying an `autoDetectOrder`; selection is either an explicit pin
 * (`tools.web.search.provider` → prefs.web_search_provider) or credential
 * auto-detection: the first credentialed provider in order that has a key.
 * Key-free providers (DuckDuckGo, Ollama, SearXNG…) never win auto-detect —
 * they are used only when pinned explicitly, exactly as OpenClaw does it.
 *
 * Fallback runs only in auto mode: try the next candidate on failure, remember
 * the FIRST failure, rethrow it if every candidate dies (so the reported error
 * names the primary provider). An explicit pin never falls back.
 *
 * On top of OpenClaw we keep two things it does not have, because Relativity
 * runs many unattended runs behind ONE egress IP:
 *   - `paced()` — global concurrency + spacing for every search in the process
 *   - a per-provider circuit breaker (cockatiel) so a dead lane stops costing
 *     its full timeout on every subsequent call
 * Recovered from the retired SearXNG client (3d829c4^): "bursts at 200ms/4
 * got our IP suspended (CAPTCHA/429)".
 */
import { circuitBreaker, CircuitState, ConsecutiveBreaker, handleAll } from "cockatiel";
import { SEARCH_PROVIDERS, type SearchArgs, type SearchPayload, type SearchProvider } from "./providers.js";

/** OpenClaw's default: 15 minutes, 100 entries, `cacheTtlMinutes: 0` disables. */
export const SEARCH_CACHE_TTL_MS = 15 * 60_000;
const CACHE_MAX = 100;
/** Shared output budget across every result's URLs + prose (OpenClaw). */
export const SEARCH_OUTPUT_MAX_CHARS = 20_000;

/** Global per-process egress pacing for search (all runs share one IP). */
const MAX_CONCURRENT = 3;
const MIN_INTERVAL_MS = 750;
/** Break a lane after 3 consecutive failures for 5 minutes. */
const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 300_000;

/** Everything a search needs: an optional pin plus the credential store. */
export interface WebSearchConfig {
  /** Explicit provider id ("" / undefined = auto-detect). */
  provider?: string;
  /** llm_keys — provider id → API key / base url. */
  keys?: Record<string, string>;
  env?: NodeJS.ProcessEnv;
}

/* ── Credentials ───────────────────────────────────────────────────────── */

/** A provider's key: user store first, then its env vars (OpenClaw order). */
export function credentialFor(p: Pick<SearchProvider, "keyName" | "envVars">, cfg: WebSearchConfig): string | undefined {
  const stored = cfg.keys?.[p.keyName]?.trim();
  if (stored) return stored;
  const env = cfg.env ?? process.env;
  for (const name of p.envVars) {
    const v = env[name]?.trim();
    if (v) return v;
  }
  return undefined;
}

/** Auto-detect order, ties broken by id — OpenClaw's `sortPluginEntriesForAutoDetect`. */
function sortedProviders(): SearchProvider[] {
  return [...SEARCH_PROVIDERS].sort(
    (a, b) => a.autoDetectOrder - b.autoDetectOrder || a.id.localeCompare(b.id),
  );
}

/**
 * The saved choice → the pin runs actually use. "" means auto-detect, which
 * is also the default: with no keys it lands on DuckDuckGo, and the moment a
 * keyed provider appears it wins — so a user who never opens this page still
 * gets working search, and gets better search automatically after adding a
 * key. "auto" is only stored so the dropdown can show the choice explicitly.
 */
export function resolvePin(pref?: string): string {
  const p = (pref ?? "").trim().toLowerCase();
  return p === "auto" ? "" : p;
}

/**
 * The candidate ladder for one call.
 * pinned  → exactly that provider (validated; a typo yields nothing, which
 *           surfaces as "not configured" rather than silently auto-detecting)
 * auto    → credentialed providers in order, DuckDuckGo last so a keyless
 *           install still searches — a keyed provider always wins it
 */
export function resolveSearchProviders(cfg: WebSearchConfig): SearchProvider[] {
  const pin = (cfg.provider ?? "").trim().toLowerCase();
  if (pin) {
    const p = sortedProviders().find((x) => x.id === pin);
    return p ? [p] : [];
  }
  const credentialed = sortedProviders().filter((p) => p.requiresCredential && credentialFor(p, cfg));
  const ddg = sortedProviders().find((p) => p.id === "duckduckgo");
  return ddg && !credentialed.some((p) => p.id === "duckduckgo") ? [...credentialed, ddg] : credentialed;
}

/** True when a search provider would actually run — drives tool omission and
 *  the navbar's "setup needed" tag. */
export function searchConfigured(cfg: WebSearchConfig): boolean {
  return resolveSearchProviders(cfg).length > 0;
}

/* ── Governor: one pacing gate for every search in this process ────────── */

let active = 0;
let lastStartAt = 0;
const waiters: (() => void)[] = [];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function paced<T>(fn: () => Promise<T>): Promise<T> {
  while (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    const wait = lastStartAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastStartAt = Date.now();
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

/** Per-provider breaker: 3 consecutive failures → skip for 5 minutes, so a
 *  dead lane doesn't charge its full timeout to every following search. */
const breakers = new Map<string, ReturnType<typeof circuitBreaker>>();
function breakerFor(id: string) {
  let b = breakers.get(id);
  if (!b) {
    b = circuitBreaker(handleAll, {
      halfOpenAfter: BREAKER_COOLDOWN_MS,
      breaker: new ConsecutiveBreaker(BREAKER_THRESHOLD),
    });
    // Open breaker → the NEXT search falls through to the next candidate
    // instead of waiting out the cooldown on a dead lane.
    b.onBreak(() => console.warn(`[web] search provider "${id}" is rate-limited — skipping it for ${BREAKER_COOLDOWN_MS / 60_000} minutes`));
    breakers.set(id, b);
  }
  return b;
}

/** Test hook — drop the pacing gate's clock and every breaker. */
export function resetWebRuntimeForTests(): void {
  active = 0;
  lastStartAt = 0;
  waiters.length = 0;
  breakers.clear();
  searchCache.clear();
}

/* ── 15-minute query cache (process-wide, never caches errors) ─────────── */

type CacheEntry = { payload: SearchPayload; tookMs: number; expiresAt: number };
const searchCache = new Map<string, CacheEntry>();

function cacheGet(key: string): CacheEntry | undefined {
  const e = searchCache.get(key);
  if (!e) return undefined;
  if (Date.now() >= e.expiresAt) {
    searchCache.delete(key);
    return undefined;
  }
  return e;
}

function cacheSet(key: string, payload: SearchPayload, tookMs: number): void {
  if (SEARCH_CACHE_TTL_MS <= 0) return;
  while (searchCache.size >= CACHE_MAX) {
    const oldest = searchCache.keys().next().value;
    if (oldest === undefined) break;
    searchCache.delete(oldest);
  }
  searchCache.set(key, { payload, tookMs, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
}

/** The cache key is OpenClaw's: trimmed query + count + provider (+ endpoint
 *  is folded into the provider id by providers that override it). */
function cacheKey(p: SearchProvider, args: SearchArgs): string {
  return [p.id, args.query.trim(), args.count, args.freshness ?? "", args.date_after ?? "", args.date_before ?? ""].join("|");
}

/* ── Normalization: one closed shape, whatever the provider returned ───── */

interface NormalizedSearch {
  kind: "results" | "answer";
  provider: string;
  query: string;
  count?: number;
  tookMs?: number;
  cached?: true;
  truncated?: true;
  results?: { title: string; url: string; content?: string; published?: string; siteName?: string }[];
  content?: string;
  citations?: { url: string; title?: string }[];
  externalContent: { untrusted: true; source: "web_search"; wrapped: true; provider: string };
}

const untrusted = (provider: string) =>
  ({ untrusted: true, source: "web_search", wrapped: true, provider }) as const;

const okUrl = (u: unknown): u is string =>
  typeof u === "string" && u.length <= 2048 && /^https?:\/\//.test(u);

/** ISO-date shaped (`2026-12-12` or a full timestamp) — OpenClaw's rule. */
const okDate = (d: unknown): d is string =>
  typeof d === "string" && /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(d);

/**
 * Fit the provider's rows into the shared 20k budget: URLs and titles are
 * reserved first, then prose is handed out shortest-row-first so one long
 * early snippet can't starve every row after it (OpenClaw's allocation).
 */
function fitRows<T extends { url: string; title: string; content?: string }>(
  rows: T[],
  budget: number,
): { rows: T[]; truncated: boolean } {
  let used = 0;
  for (const r of rows) used += r.url.length + r.title.length;
  let prose = Math.max(0, budget - used);
  const order = rows.map((_, i) => i).sort((a, b) => (rows[a].content?.length ?? 0) - (rows[b].content?.length ?? 0));
  const cuts = new Array<number>(rows.length).fill(0);
  let left = order.length;
  for (const i of order) {
    const share = Math.floor(prose / left);
    const len = rows[i].content?.length ?? 0;
    cuts[i] = Math.min(len, share);
    prose -= cuts[i];
    left--;
  }
  let truncated = false;
  const out = rows.map((r, i) => {
    const content = r.content ?? "";
    if (cuts[i] >= content.length) return r;
    truncated = true;
    return { ...r, content: content.slice(0, cuts[i]) };
  });
  return { rows: out, truncated };
}

function normalize(
  provider: string,
  args: SearchArgs,
  payload: SearchPayload,
  tookMs: number,
  cached: boolean,
): string {
  const base = {
    provider,
    query: args.query,
    ...(cached ? { cached: true as const } : {}),
    externalContent: untrusted(provider),
  };

  if (payload.kind === "answer") {
    const citations = (payload.citations ?? [])
      .filter((c) => okUrl(c.url))
      .slice(0, 20)
      .map((c) => ({ url: c.url, ...(c.title ? { title: c.title } : {}) }));
    const out: NormalizedSearch = {
      ...base,
      kind: "answer",
      tookMs,
      content: payload.content.slice(0, SEARCH_OUTPUT_MAX_CHARS),
      ...(citations.length ? { citations } : {}),
    };
    return JSON.stringify(out);
  }

  const rows = payload.results
    .filter((r) => okUrl(r.url) && typeof r.title === "string" && r.title.length > 0)
    .slice(0, args.count)
    .map((r) => ({
      title: r.title,
      url: r.url,
      ...(r.content ? { content: r.content } : {}),
      ...(okDate(r.published) ? { published: r.published } : {}),
      ...(r.siteName ? { siteName: r.siteName } : {}),
    }));
  const { rows: fitted, truncated } = fitRows(rows, SEARCH_OUTPUT_MAX_CHARS - 400);
  const out: NormalizedSearch = {
    ...base,
    kind: "results",
    count: fitted.length,
    tookMs,
    results: fitted,
    ...(truncated ? { truncated: true as const } : {}),
  };
  return JSON.stringify(out);
}

/* ── The run loop ──────────────────────────────────────────────────────── */

/** A failure that should stop the ladder rather than fall through. */
export class WebSearchSetupError extends Error {}

/**
 * Execute one search across the candidate ladder. Returns the JSON the model
 * sees — `provider` in that JSON is the lane tag (which lane served it).
 *
 * Auto mode falls through to the next candidate and, when everything fails,
 * throws the FIRST provider's error (OpenClaw's diagnostic contract). An
 * explicit pin throws immediately — no silent substitution.
 */
export async function runSearch(args: SearchArgs, cfg: WebSearchConfig): Promise<string> {
  const candidates = resolveSearchProviders(cfg);
  if (candidates.length === 0) {
    throw new WebSearchSetupError(
      "web_search is not configured — open Settings → Web Search and pick a provider (DuckDuckGo works without a key).",
    );
  }
  const explicit = Boolean((cfg.provider ?? "").trim());

  /** An open breaker is cooling down: calling into it pays its full timeout
   *  to fail the same way. Say so as DATA, not an error — an error gets
   *  retried, and the retry is the waste we're cutting. */
  const unavailable = (id: string) =>
    JSON.stringify({
      kind: "unavailable",
      provider: id,
      retry_after_s: Math.ceil(BREAKER_COOLDOWN_MS / 1000),
      message: `${id} is rate-limited after repeated failures — do not retry it for the next ${Math.ceil(BREAKER_COOLDOWN_MS / 60_000)} minutes; use web_read on the page you need.`,
    });

  let firstFailure: { provider: string; error: any } | undefined;
  const openLanes: string[] = [];
  for (const p of candidates) {
    const key = cacheKey(p, args);
    const hit = cacheGet(key);
    if (hit) return normalize(p.id, args, hit.payload, hit.tookMs, true);

    if (breakerFor(p.id).state === CircuitState.Open) {
      if (explicit) return unavailable(p.id); // pinned lane: no substitution
      openLanes.push(p.id); // auto: fall through to the next candidate
      continue;
    }

    try {
      const started = Date.now();
      const payload = await breakerFor(p.id).execute(() =>
        paced(() => p.search(args, { key: credentialFor(p, cfg) })),
      );
      const tookMs = Date.now() - started;
      const json = normalize(p.id, args, payload, tookMs, false);
      cacheSet(key, payload, tookMs);
      return json;
    } catch (error: any) {
      if (explicit) throw new Error(`${p.label} search failed: ${error?.message || error}`);
      firstFailure ??= { provider: p.id, error };
      // fall through to the next candidate
    }
  }

  // Every lane is open (or the pinned one is): the model gets a stop signal
  // rather than an error it would burn another round on.
  if (!firstFailure && openLanes.length) return unavailable(openLanes[0]);

  const f = firstFailure!;
  throw new Error(
    `${f.provider} search failed: ${f.error?.message || f.error}` +
      (candidates.length > 1 ? ` (tried ${candidates.length} providers)` : ""),
  );
}
