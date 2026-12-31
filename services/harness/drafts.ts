/**
 * One-shot LLM features — the conversational agent builder, the document
 * signal extractor, the parameter drafter, and the skill author. All plain
 * tool-calling turns on langchain's createAgent (no filesystem, no todos, no
 * subagents — deepagents is for analysis runs, these are chat turns).
 */

import { createAgent } from "langchain";
import { HumanMessage, SystemMessage, AIMessage } from "@langchain/core/messages";
import type { StructuredTool } from "@langchain/core/tools";
import type { LlmKeys } from "./model.js";
import { buildModel } from "./model-build.js";
import type { MetricDef } from "../shared/metrics.js";
import { normalizeQuantRules } from "../shared/metrics.js";
import { buildAgentBuilderSystemPrompt, buildBuilderRecoveryPrompt, buildDocumentExtractionPrompt, buildDraftParametersPrompt } from "./agentPrompts.js";
import { renderPrompt } from "./agents/promptFiles.js";
import { buildRunTools } from "./tools/sources.js";
import { getToolCatalog } from "./tools/catalog.js";
import type { DraftStore } from "./ports.js";
import { classifyModelError } from "../shared/modelcheck.js";
import { listAllSkillsForUser, loadBuiltinSkills, parseSkillMarkdown } from "./skills.js";
import type { TraceEvent } from "./types.js";
import { TraceMapper } from "./trace.js";

/**
 * What a one-shot turn needs from the layers below it: key selection + usage
 * accounting (the API's key pool) and the builder-session audit trail. Wired
 * by whoever owns those objects — the API composition root passes
 * `keyPool` + `harnessStore` — so this module imports neither `api/` nor `db/`.
 * No caller exists today (the builder/skill-draft routes were removed in the
 * dead-route sweep); the first one back constructs this and passes it in.
 */
export interface DraftDeps {
  keyPool: {
    pickKey(modelId: string, userKeys?: Record<string, string | undefined>): { apiKey: string; keyRef: string };
    recordUsage(rec: {
      provider: string;
      keyRef: string;
      modelId: string;
      requests?: number;
      tokensIn?: number;
      tokensOut?: number;
      failures?: number;
    }): void;
  };
  store: DraftStore;
}

/** Web-search toolbox for one-shot turns — same MCP composition as runs. */
async function webSearchToolset(
  webKeys?: Record<string, string>,
  webProvider?: string,
): Promise<{ tools: StructuredTool[]; close: () => Promise<void> }> {
  try {
    const { loadRunFileConfig } = await import("./run-config.js");
    const { tools, close } = await buildRunTools(
      loadRunFileConfig().config.tools as Parameters<typeof buildRunTools>[0],
      process.env,
      { symbol: "", source: "", webKeys, webProvider },
    );
    return { tools, close };
  } catch (e) {
    console.warn("[drafts] web search unavailable:", (e as Error)?.message || e);
    return { tools: [], close: async () => {} };
  }
}

