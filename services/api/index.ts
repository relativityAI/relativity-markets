import express from "express";
import cors from "cors";
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { encrypt, decrypt } from "./crypto.js";
import { getUserSettings, upsertUserSettings } from "../db/settings.js";
import {
  listWatchlistRows,
  getWatchlistRow,
  insertWatchlistRow,
  updateWatchlistRow,
  deleteWatchlistRow,
  listWatchlistAgentIds,
  linkWatchlistAgent,
  unlinkWatchlistAgent,
  listPortfolioRows,
  getPortfolioRow,
  insertPortfolioRow,
  updatePortfolioRow,
  deletePortfolioRow,
  listRunRows,
  listRunSummaries,
  getRunRow,
  updateRunRowForUser,
  deleteRunRow,
  getMeta,
  failStaleRunRows,
  listChatSessionRows,
  getChatSessionRow,
  insertChatSessionRow,
  deleteChatSessionRow,
  listChatMessageRows,
  insertChatMessageRow,
  chatSessionHasLiveTurn,
  touchChatSessionRow,
  backfillRunTokens,
} from "../db/repo.js";
import { fetchUserKeys, ensureUserSettings } from "./provision.js";
import { disabledMcpNames, parseMcpPrefs, runMcpEntries } from "./mcp.js";
import type { McpSourceConfig } from "../harness/tools/sources.js";
import { getModels, getModelIds, getAvailableModelsForUser, getLiveModelsForUser } from "./models.js";
import { getAgentTypes, RUN_INPUT_ERROR } from "./agent-types.js";
import { getSources, searchStocks } from "./discovery.js";
import { searchEntities, listLevel, getGroup, groupsForSymbol, allGroups, GROUP_KEY, type GroupLevel } from "./taxonomy.js";
import { tickerLogoUrl } from "./tickerLogos.js";
import { getPriceHistory, toYahooSymbol } from "../harness/marketdata.js";
import { normalizeQuantRules } from "./metrics.js";
import { keyPool } from "./keypool.js";
import { customProviders, type LlmKeys } from "../harness/model.js";
import { classifyModelError } from "./modelcheck.js";
import type { SkillDraftRequest } from "../harness/drafts.js";
import { getToolCatalog, MCP_LABELS } from "../harness/tools/catalog.js";
import { providerCatalogue } from "../harness/tools/web/providers.js";
import { credentialFor, resolvePin, resolveSearchProviders, searchConfigured, type WebSearchConfig } from "../harness/tools/web/runtime.js";
// Artifact files render workbooks per request — lazy so a bad workbook can't
// take the whole server down.
import type { WorkbookRecipe } from "../harness/artifacts/types.js";
import { defaultPortfolioData } from "./portfolioSeed.js";
import { fetchGoldCandles, fetchMfCandles } from "./altPrices.js";
import { z } from "zod";
import {
  listAllSkillsForUser, saveCustomSkill, deleteCustomSkill, loadBuiltinSkills,
  normalizeSkillFiles, getBuiltinSkillFiles, getCustomSkillFiles, fixSkillMarkdown,
  parseSkillMarkdown, slugifySkillName,
  type SkillFiles,
} from "../harness/skills.js";
import { discoverLocalSkills } from "../harness/agents/skill-paths.js";

// Light harness modules imported directly — NOT via the harness barrel, which
// pulls langgraph + deepagents + every provider SDK. The heavy graph loads
// lazily inside the handlers that run agents (runs/drafts/datasources/pdf/
// trace imports below), so a tsx-watch restart binds the port in ~1s instead
// of re-importing LangChain on every save.
import { listAgents as listHarnessAgents } from "../harness/store.js"; // legacy read only: resolves old UUID agent_name in PDF exports
import { listAgentCards, createAgentCard, updateAgentCard, deleteAgentCard, isBuiltinAgentId, resolveAgentCardForRun, cardToRunInputs } from "../harness/agents/store.js"; // light: zod + fs + sqlite, no graph
import { renderPrompt } from "../harness/agents/promptFiles.js"; // light: reads prompt docs off disk
import { formatRunInputs } from "../harness/agents/schema.js"; // light: zod spec
import { selectRunSkills, pluginsForSkills } from "../harness/plugins.js"; // light: fs, no graph
import { verdictForRun, priceChangeSince } from "../harness/agents/insights.js";
import { HORIZONS, samplesAt, score, type Accuracy, type Horizon, type Sample } from "../harness/agents/accuracy.js";
import { loadSystemPrompts } from "../harness/prompts.js";
import {
  listPlugins,
  getPlugin,
  pluginSkills,
  skillSourceUrl,
  updatePluginMeta,
  deletePlugin,
  readPluginFiles,
  readPluginFile,
  writePluginFiles,
  normalizePluginFiles,
  importPluginFromUrl,
  importPluginFromZip,
  initPlugins,
} from "../harness/plugins.js";
import { syncHub, readHubState } from "../harness/hub.js";
import { renderFigures } from "../harness/report/builder.js"; // re-render stored figures on read — old runs pick up figure-kit style changes
import type { PluginRecord, ReportDocument, Verdict } from "../harness/index.js";
import { stopCronService, drainActiveCronRuns, createCronJob, listCronJobs, getCronJob, updateCronJob, deleteCronJob, runCronJobNow, listCronRuns, occurrencesOfJob } from "../gateway/scheduler.js";
import { createGateway } from "../gateway/index.js";
import { laneAcquire, laneRelease } from "../gateway/lanes.js";
import { publish } from "../gateway/hub.js";
import { resourceUsage } from "../gateway/health.js";
import { startWatchlistBatch } from "./batch.js"; // light: repo + lanes, harness loads lazily inside
import multer from "multer";
import { requireAuth, resolveUserFromToken, type AuthedRequest } from "./auth.js";
import { log, paint } from "./logger.js";
import type { TraceRowEvent } from "../harness/trace.js";
import { bootTracing } from "../harness/tracing.js";

// Langfuse tracing (callback handler) — no-op without env keys.
await bootTracing();
// Plugins: move legacy custom skills, seed metadata rows, backfill run/rule
// plugin references. Idempotent; cheap after the first run.
await initPlugins();
// Token columns (v14): copy the usage event off every pre-v14 trace once,
// so the insights tab's history isn't blank. Deferred — it reads traces.
setTimeout(() => {
  try {
    backfillRunTokens();
  } catch (e: any) {
    console.warn(`[runs] token backfill failed: ${e?.message || e}`);
  }
}, 0).unref();
// Local-skill scan: ~1s of frontmatter parsing across ~770 SKILL.md files on a
// loaded machine. Warm it on a later tick — after the port is bound — so the
// first /api/skills of a fresh process isn't the one that pays for it. The
// mtime cache keeps every rescan after that at ~30ms.
setTimeout(() => {
  try {
    discoverLocalSkills();
  } catch (e: any) {
    console.warn(`[skills] local warm-up failed: ${e?.message || e}`);
  }
}, 0).unref();
// Hub: background refresh of data/hub-cache from relativity-hub — cache-first,
// so the library serves the previous tree instantly and a GitHub outage never
// empties it. Gated: no network in unit suites, HUB_SYNC=0 opts out.
if (!process.env.VITEST && process.env.HUB_SYNC !== "0") {
  void syncHub().catch((e) => console.warn(`[hub] boot sync failed: ${e?.message || e}`));
}

const METHOD_COLORS: Record<string, string> = {
  GET: "1;32",
  POST: "1;33",
  PUT: "1;34",
  PATCH: "1;35",
  DELETE: "1;31",
  OPTIONS: "1;36",
};

const normalizeEval = (ev: any): any =>
  ev ? { ...ev, quantitative: normalizeQuantRules(ev.quantitative || []) } : ev;

function methodColor(method: string): string {
  return METHOD_COLORS[method] || "37";
}

function statusColor(code: number): string {
  if (code >= 500) return "1;31";
  if (code >= 400) return "1;33";
  if (code >= 300) return "36";
  return "1;32";
}

// Harness persistence: agents and skills live as markdown on the filesystem
// (data/agents/**, data/skills/**) — no adapter installation needed.

const app = express();
app.set("trust proxy", 1);

/** A GET the SPA owns: a browser navigation (no /api prefix) must fall
 *  through to index.html — the client always calls these as /api/...,
 *  marked by the strip middleware below. */
const apiOnly = (req: express.Request, _res: express.Response, next: express.NextFunction): void => {
  (req as unknown as { apiPath?: boolean }).apiPath ? next() : next("route");
};
// Clients call /api/... — in dev vite's proxy and in docker nginx stripped the
// prefix. With UI+API in one process nothing else does, so strip it here.
// (req as any).apiPath marks stripped requests so the SPA fallback can skip them.
app.use(((req, _res, next) => {
  if (req.url === "/api" || req.url.startsWith("/api/")) {
    req.url = req.url.slice(4);
    (req as unknown as { apiPath?: boolean }).apiPath = true;
  }
  next();
}) as express.RequestHandler);
app.use(cors());
app.use(express.json({ limit: "10mb" }));

// ---- request context: id + response-body capture (for error logging) ----
app.use((req, res, next) => {
  (req as any)._reqId = randomUUID().slice(0, 8);
  res.setHeader("X-Rel-Request-Id", (req as any)._reqId);

  const json = res.json.bind(res);
  (res as any).json = (body: unknown) => {
    (res as any)._jsonBody = body;
    return json(body);
  };
  next();
});

// ---- gzip: JSON bodies only. SSE, PDFs, artifacts and small replies pass
// through untouched; big payloads (run traces, skill lists) shrink ~6x. ----
const GZIP_MIN_BYTES = 8 * 1024;
const GZIP_MAX_BYTES = 8 * 1024 * 1024; // above this, blocking the loop costs more than the bytes saved
app.use((req, res, next) => {
  if (!/\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) return next();
  const send = res.send.bind(res);
  res.send = ((body: unknown) => {
    const type = String(res.getHeader("Content-Type") || "");
    const size = typeof body === "string" ? Buffer.byteLength(body) : Buffer.isBuffer(body) ? body.length : 0;
    const compressible =
      !res.headersSent &&
      !res.getHeader("Content-Encoding") &&
      type.includes("json") &&
      size >= GZIP_MIN_BYTES &&
      size <= GZIP_MAX_BYTES;
    if (!compressible) return send(body);
    const gz = gzipSync(body as string | Buffer);
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Length", String(gz.length));
    return send(gz);
  }) as typeof res.send;
  next();
});

// ---- access log: every call, every detail ----
app.use((req, res, next) => {
  const t = Date.now();
  res.on("finish", () => {
    const reqId = (req as any)._reqId || "-";
    const ms = Date.now() - t;
    const bytes = Number(res.getHeader("content-length") || 0);

    const parts = [
      paint(req.method, methodColor(req.method)),
      req.originalUrl,
      "->",
      paint(String(res.statusCode), statusColor(res.statusCode)),
      paint(`(${ms}ms, ${bytes ? (bytes / 1024).toFixed(1) + "KB" : "no body"})`, ms >= 1000 ? "1;33" : "2"),
      paint(`ip=${req.ip || "-"}`, "2"),
    ];

    if (req.method === "POST" && req.path === "/analysis") {
      const b = req.body || {};
      parts.push(
        paint(
          `body=${JSON.stringify({
            symbol: b.symbol,
            share_name: b.share_name,
            agent_name: b.agent_name,
            model: b.model,
            web_search: !!b.web_search,
            documents: (b.documents || []).length,
            web_sources: (b.web_sources || []).length,
          })}`,
          "36",
        ),
      );
    }

    const msg = parts.join(" ");

    // Keep the access log out of the default INFO stream — the UI polls
    // /health and friends constantly. Errors always log; slow calls log at
    // INFO; routine 2xx/3xx only surface with LOG_LEVEL=debug.
    if (res.statusCode >= 400) {
      const resp = (res as any)._jsonBody;
      const errStr = resp ? JSON.stringify(resp) : "";
      log.error(`[http:${reqId}]`, `${msg}${errStr ? ` ${paint(`resp=${errStr.slice(0, 500)}`, "1;35")}` : ""}`);
    } else if (ms >= 1000) {
      log.info(`[http:${reqId}]`, msg);
    } else {
      log.debug(`[http:${reqId}]`, msg);
    }
  });
  next();
});

// ---- simple per-IP rate limiter (agent runs are token-heavy) ----
const WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();
app.use((req, _res, next) => {
  if (req.method === "OPTIONS") return next();
  if (req.method !== "POST" || req.path !== "/analysis") return next();
  const ip = req.ip || "unknown";
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (arr.length >= config.rateLimitPerMin) {
    _res.status(429).json({ error: `Rate limit reached (${config.rateLimitPerMin}/min)` });
    return;
  }
  arr.push(now);
  hits.set(ip, arr);
  next();
});



// ── routes ─────────────────────────────────────────────────────────────

// ---- health ----
app.get("/health", async (_req, res) => {
  let dbOk = false;
  try {
    dbOk = getMeta("first_run_at") != null;
  } catch {
    dbOk = false;
  }
  // `resources`: the gateway process's own usage (cpu/memory/event-loop/lanes).
  res.json({ ok: 1, db: dbOk, resources: resourceUsage() });
});

// Data-source chips in the navbar — one real probe per configured MCP
// server (list derived from harness config, cached a minute; see datasources.ts).
app.get("/health/sources", async (_req, res) => {
  try {
    // Lazy: run-config (→ tool sources) + MCP probes pull the heavy graph.
    const { loadRunFileConfig, resolveRunConfig } = await import("../harness/run-config.js");
    const { healthSources } = await import("./datasources.js");
    const { config: fileCfg } = loadRunFileConfig();
    const resolved = resolveRunConfig(process.env, fileCfg);
    res.json({ ok: 1, sources: await healthSources(resolved.tools?.mcp ?? []) });
  } catch (e: any) {
    res.status(503).json({ ok: 0, sources: {}, error: e.message });
  }
});

// ── user settings (encrypted API keys) ────────────────────────────────

