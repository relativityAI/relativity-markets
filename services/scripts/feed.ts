/**
 * Cloud feed runner — GitHub Actions' `npm run feed`.
 *
 * Runs the market funnel headlessly, then publishes its two tables to
 * Supabase: one feed_cards row per industry/stock the tables name, one
 * feed_steps row per intermediate (both reports, both tables, the rating).
 * The browser reads everything back with the public anon key — no server
 * of ours is in the read path.
 *
 *   npm run feed -- --market india|us|both [--dry-run]
 *
 * Writes go through the service key (PostgREST RPCs): a completed run
 * commits its cards, a failed run records itself and touches NO cards —
 * the last good feed keeps serving. `--dry-run` runs the workflow and
 * prints what would be published, skipping every network write.
 */
import "../workflows/quiet-warnings.js";
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { runWorkflow } from "../workflows/engine.js";
import { readArtifact } from "../workflows/artifacts.js";
import type { Artifact } from "../workflows/types.js";
import { loadCliKeys, defaultUserId } from "../harness/keys.js";
import { searchEntities } from "../api/taxonomy.js";
import { parseServerKeys } from "../api/config.js";
import { keyPool } from "../api/keypool.js";

const WF = "find-awesome-stocks-market";

/** market slug → the code the prompts expect + where its trade date rolls. */
const MARKETS = {
  india: { code: "IN", source: "NSE", tz: "Asia/Kolkata", name: "India" },
  us: { code: "US", source: "SEC", tz: "America/New_York", name: "United States" },
} as const;
export type MarketSlug = keyof typeof MARKETS;

/** The def's node order — feed_steps seq follows it, not completion order. */
const STEP_ORDER = ["awesome_industries", "industries_table", "awesome_stocks", "report", "stock_table", "rating"];

// ── small helpers ────────────────────────────────────────────────────────────

const log = (...a: unknown[]) => console.log(...a);

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Today's date in the market's timezone — "yyyy-mm-dd", PostgREST's date. */
function tradeDate(tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
}

/** First column whose header matches any pattern. */
function findCol(columns: string[], patterns: RegExp[], skip = -1): number {
  for (const p of patterns) {
    const i = columns.findIndex((c, idx) => idx !== skip && p.test(c));
    if (i >= 0) return i;
  }
  return -1;
}

/** A ticker as tables spell it: 1–10 letters/digits (HDFCBANK), an
 *  occasional & (M&M), optional exchange suffix (.NS). */
const TICKER_RE = /^[A-Z][A-Z0-9&]{0,9}(\.[A-Z]{1,3})?$/;

/** The symbol column when no header admits it: the column whose cells are
 *  mostly ticker-shaped. */
function detectSymCol(columns: string[], rows: string[][]): number {
  let best = -1;
  let bestHits = 0;
  columns.forEach((_, i) => {
    const hits = rows.filter((r) => TICKER_RE.test((r[i] ?? "").trim())).length;
    if (rows.length && hits / rows.length >= 0.7 && hits > bestHits) {
      best = i;
      bestHits = hits;
    }
  });
  return best;
}

function safeJson<T>(a: Artifact | undefined): T | null {
  if (!a) return null;
  try {
    return JSON.parse(readArtifact(a)) as T;
  } catch {
    return null;
  }
}

function truncate(s: string, n = 280): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// ── Supabase (service key, write side only) ──────────────────────────────────

const SUPA = (process.env.SUPABASE_PROJECT_URL || "").replace(/\/+$/, "");
const SKEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

async function rpc(fn: string, body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${SUPA}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SKEY, Authorization: `Bearer ${SKEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${fn} → ${res.status} ${await res.text()}`);
}

/** The feed's own switches: kill_switch pauses everything, publish_kinds
 *  says which kinds go public (the legal gate). Anon can read flags. */