// Pull web-search results into readable "query → title → url" entries.
// MCP search tools return formatted text, so titles/urls come out of it.
function searchResultsFromTrace(events: TraceEvent[]): { query: string; title: string; url: string }[] {
  const out: { query: string; title: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    if (ev.type !== "tool_result" || !/search|extract/i.test(ev.tool) || ev.status !== "ok") continue;
    const args = (ev as any).args as { query?: string } | undefined;
    const text = typeof ev.result === "string" ? ev.result : String((ev.result as any)?.content ?? "");
    const query = args?.query || text.slice(0, 60);
    for (const m of text.matchAll(/https?:\/\/[^\s)\"']+/g)) {
      const url = m[0].replace(/[.,]+$/, "");
      if (!/^https?:\/\//.test(url) || seen.has(url)) continue;
      seen.add(url);
      let fallback = url;
      try {
        fallback = new URL(url).hostname.replace(/^www\./, "");
      } catch {}
      const label = text.slice(Math.max(0, m.index - 120), m.index).replace(/[\n\r]+/g, " ").trim().split(" ").slice(-8).join(" ") || fallback;
      out.push({ query, title: label, url });
    }
  }
  return out;
}

// "query → N results → domains" source lines for the UI.
function sourcesFromResults(results: { query: string; url: string }[]): string[] {
  const byQuery = new Map<string, string[]>();
  for (const r of results) {
    let host = r.url;
    try {
      host = new URL(r.url).hostname.replace(/^www\./, "");
    } catch {}
    const list = byQuery.get(r.query) ?? [];
    if (!list.includes(host)) list.push(host);
    byQuery.set(r.query, list);
  }
  return [...byQuery.entries()].map(([q, hosts]) => `${q} → ${hosts.length} results → ${hosts.join(", ")}`);
}

// Pull and parse the first balanced {...} JSON object out of arbitrary model text.
export function parseJsonObject(text: string): any | null {
  if (!text) return null;
  const cleaned = text.replace(/```json\s*/gi, "").replace(/```\s*/g, "");
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escaped) {
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (inString) {
      if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(cleaned.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Text of the last non-empty AIMessage in a run's final state. */
function lastText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m instanceof AIMessage && typeof m.content === "string" && m.content.trim()) return m.content;
  }
  return "";
}

/**
 * Map display-name-only skill references back to catalog ids and clamp values.
 * A model that writes prose instead of ids still attaches the right skills
 * instead of having them silently dropped.
 */
function normalizeDraft(
  update: Record<string, unknown> | undefined,
  catalog?: { id: string; name: string }[],
): Record<string, unknown> | undefined {
  if (!update) return update;
  const next: Record<string, unknown> = { ...update };

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const byIdOrName = new Map<string, { id: string; name: string }>();
  for (const s of catalog || []) {
    byIdOrName.set(norm(s.id), s);
    byIdOrName.set(norm(s.name), s);
  }
  const resolveSkill = (raw: string): { id: string; name: string } | null => {
    const n = norm(raw);
    if (!n) return null;
    const exact = byIdOrName.get(n);
    if (exact) return exact;
    for (const s of byIdOrName.values()) {
      if (n.includes(norm(s.id)) || n.includes(norm(s.name)) || norm(s.name).includes(n)) return s;
    }
    return null;
  };

  const phil = (next.philosophy as string) || (next.persona as any)?.philosophy || (next.persona as any)?.philosophy_and_mindset;
  if (phil) {
    next.philosophy = phil;
    next.persona = {
      ...(typeof next.persona === "object" && next.persona ? (next.persona as any) : {}),
      philosophy: phil,
    };
  }

  if (next.configuration && typeof next.configuration === "object") {
    const cfg = { ...(next.configuration as Record<string, unknown>) };
    if (typeof cfg.risk_appetite === "string") {
      const match = cfg.risk_appetite.match(/\d+/);
      if (match) cfg.risk_appetite = Number(match[0]);
    }
    const risk = Number(cfg.risk_appetite);
    if (Number.isFinite(risk)) cfg.risk_appetite = Math.min(10, Math.max(1, Math.round(risk)));
    next.configuration = cfg;
  }

  if (Array.isArray(next.skills)) {
    const seen = new Set<string>();
    const skills: { skill_id: string; weight: number }[] = [];
    for (const raw of next.skills as any[]) {
      const rawId = typeof raw?.skill_id === "string" ? raw.skill_id.trim() : "";
      if (!rawId) continue;
      const match = resolveSkill(rawId);
      if (!match) {
        console.warn(`[builder] dropped unresolvable skill "${rawId}" from draft (no catalog match)`);
        continue;
      }
      if (seen.has(match.id)) continue;
      seen.add(match.id);
      const w = Math.round(Number(raw?.weight));
      skills.push({ skill_id: match.id, weight: Number.isFinite(w) ? Math.min(10, Math.max(1, w)) : 5 });
    }
    if (skills.length) next.skills = skills;
    else delete next.skills;
  }

  delete next.asset_evaluation;
  delete next.macro_evaluation;
  delete next.style;

  return next;
}

export interface BuilderMessage {
  role: "assistant" | "user";
  content: string;
  options?: { id: string; label: string; description?: string }[];
}

export interface BuilderRequest {
  session_id?: string;
  user_id?: string;
  model_id: string;
  llm_keys: LlmKeys;
  /** Pinned web-search provider (absent = auto-detect). */
  web_provider?: string;
  messages: BuilderMessage[];
  agent_draft: Record<string, unknown>;
  metrics: MetricDef[];
  document_texts: { filename: string; text: string }[];
  user_response?: string;
  skill_catalog?: { id: string; name: string; description: string; category: string }[];
}

export interface BuilderResponse {
  message: string;
  options?: { id: string; label: string; description?: string }[];
  agent_draft_update?: Record<string, unknown>;
  thinking?: string;
  sources?: string[];
  search_results?: { query: string; title: string; url: string }[];
  annotations?: { what: string; basis: string }[];
  trace?: TraceEvent[];
}

/** Audit trail persistence for builder session turns */
async function persistBuilderSessionTurn(req: BuilderRequest, res: BuilderResponse, deps: DraftDeps): Promise<void> {
  if (!req.session_id || !req.user_id) return;
  try {
    deps.store.insertBuilderSessionTurn(
      req.session_id,
      req.user_id,
      req.messages.length,
      req.user_response || "",
      res.agent_draft_update || req.agent_draft || {},
      res.annotations || [],
      res.sources || [],
    );
  } catch (e: any) {
    console.warn(`[builder] failed to persist session turn: ${e?.message}`);
  }
}

/** Process a builder conversation turn: conversation text + agent draft patches. */
export async function processBuilderTurn(
  req: BuilderRequest,
  deps: DraftDeps,
  opts: { onTrace?: (ev: TraceEvent) => void } = {},
): Promise<BuilderResponse> {
  const { apiKey, keyRef } = deps.keyPool.pickKey(req.model_id, req.llm_keys as Record<string, string | undefined>);
  const provider = req.model_id.split("/")[0];
  const model = buildModel(req.model_id, req.llm_keys, apiKey);
  const toolCatalog = getToolCatalog();

  let catalog = req.skill_catalog;
  if (!catalog?.length) {
    try {
      const skills = req.user_id ? listAllSkillsForUser(req.user_id) : loadBuiltinSkills();
      catalog = skills.map((s) => ({ id: s.id, name: s.name, description: s.description, category: s.category }));
    } catch (e: any) {
      console.warn(`[builder] skill catalog unavailable: ${e?.message}`);
      catalog = [];
    }
  }

  const conversationHistory = req.messages
    .filter((m) => m.role === "assistant" || m.role === "user")
    .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`)
    .join("\n\n");

  const hasDraft = !!req.agent_draft && Object.keys(req.agent_draft).length > 0;
  const prompt = renderPrompt("builder-turn", {
    conversation: conversationHistory,
    draft: hasDraft ? JSON.stringify(req.agent_draft, null, 2) : "",
    documents: req.document_texts
      .map((d) => `### ${d.filename}\n${d.text.slice(0, 8000)}`)
      .join("\n\n"),
    response: req.user_response || "",
  });

  const searchTools = await webSearchToolset(req.llm_keys as Record<string, string>, req.web_provider);
  const tools = searchTools.tools;
  const trace: TraceEvent[] = [];
  const onEvent = (ev: TraceEvent) => {
    trace.push(ev);
    opts.onTrace?.(ev);
  };

  const agent = createAgent({
    model,
    tools,
    systemPrompt: buildAgentBuilderSystemPrompt(toolCatalog, catalog),
  });
  const mapper = new TraceMapper(onEvent);
  let finalMessages: unknown[] = [];
  try {
    const stream = await agent.stream(
      { messages: [{ role: "user", content: prompt }] },
      { streamMode: ["updates"], recursionLimit: 6 },
    );
    for await (const chunk of stream) {
      mapper.feed(chunk);
    }
    const state = (await agent.getState({ recursionLimit: 6 } as any)) as { values?: { messages?: unknown[] } } | undefined;
    finalMessages = state?.values?.messages ?? [];
  } catch (e: any) {
    const failure = classifyModelError(e);
    throw new Error(failure.message);
  }
  deps.keyPool.recordUsage({
    provider,
    keyRef,
    modelId: req.model_id,
    requests: 1,
  });

  const results = searchResultsFromTrace(trace);
  const sources = sourcesFromResults(results);
  const rawText = lastText(finalMessages);
  let parsed: any = parseJsonObject(rawText);

  // Recover only when JSON parsing failed outright; a valid response without
  // agent_draft_update means the model decided nothing changed.
  if (!parsed) {
    try {
      const recoveryModel = buildModel(req.model_id, req.llm_keys, apiKey, 0.3, 4_096);
      const recovery = await recoveryModel.invoke(
        [new SystemMessage(buildAgentBuilderSystemPrompt(toolCatalog, catalog)), new HumanMessage(buildBuilderRecoveryPrompt(prompt, rawText))],
      );
      const retryParsed = parseJsonObject(typeof recovery.content === "string" ? recovery.content : "");
      if (retryParsed) parsed = retryParsed;
    } catch (e: any) {
      console.warn(`[builder] JSON recovery failed: ${e?.message}`);
    }
  }

  if (!parsed) {
    const fallbackRes: BuilderResponse = {
      message: "I had trouble processing that. Could you try again?",
      sources: sources.length ? sources : undefined,
      search_results: results.length ? results : undefined,
      trace: trace.length ? trace : undefined,
    };
    await persistBuilderSessionTurn(req, fallbackRes, deps);
    return fallbackRes;
  }

  const docNames = (req.document_texts || []).map((d) => d.filename.toLowerCase());
  const knownUrls = new Set(results.map((r) => r.url.toLowerCase().replace(/\/+$/, "")));
  const knownHosts = new Set(
    results.map((r) => {
      try {
        return new URL(r.url).hostname.replace(/^www\./, "");
      } catch {
        return "";
      }
    }),
  );
  const isRealBasis = (basis: string) => {
    const b = (basis || "").toLowerCase();
    if (b.includes("user input")) return true;
    if (docNames.some((n) => n && b.includes(n))) return true;
    if (knownUrls.has(b.replace(/\/+$/, ""))) return true;
    return [...knownHosts].some((h) => h && b.includes(h));
  };

  const seenOpts = new Set<string>();
  const options = Array.isArray(parsed.options)
    ? parsed.options
        .filter((o: any) => o && typeof o.label === "string" && o.label.trim())
        .map((o: any, i: number) => ({
          id: o && typeof o.id === "string" && o.id.trim() ? o.id.trim() : `opt-${i}`,
          label: o.label.trim(),
          description: o && typeof o.description === "string" && o.description.trim() ? o.description.trim() : undefined,
        }))
        .filter((o: { id: string }) => {
          if (seenOpts.has(o.id)) return false;
          seenOpts.add(o.id);
          return true;
        })
        .slice(0, 7)
    : undefined;

  const response: BuilderResponse = {
    message: parsed.message || "Let me know if you'd like to adjust anything.",
    options: options?.length ? options : undefined,
    agent_draft_update: normalizeDraft(parsed.agent_draft_update || undefined, catalog),
    thinking: parsed.thinking || undefined,
    sources: sources.length ? sources : undefined,
    search_results: results.length ? results : undefined,
    annotations: Array.isArray(parsed.annotations)
      ? parsed.annotations.filter((a: any) => a?.what && a?.basis && isRealBasis(a.basis)).slice(0, 40)
      : undefined,
    trace: trace.length ? trace : undefined,
  };

  await persistBuilderSessionTurn(req, response, deps);
  return response;
}