app.get("/user/settings", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const data = await getUserSettings(userId);
    if (!data) return res.json({ llm_keys: {} });

    const llmKeysMasked: Record<string, string> = {};
    if (data.llm_keys_encrypted && typeof data.llm_keys_encrypted === "object") {
      for (const [k, v] of Object.entries(data.llm_keys_encrypted)) {
        // Tavily is included (masked): the client reads its presence to decide
        // whether the "add Tavily key" nag should show.
        try {
          const raw = decrypt(v);
          // An empty stored value is not a key — don't mask it into a truthy string.
          if (raw.trim()) llmKeysMasked[k] = raw.length > 8 ? raw.slice(0, 3) + "****" + raw.slice(-4) : "****";
        } catch {
          // Not valid ciphertext — a legacy plaintext value was stored; still counts as set.
          if (String(v).trim()) llmKeysMasked[k] = "****";
        }
      }
    }

    res.json({ llm_keys: llmKeysMasked, prefs: data.prefs ?? {} });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.put("/user/settings", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { llm_keys } = req.body || {};

    const patch: Record<string, unknown> = {};
    // Merge instead of replace: llm_keys_encrypted carries unrelated keys
    // (custom MCP credentials), plus the client only ever sees masked values,
    // so a full replace would drop or corrupt them.
    if (llm_keys === null) {
      patch.llm_keys_encrypted = {};
    } else if (llm_keys !== undefined && typeof llm_keys === "object") {
      const existing = await getUserSettings(userId);
      const encrypted: Record<string, string> = { ...(existing?.llm_keys_encrypted || {}) };
      for (const [k, v] of Object.entries(llm_keys as Record<string, string>)) {
        encrypted[k] = v ? encrypt(String(v)) : "";
      }
      patch.llm_keys_encrypted = encrypted;
    }

    // Non-secret prefs (string values only) merge like keys do.
    const { prefs } = req.body || {};
    if (prefs !== undefined && typeof prefs === "object" && prefs !== null) {
      const existing = await getUserSettings(userId);
      patch.prefs = { ...(existing?.prefs || {}), ...(prefs as Record<string, string>) };
    }

    await upsertUserSettings(userId, patch as any);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.delete("/user/settings/llm-key/:keyName", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const keyName = String(req.params.keyName);

    const data = await getUserSettings(userId);
    if (!data || !data.llm_keys_encrypted || !data.llm_keys_encrypted[keyName]) {
      return res.status(404).json({ error: "Key not found" });
    }

    const updated = { ...data.llm_keys_encrypted } as Record<string, string>;
    delete updated[keyName];

    await upsertUserSettings(userId, { llm_keys_encrypted: updated });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// ---- web search provider platform config ----

/**
 * The web-search half of platform config: every provider the registry knows,
 * whether this user (or the server env) has a credential for it, the current
 * pin, and whether a search would actually run right now. The navbar's
 * "setup needed" tag and Settings → Web Search both read this.
 */
app.get("/web/providers", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { llmKeys, prefs } = await fetchUserKeys(userId);
    const cfg: WebSearchConfig = {
      provider: resolvePin(prefs.web_search_provider),
      keys: llmKeys,
      env: process.env,
    };
    const providers = providerCatalogue().map((p) => ({
      ...p,
      // Key-free providers (and base-url providers with a URL set) are ready.
      configured: p.requiresCredential ? Boolean(credentialFor(p, cfg)) : true,
    }));
    res.json({
      provider: cfg.provider ?? "",
      ready: searchConfigured(cfg),
      autoDetect: resolveSearchProviders({ ...cfg, provider: undefined }).map((p) => p.id),
      providers,
    });  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// ---- agent types (card picker, with one-line descriptions) ----

/** Agent type list (harness/agents/schema.ts) — static, no auth. */
app.get("/agent-types", (_req, res) => {
  res.json(getAgentTypes());
});

// ---- agents (saved configuration cards) ----
// The built-in `default` card ships in the codebase and is read-only; user
// cards live in the user_agents table. Every run rides one (default when
// no agent_id is sent).

/** The built-in default first, then the user's saved agents. */
app.get("/agents", requireAuth, async (req, res) => {
  try {
    res.json(await listAgentCards((req as AuthedRequest).user.id));
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Per-agent insights — the agent's completed runs grouped by stock, each
 *  with its verdict history and the price move since the latest verdict.
 *  Read-only: no new table, no seeded data, prices from the live history. */
app.get("/agents/:id/insights", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const agentId = String(req.params.id);
    const done = new Set(["complete", "completed", "success"]);
    const rows = (await listRunSummaries(userId)).filter(
      (r) => r.agent_id === agentId && done.has(String(r.status || "").toLowerCase()),
    );
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = `${String(r.source || "").toUpperCase()}:${r.symbol}`;
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }
    const pooled = { "1w": [], "1m": [], "3m": [] } as Record<Horizon, Sample[]>;
    const stocks = await Promise.all(
      [...groups.values()].map(async (runs) => {
        runs.sort((a, b) => +new Date(a.created_at || 0) - +new Date(b.created_at || 0));
        const last = runs[runs.length - 1];
        const history = runs
          .map((r) => ({ date: r.created_at || "", verdict: verdictForRun(r) }))
          .filter((p): p is { date: string; verdict: string } => !!p.date && !!p.verdict);
        const prices = await getPriceHistory(String(last.symbol), "2y", last.source || undefined).catch(() => null);
        const candles = prices?.candles ?? [];
        // The same candles score every horizon — no extra fetches.
        const accuracy = {} as Record<Horizon, Accuracy>;
        for (const horizon of Object.keys(HORIZONS) as Horizon[]) {
          const samples = samplesAt(runs, candles, HORIZONS[horizon]);
          pooled[horizon].push(...samples);
          accuracy[horizon] = score(samples);
        }
        return {
          symbol: String(last.symbol || ""),
          share_name: String(last.share_name || last.symbol || ""),
          source: last.source || null,
          last_verdict: verdictForRun(last),
          last_verdict_date: last.created_at || null,
          history,
          price: prices ? priceChangeSince(prices.candles, last.created_at) : null,
          accuracy,
        };
      }),
    );
    stocks.sort((a, b) => +new Date(b.last_verdict_date || 0) - +new Date(a.last_verdict_date || 0));
    // The agent's own score: every stock's verdicts pooled per horizon.
    const accuracy = Object.fromEntries(
      (Object.keys(HORIZONS) as Horizon[]).map((h) => [h, score(pooled[h])]),
    ) as Record<Horizon, Accuracy>;
    res.json({ stocks_analyzed: stocks.length, stocks, accuracy });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** The prompt an agent step opens with — the editor node card's read-only
 *  "Agent default" preview. Mirrors startAnalysisRun's composition (task
 *  template: screener vs research, resolved group, skill pick, run inputs);
 *  runtime-only blocks (portfolio/history/prior research) aren't previewed. */
app.get("/agents/:id/default-prompt", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const card = await resolveAgentCardForRun(userId, String(req.params.id));
    const entity = String(req.query.entity || "");
    const qSkills = String(req.query.skills || "").split(",").filter(Boolean);
    let inputs: Record<string, string> = {};
    try {
      inputs = JSON.parse(String(req.query.inputs || "{}")) || {};
    } catch {
      // unparseable inputs → preview without them, never a 500
    }
    const group = GROUP_KEY.test(entity) ? getGroup(entity) : null;
    const source = entity.startsWith("US:") ? "SEC" : "NSE";
    // The same skill pick the run makes: request → card → the plugins' skills.
    const cardInputs = cardToRunInputs(card);
    const requested = qSkills.length ? qSkills : cardInputs.skillIds.length ? cardInputs.skillIds : undefined;
    const skillIds = selectRunSkills(pluginsForSkills(requested ?? []), requested);
    const prompt =
      renderPrompt(card.type, {
        symbol: entity,
        source,
        skill: skillIds[0] ?? "the assigned skill",
        group: group ? "1" : "",
        level: group?.level.replace(/_/g, " "),
        name: group?.name,
        count: group?.count,
        key: group?.key,
      }) + formatRunInputs(card.type, inputs);
    res.json({ prompt });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Create an agent card; the id is slugged from the name. */
app.post("/agents", requireAuth, async (req, res) => {
  try {
    const card = await createAgentCard((req as AuthedRequest).user.id, req.body);
    if (!card) return res.status(400).json({ error: "Invalid agent card — check the fields and try again." });
    res.status(201).json({ ...card, built_in: false });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** Merge a partial update; built-in cards are read-only (403). */
app.put("/agents/:id", requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    if (isBuiltinAgentId(id)) {
      return res.status(403).json({ error: "Built-in agents are read-only." });
    }
    const card = await updateAgentCard((req as AuthedRequest).user.id, id, req.body);
    if (!card) return res.status(404).json({ error: "Agent not found." });
    res.json({ ...card, built_in: false });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** Delete a user agent; built-in cards are protected (403). */
app.delete("/agents/:id", requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    if (isBuiltinAgentId(id)) {
      return res.status(403).json({ error: "Built-in agents are read-only." });
    }
    const ok = await deleteAgentCard((req as AuthedRequest).user.id, id);
    if (!ok) return res.status(404).json({ error: "Agent not found." });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ---- plugins ----
// A plugin = a directory on disk (skills/ + optional plugin.json); metadata
// (sources, tags, version, disclaimer) lives in the `plugins` table.
// Relativity plugins (origin=relativity) are read-only; custom ones edit.

const pluginView = (p: PluginRecord) => {
  const { dir: _dir, ...rest } = p;
  return rest; // never leak the server-side directory path
};

/** List every plugin with its skill count (workspace directory). */
app.get("/plugins", apiOnly, (_req, res) => {
  try {
    res.json(listPlugins().map(pluginView));
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Hub sync status — feeds the library's staleness badge (cache-first: the
 *  skills below always come from data/hub-cache, this only says how old). */
app.get("/hub", apiOnly, requireAuth, (_req, res) => {
  try {
    res.json(readHubState());
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// Registered before GET /plugins/:id so "import" is never read as an id.
app.post("/plugins/import-url", requireAuth, async (req, res) => {
  try {
    const url = String(req.body?.url || "").trim();
    if (!url) return res.status(400).json({ error: "url is required" });
    const result = await importPluginFromUrl(url);
    if (!result.plugin) return res.status(400).json({ error: result.error || "Import failed" });
    res.status(201).json({ ...pluginView(result.plugin), warning: result.error });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

const pluginZipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 } });
app.post("/plugins/import", requireAuth, pluginZipUpload.single("file"), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "a plugin zip file is required" });
    const result = await importPluginFromZip(file.buffer);
    if (!result.plugin) return res.status(400).json({ error: result.error || "Import failed" });
    res.status(201).json({ ...pluginView(result.plugin), warning: result.error });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** One plugin with its full skill list (detail page). */
/**
 * Every skill of every plugin, denormalized for the library table — one row
 * per skill with its owning plugin + the upstream file URL for the Source cell.
 */
app.get("/plugins/skills", apiOnly, requireAuth, (_req, res) => {
  try {
    const rows = listPlugins().flatMap((p) =>
      pluginSkills(p.id).map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        category: s.category,
        source_url: skillSourceUrl(p.id, s.id),
        plugin: {
          id: p.id,
          display_name: p.display_name,
          origin: p.origin,
          verified: p.verified,
          country: p.country,
          avatar: p.avatar,
          version_date: p.version_date,
          updated_at: p.updated_at,
          sources: p.sources,
          install_source: p.install_source,
        },
      })),
    );
    res.json(rows);
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.get("/plugins/:id", apiOnly, requireAuth, async (req, res) => {
  try {
    const plugin = getPlugin(String(req.params.id));
    if (!plugin) return res.status(404).json({ error: "Plugin not found" });
    res.json({ ...pluginView(plugin), skills: pluginSkills(plugin.id) });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Editable metadata — custom plugins only (Relativity → 403). */
app.put("/plugins/:id", requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const plugin = getPlugin(id);
    if (!plugin) return res.status(404).json({ error: "Plugin not found" });
    if (plugin.origin !== "custom") return res.status(403).json({ error: plugin.origin === "hub" ? "Hub plugins are read-only" : "Relativity plugins are read-only" });
    const updated = await updatePluginMeta(id, (req.body?.meta ?? req.body) ?? {});
    if (!updated) return res.status(400).json({ error: "No valid metadata fields to update" });
    res.json(pluginView(updated));
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.delete("/plugins/:id", requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const plugin = getPlugin(id);
    if (!plugin) return res.status(404).json({ error: "Plugin not found" });
    if (plugin.origin !== "custom") return res.status(403).json({ error: plugin.origin === "hub" ? "Hub plugins are read-only" : "Relativity plugins cannot be deleted" });
    deletePlugin(id);
    res.json({ deleted: true });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** The plugin's files as a flat path→content map (the navigator). */
app.get("/plugins/:id/files", requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    if (!getPlugin(id)) return res.status(404).json({ error: "Plugin not found" });
    // ?tree=1 → paths only (the navigator draws its tree from keys);
    // ?path=<p> → one file (the viewer never needs the other 3,500).
    // No param keeps the full map for anything that still wants it.
    const one = req.query.path != null ? String(req.query.path) : "";
    if (one) {
      const content = readPluginFile(id, one);
      if (content == null) return res.status(404).json({ error: "File not found" });
      return res.json({ files: { [one]: content }, skipped: [] });
    }
    if (req.query.tree != null) {
      const { files, skipped } = readPluginFiles(id, { pathsOnly: true });
      return res.json({ paths: Object.keys(files), skipped });
    }
    res.json(readPluginFiles(id));
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Write files into a custom plugin (merge; `deleted` removes paths). */
app.put("/plugins/:id/files", requireAuth, async (req, res) => {
  try {
    const id = String(req.params.id);
    const plugin = getPlugin(id);
    if (!plugin) return res.status(404).json({ error: "Plugin not found" });
    if (plugin.origin !== "custom") return res.status(403).json({ error: plugin.origin === "hub" ? "Hub plugins are read-only" : "Relativity plugins are read-only" });
    const rawFiles = req.body?.files;
    const files = normalizePluginFiles(rawFiles);
    const deleted = Array.isArray(req.body?.deleted) ? req.body.deleted.map(String) : [];
    // An empty (or absent) map means "nothing to write" — normalizePluginFiles
    // rejects it, which is right for a bare write and wrong for a delete-only
    // save, where there is no content to write by definition. Without this,
    // deleting a file always came back 400.
    const nothingToWrite =
      files === null &&
      (rawFiles == null || (typeof rawFiles === "object" && !Array.isArray(rawFiles) && Object.keys(rawFiles as object).length === 0));
    if (!files && !nothingToWrite) {
      return res.status(400).json({ error: "Invalid files: values must be strings, no absolute paths, no \"..\", folders end with \"/\" and hold no content." });
    }
    if (nothingToWrite && !deleted.length) {
      return res.status(400).json({ error: "Nothing to write" });
    }
    const toWrite = files ?? {};
    if (!writePluginFiles(id, toWrite, deleted)) return res.status(400).json({ error: "Could not write those files" });
    // Answer with only the paths that were written: the navigator merges them
    // into what it already holds. Echoing the whole tree back made every save
    // ship the plugin's full size a second time.
    const written: Record<string, string> = {};
    const skipped: string[] = [];
    for (const p of Object.keys(toWrite)) {
      const content = readPluginFile(id, p);
      if (content == null) skipped.push(p);
      else written[p] = content;
    }
    res.json({ files: written, skipped });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** MCP servers for the Settings page and the New Run toggles: the
 *  preconfigured ones (harness config) plus the user's own, each with its
 *  url, enabled flag, live probe status and tool list.
 *  `?refresh=1` busts the one-minute probe cache (the Retry button). */
app.get("/mcp-sources", requireAuth, async (req, res) => {
  try {
    // Lazy: run-config + MCP probes pull the heavy graph (see /health/sources).
    const [{ loadRunFileConfig, resolveRunConfig }, { probeAll }] = await Promise.all([
      import("../harness/run-config.js"),
      import("./datasources.js"),
    ]);
    const userId = (req as AuthedRequest).user.id;
    const { config: fileCfg } = loadRunFileConfig();
    const resolved = resolveRunConfig(process.env, fileCfg);
    const configured = resolved.tools?.mcp ?? [];
    const { llmKeys, prefs } = await fetchUserKeys(userId);
    const entries = runMcpEntries(configured, prefs);
    const probes = await probeAll(entries, {
      keys: llmKeys,
      fresh: req.query.refresh === "1",
      scope: userId,
    });
    const off = disabledMcpNames(prefs);
    const catalog = getToolCatalog();
    const configuredNames = new Set(configured.map((c) => c.name));

    // What the run will see: live tools narrowed by the config's allow-list;
    // the static list (allow, else every catalog tool this name prefixes)
    // only when the probe couldn't reach the server.
    const toolsFor = (entry: McpSourceConfig, probe: (typeof probes)[string] | undefined) => {
      const live = probe?.status === "up" && probe.tools.length ? probe.tools : null;
      if (!live) {
        return entry.allow?.length
          ? entry.allow
          : catalog.filter((t) => t.name.startsWith(`${entry.name}_`)).map((t) => t.name);
      }
      return entry.allow?.length ? live.filter((t) => entry.allow!.includes(t)) : live;
    };
    const row = (entry: McpSourceConfig, custom: boolean) => {
      const p = probes[entry.name];
      const keyName = entry.keyFrom ?? null;
      return {
        name: entry.name,
        label: MCP_LABELS[entry.name] ?? entry.name,
        required: entry.required ?? true,
        url: entry.url ?? (entry.urlEnv ? process.env[entry.urlEnv] ?? "" : ""),
        urlEnv: entry.urlEnv ?? "",
        enabled: !off.has(entry.name),
        custom,
        status: p?.status ?? "down",
        error: p?.error ?? null,
        lastChecked: p?.at ?? null,
        keyName,
        hasKey: keyName ? !!llmKeys[keyName] : false,
        tools: toolsFor(entry, p),
      };
    };

    res.json({
      servers: [
        ...configured.map((e) => row(e, false)),
        ...entries.filter((e) => !configuredNames.has(e.name)).map((e) => row(e, true)),
      ],
    });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Test-connection for the add/edit dialog: one fresh probe of the url the
 *  user is about to save — same validation, same honest result. `key` (when
 *  the form has one) rides along as the standard static Bearer credential. */
app.post("/mcp-sources/test", requireAuth, async (req, res) => {
  try {
    const { probeEntry } = await import("./datasources.js"); // lazy: MCP adapters are heavy
    const url = String(req.body?.url ?? "").trim();
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
        return res.status(400).json({ error: "URL must be http:// or https://" });
    } catch {
      return res.status(400).json({ error: "URL must be a full URL, e.g. https://example.com/mcp" });
    }
    const key = typeof req.body?.key === "string" && req.body.key.trim() ? req.body.key.trim() : "";
    res.json(
      await probeEntry(
        { name: "test", url, ...(key ? { keyFrom: "testKey" } : {}) },
        { keys: { testKey: key }, fresh: true, scope: (req as AuthedRequest).user.id },
      ),
    );
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// ---- skills (built-in library + per-user custom skills) ----

/** List every skill available to the user: built-ins plus their own customs. */
app.get("/skills", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const skills = await listAllSkillsForUser(userId);
    // The list is the picker's index — name, description, tags, category.
    // `body`/`markdown` are the SKILL.md itself and `references` every
    // reference file's full text (together ~20MB across 1,000 skills);
    // `dir` is a server-side path. GET /skills/:id serves all of them.
    res.json(
      skills.map((s) => {
        const summary: Record<string, unknown> = { ...s };
        delete summary.body;
        delete summary.markdown;
        delete summary.references;
        delete summary.dir;
        return summary;
      }),
    );
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Full markdown of one skill (builtin or custom) for the editor. */
app.get("/skills/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const skills = await listAllSkillsForUser(userId);
    const skill = skills.find((s) => s.id === req.params.id);
    if (!skill) return res.status(404).json({ error: "Skill not found" });
    const record = (skill.source === "custom"
      ? getCustomSkillFiles(userId, skill.id)
      : getBuiltinSkillFiles(skill.id)) ?? { skillId: skill.id, markdown: "", files: {} };
    res.json({ ...skill, markdown: record.markdown, files: record.files });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Validate skill markdown without saving (editor live-check). */
app.post("/skills/validate", requireAuth, async (req, res) => {
  try {
    const md = String(req.body?.markdown || "");
    if (!md.trim()) {
      return res.json({ valid: false, issues: [{ line: 1, message: "empty markdown", severity: "error" }] });
    }
    const { skill, issues } = parseSkillMarkdown(md, "custom");
    const hasErrors = issues.some((i) => i.severity === "error");
    const fixed = hasErrors ? fixSkillMarkdown(md, String(req.body?.fallbackName || "")) : null;
    res.json({ valid: !!skill, parsed: skill, issues, fixed });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/** Pull {markdown, files} from a skills write body. A whole-tree `files`
 *  payload wins over a bare `markdown` one; both are rejected when unusable. */
function skillWriteBody(body: any): { ok: true; markdown: string; files?: SkillFiles } | { ok: false; error: string } {
  if (body?.files !== undefined) {
    const files = normalizeSkillFiles(body.files);
    if (!files) {
      return { ok: false, error: "Invalid files: SKILL.md is required and non-empty, folder paths end with \"/\" and hold no content, and no path may be absolute or contain \"..\"." };
    }
    return { ok: true, markdown: files["SKILL.md"], files };
  }
  const markdown = String(body?.markdown || "");
  if (!markdown.trim()) return { ok: false, error: "markdown is required" };
  return { ok: true, markdown };
}

/** Create or update a custom skill from markdown (or a whole file tree). */
app.post("/skills", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const body = skillWriteBody(req.body);
    if (!body.ok) return res.status(400).json({ error: body.error });
    const { skill, issues } = await saveCustomSkill(userId, body.markdown, body.files);
    if (!skill) {
      const hard = issues.filter((i) => i.severity === "error");
      return res.status(400).json({ error: "skill failed validation", issues: hard.length ? hard : issues });
    }
    res.status(201).json({ skill, issues });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// Update a skill's markdown. Works for custom skills (saved in place) and
// built-ins (fork-on-save: the user's edit is stored as a custom skill with
// the same id, which shadows the builtin for this user from then on).
app.put("/skills/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    const body = skillWriteBody(req.body);
    if (!body.ok) return res.status(400).json({ error: body.error });
    const markdown = body.markdown;

    const { skill: parsed, issues } = parseSkillMarkdown(markdown, "custom");
    if (!parsed) {
      const hard = issues.filter((i) => i.severity === "error");
      return res.status(400).json({ error: "skill failed validation", issues: hard.length ? hard : issues });
    }
    if (parsed.id !== id) {
      return res.status(400).json({
        error: `The document's name ("${parsed.id}") does not match the skill being edited ("${id}"). Fix the name line in the frontmatter.`,
        issues,
      });
    }
    const { skill } = await saveCustomSkill(userId, markdown, body.files);
    res.json({ skill, issues });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.delete("/skills/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    if (loadBuiltinSkills().some((s) => s.id === req.params.id)) {
      return res.status(400).json({ error: "Built-in skills cannot be deleted" });
    }
    await deleteCustomSkill(userId, String(req.params.id));
    res.json({ deleted: true });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// ---- AI skill authoring (conversational, validated drafts) ----
app.post("/skills/draft", requireAuth, async (req, res) => {
  try {
    const { skillDraftTurn } = await import("../harness/drafts.js"); // lazy: LangChain
    const userId = (req as AuthedRequest).user.id;
    const body = req.body || {};
    const { llmKeys, prefs } = await fetchUserKeys(userId);
    const draftReq: SkillDraftRequest = {
      user_id: userId,
      model_id: String(body.model_id || keyPool.getDefaultModel(llmKeys)),
      llm_keys: llmKeys,
      web_provider: prefs.web_search_provider || undefined,
      messages: Array.isArray(body.messages) ? body.messages : [],
      requirements: typeof body.requirements === "string" ? body.requirements : "",
      current_draft: typeof body.current_draft === "string" ? body.current_draft : "",
    };
    const out = await skillDraftTurn(draftReq);
    res.json(out);
  } catch (e: any) {
    console.error("[skills/draft] FAILED:", e?.name, e?.message);
    if (e?.stack) console.error("[skills/draft] stack:", e.stack);
    const friendly =
      /No API key|api key/i.test(String(e?.message))
        ? e.message
        : `Skill drafting failed: ${e?.message || "unknown error"}. Try again or pick a different model.`;
    res.status(503).json({ error: friendly });
  }
});

// ---- analysis runs (authenticated, scoped to the signed-in user) ----
// POST /analysis is the live analysis entry point: it runs a harness agent
// (SOUL + skills + budget) and returns the typed ReportDocument.

app.post("/analysis", requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const symbol = String(body.symbol || "").trim();
    const source = String(body.source || "NSE").toUpperCase();
    if (!symbol) return res.status(400).json({ error: "symbol is required" });
    if (source !== "NSE" && source !== "SEC") return res.status(400).json({ error: "source must be NSE or SEC" });
    // Request contract: an agent card, plugin(s) or skills — at least one.
    const pluginIds = Array.isArray(body.plugin_ids) ? body.plugin_ids.map(String).filter(Boolean) : [];
    const skillIds = Array.isArray(body.skills) && body.skills.length ? body.skills.map(String) : undefined;
    const agentId = body.agent_id ? String(body.agent_id) : undefined;
    if (!pluginIds.length && !skillIds?.length && !agentId) {
      return res.status(400).json({ error: "agent_id, plugin_ids or skills is required — pick an agent or a plugin" });
    }
    const mcpEnabled = Array.isArray(body.mcp_enabled) ? body.mcp_enabled.map(String).filter(Boolean) : undefined;
    // New Run's yfinance toggle — default ON when the client omits it.
    const yahooEnabled = typeof body.yahoo_enabled === "boolean" ? body.yahoo_enabled : undefined;
    const prompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim() : undefined;
    // Prior turns of a portfolio chat — plain text, capped (runs.ts appends
    // it to the prompt after the portfolio block).
    const history = typeof body.history === "string" && body.history.trim() ? body.history.slice(0, 8000) : undefined;
    // The New Run form's per-type fields, keyed by the agent type's spec —
    // validated against that spec inside startAnalysisRun.
    const inputs =
      body.inputs && typeof body.inputs === "object" && !Array.isArray(body.inputs)
        ? (body.inputs as Record<string, unknown>)
        : undefined;

    const userId = (req as AuthedRequest).user.id;

    // Main lane: manual runs hold their own admission pool, so a burst of
    // scheduled fires can never starve this button. Released when the run
    // settles (onDone fires exactly once — runs.ts contract).
    const slot = randomUUID();
    if (!laneAcquire("main", slot)) {
      return res.status(429).json({ error: "Too many runs in flight — wait for one to finish." });
    }
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        laneRelease("main", slot);
      }
    };

    // Budget override (--max-steps): only present keys are
    // forwarded, so an absent flag keeps the default budget.
    const budgetOverride: { maxSteps?: number } = {};
    for (const [key, raw] of [["maxSteps", body.max_steps]] as const) {
      if (raw == null || raw === "") continue;
      const n = Number(raw);
      if (Number.isFinite(n)) budgetOverride[key] = n;
    }

    // Placeholder row + fire-and-forget launch (runs.ts owns both); the UI
    // redirects to the result page from the returned id. Lazy import: the
    // harness graph (langgraph, deepagents, provider SDKs) loads here, not
    // at boot.
    const { startAnalysisRun } = await import("./runs.js");
    let runId: string;
    try {
      runId = await startAnalysisRun({
        userId,
        symbol,
        shareName: body.share_name ? String(body.share_name) : undefined,
        source,
        pluginIds: pluginIds.length ? pluginIds : undefined,
        skillIds,
        mcpEnabled,
        yahooEnabled,
        model: body.model ? String(body.model) : undefined,
        systemPrompt: body.system_prompt ? String(body.system_prompt) : undefined,
        prompt,
        inputs,
        history,
        budget: budgetOverride,
        agentId,
        onDone: (err, id) => {
          release();
          publish("agent", userId, {
            event: err ? "failed" : "done",
            run_id: id ?? null,
            error: err?.message ?? null,
          });
        },
      });
    } catch (e) {
      release();
      throw e;
    }
    publish("agent", userId, { event: "started", run_id: runId, symbol, source });
    res.json({ id: runId, status: "RUNNING" });
  } catch (e: any) {
    // The agent type's own spec rejected the inputs — a 400, not a 503.
    if (e?.code === RUN_INPUT_ERROR) return res.status(400).json({ error: e.message });
    console.error("POST /analysis ERROR:", e);
    res.status(503).json({ error: e?.message || "Analysis failed" });
  }
});

// Human-in-the-loop: apply approval decisions to a paused run and continue it.
// decisions: one per pending actionRequest, in order —
//   { type: "approve" } | { type: "reject", message? } | { type: "edit", editedAction: { name, args } }
// No decisions → nudge-resume a failed/canceled run: the agent gets one
// bounded "write the report now" round on its existing checkpoint.
app.post("/analysis/:id/resume", requireAuth, async (req, res) => {
  try {
    const { resumePausedRun, resumeUnfinishedRun } = await import("./runs.js"); // lazy: heavy harness graph
    const userId = (req as AuthedRequest).user.id;
    const runId = String(req.params.id);
    const decisions = req.body?.decisions;
    if (Array.isArray(decisions) && decisions.length) {
      const result = await resumePausedRun(userId, runId, decisions as any[]);
      if (!result) return res.status(404).json({ error: "Run not found" });
      res.json({ id: result.runId, status: result.status, report: result.report, errors: result.errors });
      return;
    }
    const outcome = await resumeUnfinishedRun(userId, runId);
    if (outcome === "missing") return res.status(404).json({ error: "Run not found" });
    if (outcome === "running") return res.status(409).json({ error: "Run is still running — stop it first if you want to resume" });
    res.json({ ok: true });
  } catch (e: any) {
    console.error("POST /analysis/:id/resume ERROR:", e);
    res.status(503).json({ error: e?.message || "Resume failed" });
  }
});

// A failed run retries in place: same row, fresh execution — the Retry
// button on the run result page.
app.post("/analysis/:id/retry", requireAuth, async (req, res) => {
  try {
    const { retryFailedRun } = await import("./runs.js"); // lazy: heavy harness graph
    const userId = (req as AuthedRequest).user.id;
    const outcome = await retryFailedRun(userId, String(req.params.id));
    if (outcome === "missing") return res.status(404).json({ error: "Run not found" });
    if (outcome === "not-failed") return res.status(409).json({ error: "Only a failed run can be retried" });
    res.json({ ok: true });
  } catch (e: any) {
    console.error("POST /analysis/:id/retry ERROR:", e);
    res.status(503).json({ error: e?.message || "Retry failed" });
  }
});

// Rerun an existing run with the same settings: a NEW row and workspace, so
// the original result stays intact. The result page's Rerun button uses this.
// Same main-lane admission as POST /analysis, so reruns cannot starve manual runs.
app.post("/analysis/:id/rerun", requireAuth, async (req, res) => {
  try {
    const { rerunRun } = await import("./runs.js"); // lazy: heavy harness graph
    const userId = (req as AuthedRequest).user.id;
    const slot = randomUUID();
    if (!laneAcquire("main", slot)) {
      return res.status(429).json({ error: "Too many runs in flight — wait for one to finish." });
    }
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        laneRelease("main", slot);
      }
    };
    let outcome: Awaited<ReturnType<typeof rerunRun>>;
    try {
      outcome = await rerunRun(userId, String(req.params.id), {
        onDone: (err, id) => {
          release();
          publish("agent", userId, {
            event: err ? "failed" : "done",
            run_id: id ?? null,
            error: err?.message ?? null,
          });
        },
      });
    } catch (e) {
      release();
      throw e;
    }
    if (outcome === "missing") {
      release();
      return res.status(404).json({ error: "Run not found" });
    }
    if (outcome === "running") {
      release();
      return res.status(409).json({ error: "The run is still in progress — stop it before rerunning" });
    }
    publish("agent", userId, { event: "started", run_id: outcome.id });
    res.json({ id: outcome.id, status: "RUNNING" });
  } catch (e: any) {
    console.error("POST /analysis/:id/rerun ERROR:", e);
    res.status(503).json({ error: e?.message || "Rerun failed" });
  }
});

// ── Cron jobs ───────────────────────────────────────────────────────────────
// The engine in cron.ts owns execution (due-collection, reservation, backoff,
// recovery); these routes are the job control surface — create, list, inspect
// (+ history), update, delete, run now.

app.post("/cron/jobs", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    res.json(await createCronJob(userId, req.body));
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "Could not create the job" });
  }
});

app.get("/cron/jobs", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    res.json(await listCronJobs(userId));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not list jobs" });
  }
});

// Occurrences of every enabled job inside a date window, for the calendars.
app.get("/cron/jobs/occurrences", requireAuth, async (req, res) => {
  try {
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return res.status(400).json({ error: "from and to must be YYYY-MM-DD" });
    }
    // One month of grid, padded a day either side — anything wider is a client bug.
    if (+new Date(`${to}T00:00:00Z`) - +new Date(`${from}T00:00:00Z`) > 400 * 86_400_000) {
      return res.status(400).json({ error: "window too large" });
    }
    const userId = (req as AuthedRequest).user.id;
    const fromMs = +new Date(`${from}T00:00:00Z`);
    const toMs = +new Date(`${to}T00:00:00Z`) + 86_400_000 - 1;
    const jobs = (await listCronJobs(userId)).filter((j) => j.enabled);
    res.json(jobs.flatMap((j) => occurrencesOfJob(j, fromMs, toMs).map((at) => ({ job_id: j.id, at }))));
  } catch (e: any) {
    console.error("GET /cron/jobs/occurrences ERROR:", e);
    res.status(503).json({ error: e?.message || "Could not list occurrences" });
  }
});

app.get("/cron/jobs/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const job = await getCronJob(userId, String(req.params.id));
    if (!job) return res.status(404).json({ error: "Job not found" });
    res.json({ ...job, runs: listCronRuns(job.id) });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not read the job" });
  }
});

app.patch("/cron/jobs/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const job = await updateCronJob(userId, String(req.params.id), req.body);
    if (!job) return res.status(404).json({ error: "Job not found" });
    res.json(job);
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "Could not update the job" });
  }
});

app.delete("/cron/jobs/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    deleteCronJob(userId, String(req.params.id));
    res.json({ ok: true });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not delete the job" });
  }
});

// Manual trigger (cron.run) — reserved + dispatched through the engine, so it
// lands in history like a scheduled fire. Rides the main lane: never blocked
// by a full cron lane; 409 when every lane slot is taken.
app.post("/cron/jobs/:id/run", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const out = await runCronJobNow(userId, String(req.params.id));
    if (!out.ok) {
      if (out.error) return res.status(409).json({ error: out.error });
      return res.status(404).json({ error: "Job not found" });
    }
    res.json(out);
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not run the job" });
  }
});

// ── Watchlists ──────────────────────────────────────────────────────────────
// Named symbol lists on the home page. Items are `{ symbol, source?, name? }`;
// the client joins in live run data from /analysis.

app.get("/watchlists", requireAuth, async (req, res) => {
  try {
    res.json(await listWatchlistRows((req as AuthedRequest).user.id));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not list watchlists" });
  }
});

app.post("/watchlists", requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const name = String(body.name || "").trim();
    if (!name) return res.status(400).json({ error: "name is required" });
    const items = Array.isArray(body.items) ? body.items : [];
    res.json(await insertWatchlistRow({
      user_id: (req as AuthedRequest).user.id,
      name,
      items,
    }));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not create watchlist" });
  }
});

app.put("/watchlists/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    const body = req.body || {};
    const patch: { name?: string; items?: any[] } = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return res.status(400).json({ error: "name cannot be empty" });
      patch.name = name;
    }
    if (body.items !== undefined) {
      if (!Array.isArray(body.items)) return res.status(400).json({ error: "items must be an array" });
      patch.items = body.items;
    }
    if (!(await getWatchlistRow(userId, id))) return res.status(404).json({ error: "Watchlist not found" });
    res.json(await updateWatchlistRow(userId, id, patch));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not update watchlist" });
  }
});

app.delete("/watchlists/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const removed = await deleteWatchlistRow(userId, String(req.params.id));
    if (!removed) return res.status(404).json({ error: "Watchlist not found" });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not delete watchlist" });
  }
});

// ── Watchlist agents + batch runs ────────────────────────────────────────────
// A watchlist links the user's global agent cards; "run all" fans one batch
// (stock × agent) through the manual-run lanes.

app.get("/watchlists/:id/agents", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    if (!(await getWatchlistRow(userId, id))) return res.status(404).json({ error: "Watchlist not found" });
    const linked = new Set(listWatchlistAgentIds(id));
    res.json((await listAgentCards(userId)).filter((c) => linked.has(c.id)));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not list agents" });
  }
});

app.post("/watchlists/:id/agents", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    const agentId = String(req.body?.agent_id || "");
    if (!agentId) return res.status(400).json({ error: "agent_id is required" });
    if (!(await getWatchlistRow(userId, id))) return res.status(404).json({ error: "Watchlist not found" });
    // The agent must be one this user can ride: a built-in or their own card.
    const cards = await listAgentCards(userId);
    if (!cards.some((c) => c.id === agentId)) return res.status(404).json({ error: "Agent not found" });
    linkWatchlistAgent(userId, id, agentId);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not link the agent" });
  }
});

app.delete("/watchlists/:id/agents/:agentId", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    if (!(await getWatchlistRow(userId, id))) return res.status(404).json({ error: "Watchlist not found" });
    unlinkWatchlistAgent(userId, id, String(req.params.agentId));
    res.json({ ok: true });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not unlink the agent" });
  }
});

/** Fan out every (stock × agent) pair — 202: the batch runs on its own. */
app.post("/watchlists/:id/batch-runs", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const agentIds = Array.isArray(req.body?.agent_ids) ? req.body.agent_ids.map(String).filter(Boolean) : undefined;
    const out = await startWatchlistBatch({ userId, watchlistId: String(req.params.id), agentIds });
    res.status(202).json(out);
  } catch (e: any) {
    res.status(e?.status || 503).json({ error: e?.message || "Could not start the batch" });
  }
});

