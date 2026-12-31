/**
 * Harness public entry — the module's one interface.
 *
 * deepagents IS the harness now: one deep agent per run (planning via
 * write_todos, native filesystem, skills by progressive disclosure,
 * human-in-the-loop interrupts), the report contract and domain tools kept
 * from the previous generation, persistence on the filesystem
 * (data/agents/**, data/skills/**) + SQLite checkpointer (data/checkpoints.db).
 *
 * Callers own the model (buildModel + key pool), the tool sources, and run
 * persistence; the same path serves the API and the CLI.
 */

// ── Engine — the run seam ───────────────────────────────────────────────────
export {
  runAgent,
  resumeAgent,
  bootTracing,
  runWorkspaceDir,
  compactWorkspace,
  lastInterruptRequests,
  type RunOptions,
  type RunResult,
  type RunStatus,
  type RunProfile,
  type ResumeOptions,
  type ReviewDecision,
} from "./engine.js";

// ── Model layer (provider/model ids → LangChain models) ─────────────────────
// Light routing lives in model.ts; buildModel pulls the provider SDKs and
// stays in model-build.ts so boot never loads them.
export {
  providerFor,
  modelNameFor,
  assertProviderKeyAvailable,
  type LlmKeys,
} from "./model.js";
export { buildModel } from "./model-build.js";

// ── Agent definitions (file-backed) ─────────────────────────────────────────
export {
  listAgents,
  getAgent,
  createAgent,
  updateAgent,
  deleteAgent,
  harnessToView,
  viewToHarnessPatch,
  loadDefaultAgents,
  DEFAULT_AGENTS,
  DEFAULT_HARNESS_AGENT,
  HARNESS_VERSION,
  type AgentDefinition,
  type AgentInput,
  type InterruptOn,
} from "./store.js";
export { compileAgent, type CompiledAgent, type CompileOptions, type CompileProfile } from "./compile.js";
export {
  parseAgentMd,
  serializeAgentMd,
  fixAgentMarkdown,
  validateAgentV3,
  agentSchemaV3,
  type AgentConfigV3,
} from "./agentmd.js";

// ── Skills (built-ins on disk + customs as directories) ─────────────────────
export {
  loadBuiltinSkills,
  getBuiltinSkill,
  listCustomSkills,
  getCustomSkill,
  getCustomSkillFiles,
  getBuiltinSkillFiles,
  saveCustomSkill,
  deleteCustomSkill,
  resolveSkill,
  listAllSkillsForUser,
  parseSkillMarkdown,
  fixSkillMarkdown,
  normalizeSkillFiles,
  slugifySkillName,
  SPEC_NAME_RE,
  RELATIVITY_PLUGINS_DIR,
  HUB_PLUGINS_DIR,
  MY_SKILLS_PLUGIN_ID,
  customPluginsDir,
  invalidateBuiltinCache,
  type HarnessSkill,
  type CustomSkillRecord,
  type SkillFiles,
} from "./skills.js";
export { listRepoSkills, fetchSkillMarkdown, listSkillRepos, resolveSkillPath } from "./skill-repos.js";

// ── Hub (relativity-hub boot sync — cache-first, see harness/hub.ts) ─────────
export { syncHub, readHubState, type HubState } from "./hub.js";

// ── Plugins (directories on disk + metadata rows) ───────────────────────────
export {
  RELATIVITY_SAFETY,
  listPlugins,
  getPlugin,
  pluginDir,
  pluginOrigin,
  pluginSkillsDir,
  pluginSkills,
  pluginSkillIds,
  skillSourceUrl,
  pluginsForSkills,
  selectRunSkills,
  skillToPluginIndex,
  updatePluginMeta,
  deletePlugin,
  readPluginFiles,
  readPluginFile,
  writePluginFiles,
  normalizePluginFiles,
  importPluginFromDir,
  importPluginFromUrl,
  importPluginFromZip,
  seedPluginMeta,
  backfillPluginRefs,
  migrateLegacyCustomSkills,
  initPlugins,
  type PluginRecord,
  type PluginMetaPatch,
  type ImportResult,
} from "./plugins.js";

// ── System prompts ──────────────────────────────────────────────────────────
export { loadSystemPrompts, getSystemPrompt, applyVariables, type SystemPrompt } from "./prompts.js";

// ── Types / trace vocabulary ────────────────────────────────────────────────
export { DEFAULT_BUDGET, clampBudget, RETRYABLE_ERROR, friendlyError, type Budget, type TraceEvent, type RunPhase } from "./types.js";
export {
  TraceMapper,
  TraceHub,
  TraceCollector,
  nextSeq,
  traceHub,
  type RunStats,
  type TraceEventType,
  type TraceRowEvent,
} from "./trace.js";

// ── Report ──────────────────────────────────────────────────────────────────
export { renderFigures } from "./report/builder.js";
export { gradeReport, reportDigest, VERDICTS, type Verdict } from "./report/verdict.js";
export * from "./report/document.js";

// ── Tools (domain toolset + sources wiring) ─────────────────────────────────
export * from "./tools/index.js";
export { portfolioFactsFor, isFastQuestion, portfolioTools } from "./portfolio.js";

// ── One-shot LLM features (builder / drafters) ──────────────────────────────
export {
  processBuilderTurn,
  extractDocumentSignals,
  draftParameters,
  skillDraftTurn,
  parseJsonObject,
  type BuilderRequest,
  type BuilderResponse,
  type SkillDraftRequest,
  type SkillDraftResponse,
  type DraftDeps,
} from "./drafts.js";

// ── Ports — the persistence the harness takes as parameters ─────────────────
// (the harness imports no ../api/ and no ../db/; db/harness-store.ts implements these.)
export type { HarnessStore, MetaStore, PluginStore, PortfolioStore, DraftStore } from "./ports.js";

// ── Config + market data + identity ─────────────────────────────────────────
export { loadAgentConfig, promptDoc, shouldSaveWorkspace, type AgentConfig } from "./config.js";
export { loadRunFileConfig, resolveRunConfig, type RunFileConfig, type ResolvedRunConfig, CONFIG_FILENAME } from "./run-config.js";
export { getPriceHistory, toYahooSymbol } from "./marketdata.js";
export { agentChipPng, agentSeed } from "./identity.js";

