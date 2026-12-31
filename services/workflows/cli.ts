/** Workflow CLI — run a workflow from the terminal. */
import "./quiet-warnings.js"; // MUST be first: patch process.emitWarning before node:sqlite loads
import pc from "picocolors";
import { runWorkflow, listWorkflowDefs, getWorkflowDef } from "./engine.js";
import type { TraceEvent } from "./types.js";
import type { WorkflowDef, NodeDef } from "./dsl.js";
import { loadCliKeys, describeKeySources, defaultUserId } from "../harness/keys.js";
import { readArtifact } from "./artifacts.js";
import { renderMarkdown } from "./render.js";

// ── Spinner + live timer + live token counter (one redraw loop) ───────────
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
let spinTimer: NodeJS.Timeout | null = null;
let spinFrame = 0;
let spinLabel = "";
/** Last painted status text (frame char excluded). Painting only on change
 *  keeps the repaint rate at ~1/s instead of 12/s — a flood of identical
 *  frames is what a terminal that drops our CRs shows. */
let lastPaint = "";
let runStart = 0;
let tokensIn = 0;
let tokensOut = 0;
// Live context-window meter: the model's real window (budget event) and the
// latest call's input (usage event) — "42.1K/200K".
let ctxLimit = 0;
let ctxLast = 0;
let ctxPeak = 0;
// Per-node stats — nodes may run in parallel (report ∥ rating), so each gets
// its own bucket keyed by node id. Usage events are cumulative per agent run;
// the bucket's last* values turn them into per-node deltas. Budgets (steps +
// wall clock) ride the budget event; steps ride the usage event.
interface NodeStat {
  start: number;
  lastIn: number;
  lastOut: number;
  in: number;
  out: number;
  steps: number;
  maxSteps?: number;
  maxMs?: number;
}
const nodeStats = new Map<string, NodeStat>();
const running = new Set<string>();
// Folded totals for finished nodes — the spinner and the summary's total row.
let foldSteps = 0;
let foldCap = 0;
let foldMs = 0;
let foldMsCap = 0;

const pctOf = (a: number, b: number): string =>
  String(Math.min(100, Math.round((a / Math.max(1, b)) * 100)));

/** Spinner label: every node currently in flight, else a generic hum. */
function stepLabel(): string {
  return running.size ? [...running].join(" · ") : "working…";
}

function fmtElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/** Printable length of a string — ANSI colour codes take no columns. */
function visibleLen(s: string): number {
  return s.replace(/\x1b\[[0-9;]*m/g, "").length;
}

function startSpinner(label: string): void {
  spinLabel = label;
  if (spinTimer) return;
  const draw = (): void => {
    const bits: string[] = [];
    if (runStart) bits.push(pc.cyan(fmtElapsed(Date.now() - runStart)));
    if (ctxLimit > 0) {
      const fill = Math.min(100, Math.round((ctxLast / ctxLimit) * 100));
      bits.push(`${pc.magenta("ctx")} ${pc.white(fmtTok(ctxLast))}${pc.dim(`/`)}${fmtTok(ctxLimit)} ${pc.dim(`${fill}%`)}`);
    }
    if (tokensIn > 0 || tokensOut > 0) {
      bits.push(`${pc.green("in")} ${fmtTok(tokensIn)} ${pc.dim("·")} ${pc.yellow("out")} ${fmtTok(tokensOut)}`);
    }
    // Budget consumption: steps used/granted and wall clock vs granted time.
    let sU = foldSteps, sC = foldCap, tU = foldMs, tC = foldMsCap;
    for (const st of nodeStats.values()) {
      if (st.maxSteps) { sU += st.steps; sC += st.maxSteps; }
      if (st.maxMs) { tU += Date.now() - st.start; tC += st.maxMs; }
    }
    if (sC > 0) bits.push(`${pc.magenta("steps")} ${sU}/${sC} ${pc.dim(pctOf(sU, sC) + "%")}`);
    if (tC > 0) bits.push(`${pc.magenta("time")} ${pc.dim(pctOf(tU, tC) + "%")}`);
    const tailOf = (b: string[]): string => ` ${pc.dim("·")} ${b.join(` ${pc.dim("·")} `)}`;
    // NEVER exceed one terminal row. A wrapped status line cannot be repainted
    // reliably (emulators disagree about CR + wrapped rows), so drop the least
    // important bits first, then truncate the node list, until it fits.
    const cols = Math.max(40, process.stdout.columns || 80);
    const prefix = "  ";
    let label = spinLabel;
    let shown = bits;
    const compose = (): string => `${prefix}${label}${shown.length ? tailOf(shown) : ""}`;
    let content = compose();
    while (visibleLen(content) > cols - 4 && shown.length) {
      shown = shown.slice(0, -1);
      content = compose();
    }
    if (visibleLen(content) > cols - 4) {
      const room = Math.max(6, cols - 4 - visibleLen(prefix));
      label = label.length > room ? `${label.slice(0, room - 1)}…` : label;
      content = compose();
    }
    // Paint only when the visible content actually changed.
    if (content === lastPaint) return;
    lastPaint = content;
    spinFrame = (spinFrame + 1) % FRAMES.length;
    process.stdout.write(`\r${prefix}${pc.cyan(FRAMES[spinFrame])} ${content.slice(prefix.length)}\x1b[K`);
  };
  draw();
  spinTimer = setInterval(draw, 80);
}

function stopSpinner(finalLabel?: string): void {
  if (spinTimer) { clearInterval(spinTimer); spinTimer = null; }
  process.stdout.write("\r\x1b[K");
  lastPaint = "";
  if (finalLabel) process.stdout.write(`  ${finalLabel}\n`);
}

// ── Trace formatting ──────────────────────────────────────────────────────
/** Args as display text — epoch period bounds shown as yyyy-mm-dd. */
function fmtArgs(args: unknown): string {
  let s = JSON.stringify(args) ?? "undefined";
  s = s.replace(/"(period[12])":\s*(\d{10,13})/g, (_m, k: string, n: string) => {
    const ms = n.length > 10 ? Number(n) : Number(n) * 1000;
    return `"${k}":"${new Date(ms).toISOString().slice(0, 10)}"`;
  });
  return s;
}

/** Tool results that are really errors (tools return errors as text). */
function looksLikeError(s: string): boolean {
  return /^([A-Za-z]*Error\b:|Yahoo screener \d{3}:|Failed\b|Invalid\b)/.test(s.trim());
}

function formatTrace(e: TraceEvent): string | null {
  switch (e.type) {
    case "tool_call":
      return `    ${pc.dim("→")} ${pc.yellow(e.tool)} ${pc.dim(truncate(fmtArgs(e.args), 100))}`;
    case "tool_result": {
      const ok = e.status === "ok";
      const mark = ok ? pc.green("←") : pc.red("←");
      let detail = ok ? pc.dim(`${e.durationMs}ms`) : pc.red("ERR");
      // Tools return errors as text with status ok — surface them anyway.
      if (ok && typeof e.result === "string" && looksLikeError(e.result)) {
        detail = pc.red(truncate(e.result.replace(/\s+/g, " "), 140));
      } else if (!ok && e.summary) {
        detail += ` ${pc.red(truncate(String(e.summary).replace(/\s+/g, " "), 120))}`;
      }
      return `    ${mark} ${pc.yellow(e.tool)} ${detail}`;
    }
    case "log":
      return `    ${pc.dim("·")} ${pc.dim(e.text)}`;
    case "budget":
      return `    ${pc.dim(`budget: ${e.maxSteps} steps${e.maxMs ? ` · ${Math.round(e.maxMs / 60_000)}m` : ""}`)}`;
    case "thought":
      return `    ${pc.dim("💭")} ${pc.dim(truncate(e.text.replace(/\s+/g, " "), 100))}`;
    default:
      return null; // usage → counter, phase/kb → skipped
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

// ── Diagram: the definition JSON drawn as a tree ──────────────────────────
const KIND_COLOR: Record<string, (s: string) => string> = {
  agent: pc.cyan,
  report: pc.blue,
  table: pc.magenta,
  rating: pc.yellow,
};

function nodeLabel(def: WorkflowDef, n: NodeDef): string {
  const color = KIND_COLOR[n.function] ?? pc.white;
  const bits: string[] = [`${color(n.name)} ${pc.dim(n.function)}`];
  if (n.description) bits.push(pc.dim(n.description));
  const cfg = n as unknown as Record<string, unknown>;
  if (n.function === "agent") {
    const agent = String(cfg.defaultAgent ?? "auto");
    const bounds = (cfg.bounds ?? {}) as { maxSteps?: number; maxMs?: number };
    bits.push(pc.dim(`→ ${agent}${bounds.maxSteps ? ` · ${bounds.maxSteps} steps` : ""}${bounds.maxMs ? ` · ${Math.round(bounds.maxMs / 60_000)}m` : ""}`));
    const types = Array.isArray(cfg.agentTypes) ? (cfg.agentTypes as string[]) : [];
    if (types.length) bits.push(pc.dim(`[${types.join(", ")}]`));
  }
  return bits.join(" ");
}

function renderDiagram(def: WorkflowDef): string[] {
  const lines: string[] = [];
  const children = new Map<string, string[]>();
  for (const e of def.edges) {
    if (!children.has(e.source)) children.set(e.source, []);
    children.get(e.source)!.push(e.target);
  }
  const seen = new Set<string>();
  const walk = (id: string, prefix: string, isLast: boolean, isRoot: boolean): void => {
    if (isRoot) {
      lines.push(`  ${pc.green(id)}`);
    } else {
      const conn = isLast ? "└─▶ " : "├─▶ ";
      const label =
        id === "END"
          ? pc.green("END")
          : seen.has(id)
            ? `${pc.dim("↺ ")}${pc.white(id)} ${pc.dim("(seen)")}`
            : nodeLabel(def, def.nodes.find((n) => n.name === id) ?? { name: id, function: "node", description: "" });
      lines.push(`  ${prefix}${pc.dim(conn)}${label}`);
    }
    if (id === "END" || seen.has(id)) return;
    seen.add(id);
    const kids = children.get(id) ?? [];
    const nextPrefix = isRoot ? "  " : prefix + (isLast ? "    " : "│   ");
    kids.forEach((k, i) => walk(k, nextPrefix, i === kids.length - 1, false));
  };
  walk("START", "", true, true);
  return lines;
}

// ── Output rendering ─────────────────────────────────────────────────────
function renderTable(content: string): string[] {
  try {
    const t = JSON.parse(content) as { title?: string; columns: string[]; rows: string[][] };
    const cap = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + "…" : s);
    const widths = t.columns.map((c, i) =>
      Math.min(42, Math.max(c.length, ...t.rows.map((r) => (r[i] ?? "").length))),
    );
    const out: string[] = [];
    if (t.title) out.push(`  ${pc.bold(t.title)}`);
    out.push(`  ${pc.bold(t.columns.map((c, i) => cap(c, widths[i]).padEnd(widths[i])).join("  "))}`);
    out.push(`  ${pc.dim(widths.map((w) => "─".repeat(w)).join("  "))}`);
    for (const r of t.rows) {
      out.push(`  ${t.columns.map((_, i) => cap(r[i] ?? "", widths[i]).padEnd(widths[i])).join("  ")}`);
    }
    return out;
  } catch {
    return [`  ${content}`];
  }
}

function printArtifactContent(kind: string, content: string): void {
  if (kind === "table") {
    for (const l of renderTable(content)) console.log(l);
  } else if (kind === "rating") {
    try {
      const r = JSON.parse(content) as { score: number; rationale?: string };
      console.log(`  ${pc.bold(pc.green(`${r.score}/10`))}`);
      if (r.rationale) console.log(`  ${r.rationale}`);
    } catch {
      console.log(`  ${content}`);
    }
  } else if (kind === "ratings") {
    try {
      const list = (JSON.parse(content) as { ratings: { subject: string; score: number; rationale?: string }[] }).ratings ?? [];
      for (const r of list) {
        console.log(`  ${pc.bold(pc.green(`${r.score}/10`.padEnd(8)))} ${r.subject}`);
        if (r.rationale) console.log(`      ${pc.dim(r.rationale)}`);
      }
    } catch {
      console.log(`  ${content}`);
    }
  } else {
    // report / findings — fully rendered markdown with drawn charts
    for (const l of renderMarkdown(content)) console.log(l);
  }
}

// ── Args ──────────────────────────────────────────────────────────────────
function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

// ── Main ──────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  if (args.list) {
    console.log(`\n  ${pc.bold("Available workflows")}\n`);
    for (const d of listWorkflowDefs(defaultUserId())) {
      console.log(`    ${pc.cyan(d.slug.padEnd(30))} ${pc.white(d.name)}`);
      if (d.description) console.log(`    ${"".padEnd(30)} ${pc.dim(d.description)}`);
      console.log();
    }
    process.exit(0);
  }

  const slug = String(args.workflow ?? args.slug ?? "").trim();
  if (!slug) {
    console.error(pc.red("\n  usage: npx tsx workflows/cli.ts --workflow <slug> [--symbol X] [--model id] [--max-steps N] [--agent cardId] [--user id] [--list]\n"));
    process.exit(1);
  }

  const userId = args.user ? String(args.user) : defaultUserId();
  const def = getWorkflowDef(userId, slug);
  if (!def) {
    console.error(pc.red(`\n  workflow "${slug}" not found — try --list\n`));
    process.exit(1);
  }

  // ── Build input ────────────────────────────────────────────────────────
  const symbol = String(args.symbol ?? args.group ?? args.market ?? args.portfolio ?? "").trim();
  if (!symbol) {
    console.error(pc.red(`\n  workflow "${slug}" requires an entity — use --symbol, --group, --market, or --portfolio\n`));
    process.exit(1);
  }

  // ── Config overrides ───────────────────────────────────────────────────
  const modelOverride = args.model ? String(args.model) : undefined;
  const maxSteps = args["max-steps"] ? Number(args["max-steps"]) : undefined;
  const agentOverride = args.agent ? String(args.agent) : undefined;
  const userIdArg = userId;

  // input.config — the run-level toggles the agent node reads
  const runConfig: Record<string, unknown> = {};
  if (args["no-yahoo"]) runConfig.yahoo = false;
  if (args["web-provider"]) runConfig.webProvider = String(args["web-provider"]);
  if (args.mcp) runConfig.mcp = String(args.mcp).split(",").map((s) => s.trim()).filter(Boolean);

  const input = {
    symbol,
    name: String(args.name ?? symbol),
    source: String(args.source ?? "SEC").toUpperCase(),
    config: runConfig,
  };

  // ── Keys + prefs: DB (the UI's store) > env > harness.keys.json ────────
  const { keys, sources, prefs } = await loadCliKeys({ userId });

  // ── Resolved run config (same layering the harness uses) ───────────────
  const { resolveRunConfig, loadRunFileConfig } = await import("../harness/run-config.js");
  const resolved = resolveRunConfig(process.env, loadRunFileConfig().config);
  const model = modelOverride ?? resolved.model;

  // ── Web search ladder (exactly what the tools will use) ────────────────
  // Precedence: --web-provider flag > the stored Settings pin > auto.
  // "auto"/"" → no pin → credentialed providers (tavily…) win, ddg last.
  const { resolveSearchProviders, resolvePin } = await import("../harness/tools/web/runtime.js");
  const pin = resolvePin(String(args["web-provider"] ?? prefs.web_search_provider ?? ""));
  // Always send an explicit choice — "auto" included. An absent key would make
  // the agent node fall back to the stored Settings pin and silently re-pin.
  runConfig.webProvider = args["web-provider"] ? String(args["web-provider"]) : (pin || "auto");
  // resolvePin already folded "auto"/"" → "" (no pin → key-based auto-detect)
  const ladder = resolveSearchProviders({ keys, env: process.env, provider: pin });

  // ── MCP servers (config file + user prefs, Settings wins) ──────────────
  const { runMcpEntries, disabledMcpNames } = await import("../api/mcp.js");
  const mcpEntries = runMcpEntries(resolved.tools?.mcp ?? [], prefs);
  const mcpOff = disabledMcpNames(prefs);

  // ── Agent cards (resolve display names) ────────────────────────────────
  const agentNodes = def.nodes.filter((n) => n.function === "agent");
  const { resolveAgentCardForRun, cardToRunInputs } = await import("../harness/agents/store.js");
  const { harnessStore } = await import("../db/harness-store.js");
  const agentInfo = await Promise.all(
    agentNodes.map(async (n) => {
      const cfg = n as unknown as { defaultAgent?: string; bounds?: { maxSteps?: number; maxMs?: number } };
      try {
        const card = await resolveAgentCardForRun(userIdArg, agentOverride ?? cfg.defaultAgent, harnessStore);
        const inputs = cardToRunInputs(card);
        return { node: n, cardName: card.name, cardId: card.id, model: inputs.model, maxSteps: maxSteps ?? cfg.bounds?.maxSteps, maxMs: cfg.bounds?.maxMs };
      } catch {
        return { node: n, cardName: agentOverride ?? cfg.defaultAgent ?? "auto", cardId: "", model: undefined, maxSteps: maxSteps ?? cfg.bounds?.maxSteps, maxMs: cfg.bounds?.maxMs };
      }
    }),
  );

  // ── Pretty-print config — EVERYTHING, top section only ─────────────────
  const pad = (label: string) => pc.dim(label.padEnd(11));
  console.log();
  console.log(`  ${pc.bold(pc.white(def.name))}  ${pc.dim(`(${def.slug})`)}`);
  console.log();
  console.log(`    ${pad("entity")}${pc.white(input.symbol)} ${pc.dim(`(${input.source})`)}`);
  console.log(`    ${pad("user")}${pc.white(userIdArg)}`);
  console.log(`    ${pad("model")}${pc.cyan(model)}${modelOverride ? pc.dim(" (override)") : ""}`);
  console.log(`    ${pad("budget")}${pc.dim(`${resolved.budget.maxSteps ?? 500} steps${resolved.budget.maxTokens ? ` · ${fmtTok(resolved.budget.maxTokens)} tokens` : " · no token cap"}`)}`);
  for (const a of agentInfo) {
    const effModel = a.model ?? model;
    console.log(`    ${pad("agent")}${pc.cyan(a.node.name)} ${pc.dim("→")} ${pc.white(a.cardName)} ${pc.dim(`· ${effModel}${a.maxSteps ? ` · ${a.maxSteps} steps` : ""}${a.maxMs ? ` · ${Math.round(a.maxMs / 60_000)}m` : ""}`)}`);
    const types = (a.node as unknown as { agentTypes?: string[] }).agentTypes ?? [];
    if (types.length) console.log(`    ${"".padEnd(11)}${pc.dim(`types: ${types.join(", ")}`)}`);
  }
  console.log(`    ${pad("yf tools")}${runConfig.yahoo === false ? pc.red("disabled") : pc.green("enabled")}`);
  const ladderDesc = ladder.length
    ? (pin ? `${pc.cyan(pin)} ${pc.dim("(pinned)")}` : ladder.map((p) => pc.white(p.id)).join(pc.dim(" → ")))
    : pc.red("not configured");
  console.log(`    ${pad("web search")}${ladderDesc}`);
  if (mcpEntries.length) {
    const parts = mcpEntries.map((e) =>
      mcpOff.has(e.name) ? pc.red(`${e.name} ✗`) : pc.green(`${e.name} ✓`),
    );
    console.log(`    ${pad("mcp")}${parts.join(pc.dim("  "))}`);
  } else {
    console.log(`    ${pad("mcp")}${pc.dim("none configured")}`);
  }
  if (resolved.skills.length) console.log(`    ${pad("skills")}${pc.white(resolved.skills.join(", "))}`);
  if (args["web-provider"]) console.log(`    ${pad("provider")}${pc.cyan(String(args["web-provider"]))} ${pc.dim("(cli)")}`);
  if (runConfig.mcp) console.log(`    ${pad("mcp allow")}${pc.cyan((runConfig.mcp as string[]).join(", "))}`);
  console.log(`    ${pad("keys")}${pc.dim(describeKeySources(sources))}`);
  console.log();
  console.log(`  ${pc.dim("graph")}`);
  for (const l of renderDiagram(def)) console.log(l);
  console.log();
  console.log(`  ${pc.dim("─".repeat(56))}`);
  console.log();

  // ── Run ────────────────────────────────────────────────────────────────
  runStart = Date.now();

  // Finished-node stats kept for the end-of-run token summary.
  const finished: Array<{ id: string; ms: number; in: number; out: number; steps?: number; maxSteps?: number; maxMs?: number }> = [];
  const onStep = (nodeId: string, status: string, output?: Record<string, unknown>) => {
    if (status === "RUNNING") {
      stopSpinner();
      running.add(nodeId);
      nodeStats.set(nodeId, { start: Date.now(), lastIn: 0, lastOut: 0, in: 0, out: 0, steps: 0 });
      console.log(`  ${pc.cyan("▶")} ${pc.bold(nodeId)}`);
      startSpinner(stepLabel());
    } else if (status === "DONE") {
      const st = nodeStats.get(nodeId);
      const nodeMs = st ? Date.now() - st.start : 0;
      const timeStr = st?.maxMs
        ? `${fmtElapsed(nodeMs)}/${fmtElapsed(st.maxMs)} ${pc.dim(pctOf(nodeMs, st.maxMs) + "%")}`
        : fmtElapsed(nodeMs);
      const stepPart = st?.maxSteps
        ? ` ${pc.dim("·")} ${pc.magenta("steps")} ${st.steps}/${st.maxSteps} ${pc.dim(pctOf(st.steps, st.maxSteps) + "%")}`
        : "";
      const tokPart =
        st && st.in + st.out > 0
          ? ` ${pc.dim("·")} ${pc.green("in")} ${fmtTok(st.in)} ${pc.dim("·")} ${pc.yellow("out")} ${fmtTok(st.out)}`
          : "";
      running.delete(nodeId);
      if (st) {
        if (st.maxSteps) { foldSteps += st.steps; foldCap += st.maxSteps; }
        if (st.maxMs) { foldMs += nodeMs; foldMsCap += st.maxMs; }
        finished.push({ id: nodeId, ms: nodeMs, in: st.in, out: st.out, steps: st.steps, maxSteps: st.maxSteps, maxMs: st.maxMs });
      }
      nodeStats.delete(nodeId);
      stopSpinner(`  ${pc.green("✓")} ${pc.bold(nodeId)} ${pc.dim(`(${timeStr})`)}${stepPart}${tokPart}`);
      if (output) {
        for (const v of Object.values(output)) {
          if (typeof v === "string") {
            console.log(`    ${pc.dim("📁")} ${pc.dim(v)}`);
          } else if (v && typeof v === "object" && "uri" in (v as Record<string, unknown>)) {
            const a = v as { kind: string; title: string; uri: string };
            const icon = a.kind === "report" ? "📄" : a.kind === "table" ? "📊" : "⭐";
            console.log(`    ${icon} ${pc.cyan(a.kind.padEnd(7))} ${pc.white(a.title)}`);
            console.log(`      ${pc.dim(a.uri)}`);
            // Render each node's output right away — markdown + charts drawn
            let content = "";
            try { content = readArtifact(a as never); } catch { /* missing */ }
            if (content) {
              console.log();
              printArtifactContent(a.kind, content);
              console.log();
            }
          }
        }
      }
      startSpinner(stepLabel());
    } else if (status === "ERROR") {
      const st = nodeStats.get(nodeId);
      const nodeMs = st ? Date.now() - st.start : 0;
      const tokPart =
        st && st.in + st.out > 0
          ? ` ${pc.dim("·")} ${pc.green("in")} ${fmtTok(st.in)} ${pc.dim("·")} ${pc.yellow("out")} ${fmtTok(st.out)}`
          : "";
      running.delete(nodeId);
      if (st) {
        if (st.maxSteps) { foldSteps += st.steps; foldCap += st.maxSteps; }
        if (st.maxMs) { foldMs += nodeMs; foldMsCap += st.maxMs; }
        finished.push({ id: nodeId, ms: nodeMs, in: st.in, out: st.out, steps: st.steps, maxSteps: st.maxSteps, maxMs: st.maxMs });
      }
      nodeStats.delete(nodeId);
      stopSpinner(`  ${pc.red("✗")} ${pc.bold(nodeId)} ${pc.dim(`(${fmtElapsed(nodeMs)})`)}${tokPart}`);
      if (output?.error) console.log(`    ${pc.red(String(output.error))}`);
      startSpinner(stepLabel());
    }
  };

  const onTrace = (e: TraceEvent, nodeId?: string) => {
    // Live token meters
    if (e.type === "budget") {
      // Emitted once at start with the SELECTED MODEL's real context window.
      if (e.contextLimit) ctxLimit = e.contextLimit;
      const bst = nodeId ? nodeStats.get(nodeId) : undefined;
      if (bst) {
        bst.maxSteps = e.maxSteps;
        if (e.maxMs) bst.maxMs = e.maxMs;
      }
      // fall through — the "budget: N steps" line still prints
    }
    if (e.type === "usage") {
      const st = nodeId ? nodeStats.get(nodeId) : undefined;
      if (st) {
        const dIn = Math.max(0, e.tokensIn - st.lastIn);
        const dOut = Math.max(0, e.tokensOut - st.lastOut);
        st.in += dIn;
        st.out += dOut;
        st.lastIn = e.tokensIn;
        st.lastOut = e.tokensOut;
        st.steps = e.steps;
        tokensIn += dIn;
        tokensOut += dOut;
      }
      ctxLast = e.lastInput;
      ctxPeak = Math.max(ctxPeak, e.peakInput);
      return;
    }
    const line = formatTrace(e);
    if (line) {
      stopSpinner();
      process.stdout.write(line + "\n");
      startSpinner(stepLabel());
    }
  };

  startSpinner("starting…");
  const result = await runWorkflow({
    userId: userIdArg,
    slug,
    input,
    trigger: "cli",
    llmKeys: keys,
    ...(modelOverride ? { modelId: modelOverride } : {}),
    ...(maxSteps ? { maxSteps } : {}),
    ...(agentOverride ? { agentId: agentOverride } : {}),
    onTrace,
    onStep,
  });
  stopSpinner();

  // ── Result ─────────────────────────────────────────────────────────────
  const elapsed = fmtElapsed(Date.now() - runStart);
  const usageLine = pc.dim(" · ") + `${pc.green("in")} ${fmtTok(tokensIn)}` + pc.dim(" · ") + `${pc.yellow("out")} ${fmtTok(tokensOut)}` +
    (ctxLimit > 0 ? pc.dim(" · ") + `${pc.magenta("ctx peak")} ${fmtTok(ctxPeak)}${pc.dim("/")}${fmtTok(ctxLimit)}` : "");
  console.log();
  console.log(`  ${pc.dim("─".repeat(56))}`);
  console.log();

  if (result.status === "COMPLETED") {
    console.log(`  ${pc.green("✓")} ${pc.bold("Completed")} ${pc.dim(`in ${elapsed}`)}${usageLine}`);
  } else if (result.status === "ABORTED") {
    console.log(`  ${pc.yellow("⚠")} ${pc.bold("Aborted")} ${pc.dim(`in ${elapsed}`)}${usageLine}`);
  } else {
    console.log(`  ${pc.red("✗")} ${pc.bold("Failed")} ${pc.dim(`in ${elapsed}`)}${usageLine}`);
    if (result.error) console.log(`    ${pc.red(result.error)}`);
  }
  // Node outputs are NOT reprinted here — each artifact was rendered once,
  // live, at its own ✓ line.

  console.log();
  console.log(`  ${pc.dim("run id:")} ${pc.dim(result.id)}`);
  console.log(`  ${pc.dim("dir:   ")} ${pc.dim(`data/runs/${result.id}`)}`);

  // ── Token usage summary — per node + totals, printed LAST so nothing
  //    buries it under the report render ─────────────────────────────────
  if (finished.length || tokensIn + tokensOut > 0) {
    const w = Math.max(7, ...finished.map((f) => f.id.length));
    console.log();
    console.log(`  ${pc.bold("Tokens")}`);
    for (const f of finished) {
      const stepCol = f.maxSteps ? `steps ${f.steps}/${f.maxSteps} ${pctOf(f.steps ?? 0, f.maxSteps)}%` : "";
      const timeCol = f.maxMs
        ? `${fmtElapsed(f.ms)}/${fmtElapsed(f.maxMs)} ${pctOf(f.ms, f.maxMs)}%`
        : fmtElapsed(f.ms);
      console.log(
        `    ${pc.cyan(f.id.padEnd(w))}  ${pc.green("in")} ${fmtTok(f.in).padStart(7)}  ${pc.yellow("out")} ${fmtTok(f.out).padStart(7)}  ${pc.dim(stepCol.padEnd(17))} ${pc.dim(timeCol)}`,
      );
    }
    if (finished.length > 1) {
      console.log(`    ${pc.dim("─".repeat(w))}  ${pc.dim("─".repeat(34))}`);
    }
    const totalStepCol = foldCap > 0 ? `steps ${foldSteps}/${foldCap} ${pctOf(foldSteps, foldCap)}%` : "";
    const totalTimeCol = foldMsCap > 0
      ? `${fmtElapsed(foldMs)}/${fmtElapsed(foldMsCap)} ${pctOf(foldMs, foldMsCap)}%`
      : fmtElapsed(Date.now() - runStart);
    const ctxPart = ctxLimit > 0 ? `  ${pc.dim("·")} ${pc.magenta("ctx peak")} ${fmtTok(ctxPeak)}${pc.dim("/")}${fmtTok(ctxLimit)}` : "";
    console.log(
      `    ${pc.bold("total".padEnd(w))}  ${pc.green("in")} ${fmtTok(tokensIn).padStart(7)}  ${pc.yellow("out")} ${fmtTok(tokensOut).padStart(7)}  ${pc.dim(totalStepCol.padEnd(17))} ${pc.dim(totalTimeCol)}${ctxPart}`,
    );
  }
  console.log();
}

main().catch((e) => {
  stopSpinner();
  console.error(pc.red(`\n  ${e?.message || e}\n`));
  process.exit(1);
});