// ── Workflow runs ────────────────────────────────────────────────────────────
// Read-only history of the rows the workflow engine wrote. Starting, listing
// definitions and aborting lived in services/workflows/ and went with it;
// these two only touch the DB, so they stay.

/** The engine's own totals (context.__tokens) — present on every run the new
 *  engine wrote; legacy rows fall back to the child analysis runs' sums. */
function runTokensFromContext(context: Record<string, unknown> | undefined | null): { tokens_in: number; tokens_out: number; runs: number } | null {
  const t = context?.__tokens as { tokens_in?: number; tokens_out?: number; runs?: number } | undefined;
  return t && typeof t === "object"
    ? { tokens_in: t.tokens_in ?? 0, tokens_out: t.tokens_out ?? 0, runs: t.runs ?? 0 }
    : null;
}

app.get("/workflow-runs", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { listWorkflowRunRows, listWorkflowStepRows, workflowTokenTotals } = await import("../db/repo.js");
    const runs = listWorkflowRunRows(userId, 100);
    // Step counts per run in one extra pass — the list renders x/y without N reads.
    const counts = new Map<string, { total: number; done: number }>();
    for (const run of runs) {
      const steps = listWorkflowStepRows(run.id);
      counts.set(run.id, { total: Math.max(steps.length, run.total_steps), done: steps.filter((s) => s.status === "DONE").length });
    }
    // Collective metrics: every child agent run's tokens summed per flow run.
    const totals = workflowTokenTotals(runs.map((r) => r.id));
    res.json(
      runs.map((r) => ({
        ...r,
        steps: counts.get(r.id) ?? { total: r.total_steps, done: 0 },
        tokens: runTokensFromContext(r.context) ?? totals.get(r.id) ?? { tokens_in: 0, tokens_out: 0, runs: 0 },
      })),
    );
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not list workflow runs" });
  }
});