/** Extract investment signals from uploaded document text. */
export async function extractDocumentSignals(
  modelId: string,
  keys: LlmKeys,
  documents: { filename: string; text: string }[],
  deps: DraftDeps,
): Promise<{
  style: string;
  philosophy: string;
  horizon: string;
  risk: number;
  qualitative_params: { parameter: string; content: string; weightage: number }[];
  quantitative_rules: { metric: string; metric_name: string; metric_type: string; operator: string; value: number; weightage: number }[];
}> {
  const { apiKey, keyRef } = deps.keyPool.pickKey(modelId, keys as Record<string, string | undefined>);
  const provider = modelId.split("/")[0];
  const model = buildModel(modelId, keys, apiKey, 0.3, 2_000);

  const docContent = documents
    .map((d) => `### ${d.filename}\n${d.text.slice(0, 10000)}`)
    .join("\n\n");

  const result = await model.invoke([new HumanMessage(buildDocumentExtractionPrompt(docContent))]);
  deps.keyPool.recordUsage({ provider, keyRef, modelId, requests: 1 });

  const empty = {
    style: "custom",
    philosophy: "",
    horizon: "Long-term (years)",
    risk: 5,
    qualitative_params: [],
    quantitative_rules: [],
  };
  const raw = typeof result.content === "string" ? result.content : "";
  const parsed = parseJsonObject(raw);
  if (!parsed) return empty;
  return {
    style: parsed.style || "custom",
    philosophy: parsed.philosophy || "",
    horizon: parsed.horizon || "Long-term (years)",
    risk: Math.min(10, Math.max(1, Number(parsed.risk) || 5)),
    qualitative_params: Array.isArray(parsed.qualitative_params) ? parsed.qualitative_params : [],
    quantitative_rules: normalizeQuantRules(Array.isArray(parsed.quantitative_rules) ? parsed.quantitative_rules : []),
  };
}

