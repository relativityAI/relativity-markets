/** Run snapshot — the resolved run config the CLI prints as its top block,
 *  captured once at run start and stored on the run row (`context.__snapshot`)
 *  so the run view can show exactly what this run rode: entity, model, budget,
 *  every agent node's card, the web-search ladder, MCP servers, skills and
 *  where the keys came from. Best-effort: a failure never blocks the run. */
import type { WorkflowDef } from "./dsl.js";
import type { WorkflowInput } from "./types.js";

export interface SnapshotAgent {
  node: string;
  card: string;
  cardId: string;
  /** The card's face — URL/monogram, what the UI's agent icon renders. */
  icon: string;
  model: string;
  maxSteps?: number;
  maxMs?: number;
  types: string[];
  /** The card's own skills — what the run actually compiles in. */
  skills: string[];
}

export interface RunSnapshot {
  entity: string;
  name: string;
  source: string;
  user: string;
  model: string;
  modelOverride: boolean;
  budget: { maxSteps: number; maxTokens?: number };
  agents: SnapshotAgent[];
  yahoo: boolean;
  web: { ladder: string[]; pin: string };
  mcp: { name: string; on: boolean }[];
  skills: string[];
  keys: string;
}

export async function resolveRunSnapshot(o: {
  userId: string;
  def: WorkflowDef;
  input: WorkflowInput;
  /** Run-level model override (CLI --model / the form's model pick). */
  modelId?: string;
  /** Run-level step override (CLI --max-steps / the form's rounds pick). */
  maxSteps?: number;
  /** Run-level card override (CLI --agent). */
  agentId?: string;
}): Promise<RunSnapshot | null> {
  try {
    const { loadCliKeys, describeKeySources } = await import("../harness/keys.js");
    const { resolveRunConfig, loadRunFileConfig } = await import("../harness/run-config.js");
    const { resolveSearchProviders, resolvePin } = await import("../harness/tools/web/runtime.js");
    const { runMcpEntries, disabledMcpNames } = await import("../api/mcp.js");
    const { resolveAgentCardForRun, cardToRunInputs } = await import("../harness/agents/store.js");
    const { harnessStore } = await import("../db/harness-store.js");

    const { keys, sources, prefs } = await loadCliKeys({ userId: o.userId });
    const resolved = resolveRunConfig(process.env, loadRunFileConfig().config);
    const runCfg = (o.input.config ?? {}) as Record<string, unknown>;
    // The same pin precedence the agent node uses: a present webProvider in
    // the run config (even "auto") is final; the stored Settings pin only
    // when the key is absent.
    const pin =
      typeof runCfg.webProvider === "string"
        ? resolvePin(runCfg.webProvider)
        : resolvePin((prefs as { web_search_provider?: string } | undefined)?.web_search_provider ?? "");
    const ladder = resolveSearchProviders({ keys, env: process.env, provider: pin });
    const mcpEntries = runMcpEntries(resolved.tools?.mcp ?? [], prefs);
    const mcpOff = disabledMcpNames(prefs);
    // The run's own MCP switches (the form's per-run pick, lifted into the
    // run config) beat the stored defaults: on = chosen for THIS run.
    const runMcp = Array.isArray(runCfg.mcp) && runCfg.mcp.length ? (runCfg.mcp as string[]) : null;
    const mcpNames = [...new Set([...mcpEntries.map((e) => e.name), ...(runMcp ?? [])])];

    const agents: SnapshotAgent[] = [];
    const skillSet = new Set<string>();
    for (const n of o.def.nodes) {
      if (n.function !== "agent") continue;
      const cfg = n as unknown as {
        defaultAgent?: string;
        agentTypes?: string[];
        bounds?: { maxSteps?: number; maxMs?: number };
      };
      const cardRef = o.agentId ?? cfg.defaultAgent;
      let card = cardRef ?? "auto";
      let cardId = "";
      let cardModel = "";
      let cardIcon = "";
      let cardSkills: string[] = [];
      try {
        const c = await resolveAgentCardForRun(o.userId, cardRef, harnessStore);
        const ci = cardToRunInputs(c);
        card = c.name;
        cardId = c.id;
        cardModel = ci.model ?? "";
        cardIcon = (c as { icon?: string }).icon ?? "";
        cardSkills = ci.skillIds ?? [];
        cardSkills.forEach((s) => skillSet.add(s));
      } catch {
        /* unknown card — the run falls back to the default the same way */
      }
      agents.push({
        node: n.name,
        card,
        cardId,
        icon: cardIcon,
        model: cardModel || o.modelId || resolved.model,
        ...(o.maxSteps ?? cfg.bounds?.maxSteps ? { maxSteps: o.maxSteps ?? cfg.bounds?.maxSteps } : {}),
        ...(cfg.bounds?.maxMs ? { maxMs: cfg.bounds.maxMs } : {}),
        types: cfg.agentTypes ?? [],
        skills: cardSkills,
      });
    }
    const skills = skillSet.size ? [...skillSet] : resolved.skills ?? [];

    return {
      entity: o.input.symbol,
      name: o.input.name,
      source: o.input.source,
      user: o.userId,
      model: o.modelId || resolved.model,
      modelOverride: !!o.modelId,
      budget: {
        maxSteps: o.maxSteps ?? resolved.budget.maxSteps ?? 500,
        ...(resolved.budget.maxTokens ? { maxTokens: resolved.budget.maxTokens } : {}),
      },
      agents,
      yahoo: runCfg.yahoo !== false,
      web: { ladder: ladder.map((p) => p.id), pin: pin || "" },
      mcp: mcpNames.map((name) => ({ name, on: runMcp ? runMcp.includes(name) : !mcpOff.has(name) })),
      skills,
      keys: describeKeySources(sources),
    };
  } catch {
    return null; // display-only — never block a run on the config block
  }
}