/** One workflow run + its steps (the run view: nodes, working history, outputs). */
app.get("/workflow-runs/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { getWorkflowRunRowForUser, listWorkflowStepDetails, workflowTokenTotals } = await import("../db/repo.js");
    const run = getWorkflowRunRowForUser(userId, String(req.params.id));
    if (!run) return res.status(404).json({ error: "Workflow run not found" });
    const tokens =
      runTokensFromContext(run.context) ??
      workflowTokenTotals([run.id]).get(run.id) ?? { tokens_in: 0, tokens_out: 0, runs: 0 };
    res.json({ ...run, steps: listWorkflowStepDetails(run.id), tokens });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not load the workflow run" });
  }
});

// ── Workflow definitions + run ─────────────────────────────────────────────

app.get("/workflows", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { listWorkflowDefs } = await import("../workflows/store.js");
    res.json(listWorkflowDefs(userId));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not list workflows" });
  }
});

app.get("/workflows/:slug", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { getWorkflowDef } = await import("../workflows/store.js");
    const def = getWorkflowDef(userId, String(req.params.slug));
    if (!def) return res.status(404).json({ error: "Workflow not found" });
    res.json(def);
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not load workflow" });
  }
});

app.post("/workflows", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { saveWorkflowDef } = await import("../workflows/store.js");
    const def = saveWorkflowDef(userId, req.body);
    res.status(201).json(def);
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "Invalid workflow definition" });
  }
});

app.delete("/workflows/:slug", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { deleteWorkflowDef } = await import("../workflows/store.js");
    const ok = deleteWorkflowDef(userId, String(req.params.slug));
    if (!ok) return res.status(404).json({ error: "Workflow not found" });
    res.status(204).end();
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not delete workflow" });
  }
});

app.post("/workflows/:slug/run", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const slug = String(req.params.slug);
    const { getWorkflowDef } = await import("../workflows/store.js");
    const def = getWorkflowDef(userId, slug);
    if (!def) return res.status(404).json({ error: "Workflow not found" });

    const cfg = req.body?.config ?? {};
    const inputCfg = cfg.input ?? {};
    const input = {
      symbol: inputCfg.symbol || inputCfg.group || inputCfg.market || inputCfg.portfolio || "",
      name: inputCfg.name || inputCfg.symbol || inputCfg.group || "",
      source: inputCfg.source || "SEC",
      config: cfg,
    };
    if (!input.symbol) return res.status(400).json({ error: "input.symbol is required" });

    // Start in the background and answer the moment the run row exists —
    // the run takes minutes; the UI opens its stream with the id right away.
    const { runWorkflow } = await import("../workflows/engine.js");
    let resolveId: (id: string) => void = () => {};
    const idPromise = new Promise<string>((r) => {
      resolveId = r;
    });
    const run = runWorkflow({ userId, slug, input, trigger: "manual", onCreated: resolveId });
    const id = await Promise.race([
      idPromise,
      // A failure before the row exists rejects the race with its message;
      // Promise.race keeps handling `run`, so a later failure stays quiet
      // (it already landed in the run row + the run_status event).
      run.then(() => Promise.reject(new Error("the workflow run ended before it started"))),
    ]);
    res.status(202).json({ id, status: "RUNNING" });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Workflow run failed" });
  }
});

/** Live SSE for one workflow run: replays the persisted trace (a finished
 *  run, or a restart that emptied the hub) then streams live events — the
 *  same `data:` frames the analysis stream sends, each carrying a workflow
 *  event (step transitions, tool calls, usage, budget, the final status). */
app.get("/workflow-runs/:id/stream", requireAuth, async (req, res) => {
  const runId = String(req.params.id);
  const { getWorkflowRunRowForUser } = await import("../db/repo.js");
  const run = getWorkflowRunRowForUser((req as AuthedRequest).user.id, runId);
  if (!run) return res.status(404).json({ error: "Workflow run not found" });

  const { traceHub } = await import("../harness/trace.js"); // lazy: langchain-core messages
  const { readTrace } = await import("../workflows/artifacts.js");

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);

  // One seq per event, so file replay and the hub's ring buffer can overlap
  // without the client ever seeing an event twice.
  const sent = new Set<number>();
  const push = (ev: any) => {
    const seq = ev?.seq;
    if (typeof seq === "number") {
      if (sent.has(seq)) return;
      sent.add(seq);
    }
    send({ type: "trace", event: ev });
  };

  for (const ev of readTrace(runId)) push(ev);
  // Subscribing replays the hub's buffer — deduped against the file above.
  const unsubscribe = traceHub.subscribe(runId, push);
  // A run that settled before this reader arrived (or across a restart)
  // still gets its final state.
  if (["COMPLETED", "FAILED", "ABORTED"].includes(run.status)) {
    push({
      type: "run_status",
      status: run.status,
      ...(run.error ? { error: run.error } : {}),
      seq: Number.MAX_SAFE_INTEGER,
      ts: Date.now(),
    });
  }
  send({ type: "ready", runId });

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
});

/** One node's artifact content — the report markdown, table or rating the
 *  run produced, read from the run's own directory (never a client path). */
app.get("/workflow-runs/:id/artifact", requireAuth, async (req, res) => {
  try {
    const runId = String(req.params.id);
    const { getWorkflowRunRowForUser, listWorkflowStepRows } = await import("../db/repo.js");
    if (!getWorkflowRunRowForUser((req as AuthedRequest).user.id, runId)) {
      return res.status(404).json({ error: "Workflow run not found" });
    }
    const node = String(req.query.node ?? "");
    const kind = String(req.query.kind ?? "");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(node) || !["report", "table", "rating", "ratings"].includes(kind)) {
      return res.status(400).json({ error: "node and kind (report|table|rating|ratings) are required" });
    }
    const { artifactsDir } = await import("../workflows/artifacts.js");
    const base = artifactsDir(runId);
    // The step row names the exact file it wrote; the conventional name is
    // the fallback (and the startsWith check keeps `node` from escaping it).
    const step = listWorkflowStepRows(runId).find((s) => s.node_id === node && (s.output as { uri?: string } | null)?.uri);
    const recorded = step ? String((step.output as { uri: string }).uri) : "";
    let file = recorded.startsWith(base) ? recorded : "";
    if (!file) {
      const { join } = await import("node:path");
      file = join(base, `${node}-${kind}.${kind === "report" ? "md" : "json"}`);
    }
    if (!file.startsWith(base)) return res.status(400).json({ error: "Invalid artifact path" });
    const { readFileSync } = await import("node:fs");
    const content = readFileSync(file, "utf8");
    res.type(kind === "report" ? "text/markdown; charset=utf-8" : "application/json; charset=utf-8").send(content);
  } catch {
    res.status(404).json({ error: "Artifact not found" });
  }
});

app.post("/workflow-runs/:id/abort", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { getWorkflowRunRowForUser, updateWorkflowRunRow } = await import("../db/repo.js");
    const run = getWorkflowRunRowForUser(userId, String(req.params.id));
    if (!run) return res.status(404).json({ error: "Workflow run not found" });
    if (run.status !== "RUNNING") return res.status(400).json({ error: "Run is not active" });
    const { abortWorkflowRun } = await import("../workflows/engine.js");
    // Live → the abort controller stops the loop and the engine writes the
    // final row itself; a row still marked RUNNING with nothing behind it
    // (a crash) is settled here so the UI never waits on a ghost.
    if (!abortWorkflowRun(run.id)) {
      updateWorkflowRunRow(run.id, { status: "ABORTED", error: "stopped", finished_at: new Date().toISOString() });
    }
    res.json({ id: run.id, status: "ABORTED" });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not abort workflow" });
  }
});