/** Draft qualitative parameters from an investor's persona text. */
export async function draftParameters(
  modelId: string,
  keys: LlmKeys,
  persona: string,
  section: "asset_evaluation" | "macro_evaluation",
  count: number,
  deps: DraftDeps,
): Promise<{ parameter: string; content: string; weightage: number }[]> {
  const { apiKey, keyRef } = deps.keyPool.pickKey(modelId, keys as Record<string, string | undefined>);
  const provider = modelId.split("/")[0];
  const scope =
    section === "macro_evaluation"
      ? "market-level / macro qualitative factors a stock picker should monitor"
      : "company-level qualitative parameters for judging individual stocks";
  const model = buildModel(modelId, keys, apiKey, 0.4, 1_500);
  const result = await model.invoke([new HumanMessage(buildDraftParametersPrompt(persona, count, scope, getToolCatalog()))]);
  deps.keyPool.recordUsage({ provider, keyRef, modelId, requests: 1 });

  const text = (typeof result.content === "string" ? result.content : "").replace(/```(?:json)?|```/g, "").trim();
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("Draft response was not a JSON array");
  let arr: any[];
  try {
    arr = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("Could not parse drafted parameters");
  }
  return (Array.isArray(arr) ? arr : [])
    .filter((p) => p && typeof p.parameter === "string" && p.parameter.trim())
    .slice(0, count)
    .map((p) => ({
      parameter: String(p.parameter).trim(),
      content: String(p.content ?? "").trim(),
      weightage: Number.isFinite(Number(p.weightage)) ? Math.min(Math.max(Math.round(Number(p.weightage)), 1), 10) : 5,
    }));
}