async function feedKinds(): Promise<string[]> {
  try {
    const res = await fetch(`${SUPA}/rest/v1/feed_flags?select=key,value`, {
      headers: { apikey: SKEY, Authorization: `Bearer ${SKEY}` },
    });
    if (!res.ok) return ["sector", "stock"];
    const rows = (await res.json()) as { key: string; value: unknown }[];
    const flags = new Map(rows.map((r) => [r.key, r.value]));
    if (String(flags.get("kill_switch")) === "true") return [];
    const kinds = flags.get("publish_kinds");
    return Array.isArray(kinds) ? (kinds as string[]) : ["sector", "stock"];
  } catch {
    return ["sector", "stock"];
  }
}

// ── card mapping ─────────────────────────────────────────────────────────────

interface TableJson {
  title?: string;
  columns: string[];
  rows: string[][];
}

interface Card {
  id: string;
  run_id: string;
  workflow: string;
  market: string;
  trade_date: string;
  kind: "sector" | "stock";
  ref: string;
  rank: number;
  score: number | null;
  rationale: string | null;
  title: string;
  one_liner: string;
  payload: Record<string, unknown>;
}

/** The group an industry label names — the whole label as a word first,
 *  then every word of it present in the group's name. Nothing confident →
 *  null: the card publishes without a constituent link rather than a
 *  wrong one. */