// Delete a workflow run (Past research's ⋯ → Delete): steps, child agent
// runs, then the run row itself. Running rows are stopped first by the UI —
// this only removes what a finished run left behind.
app.delete("/workflow-runs/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { deleteWorkflowRunRow } = await import("../db/repo.js");
    const ok = deleteWorkflowRunRow(userId, String(req.params.id));
    if (!ok) return res.status(404).json({ error: "Run not found" });
    res.status(204).end();
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not delete run" });
  }
});

// ── Portfolios ────────────────────────────────────────────────────────────────
// Named portfolios of trades/dividends — one JSON payload per row. Holdings,
// XIRR, P&L and every chart series are computed client-side from that payload
// (client/src/lib/portfolio/math.ts). A user's first list seeds one default
// demo portfolio so a new account lands on data, not an empty state.

const zNavPoint = z.object({ date: z.string().min(4).max(32), price: z.number().finite() });
const zTrade = z.object({
  id: z.string().min(1).max(80),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  side: z.enum(["buy", "sell"]),
  symbol: z.string().min(1).max(32),
  name: z.string().max(200),
  kind: z.enum(["stock", "mutual_fund", "etf", "bond", "other", "option"]),
  source: z.enum(["tradebook", "manual"]),
  qty: z.number().finite().positive(),
  price: z.number().finite().nonnegative(),
  charges: z.number().finite().nonnegative().optional(),
  industry: z.string().max(100).optional(),
  upload: z.string().min(1).max(80).optional(),
  // Instrument currency when it differs from the portfolio's (mixed IN/US books).
  currency: z.enum(["INR", "USD"]).optional(),
  // Option contract terms (kind === "option").
  strike: z.number().finite().positive().optional(),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expiry must be YYYY-MM-DD").optional(),
  optionSide: z.enum(["call", "put"]).optional(),
  multiplier: z.number().finite().positive().max(10_000).optional(),
  underlying: z.string().min(1).max(32).optional(),
});
const zCashflow = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  amount: z.number().finite(),
  note: z.string().max(200).optional(),
});
const zDividend = z.object({
  id: z.string().min(1).max(80),
  recordDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "recordDate must be YYYY-MM-DD"),
  symbol: z.string().min(1).max(32),
  name: z.string().max(200),
  type: z.string().max(40),
  shares: z.number().finite().positive(),
  perShare: z.number().finite().nonnegative(),
});
const zPortfolioData = z.object({
  trades: z.array(zTrade).max(5000).default([]),
  dividends: z.array(zDividend).max(5000).default([]),
  // Account deposits (+) / withdrawals (−) — powers cash & buying power.
  cashflows: z.array(zCashflow).max(2000).default([]),
  // Display + price-feed currency for imported portfolios; absent = INR.
  currency: z.enum(["INR", "USD"]).optional(),
  uploads: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        file: z.string().min(1).max(200),
        broker: z.string().min(1).max(80),
        at: z.string().max(40),
        rows: z.number().int().nonnegative().max(5000),
      }),
    )
    .max(200)
    .optional(),
  benchmarks: z.array(z.object({ symbol: z.string().min(1).max(32), label: z.string().max(80) })).max(10).default([]),
  interviews: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        title: z.string().max(300),
        channel: z.string().max(120),
        publishedAt: z.string().max(40),
        symbol: z.string().max(32).optional(),
        industry: z.string().max(100).optional(),
        url: z.string().max(500).optional(),
      }),
    )
    .max(2000)
    .default([]),
  navSeries: z.record(z.string().max(32), z.array(zNavPoint).max(5000)).default({}),
  // Non-listed assets point at a real feed: mfapi scheme code, the gold
  // pair, or a fixed-rate accrual (PPF's notified rate).
  priceSources: z
    .record(
      z.string().max(32),
      z.object({
        kind: z.enum(["mf", "gold", "accrual"]),
        schemeCode: z.number().int().positive().max(10_000_000).optional(),
        ratePct: z.number().min(-50).max(100).optional(),
        anchor: z.number().finite().nonnegative().optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }),
    )
    .default({}),
});

function portfolioBadRequest(e: unknown): string | null {
  return e instanceof z.ZodError ? e.issues[0]?.message || "invalid portfolio data" : null;
}

app.get("/portfolios", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    let rows = await listPortfolioRows(userId);
    if (!rows.length) {
      await insertPortfolioRow({
        user_id: userId,
        name: "My Portfolio",
        data: defaultPortfolioData() as unknown as Record<string, unknown>,
      });
      rows = await listPortfolioRows(userId);
    }
    res.json(rows);
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not list portfolios" });
  }
});

app.post("/portfolios", requireAuth, async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim().slice(0, 80);
    if (!name) return res.status(400).json({ error: "name is required" });
    let data: Record<string, unknown> = {};
    if (req.body?.data !== undefined) {
      const parsed = zPortfolioData.safeParse(req.body.data);
      if (!parsed.success) return res.status(400).json({ error: portfolioBadRequest(parsed.error) });
      data = parsed.data as Record<string, unknown>;
    }
    res.json(await insertPortfolioRow({ user_id: (req as AuthedRequest).user.id, name, data }));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not create portfolio" });
  }
});

app.put("/portfolios/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    const body = req.body || {};
    const patch: { name?: string; data?: Record<string, unknown> } = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim().slice(0, 80);
      if (!name) return res.status(400).json({ error: "name cannot be empty" });
      patch.name = name;
    }
    if (body.data !== undefined) {
      const parsed = zPortfolioData.safeParse(body.data);
      if (!parsed.success) return res.status(400).json({ error: portfolioBadRequest(parsed.error) });
      patch.data = parsed.data as Record<string, unknown>;
    }
    if (!(await getPortfolioRow(userId, id))) return res.status(404).json({ error: "Portfolio not found" });
    res.json(await updatePortfolioRow(userId, id, patch));
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not update portfolio" });
  }
});

app.delete("/portfolios/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const removed = await deletePortfolioRow(userId, String(req.params.id));
    if (!removed) return res.status(404).json({ error: "Portfolio not found" });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(503).json({ error: e?.message || "Could not delete portfolio" });
  }
});

// A run's `share_name` is written as the symbol when nothing better rode the
// insert — so lists show raw keys (`IN:BASIC_INDUSTRY:IN070205004`,
// `SCREENER:nse`). Resolve a display name for those two shapes.
const TAXONOMY_KEY = /^(IN|US):(SECTOR|INDUSTRY_GROUP|INDUSTRY|BASIC_INDUSTRY|SUB_INDUSTRY):/i;
function runShareName(row: Record<string, any>): string | undefined {
  const sym = String(row.symbol || "");
  const stored = row.share_name ? String(row.share_name) : "";
  if (stored && stored !== sym) return stored;
  if (TAXONOMY_KEY.test(sym)) return getGroup(sym)?.name || stored || undefined;
  // Synthetic key — the slug after the colon is the entity (an exchange, a
  // country); short ones are codes and read better uppercased.
  const slug = sym.includes(":") ? String(sym.split(":").pop() || "").trim() : "";
  if (slug) return slug.length <= 4 ? slug.toUpperCase() : slug;
  return stored || undefined;
}

app.get("/analysis", apiOnly, requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    // Summary columns only — the full report/trace stay in the DB; the list
    // surfaces the verdict extracted from the report json.
    const docs = await listRunSummaries(userId);
    res.json(
      docs.map((d: any) => {
        const name = runShareName(d);
        return name ? { ...d, share_name: name } : d;
      }),
    );
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// Cancel a saved run that is still marked pending or running.
app.post("/analysis/:id/cancel", requireAuth, async (req, res) => {
  try {
    const { abortRun } = await import("./runs.js"); // lazy: heavy harness graph
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    const row = await getRunRow(userId, id);
    if (!row) return res.status(404).json({ error: "Analysis not found" });
    const s = String(row.status || "").toUpperCase();
    if (s !== "PENDING" && s !== "RUNNING") {
      return res.status(409).json({ error: `Run already ${s.toLowerCase()}; nothing to cancel` });
    }
    // Kill switch: abort the live stream and wait (bounded) for its final
    // write; flip the row ourselves only when nothing is in-process to stop
    // (stale rows from a restart).
    await abortRun(id);
    const after = await getRunRow(userId, id);
    const afterStatus = String(after?.status || "").toUpperCase();
    if (afterStatus === "RUNNING" || afterStatus === "PENDING") {
      await updateRunRowForUser(userId, id, { status: "CANCELED", error: "Canceled by the user." });
    }
    res.json({ canceled: true });
    res.json({ canceled: true });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

/**
 * Re-render a stored report's figure SVGs on read. Assembly bakes `svgs`
 * into `report_document` at run time, so a figure-kit style change would
 * otherwise only appear on new runs — this rebuilds them from the stored
 * specs (pure string build, nothing persisted) so every run shows the
 * current figure style.
 */
/**
 * A run row's `workspace` is the agent's whole working directory — plan.json,
 * the knowledge base, every source file (4–19MB on a real run). No client reads
 * it; resume pulls it straight from the row. It never leaves the server.
 */
function withoutWorkspace<T extends Record<string, any>>(row: T): T {
  if (!("workspace" in row)) return row;
  const { workspace: _workspace, ...rest } = row;
  return rest as T;
}

function refreshReportFigures(row: Record<string, any>): void {
  const doc = row?.report;
  if (doc?.schema !== "relativity/report.v1" && doc?.schema !== "relativity/report.v2") return;
  try {
    renderFigures(doc as ReportDocument);
  } catch (e: any) {
    log.error("[figures]", `on-read re-render failed: ${e?.message}`);
  }
}

app.get("/analysis/:id", apiOnly, requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const data = await getRunRow(userId, String(req.params.id));
    if (!data) return res.status(404).json({ error: "Analysis not found" });
    refreshReportFigures(data as Record<string, any>);
    // Harness runs store their typed ReportDocument in `report`; the result
    // view reads `report_document`, so surface it under that name.
    if ((data as any).report?.schema === "relativity/report.v1" || (data as any).report?.schema === "relativity/report.v2") (data as any).report_document = (data as any).report;
    const out = withoutWorkspace(data) as Record<string, any>;
    const name = runShareName(out);
    res.json(name ? { ...out, share_name: name } : out);
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.delete("/analysis/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const deleted = await deleteRunRow(userId, String(req.params.id));
    if (!deleted) return res.status(404).json({ error: "Analysis not found" });
    res.json({ deleted: true });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// ── portfolio chat ──────────────────────────────────────────────────────────
// Conversations with the portfolio manager, deliberately their own resource:
// nothing here touches /analysis or `analysis_runs`. A message POST returns
// immediately with a pending assistant row; the turn runs in the background
// and the panel polls GET /chat/sessions/:id for its status and trace.

/** The session's own title (first question), capped for the menu. */
const chatTitle = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 80);

app.get("/chat/sessions", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const portfolioId = String(req.query.portfolio || "").trim();
    if (!portfolioId) return res.status(400).json({ error: "portfolio is required" });
    res.json(await listChatSessionRows(userId, portfolioId));
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.post("/chat/sessions", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const portfolioId = String(req.body?.portfolio_id || "").trim();
    if (!portfolioId) return res.status(400).json({ error: "portfolio_id is required" });
    // Ownership check: a session may only hang off the caller's own row.
    if (!(await getPortfolioRow(userId, portfolioId))) {
      return res.status(404).json({ error: "Portfolio not found" });
    }
    res.json(await insertChatSessionRow({ user_id: userId, portfolio_id: portfolioId }));
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.get("/chat/sessions/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const id = String(req.params.id);
    const session = await getChatSessionRow(userId, id);
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ session, messages: await listChatMessageRows(id) });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.delete("/chat/sessions/:id", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const deleted = await deleteChatSessionRow(userId, String(req.params.id));
    if (!deleted) return res.status(404).json({ error: "Session not found" });
    res.json({ deleted: true });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.post("/chat/sessions/:id/messages", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const sessionId = String(req.params.id);
    const text = String(req.body?.text || "").trim();
    if (!text) return res.status(400).json({ error: "text is required" });
    if (text.length > 4000) return res.status(400).json({ error: "message is too long (4000 chars max)" });

    const session = await getChatSessionRow(userId, sessionId);
    if (!session) return res.status(404).json({ error: "Session not found" });
    // One turn at a time per session — the second send would race the first
    // for the same thread and the same history.
    if (await chatSessionHasLiveTurn(sessionId)) {
      return res.status(409).json({ error: "This session already has a reply in flight." });
    }

    const agentId = req.body?.agent_id ? String(req.body.agent_id) : undefined;
    const model = req.body?.model ? String(req.body.model) : undefined;

    const userMessage = await insertChatMessageRow({
      session_id: sessionId,
      user_id: userId,
      role: "user",
      text,
    });
    const assistantMessage = await insertChatMessageRow({
      session_id: sessionId,
      user_id: userId,
      role: "assistant",
      status: "pending",
      model: model ?? null,
      agent_id: agentId ?? null,
    });
    if (!session.title) await touchChatSessionRow(userId, sessionId, { title: chatTitle(text) });

    // Lazy import: the harness graph loads with the first chat, not at boot.
    const { runChatTurn } = await import("./runs.js");
    void runChatTurn({
      userId,
      sessionId,
      messageId: assistantMessage.id,
      portfolioId: session.portfolio_id,
      agentId,
      model,
      text,
    });

    res.json({ user_message: userMessage, assistant_message: assistantMessage });
  } catch (e: any) {
    console.error("POST /chat/sessions/:id/messages ERROR:", e);
    res.status(503).json({ error: e.message || "The message could not be sent" });
  }
});

// Server-generated PDF export of the analysis report (same plots as the UI).
app.get("/analysis/:id/pdf", requireAuth, async (req, res) => {
  try {
    const { buildReportPdf, isUuid } = await import("./pdf.js"); // lazy: pdfmake + resvg are heavy
    const userId = (req as AuthedRequest).user.id;
    const data = await getRunRow(userId, String(req.params.id));
    if (!data) return res.status(404).json({ error: "Analysis not found" });
    if (!data.quantitative_analysis && !data.qualitative_analysis && !data.report) {
      return res.status(409).json({ error: "No analysis to export" });
    }
    refreshReportFigures(data as Record<string, any>); // same figures as the UI
    // Legacy runs stored the agent's UUID in agent_name. Resolve it to the real
    // agent name for the report header/footer (and fall back to the masked
    // label inside the PDF builder if the agent no longer exists).
    if (data.agent_name && isUuid(data.agent_name)) {
      const agents = await listHarnessAgents(userId);
      (data as any).agent_display_name = agents.find((a) => a.id === data.agent_name)?.name || "";
    }
    const pdf = await buildReportPdf(data);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent((data.share_name || data.symbol || "analysis").replace(/\s+/g, "-"))}.pdf"`);
    res.send(Buffer.from(pdf));
  } catch (e: any) {
    log.error("[pdf]", e.message);
    res.status(503).json({ error: `PDF generation failed: ${e.message}` });
  }
});

// Download a skill artifact. The recipe is already stored with the analysis run;
// the binary is built here, per request, so no file is ever persisted or cached.
app.get("/analysis/:id/artifact/:artifactId", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const data = await getRunRow(userId, String(req.params.id));
    if (!data) return res.status(404).json({ error: "Analysis not found" });

    const outputs: any[] = Array.isArray(data.skill_outputs) ? data.skill_outputs : [];
    const skillId = String(req.params.artifactId).split(":")[0];
    const wanted = String(req.params.artifactId);
    const artifact = outputs
      .flatMap((output: any) => (Array.isArray(output?.artifacts) ? output.artifacts : []))
      .find((a: any) => a?.id === wanted || a?.skill_id === skillId);
    if (!artifact) return res.status(404).json({ error: "Artifact not found" });
    if (!artifact.recipe) {
      return res.status(409).json({ error: artifact.note || "This workbook could not be built" });
    }

    const { renderXlsx } = await import("../harness/artifacts/xlsx.js");
    const buffer = await renderXlsx(artifact.recipe as WorkbookRecipe);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Length", String(buffer.length));
    const filename = String(artifact.recipe.filename || "workbook.xlsx").replace(/[^\w.\- ]+/g, "_");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
    res.send(buffer);
  } catch (e: any) {
    log.error("[artifact]", e.message);
    res.status(503).json({ error: `Workbook generation failed: ${e.message}` });
  }
});

// Live SSE stream of the analysis trace (reasoning thoughts, tool calls,
// decisions) for a single run. Also replays events already buffered.
app.get("/analysis/:id/stream", requireAuth, async (req, res) => {
  const runId = String(req.params.id);
  const data = await getRunRow((req as AuthedRequest).user.id, runId);
  if (!data) return res.status(404).json({ error: "Analysis not found" });

  const { traceHub } = await import("../harness/trace.js"); // lazy: langchain-core messages

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);

  // Replay the persisted trace first: a subscriber that connects late (or after
  // a restart that emptied the in-memory hub) still sees the reasoning so far.
  let lastSeq = 0;
  for (const event of (data.trace || []) as { seq?: number }[]) {
    send({ type: "trace", event });
    if (typeof event.seq === "number" && event.seq > lastSeq) lastSeq = event.seq;
  }

  // Then live events, skipping anything already replayed from the DB.
  const unsubscribe = traceHub.subscribe(runId, (event) => {
    if (typeof event.seq === "number" && event.seq <= lastSeq) return;
    send({ type: "trace", event });
  });
  send({ type: "ready", runId });

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
});

// ---- reference data ----
app.get("/sources", (_req, res) => {
  res.json(getSources());
});

// Curated catalog per provider PLUS live discovery for whatever key the
// caller holds — the Settings popup's counts must match what the model picker
// actually offers (models.ts queries each keyed provider's /v1/models).
app.get("/models/catalog", requireAuth, async (req, res) => {
  const counts: Record<string, number> = {};
  const models: Record<string, string[]> = {};
  const add = (id: string) => {
    const p = id.split("/")[0];
    if (models[p]?.includes(id)) return;
    counts[p] = (counts[p] || 0) + 1;
    (models[p] ||= []).push(id);
  };
  for (const m of getModels()) add(m.id);
  try {
    const { llmKeys } = await fetchUserKeys((req as AuthedRequest).user.id);
    const live = await getLiveModelsForUser(llmKeys);
    for (const ids of Object.values(live)) ids.forEach(add);
  } catch (e: any) {
    // Cosmetic counts — a failed discovery leaves the curated list behind.
    log.warn("[models]", `catalog discovery failed: ${e?.message || e}`);
  }
  res.json({ counts, models });
});

app.get("/models", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { llmKeys } = await fetchUserKeys(userId);
    const models = await getAvailableModelsForUser(llmKeys);
    res.json(models);
  } catch (e: any) {
    // Fallback to static list on error
    res.json(getModelIds());
  }
});