// ── Skill authoring ─────────────────────────────────────────────────────────

export interface SkillDraftMessage {
  role: "assistant" | "user";
  content: string;
}

export interface SkillDraftRequest {
  user_id?: string;
  model_id: string;
  llm_keys: LlmKeys;
  /** Pinned web-search provider (absent = auto-detect). */
  web_provider?: string;
  messages: SkillDraftMessage[];
  requirements: string;
  current_draft: string;
  web_search?: boolean;
}

export interface SkillDraftResponse {
  message: string;
  skill_markdown?: string;
  issues?: { line: number; message: string; severity: string }[];
  valid: boolean;
  search_results?: { query: string; title: string; url: string }[];
}

/** AI skill authoring: chat → validated skill markdown. */
export async function skillDraftTurn(req: SkillDraftRequest, deps: DraftDeps): Promise<SkillDraftResponse> {
  const { apiKey, keyRef } = deps.keyPool.pickKey(req.model_id, req.llm_keys as Record<string, string | undefined>);
  const model = buildModel(req.model_id, req.llm_keys, apiKey);
  const provider = req.model_id.split("/")[0];

  const toolList = getToolCatalog().map((t) => t.name).join(", ");
  const system = renderPrompt("skill-author", { TOOL_LIST: toolList });

  const conversation = req.messages
    .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`)
    .join("\n\n");

  const prompt = renderPrompt("skill-author-turn", {
    conversation,
    draft: req.current_draft,
    requirements: req.requirements,
  });

  const searchRequested = req.web_search !== false;
  const searchTools = await webSearchToolset(req.llm_keys as Record<string, string>, req.web_provider);
  const tools = searchRequested ? searchTools.tools : [];

  const searchResults: { query: string; title: string; url: string }[] = [];
  const trace: TraceEvent[] = [];
  const onEvent = (ev: TraceEvent) => {
    trace.push(ev);
    if (ev.type === "tool_result" && /search|extract/i.test(ev.tool) && ev.status === "ok") {
      const text = typeof ev.result === "string" ? ev.result : String((ev.result as any)?.content ?? "");
      for (const m of text.matchAll(/https?:\/\/[^\s)\"']+/g)) {
        const url = m[0].replace(/[.,]+$/, "");
        searchResults.push({ query: (ev as any).args?.query || "", title: "", url });
      }
    }
  };

  const agent = createAgent({ model, tools, systemPrompt: system });
  const mapper = new TraceMapper(onEvent);
  let finalMessages: unknown[] = [];
  try {
    const stream = await agent.stream(
      { messages: [{ role: "user", content: prompt }] },
      { streamMode: ["updates"], recursionLimit: 6 },
    );
    for await (const chunk of stream) {
      mapper.feed(chunk);
    }
    const state = (await agent.getState({ recursionLimit: 6 } as any)) as { values?: { messages?: unknown[] } } | undefined;
    finalMessages = state?.values?.messages ?? [];
  } catch (e: any) {
    const failure = classifyModelError(e);
    throw new Error(failure.message);
  }
  deps.keyPool.recordUsage({ provider, keyRef, modelId: req.model_id, requests: 1 });

  const text = lastText(finalMessages);
  if (!text.trim()) throw new Error("No output generated — try a different model.");

  const fenceMatch = text.match(/```(?:markdown|md)?\s*\n([\s\S]*?)```/);
  const markdown = fenceMatch?.[1]?.trim() || "";
  const message = text.replace(/```(?:markdown|md)?[\s\S]*?```/g, "").trim();

  if (markdown) {
    const { skill, issues } = parseSkillMarkdown(markdown, "custom");
    const hard = issues.filter((i) => i.severity === "error");
    if (!skill) {
      console.warn(`[skilldraft] draft failed validation: ${hard.map((i) => i.message).join("; ")}`);
      return {
        message: message || "The draft failed validation — see issues.",
        skill_markdown: markdown,
        issues,
        valid: false,
        search_results: searchResults.slice(0, 20),
      };
    }
    return {
      message: message || `Drafted skill "${skill.name}".`,
      skill_markdown: markdown,
      issues,
      valid: true,
      search_results: searchResults.slice(0, 20),
    };
  }

  return { message: message || text, valid: false, search_results: searchResults.slice(0, 20) };
}