function resolveGroup(label: string, want: "NSE" | "SEC"): string | null {
  // Funnel labels carry a parenthetical ("Utilities (data-centre power
  // demand)") — the group names the head phrase, not the gloss.
  const probe = label.replace(/[(:[].*$/, "").trim() || label;
  const hits = searchEntities(probe, want).filter((h) => h.type === "group" && h.key);
  if (!hits.length) return null;
  const esc = probe.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = new RegExp(`\\b${esc}\\b`, "i");
  const exact = hits.find((h) => whole.test(h.name));
  if (exact?.key) return exact.key;
  const words = probe.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const all =
    words.length > 0
      ? hits.find((h) => {
          const n = h.name.toLowerCase();
          return words.every((w) => n.includes(w));
        })
      : undefined;
  return all?.key ?? null;
}

/** industries_table rows → sector cards. The industry name resolves to a
 *  taxonomy key when it confidently matches (the card then opens its
 *  constituent page); an unresolved name still publishes, without the key. */
function industryCards(t: TableJson, runId: string, market: MarketSlug, date: string): Card[] {
  const cols = t.columns ?? [];
  const rows = t.rows ?? [];
  const entIdx = findCol(cols, [/industry/i, /sector/i, /group/i, /theme/i, /segment/i], -1);
  const whyIdx = findCol(cols, [/thesis/i, /why/i, /rationale/i, /reason/i, /case/i, /summary/i, /argument/i], entIdx);
  const source = MARKETS[market].source;
  const want = source === "NSE" ? "NSE" : "SEC";
  const cards: Card[] = [];
  const seen = new Set<string>();
  rows.forEach((row, i) => {
    const name = truncate(String(row[entIdx >= 0 ? entIdx : 0] ?? ""), 120);
    if (!name) return;
    const why = whyIdx >= 0 ? truncate(String(row[whyIdx] ?? "")) : "";
    const key = resolveGroup(name, want);
    const ref = key ?? name;
    if (seen.has(ref)) return;
    seen.add(ref);
    cards.push({
      id: `${WF}:${market}:${date}:sector:${ref}`,
      run_id: runId,
      workflow: WF,
      market,
      trade_date: date,
      kind: "sector",
      ref,
      rank: i + 1,
      score: null,
      rationale: why || null,
      title: name,
      one_liner: why || name,
      payload: { ...(key ? { entity: key } : {}), name, source },
    });
  });
  return cards;
}

/** stock_table rows → stock cards. The symbol column is found by header
 *  (ticker/symbol/stock), else by shape; rows without a plausible ticker
 *  are skipped. */
export function stockCards(t: TableJson, runId: string, market: MarketSlug, date: string): Card[] {
  const cols = t.columns ?? [];
  const rows = t.rows ?? [];
  let symIdx = findCol(cols, [/^\s*ticker\b/i, /^\s*symbol\b/i, /\bticker\b/i, /\bsymbol\b/i, /^\s*stocks?\b/i, /\bcode\b/i]);
  if (symIdx < 0) symIdx = detectSymCol(cols, rows);
  if (symIdx < 0) {
    log(`  ! no symbol column in "${t.title ?? "stock table"}" — skipping stock cards`);
    return [];
  }
  const nameIdx = findCol(cols, [/company/i, /\bname\b/i, /\bstock\b/i, /security/i], symIdx);
  const scoreIdx = findCol(cols, [/score/i, /rating/i, /conviction/i], symIdx);
  let whyIdx = findCol(cols, [/thesis/i, /rationale/i, /why/i, /reason/i, /summary/i, /case/i], Math.max(symIdx, nameIdx, scoreIdx));
  if (whyIdx === nameIdx) whyIdx = -1;
  const source = MARKETS[market].source;
  const want = source === "NSE" ? "NSE" : "SEC";
  const cards: Card[] = [];
  const seen = new Set<string>();
  rows.forEach((row, i) => {
    const cell = String(row[symIdx] ?? "").trim();
    let raw = cell.toUpperCase().replace(/\.(NS|BO)$/, "");
    let named = "";
    if (!TICKER_RE.test(raw)) {
      // The cell is a company name ("Bank of Baroda") — resolve it to its
      // listing through the same search the app's search bar uses. Among
      // prefix matches the shortest name wins: "Sun Pharma" must land on
      // Sun Pharmaceutical, not its long-named R&D subsidiary.
      const cands = searchEntities(cell, want).filter((h) => h.type === "stock" && h.symbol);
      const q = cell.toLowerCase();
      const prefix = cands.filter((h) => h.name.toLowerCase().startsWith(q));
      const pool = prefix.length ? prefix : cands;
      if (!pool.length) return;
      const hit = pool.reduce((best, h) => (h.name.length < best.name.length ? h : best), pool[0]);
      raw = String(hit.symbol).toUpperCase();
      named = truncate(cell, 120);
      if (!TICKER_RE.test(raw)) return;
    }
    if (seen.has(raw)) return;
    seen.add(raw);
    const name = named || (nameIdx >= 0 ? truncate(String(row[nameIdx] ?? ""), 120) : "");
    const why = whyIdx >= 0 ? truncate(String(row[whyIdx] ?? "")) : "";
    const scoreRaw = scoreIdx >= 0 ? String(row[scoreIdx] ?? "").replace(/[%,]/g, "") : "";
    const score = scoreRaw && !Number.isNaN(parseFloat(scoreRaw)) ? parseFloat(scoreRaw) : null;
    cards.push({
      id: `${WF}:${market}:${date}:stock:${raw}`,
      run_id: runId,
      workflow: WF,
      market,
      trade_date: date,
      kind: "stock",
      ref: raw,
      rank: i + 1,
      score,
      rationale: why || null,
      title: name || raw,
      one_liner: why || name || raw,
      payload: { name: name || raw, symbol: raw, source, score, rationale: why || null, run_id: runId },
    });
  });
  return cards;
}

// ── the run ──────────────────────────────────────────────────────────────────

async function runOne(market: MarketSlug, dry: boolean): Promise<void> {
  const spec = MARKETS[market];
  const date = tradeDate(spec.tz);
  const runId = randomUUID();
  const startedAt = new Date().toISOString();

  // Keys: env pools (GEMINI_API_KEYS="k1,k2") win, then the CLI's usual
  // env/file record. A fresh CI checkout has no DB keys — env is the source.
  const { keys } = await loadCliKeys();
  const llmKeys: Record<string, string> = { ...keys };
  for (const [provider, pool] of Object.entries(parseServerKeys())) {
    if (!llmKeys[provider] && pool.length) llmKeys[provider] = pool[Math.floor(Math.random() * pool.length)];
  }
  // The harness default model rides its own provider's key. CI usually has
  // only the *_API_KEYS pools above — when none covers the default, ride a
  // model whose provider does have one instead of failing the assert.
  const { resolveRunConfig, loadRunFileConfig } = await import("../harness/run-config.js");
  const { providerFor } = await import("../harness/model.js");
  const configured = resolveRunConfig(process.env, loadRunFileConfig().config).model;
  let modelId: string | undefined;
  if (!llmKeys[providerFor(configured)]) {
    const picked = keyPool.getDefaultModel(llmKeys);
    if (picked) {
      modelId = picked;
      log(`  no key for ${configured} — riding ${picked}`);
    }
  }
  log(`\n▶ ${market} (${spec.code}) · ${date} · keys: ${Object.keys(llmKeys).join(", ") || "NONE"}`);

  const res = await runWorkflow({
    userId: defaultUserId(),
    slug: WF,
    input: { symbol: spec.code, name: spec.name, source: spec.source },
    trigger: "cloud",
    llmKeys,
    ...(modelId ? { modelId } : {}),
    onStep: (node, status) => {
      if (status === "DONE") log(`  ✓ ${node}`);
      else if (status === "ERROR") log(`  ✗ ${node}`);
    },
  });
  const finishedAt = new Date().toISOString();
  const p_run = {
    run_id: runId,
    workflow: WF,
    market,
    trade_date: date,
    code_sha: process.env.GIT_SHA || null,
    started_at: startedAt,
    finished_at: finishedAt,
  };

  if (res.status !== "COMPLETED") {
    const err = res.error || `run ${res.status}`;
    log(`  run ${res.status}: ${err}`);
    if (!dry && SUPA && SKEY) await rpc("reject_feed_run", { p_run, p_error: err }).catch((e) => log(`  ! reject failed: ${e}`));
    throw new Error(err);
  }

  // Artifacts → cards + steps.
  const byNode = new Map(res.artifacts.map((a) => [a.nodeId, a]));
  const industries = safeJson<TableJson>(byNode.get("industries_table"));
  const stocks = safeJson<TableJson>(byNode.get("stock_table"));
  const cards: Card[] = [
    ...(industries ? industryCards(industries, runId, market, date) : []),
    ...(stocks ? stockCards(stocks, runId, market, date) : []),
  ];

  const steps = STEP_ORDER.map((nodeId, seq) => {
    const a = byNode.get(nodeId);
    if (!a) return null;
    const content = readArtifact(a);
    const isReport = a.kind === "report";
    let output: unknown = null;
    if (!isReport) {
      try {
        output = JSON.parse(content);
      } catch {
        output = null;
      }
    }
    return {
      run_id: runId,
      seq: seq + 1,
      node_id: nodeId,
      kind: isReport ? "agent" : "output",
      label: a.title || nodeId,
      entity: null,
      status: "DONE",
      output,
      report: isReport ? content : null,
    };
  }).filter((s): s is NonNullable<typeof s> => s !== null);

  if (dry) {
    log(`\n-- dry run · ${cards.length} cards, ${steps.length} steps would be published --`);
    log(JSON.stringify({ cards, steps }, null, 2));
    return;
  }
  if (!SUPA || !SKEY) throw new Error("SUPABASE_PROJECT_URL / SUPABASE_SERVICE_ROLE_KEY not set");

  // Every intermediate lands first — RLS keeps them invisible until the
  // commit below publishes their run.
  const stepsRes = await fetch(`${SUPA}/rest/v1/feed_steps`, {
    method: "POST",
    headers: { apikey: SKEY, Authorization: `Bearer ${SKEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(steps),
  });
  if (!stepsRes.ok) throw new Error(`feed_steps → ${stepsRes.status} ${await stepsRes.text()}`);

  const kinds = await feedKinds();
  await rpc("commit_feed_run", { p_run, p_cards: cards, p_kinds: kinds });
  log(`  published ${cards.length} cards (${cards.filter((c) => c.kind === "sector").length} industries, ${cards.filter((c) => c.kind === "stock").length} stocks) as ${kinds.join("+") || "staging"}`);
}

// ── entry ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const raw = (argValue("--market") || "both").toLowerCase();
  const markets: MarketSlug[] = raw === "both" ? ["india", "us"] : [raw as MarketSlug];
  for (const m of markets) {
    if (!MARKETS[m]) {
      console.error(`unknown market "${raw}" — use india, us or both`);
      process.exit(1);
    }
  }
  const dry = process.argv.includes("--dry-run");
  let failed = false;
  for (const m of markets) {
    try {
      await runOne(m, dry);
    } catch (e) {
      failed = true;
      log(`  ${m} failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

// Only when executed directly — card mappers are importable (republish).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