// The quota-aware default model for a user with no explicit pick.
app.get("/models/default", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const { llmKeys } = await fetchUserKeys(userId);
    res.json({ model_id: keyPool.getDefaultModel(llmKeys) });
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

app.post("/models/validate", requireAuth, async (req, res) => {
  try {
    const userId = (req as AuthedRequest).user.id;
    const modelId = String(req.body?.model_id || "");
    if (!modelId) {
      return res.status(400).json({ valid: false, error: "model_id is required" });
    }

    const provider = modelId.split("/")[0];
    const { llmKeys } = await fetchUserKeys(userId);
    // A local/custom endpoint may be loading the model into memory on first
    // request — give it longer than a cloud gateway before blocking Start.
    const custom = customProviders(llmKeys).some((c) => c.id === provider);

    // Resolve the key (user key, else server pool) — rejects when no key exists.
    const { apiKey } = keyPool.pickKey(modelId, llmKeys);

    // Try a minimal model call to validate the key + model access.
    const { buildModel } = await import("../harness/model-build.js");
    const model = buildModel(modelId, llmKeys as any, apiKey);
    await model.invoke("Hi", { signal: AbortSignal.timeout(custom ? 45_000 : 15_000) });

    res.json({ valid: true });
  } catch (e: any) {
    // One classifier for every provider (see modelcheck.ts): maps the real
    // failure — bad key, exhausted Gemini free quota (400 RESOURCE_EXHAUSTED,
    // not 429!), rate limit, unknown model, outage — to a message and a
    // machine-readable reason the UI can act on.
    const failure = classifyModelError(e);
    res.json({ valid: false, error: failure.message, reason: failure.reason, retryable: failure.retryable, needs_key: failure.needsKey });
  }
});

app.get("/stocks/search", (req, res) => {
  const q = String(req.query.query || "");
  const source = String(req.query.source || "");
  res.json(searchStocks(q, source || undefined));
});

// Groups one stock belongs to (sector / industry / sub-industry …) — the
// categories the stock page's Peers card toggles between. Members are NOT
// shipped here: the client resolves the selected group through /groups/:key,
// so one response stays small no matter how big the sector is.
app.get("/stocks/:symbol/groups", (req, res) => {
  const symbol = String(req.params.symbol || "");
  const source = String(req.query.source || "").toUpperCase();
  const market = !source ? undefined : source === "NSE" || source === "BSE" ? "NSE" : "SEC";
  res.json(groupsForSymbol(symbol, market));
});

// ── Sector/industry groups (services/api/taxonomy.ts) ──────────────────────
// Open like /stocks/search: public market data.

app.get("/entities/search", (req, res) => {
  const q = String(req.query.query || "");
  const market = String(req.query.market || "");
  res.json(searchEntities(q, market || undefined));
});

app.get("/sectors", (req, res) => {
  const market = String(req.query.market || "") || undefined;
  const level = String(req.query.level || "sector");
  if (!["sector", "industry_group", "industry", "basic_industry", "sub_industry"].includes(level)) {
    return res.status(400).json({ error: "unknown level" });
  }
  res.json(listLevel(market, level as GroupLevel));
});

// Every group, members stripped — the picker's browse list (a universe
// picker shows what it can offer before you type). Resolve a pick through
// /groups/:key.
app.get("/groups", (_req, res) => {
  res.json(
    allGroups().map(({ constituents: _drop, ...g }) => g),
  );
});

app.get("/groups/:key", (req, res) => {
  const g = getGroup(String(req.params.key || ""));
  if (!g) return res.status(404).json({ error: "Group not found" });
  res.json(g);
});

// Batched change-pct for search rows — ?symbols=RELIANCE.NS,AAPL (≤30).
// 60s cache; missing/failed symbols come back absent, not errored.
const quoteCache = new Map<string, { at: number; pct: number }>();
const QUOTE_TTL_MS = 60_000;

app.get("/market/quotes", async (req, res) => {
  const symbols = String(req.query.symbols || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 30);
  if (!symbols.length) return res.json({});
  const { yf } = await import("./yf-client.js"); // lazy: yahoo-finance2
  const out: Record<string, number> = {};
  const missing: string[] = [];
  const now = Date.now();
  for (const s of symbols) {
    const hit = quoteCache.get(s);
    if (hit && now - hit.at < QUOTE_TTL_MS) out[s] = hit.pct;
    else missing.push(s);
  }
  await Promise.allSettled(missing.map(async (s) => {
    try {
      const q = await yf.quote(s);
      const pct = Number(q.regularMarketChangePercent);
      if (Number.isFinite(pct)) {
        quoteCache.set(s, { at: now, pct });
        out[s] = pct;
      }
    } catch { /* absent */ }
  }));
  res.json(out);
});

// ── Home: index/ETF movements, the day's movers, industry fundamentals ──────
// All three lean on Yahoo the way yfinance does (same host, same fields).
// The movements board is a few chunked spark calls for the basket, cached
// 5 minutes — a reload never re-hits Yahoo, and the burst throttle never
// fires. The movers and fundamentals keep the 3-wide pool.

/** At most `n` requests in flight — Yahoo throttles bursts far below this. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

const dailyCache = new Map<string, { at: number; closes: number[] | null }>();
const DAILY_TTL_MS = 5 * 60_000;
const SAFE_SYMBOL = /^[A-Za-z0-9.^=_-]{1,24}$/;

/** Every symbol's 3mo/1d closes, in chunks of SPARK_MAX — Yahoo's spark
 *  answers at most ~20 symbols per call (verified: 20 → 200, 25 → 400), so
 *  the 34-symbol US basket in one URL empties the whole board. Chunks run
 *  sequentially: two round trips, no burst for Yahoo to throttle. A symbol
 *  the response omits just stays missing; a chunk that fails caches nothing,
 *  so the next look retries instead of serving five stale minutes. */
const SPARK_MAX = 20;

async function sparkCloses(symbols: string[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  const now = Date.now();
  const missing = symbols.filter((s) => {
    const hit = dailyCache.get(s);
    if (hit && now - hit.at < DAILY_TTL_MS) {
      if (hit.closes) out.set(s, hit.closes);
      return false;
    }
    return true;
  });
  for (let i = 0; i < missing.length; i += SPARK_MAX) {
    const batch = missing.slice(i, i + SPARK_MAX);
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/spark?symbols=${batch.map(encodeURIComponent).join(",")}&range=3mo&interval=1d`;
      const r = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": "Mozilla/5.0 (compatible; RelativityPortfolio/1.0)" },
      });
      if (!r.ok) continue;
      const json: any = await r.json();
      for (const s of batch) {
        const raw: (number | null)[] | undefined = json?.[s]?.close;
        const clean = (raw ?? []).filter((c): c is number => typeof c === "number" && Number.isFinite(c));
        const closes = clean.length >= 1 ? clean : null;
        if (closes) out.set(s, closes);
        dailyCache.set(s, { at: now, closes });
      }
    } catch { /* uncached miss — the next look retries */ }
  }
  return out;
}

/** % move over `back` trading days (1≈1d, 5≈1w, 21≈1m, 63≈3m). A one-point
 *  series (a newly rebased index) has no base to move from — null, and the
 *  cell reads "—" while the price still shows. */
const movePct = (closes: number[], back: number): number | null => {
  if (closes.length < 2) return null;
  const last = closes[closes.length - 1];
  const base = closes.length > back ? closes[closes.length - 1 - back] : closes[0];
  return base ? ((last - base) / base) * 100 : null;
};

// Indices + ETFs for the home table — ?symbols=^GSPC,SPY,QQQ (≤40).
app.get("/market/movements", async (req, res) => {
  const symbols = String(req.query.symbols || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => SAFE_SYMBOL.test(s))
    .slice(0, 40);
  if (!symbols.length) return res.json([]);
  const closesBySymbol = await sparkCloses(symbols);
  const rows = symbols.map((s) => {
    const closes = closesBySymbol.get(s);
    if (!closes) return null;
    return {
      symbol: s,
      price: closes[closes.length - 1],
      d1: movePct(closes, 1),
      w1: movePct(closes, 5),
      m1: movePct(closes, 21),
      m3: movePct(closes, 63),
    };
  });
  res.json(rows.filter(Boolean));
});

// Daily gainers / losers / most actives — Yahoo's saved screeners, the same
// three yf.screen("day_gainers" …) hits. 5-minute cache: the screens are
// daily lists and Yahoo's data is delayed anyway, so a reload within the TTL
// never re-runs the crumb handshake + three screener POSTs.
const moversCache = new Map<string, { at: number; data: unknown }>();
const MOVERS_TTL_MS = 15 * 60_000;

/** Yahoo's custom screener is a POST with a JSON body — the SAVED screeners
 *  hard-code `region us` (passing region=IN only echoes it back), so a market
 *  has to go in as a query criterion. That endpoint wants a crumb; the two
 *  steps below are the ones Yahoo's own front end takes. Verified live:
 *  `region eq in` → in_market / INR rows, `eq us` → the US list. */
const SCREEN_URL = "https://query1.finance.yahoo.com/v1/finance/screener";
const YF_UA = "Mozilla/5.0 (compatible; RelativityPortfolio/1.0)";

/** Cookies off one Yahoo page load — enough to mint a crumb. */
async function yahooCookies(): Promise<string> {
  const res = await fetch("https://finance.yahoo.com/quote/AAPL", {
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
    headers: { "user-agent": YF_UA, accept: "text/html,application/xhtml+xml" },
  });
  const parts =
    typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  return parts
    .filter(Boolean)
    .map((c) => c.split(";")[0])
    .join("; ");
}

/** Crumb + cookie, cached 15 min — a fresh pair costs two round trips and
 *  Yahoo hands them out freely. */
let crumbCache: { at: number; cookie: string; crumb: string } | null = null;
const CRUMB_TTL_MS = 15 * 60_000;

async function yahooCrumb(): Promise<{ cookie: string; crumb: string } | null> {
  if (crumbCache && Date.now() - crumbCache.at < CRUMB_TTL_MS) return crumbCache;
  try {
    const cookie = await yahooCookies();
    if (!cookie) return null;
    const res = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
      signal: AbortSignal.timeout(15_000),
      headers: {
        "user-agent": YF_UA,
        cookie,
        referer: "https://finance.yahoo.com/",
        origin: "https://finance.yahoo.com",
      },
    });
    const crumb = (await res.text()).trim();
    if (!crumb || crumb.length > 40) return null;
    crumbCache = { at: Date.now(), cookie, crumb };
    return crumbCache;
  } catch {
    return null;
  }
}

/** One screen for one market: `region eq us|in`, sorted the way the tab reads. */
async function regionScreen(a: {
  region: "US" | "IN";
  lang: string;
  sortField: string;
  sortType: "asc" | "desc";
  count?: number;
}): Promise<any[]> {
  const auth = await yahooCrumb();
  if (!auth) throw new Error("no crumb");
  const params = new URLSearchParams({
    corsDomain: "finance.yahoo.com",
    formatted: "false",
    lang: a.lang,
    region: a.region,
    crumb: auth.crumb,
  });
  const res = await fetch(`${SCREEN_URL}?${params}`, {
    method: "POST",
    signal: AbortSignal.timeout(20_000),
    headers: {
      "content-type": "application/json",
      cookie: auth.cookie,
      "user-agent": YF_UA,
    },
    body: JSON.stringify({
      offset: 0,
      size: a.count ?? 25,
      sortField: a.sortField,
      sortType: a.sortType,
      quoteType: "equity",
      query: { operator: "AND", operands: [{ operator: "eq", operands: ["region", a.region.toLowerCase()] }] },
      userId: "",
      userIdType: "guid",
    }),
  });
  if (!res.ok) throw new Error(`yahoo ${res.status}`);
  const json: any = await res.json();
  const quotes = json?.finance?.result?.[0]?.quotes;
  if (!Array.isArray(quotes)) throw new Error("no quotes");
  return quotes;
}

// One fetch of the whole feed: the three screens + the cap/name backfill.
// Yahoo's screener flaps under burst — a first run that comes back entirely
// empty (the 12:49 board showed exactly that) gets exactly one retry.
type MoversFeedData = { region: string; gainers: any[]; losers: any[]; actives: any[]; fetched_at: string };

async function fetchMovers(inIndia: boolean): Promise<MoversFeedData> {
  const region = inIndia ? "IN" : "US";
  const { yf } = await import("./yf-client.js"); // lazy: yahoo-finance2
  const mapQuote = (q: any) => ({
    symbol: String(q.symbol || ""),
    name: String(q.longname || q.shortname || q.name || q.symbol || ""),
    price: typeof q.regularmarketprice === "number" ? q.regularmarketprice : (q.regularMarketPrice ?? null),
    change_pct:
      typeof q.regularmarketchangepercent === "number"
        ? q.regularmarketchangepercent
        : (q.regularMarketChangePercent ?? null),
    volume: q.regularmarketvolume ?? q.regularMarketVolume ?? null,
    market_cap: q.marketcap ?? q.marketCap ?? null,
  });
  // Rows from the wrong market are worse than none: the saved screeners are
  // US-only, so the fallback is only trusted when it looks local.
  const marketOk = (rows: any[]) =>
    inIndia ? rows.some((q) => /\.(NS|BO)$/.test(q.symbol)) : rows.length > 0;

  // Junk-listing floor: the screeners list every listed stub — block-deal
  // shells, halted tickers — that can't be compared with the rest. 1000 Cr
  // INR for India, ~$100M for the US; the pull runs 50 deep so the floor
  // still leaves a table of real companies.
  const capFloor = inIndia ? 10e9 : 100e6;
  const capOk = (q: { market_cap: number | null }) => (q.market_cap ?? 0) > capFloor;

  const screen = async (scrId: string, sortField: string, sortType: "asc" | "desc") => {
    let rows: any[] = [];
    try {
      rows = (
        await regionScreen({
          region: region as "US" | "IN",
          lang: inIndia ? "en-IN" : "en-US",
          sortField,
          sortType,
          count: 50,
        })
      )
        .map(mapQuote)
        .filter((q) => q.symbol);
    } catch {
      rows = [];
    }
    if (!marketOk(rows)) {
      const r: any = await (yf as any)
        .screener(scrId, { count: 50, region, lang: inIndia ? "en-IN" : "en-US" })
        .catch(() => null);
      rows = (Array.isArray(r?.quotes) ? r.quotes : []).map(mapQuote).filter((q: any) => q.symbol);
    }
    if (!marketOk(rows) || !rows.length) return [];
    // The screener leaves market_cap blank on real companies (Divi's Labs
    // came back null) and hands back the bare symbol as the name on half
    // the India rows — a missing cap is not a small company, and a row
    // that reads "APPLCONTNR.NS / APPLCONTNR.NS" says nothing. Backfill
    // both from the quote endpoint in one batched call, then re-apply the
    // floor. Once per screen per cache cycle — one request Yahoo barely
    // notices.
    const bare = (s: string) => s.toUpperCase().replace(/\.(NS|BO)$/, "");
    const want = rows.filter((q) => !capOk(q) || !q.name || bare(q.name) === bare(q.symbol));
    if (want.length) {
      // The backfill is the screen's load-bearing step: without it every
      // row reads cap-less and the floor drops the whole list (seen live —
      // gainers 0 while actives, whose rows carry caps natively, held 38).
      // Yahoo's quote endpoint flaps under bursts, so one failure gets a
      // single retry before the board is allowed to empty out.
      const apply = async () => {
        const filled: any = await yf.quote(want.map((q) => q.symbol));
        const by = new Map<string, any>(
          (Array.isArray(filled) ? filled : filled ? [filled] : []).map((b: any) => [String(b?.symbol ?? ""), b]),
        );
        for (const q of want) {
          const b = by.get(q.symbol);
          if (!b) continue;
          if (typeof b.marketCap === "number") q.market_cap = b.marketCap;
          const name = b.longName || b.shortName;
          if (name) q.name = String(name);
        }
      };
      try {
        await apply();
      } catch {
        try {
          await apply();
        } catch {
          console.warn(`[movers] cap/name backfill failed — ${want.length} rows stay unverified (${region})`);
        }
      }
    }
    // The listing suffix stops at the Yahoo boundary — the app speaks bare
    // tickers (the stock page re-suffixes for Yahoo, TradingView maps its
    // own exchange prefixes). The two exchanges list one company twice, so
    // the first row per bare ticker survives.
    const seen = new Set<string>();
    return rows.filter(capOk).filter((q) => {
      const key = bare(q.symbol);
      if (seen.has(key)) return false;
      seen.add(key);
      q.symbol = key;
      return true;
    });
  };

  const run = async (): Promise<[any[], any[], any[]]> =>
    Promise.all([
      screen("day_gainers", "percentchange", "desc"),
      screen("day_losers", "percentchange", "asc"),
      screen("most_actives", "dayvolume", "desc"),
    ]);
  let [gainers, losers, actives] = await run();
  // An entirely empty run is the screener's flaky mode, not the market's
  // verdict — give it exactly one more try before calling it a day.
  if (!gainers.length && !losers.length && !actives.length) {
    [gainers, losers, actives] = await run();
  }
  return { region, gainers, losers, actives, fetched_at: new Date().toISOString() };
}

// Concurrent visitors ride ONE fetch per market — two parallel requests used
// to double-hit Yahoo's screeners and one of them lost the race and served
// an empty feed.
const moversInflight = new Map<string, Promise<MoversFeedData>>();

app.get("/market/movers", async (req, res) => {
  const inIndia = String(req.query.region || "us").toLowerCase() === "in";
  const region = inIndia ? "IN" : "US";
  const key = `movers:${region}`;
  const hit = moversCache.get(key);
  if (hit && Date.now() - hit.at < MOVERS_TTL_MS) return res.json(hit.data);
  let p = moversInflight.get(key);
  if (!p) {
    p = fetchMovers(inIndia)
      .then((data) => {
        // An empty answer is usually a handshake miss — caching it would pin
        // the board to "nothing" for the whole TTL.
        if (data.gainers.length || data.losers.length || data.actives.length) {
          moversCache.set(key, { at: Date.now(), data });
        }
        moversInflight.delete(key);
        return data;
      })
      .catch((e) => {
        moversInflight.delete(key);
        throw e;
      });
    moversInflight.set(key, p);
  }
  try {
    res.json(await p);
  } catch (e: any) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

// One industry's fundamentals — the seven columns the group page shows, one
// quoteSummary per constituent behind a 3-wide pool (Yahoo's rate limit).
const fundCache = new Map<string, { at: number; data: unknown }>();
const FUND_TTL_MS = 5 * 60_000;
const FUND_CAP = 25;

// INDEX groups ship no members (indices.csv carries only the Yahoo symbol),
// so their page would render an empty table. Pull them from the exchange's
// own constituent CSVs — NSE publishes every Nifty list keyless, the S&P 500
// lives in the open datasets repo — plus Wikipedia's components table for the
// US indices no dataset mirrors (S&P 100, the three Dow averages). ponytail:
// three keyless sources, 24h cache; the day a keyless list for Russell 2000
// or the Nasdaq Composite exists, it drops into US_INDEX_JSON/WIKI.
const NSE_INDEX_CSV: Record<string, string> = {
  "nifty 50": "ind_nifty50list.csv",
  "nifty next 50": "ind_niftynext50list.csv",
  "nifty 100": "ind_nifty100list.csv",
  "nifty 200": "ind_nifty200list.csv",
  "nifty 500": "ind_nifty500list.csv",
  "nifty bank": "ind_niftybanklist.csv",
  "nifty financial services": "ind_niftyfinlist.csv",
  "nifty it": "ind_niftyitlist.csv",
  "nifty auto": "ind_niftyautolist.csv",
  "nifty pharma": "ind_niftypharmalist.csv",
  "nifty fmcg": "ind_niftyfmcglist.csv",
  "nifty metal": "ind_niftymetalist.csv",
  "nifty energy": "ind_niftyenergylist.csv",
  "nifty realty": "ind_niftyrealtylist.csv",
};

/** One CSV row → cells, quotes honoured (the S&P file quotes "Berkshire…"). */
function csvCells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** The open NSE index service — one GET per index, no key, members with real
 *  company names. Covers every Nifty index; anything else falls through to
 *  the exchange CSVs below. */
const dharunId = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** US index membership from the open IndexesConstituents dataset (tickers —
 *  the S&P list above still carries company names). */
const US_INDEX_JSON: Record<string, string> = {
  "^DJI": "DowJones30",
  "^NDX": "Nasdaq100",
};

/** …and Wikipedia's own components table for the indices no dataset mirrors.
 *  Page titles, resolved against the `== Components ==` heading. */
const US_INDEX_WIKI: Record<string, string> = {
  "^OEX": "S&P 100",
  "^DJT": "Dow Jones Transportation Average",
  "^DJU": "Dow Jones Utility Average",
  "^DJA": "Dow Jones Composite Average",
};

const idxCache = new Map<string, { at: number; rows: any[] }>();
const IDX_TTL_MS = 24 * 60 * 60_000;

async function indexConstituents(g: { name: string; market: string; symbol?: string }): Promise<any[]> {
  const cacheKey = `${g.market}:${g.name}`;
  const hit = idxCache.get(cacheKey);
  if (hit && Date.now() - hit.at < IDX_TTL_MS) return hit.rows;
  const csvName = g.market === "NSE" ? NSE_INDEX_CSV[g.name.trim().toLowerCase()] : undefined;
  const src =
    g.market === "NSE"
      ? [
          `https://api.dharun.dev/v1/indices/${dharunId(g.name)}`,
          ...(csvName
            ? [
                `https://nsearchives.nseindia.com/content/indices/${csvName}`,
                `https://www.niftyindices.com/IndexConstituent/${csvName}`,
              ]
            : []),
        ]
      : g.symbol === "^GSPC"
        ? ["https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"]
        : US_INDEX_JSON[g.symbol ?? ""]
          ? [
              `https://raw.githubusercontent.com/rasodu/IndexesConstituents/master/Data/JSON/${US_INDEX_JSON[g.symbol as string]}.json`,
            ]
          : US_INDEX_WIKI[g.symbol ?? ""]
            ? [`wiki:${US_INDEX_WIKI[g.symbol as string]}`]
            : [];
  const local = g.market === "NSE" ? "NSE" : "SEC";
  let rows: any[] = [];
  for (const url of src) {
    try {
      if (url.startsWith("wiki:")) {
        rows = await wikiMembers(url.slice(5));
        if (rows.length) break;
        continue;
      }
      const r = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; RelativityPortfolio/1.0)",
          referer: "https://www.nseindia.com/",
        },
      });
      if (!r.ok) continue;
      if (url.endsWith(".json")) {
        const json: any = await r.json();
        const members: any[] = Array.isArray(json?.data?.members)
          ? json.data.members
          : Array.isArray(json)
            ? json
            : [];
        rows = members
          .map((m) => ({
            symbol: String(m.symbol || m.Identifier || "").trim(),
            name: String(m.company || m.name || m.Identifier || "").trim(),
            source: local,
          }))
          .filter((m) => m.symbol);
      } else {
        const lines = (await r.text()).split(/\r?\n/).filter((l) => l.trim());
        if (lines.length < 2) continue;
        const head = csvCells(lines[0]).map((h) => h.trim().toLowerCase());
        const si = head.findIndex((h) => h === "symbol" || h === "ticker");
        const ni = head.findIndex((h) => ["company name", "security", "name", "company"].includes(h));
        if (si < 0) continue;
        rows = lines
          .slice(1)
          .map((ln) => {
            const c = csvCells(ln);
            const symbol = (c[si] || "").trim();
            if (!symbol) return null;
            return { symbol, name: (ni >= 0 ? c[ni] : "")?.trim() || symbol, source: local };
          })
          .filter(Boolean);
      }
      if (rows.length) break;
    } catch {
      /* next source */
    }
  }
  // An empty answer means the source was unreachable, not that the index has
  // no members — never pin it, or one bad fetch blanks the table all day.
  if (rows.length) idxCache.set(cacheKey, { at: Date.now(), rows });
  return rows;
}

/** One wikitext table cell — comments, refs and tags gone, links taken at
 *  their display text, cell attributes (`!scope="col"| Ticker`) dropped. */
function wikiCell(raw: string): string {
  const s = raw
    .replace(/<!--.*?-->/gs, "")
    .replace(/<ref\b[^>]*\/>/gis, "")
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gis, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\{\{[^{}]*\}\}/g, "")
    .trim();
  const bar = s.indexOf("|");
  return bar > 0 && s.slice(0, bar).includes("=") ? s.slice(bar + 1).trim() : s;
}

/** Wikipedia's own components table for one index — one GET, sliced at the
 *  `== Components ==` heading, rows split on `|-`. The header names the
 *  symbol and company columns, so a table that renames them yields nothing
 *  and the next look retries (an empty result is never cached). */
async function wikiMembers(page: string): Promise<any[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page)}&prop=wikitext&format=json&formatversion=2`;
  const r = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    headers: { "user-agent": YF_UA },
  });
  if (!r.ok) return [];
  const text: string = (await r.json())?.parse?.wikitext || "";
  const head = /\n==+\s*components\s*==+[^\n]*/i.exec(text);
  if (!head) return [];
  const body = text.slice(head.index + head[0].length);
  const stop = body.search(/\n==+/);
  const section = stop < 0 ? body : body.slice(0, stop);
  const t0 = section.indexOf("{|");
  const t1 = section.indexOf("\n|}", t0);
  if (t0 < 0 || t1 < 0) return [];

  const out: any[] = [];
  let si = -1;
  let ni = -1;
  for (const chunk of section.slice(t0, t1).split(/\n\|-/)) {
    if (chunk.trimStart().startsWith("{|")) continue; // table open + caption
    const cells = chunk.split(/\n[!|]/).map(wikiCell);
    if (si < 0) {
      si = cells.findIndex((c) => /^(symbol|ticker)$/i.test(c));
      ni = cells.findIndex((c) => /^(name|company)$/i.test(c));
      continue;
    }
    const symbol = cells[si] || "";
    if (!/^[A-Za-z0-9.-]{1,12}$/.test(symbol)) continue;
    if (out.some((m) => m.symbol === symbol)) continue;
    out.push({ symbol, name: (ni >= 0 ? cells[ni] : "") || symbol, source: "SEC" });
  }
  return out;
}

app.get("/groups/:key/fundamentals", async (req, res) => {
  const g = getGroup(String(req.params.key || ""));
  if (!g) return res.status(404).json({ error: "Group not found" });
  const hit = fundCache.get(g.key);
  if (hit && Date.now() - hit.at < FUND_TTL_MS) return res.json(hit.data);
  try {
    const { yf } = await import("./yf-client.js"); // lazy: yahoo-finance2
    // An index resolves its members first; every other group already has them.
    const constituents = g.constituents.length
      ? g.constituents
      : g.level === "index"
        ? await indexConstituents(g)
        : [];
    const list = constituents.slice(0, FUND_CAP);
    const rows = await pool(list, 3, async (c) => {
      const yahoo = toYahooSymbol(c.symbol, c.source);
      const qs: any = await yf
        .quoteSummary(yahoo, { modules: ["price", "defaultKeyStatistics", "financialData", "summaryProfile"] })
        .catch(() => null);
      const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
      return {
        symbol: c.symbol,
        name: c.name,
        source: c.source,
        market_cap: num(qs?.price?.marketCap),
        trailing_pe: num(qs?.defaultKeyStatistics?.trailingPE),
        forward_pe: num(qs?.defaultKeyStatistics?.forwardPE),
        trailing_eps: num(qs?.defaultKeyStatistics?.trailingEps),
        total_revenue: num(qs?.financialData?.totalRevenue),
        sector: String(qs?.summaryProfile?.sector || ""),
        industry: String(qs?.summaryProfile?.industry || ""),
      };
    });
    const data = { key: g.key, name: g.name, constituents, rows, fetched_at: new Date().toISOString() };
    fundCache.set(g.key, { at: Date.now(), data });
    res.json(data);
  } catch (e: any) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

// Intraday chart closes for a sparkline — /market/chart/^NSEI?range=1d&interval=5m.
// Yahoo interval rules bind interval to range, so both come from the caller.
// Open on purpose: public market data, like /stocks/search. Index symbols
// (^NSEI, ^NDX) pass through raw — no exchange-suffix mapping.
const sparkCache = new Map<string, { at: number; closes: number[]; times: number[]; prevClose: number | null }>();
// Intraday squiggles are wallpaper, not live quotes — five minutes keeps
// reloads off Yahoo entirely.
const SPARK_TTL_MS = 5 * 60_000;

app.get("/market/chart/:symbol", async (req, res) => {
  const symbol = String(req.params.symbol || "").trim();
  const range = String(req.query.range || "1d");
  const interval = String(req.query.interval || "5m");
  const source = String(req.query.source || "") || undefined;
  // Stock symbols map by exchange (NSE → .NS); index symbols pass through.
  const yahoo = toYahooSymbol(symbol, source);
  const key = `${yahoo}:${range}:${interval}`;
  const hit = sparkCache.get(key);
  if (hit && Date.now() - hit.at < SPARK_TTL_MS) {
    res.json({ symbol, closes: hit.closes, timestamps: hit.times, previous_close: hit.prevClose });
    return;
  }
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahoo)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}&includePrePost=false`;
    const out = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: { "user-agent": "Mozilla/5.0 (compatible; RelativityPortfolio/1.0)" },
    });
    if (!out.ok) {
      res.set("Cache-Control", "no-store");
      res.status(502).json({ error: `yahoo status ${out.status}` });
      return;
    }
    const json: any = await out.json();
    const result = json?.chart?.result?.[0];
    const ts: number[] | undefined = result?.timestamp;
    const closes: (number | null)[] | undefined = result?.indicators?.quote?.[0]?.close;
    if (!ts?.length || !closes?.length) {
      res.set("Cache-Control", "no-store");
      res.status(502).json({ error: "no data" });
      return;
    }
    // Keep timestamps aligned with the surviving closes (nulls dropped).
    const clean: number[] = [];
    const cleanTs: number[] = [];
    for (let i = 0; i < ts.length; i++) {
      if (closes[i] != null) {
        clean.push(closes[i] as number);
        cleanTs.push(ts[i]);
      }
    }
    if (clean.length < 2) {
      res.set("Cache-Control", "no-store");
      res.status(502).json({ error: "not enough points" });
      return;
    }
    sparkCache.set(key, { at: Date.now(), closes: clean, times: cleanTs, prevClose: Number(result.meta?.previousClose ?? result.meta?.chartPreviousClose) || null });
    res.set("Cache-Control", "no-store");
    res.json({ symbol: result.meta?.symbol ?? symbol, closes: clean, timestamps: cleanTs, previous_close: Number(result.meta?.previousClose ?? result.meta?.chartPreviousClose) || null });
  } catch (e: any) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

// Options chain for a symbol — proxied server-side because Yahoo requires a
// cookie+crumb handshake and sends no CORS headers. Chains are not tick data:
// cached 15 min. Contract-level Greeks are computed client-side from the IV
// here (options-greeks), never fabricated when a field is missing.
const optionsCache = new Map<string, { at: number; data: unknown }>();
const OPTIONS_TTL_MS = 15 * 60_000;

app.get("/options/:symbol", async (req, res) => {
  const raw = String(req.params.symbol || "").trim();
  if (!/^[A-Za-z0-9.^=-]{1,20}$/.test(raw)) {
    res.status(400).json({ error: "bad symbol" });
    return;
  }
  const yahoo = toYahooSymbol(raw, String(req.query.source || "") || undefined);
  const dateRaw = String(req.query.date || "");
  const dateSecs = /^\d{9,11}$/.test(dateRaw) ? Number(dateRaw) : null;
  const key = `${yahoo}:${dateSecs ?? "nearest"}`;
  const hit = optionsCache.get(key);
  if (hit && Date.now() - hit.at < OPTIONS_TTL_MS) {
    res.json(hit.data);
    return;
  }
  try {
    const { yf } = await import("./yf-client.js"); // lazy: yahoo-finance2
    const out: any = dateSecs
      ? await yf.options(yahoo, { date: new Date(dateSecs * 1000) })
      : await yf.options(yahoo);
    const expirations: number[] = (out?.expirationDates ?? []).map((d: any) =>
      typeof d === "number" ? d : Math.floor(new Date(d).getTime() / 1000),
    );
    const bucket = out?.options?.[0];
    const expiryIso = bucket?.expirationDate
      ? new Date(bucket.expirationDate).toISOString().slice(0, 10)
      : null;
    const map = (arr: any[], side: "call" | "put") =>
      (arr ?? []).map((c: any) => ({
        expiry: expiryIso,
        side,
        strike: c.strike,
        last: c.lastPrice ?? null,
        bid: c.bid ?? null,
        ask: c.ask ?? null,
        change: c.change ?? null,
        volume: c.volume ?? null,
        openInterest: c.openInterest ?? null,
        iv: c.impliedVolatility ?? null,
        contract: c.contractSymbol ?? null,
        lastTradeDate: c.lastTradeDate ? new Date(c.lastTradeDate).toISOString() : null,
      }));
    const data = {
      symbol: out?.underlyingSymbol ?? yahoo,
      expirationDates: expirations,
      expiry: expiryIso,
      contracts: [...map(bucket?.calls ?? [], "call"), ...map(bucket?.puts ?? [], "put")],
    };
    optionsCache.set(key, { at: Date.now(), data });
    res.json(data);
  } catch (e: any) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

// Stock page overview — one round trip: Yahoo quote (yfinance's source) +
// cached chart history. Open like /stocks/search above: public market data.
app.get("/stocks/:symbol/overview", async (req, res) => {
  try {
    const { yf } = await import("./yf-client.js"); // lazy: yahoo-finance2
    const symbol = String(req.params.symbol || "").trim();
    const source = String(req.query.source || "") || undefined;
    const period = String(req.query.period || "1y");
    const yahoo = toYahooSymbol(symbol, source);
    // financialData often 404s for non-US listings — degrade to null, never fabricate.
    const [q, h, qs] = await Promise.all([
      yf.quote(yahoo),
      getPriceHistory(symbol, period, source),
      yf.quoteSummary(yahoo, { modules: ["financialData"] }).catch(() => null),
    ]);
    const fd: any = (qs as any)?.financialData;
    const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
    res.json({
      symbol: q.symbol,
      name: q.longName || q.shortName || "",
      price: q.regularMarketPrice ?? null,
      change: q.regularMarketChange ?? null,
      change_pct: q.regularMarketChangePercent ?? null,
      currency: q.currency ?? "",
      market_cap: q.marketCap ?? null,
      pe: q.trailingPE ?? null,
      prev_close: q.regularMarketPreviousClose ?? null,
      volume: q.regularMarketVolume ?? null,
      fifty_two_week_high: q.fiftyTwoWeekHigh ?? null,
      fifty_two_week_low: q.fiftyTwoWeekLow ?? null,
      exchange: q.fullExchangeName ?? "",
      ltp_time: q.regularMarketTime ?? null,
      // Fundamentals for the portfolio's Fundamentals tab (ROCE is not on Yahoo).
      roe: num(fd?.returnOnEquity),
      revenue_growth_ttm: num(fd?.revenueGrowth),
      earnings_growth_ttm: num(fd?.earningsGrowth),
      period,
      candles: h ? h.candles.map((c) => ({ date: c.date, close: c.close })) : [],
      fetched_at: new Date().toISOString(),
    });
  } catch (e: any) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

// Daily OHLCV — portfolio valuation series and the technical tab's candlestick
// chart. Reuses the cached getPriceHistory (Yahoo); range is allowlisted so it
// cannot be interpolated into the upstream URL. `GOLD` is a synthetic symbol:
// real COMEX gold × USD/INR rupees-per-gram (SGB valuation).
const CANDLE_RANGES = new Set(["1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y", "10y", "ytd", "max"]);
app.get("/stocks/:symbol/candles", async (req, res) => {
  try {
    const symbol = String(req.params.symbol || "").trim();
    const range = String(req.query.range || "2y");
    if (!CANDLE_RANGES.has(range)) return res.status(400).json({ error: "invalid range" });
    if (symbol.toUpperCase() === "GOLD") {
      const candles = await fetchGoldCandles(range);
      if (!candles) {
        res.set("Cache-Control", "no-store");
        return res.status(502).json({ error: "no data" });
      }
      return res.json({ symbol: "GOLD", range, candles, fetched_at: new Date().toISOString() });
    }
    const source = String(req.query.source || "") || undefined;
    const h = await getPriceHistory(symbol, range, source);
    if (!h) {
      res.set("Cache-Control", "no-store");
      return res.status(502).json({ error: "no data" });
    }
    res.json({
      symbol,
      range,
      candles: h.candles.map((c) => ({ date: c.date, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })),
      fetched_at: new Date().toISOString(),
    });
  } catch (e: any) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

// Mutual-fund NAVs — mfapi.in (AMFI's daily feed) proxied and cached here.
app.get("/mutualfunds/:code/candles", async (req, res) => {
  try {
    const code = Number(String(req.params.code));
    if (!Number.isInteger(code) || code <= 0) return res.status(400).json({ error: "invalid scheme code" });
    const candles = await fetchMfCandles(code);
    if (!candles) {
      res.set("Cache-Control", "no-store");
      return res.status(502).json({ error: "no NAV data" });
    }
    res.json({ symbol: `MF:${code}`, range: "max", candles, fetched_at: new Date().toISOString() });
  } catch (e: any) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

// Company logo for a ticker: route to the right free API (symbol-keyed —
// no search step) and redirect. No logo bytes are stored here. Open on
// purpose — an <img> tag carries no Authorization header, like
// /stocks/search above. The redirect target is always under one of the two
// fixed logo hosts, so the symbol can never aim it anywhere else.
// ?alt=1 flips the host — the UI retries with it when the first one 404s,
// so a ticker logoapi.sh doesn't have still resolves via dharun.
app.get("/logo/:symbol", async (req, res) => {
  try {
    const url = await tickerLogoUrl(String(req.params.symbol || ""), req.query.alt === "1");
    // Short cache on purpose: this is a redirect to a third-party logo host —
    // holding it for a day kept stale logos on screen after a source swap.
    res.setHeader("Cache-Control", url ? "public, max-age=600" : "public, max-age=600");
    if (!url) return res.status(404).end();
    res.redirect(url);
  } catch {
    res.status(404).end();
  }
});

// ── builder agent routes ──────────────────────────────────────────────

// Read-only catalog of the tools a run's skills can call, with their
// descriptions — powers the console Tools reference and the skill editor's
// data-source picker. Static; no auth-sensitive data.
app.get("/tool-catalog", (_req, res) => {
  res.json(getToolCatalog());
});

// The system-prompt list (agent.yaml prompts.* — every named prompt, live without restart).
app.get("/harness/system-prompts", requireAuth, async (_req, res) => {
  try {
    res.json(
      loadSystemPrompts().map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        default: !!t.default,
        /** The prompt's markdown — the run form shows it when a card carries no prompt. */
        body: t.body,
      })),
    );
  } catch (e: any) {
    res.status(503).json({ error: e.message });
  }
});

// Serve the built web app when present — the docker image ships UI+API as one
// process on :7649. Bare dev (vite:5173 + `npm run dev`) is unaffected: this is
// a no-op unless client/dist exists.
const clientDist = path.resolve(process.cwd(), process.env.CLIENT_DIST || "../client/dist");
if (existsSync(path.join(clientDist, "index.html"))) {
  app.use(express.static(clientDist));
  // SPA fallback: client-side routes get index.html; API paths keep their own 404s.
  app.use((req, res, next) => {
    if (req.method === "GET" && !(req as unknown as { apiPath?: boolean }).apiPath) {
      res.sendFile(path.join(clientDist, "index.html"));
    } else {
      next();
    }
  });
}

// Local-only by default: AUTH_MODE=local has no sign-in and stores API keys,
// so the app shouldn't be reachable from the LAN. Containers set
// RELATIVITY_HOST=0.0.0.0 so published ports keep working.
const host = process.env.RELATIVITY_HOST || "127.0.0.1";
// Stale-run sweep: in-process runs don't survive a restart, so anything left
// PENDING/RUNNING from a previous process is dead. Light by design — db-only,
// no harness import, or every tsx-watch restart would pay for LangChain.
const STALE_RUN_MS = 15 * 60 * 1000;

function sweepStaleRuns(reason: string, olderThanMs: number): void {
  try {
    failStaleRunRows(reason, olderThanMs);
  } catch (e: any) {
    log.warn("[sweeper]", `stale-run sweep error: ${e?.message || e}`);
  }
}

const server = app.listen(config.port, host, () => {
  log.info("[api]", `listening on ${host}:${config.port}`);
  log.info(
    "[api]",
    `config: mode=${config.authMode} db=${config.sqlitePath} rateLimit=${config.rateLimitPerMin}/min logLevel=${process.env.LOG_LEVEL || "info"}`,
  );
  // Clear stale rows now, then keep sweeping hangs (unref: never holds the
  // process open at shutdown).
  sweepStaleRuns("Server restarted while this run was in progress.", 0);
  setInterval(() => sweepStaleRuns("Run timed out with no progress.", STALE_RUN_MS), 60_000).unref?.();
  // Hub freshness: re-probe index.json daily for long-lived containers (boot
  // already syncs once). Unref — never holds the process open at shutdown.
  if (!process.env.VITEST && process.env.HUB_SYNC !== "0") {
    setInterval(() => void syncHub().catch(() => {}), 24 * 60 * 60 * 1000).unref?.();
  }
  // The gateway kernel: WS event hub + scheduler wake, on this same server.
  createGateway(server, resolveUserFromToken);
});

let shuttingDown = false;

async function shutdown() {
  // Second signal during the drain: force exit (compose stop_grace_period /
  // docker SIGKILL still backstop a hung drain).
  if (shuttingDown) process.exit(1);
  shuttingDown = true;
  try { stopCronService(); } catch {}
  try { server.close(); } catch {}
  // Drain in-flight cron runs before dying — a restart must not cut work
  // mid-flight; anything still live after the grace is recovered at boot.
  try { await drainActiveCronRuns(Number(process.env.SHUTDOWN_DRAIN_MS || 30_000)); } catch {}
  try { await keyPool.flushUsage(); } catch {}
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
