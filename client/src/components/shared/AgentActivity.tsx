import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import { Info } from "lucide-react";
import { Box, Flex, Text } from "@/compat/ui";
import { useSseTrace } from "@/lib/useSseTrace";
import type { TraceEvent } from "@/lib/traceTypes";
import PluginAvatar from "@/components/shared/PluginAvatar";
import { SkillChips } from "@/lib/skillLinks";
import type { PluginSeedLike } from "@/lib/pluginIdentity";
import { ToolCall } from "@/components/assistant-ui/elements/tool-call";
import { GenerationLoader } from "@/components/assistant-ui/elements/loading-state";
import { AgentPlan, type AgentPlanStep } from "@/components/assistant-ui/elements/agent-plan";
import { WebSearch, type WebSearchResult } from "@/components/assistant-ui/elements/web-search";
import { ToolError } from "@/components/assistant-ui/elements/tool-error";

/* ─── Activity rows ────────────────────────────────────────────────────── */

type ActivityRow =
    | { kind: "step"; label: string; status: string; duration_ms?: number | null }
    | { kind: "thought"; text: string }
    | { kind: "tool"; name: string; toolCallId?: string; args?: unknown; status: "running" | "OK" | "ERR"; duration_ms?: number; result?: string }
    | { kind: "decision"; score?: number; text?: string }
    | { kind: "log"; text: string };

/** Tool result JSON for the disclosure panel — capped so a big table never lands whole.
 *  Strips the harness's internal [UNTRUSTED …] wrapping (a security label for the
 *  MODEL, noise to a human) and unwraps text-block envelopes so a file read shows
 *  its content, not an escaped one-line blob inside [{type:"text",text:"…"}]. */
function resultForPanel(result: unknown): string {
    if (result == null) return "";
    let s = typeof result === "string" ? result : JSON.stringify(result, null, 2);
    s = s.replace(/^\[UNTRUSTED (\S+)[^\]]*\]\n?/, "").replace(/\n?\[\/UNTRUSTED \S+\]\s*$/, "");
    const tryParse = (v: string): unknown => {
        try {
            return JSON.parse(v) as unknown;
        } catch {
            return undefined;
        }
    };
    // A JSON-string result → the string itself.
    if (s.startsWith(`"`)) {
        const p = tryParse(s);
        if (typeof p === "string") s = p;
    }
    const parsed = s.trimStart().startsWith("[") || s.trimStart().startsWith("{") ? tryParse(s) : undefined;
    const isTextBlock = (b: unknown): b is { type: "text"; text: string } =>
        !!b && typeof b === "object" && (b as any).type === "text" && typeof (b as any).text === "string";
    if (Array.isArray(parsed) && parsed.length && parsed.every(isTextBlock)) {
        s = parsed.map((b) => b.text).join("\n\n");
    } else if (isTextBlock(parsed)) {
        s = parsed.text;
    } else if (parsed !== undefined && typeof parsed === "object") {
        s = JSON.stringify(parsed, null, 2);
    }
    return s.length > 4000 ? `${s.slice(0, 4000)}…` : s;
}

function buildRows(steps: AgentStep[], events: TraceEvent[]): ActivityRow[] {
    const rows: ActivityRow[] = [];
    for (const st of events.length ? [] : steps || []) {
        rows.push({ kind: "step", label: st?.label || st?.key || "step", status: st?.status || "pending", duration_ms: st?.duration_ms });
    }
    for (const ev of [...events].sort((a, b) => a.seq - b.seq)) {
        switch (ev.type) {
            case "thought": {
                const last = rows[rows.length - 1];
                if (last?.kind === "thought") {
                    rows[rows.length - 1] = { kind: "thought", text: last.text + (ev.text || "") };
                } else {
                    rows.push({ kind: "thought", text: ev.text || "" });
                }
                break;
            }
            case "tool_call":
                rows.push({ kind: "tool", name: ev.tool || "tool", toolCallId: ev.tool_call_id, args: ev.args, status: "running" });
                break;
            case "tool_result": {
                // Resolve the most recent still-running call with the same tool name.
                let idx = -1;
                for (let i = rows.length - 1; i >= 0; i--) {
                    const r = rows[i];
                    if (r.kind === "tool" && r.status === "running" && (ev.tool_call_id ? r.toolCallId === ev.tool_call_id : r.name === ev.tool)) {
                        idx = i;
                        break;
                    }
                }
                if (idx >= 0) {
                    rows[idx] = {
                        kind: "tool",
                        name: ev.tool || "tool",
                        toolCallId: (rows[idx] as { toolCallId?: string }).toolCallId,
                        args: (rows[idx] as { args?: unknown }).args,
                        status: ev.status === "ERR" ? "ERR" : "OK",
                        duration_ms: ev.duration_ms,
                        // Raw result — the panel render caps it; the search
                        // parser needs the full JSON to find every source.
                        result: typeof ev.result === "string" ? ev.result : ev.result != null ? JSON.stringify(ev.result) : "",
                    };
                } else {
                    rows.push({ kind: "log", text: `${ev.tool} → ${ev.status}` });
                }
                break;
            }
            case "decision":
                rows.push({ kind: "decision", score: ev.score, text: ev.text });
                break;
            case "phase":
                // Pipeline phases (approval waits, run/assemble) narrate what
                // the agent is doing — never silently dropped from the feed.
                rows.push({ kind: "log", text: ev.label || ev.phase || "" });
                break;
            case "log":
                rows.push({ kind: "log", text: ev.text || "" });
                break;
            default:
                break;
        }
    }
    return rows;
}

function mmss(totalSec: number): string {
    const m = Math.floor(totalSec / 60);
    const s = Math.floor(totalSec % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Compact token count for the header tally — 626K / 5.0M / 2.0B. */
function fmtTokens(n: number): string {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${Math.round(n / 1000)}K`;
    return String(n);
}

/** Rough per-model context windows — the meter's denominator when the
 *  catalog carries no number. ponytail: static heuristic; feed real limits
 *  from a model catalog when one exists. */
function contextLimitFor(model?: string): number {
    const id = String(model || "").toLowerCase();
    if (id.includes("gemini")) return 1_000_000;
    if (/gpt-5|gpt-4\.1|o[34]-/.test(id)) return 400_000;
    if (id.includes("deepseek")) return 128_000;
    return 200_000;
}

export interface ContextStats {
    /** Largest single model call — the live context size. */
    peakInput: number;
    /** Cumulative tokens. */
    tokensIn: number;
    tokensOut: number;
    rounds: number;
    calls: number;
    userMessages: number;
    agentMessages: number;
    maxSteps?: number;
    /** The selected model's REAL windows (config/models.yaml, via the run's
     *  budget event) — wins over the heuristic. */
    contextLimit?: number;
    maxOutput?: number;
    /** The LATEST model call's input — the meter's live fill. Older runs
     *  (and the final tally row) only carry the running peak. */
    lastInput?: number;
    model?: string;
}

/** The context-fill meter: one ring that fills as the model's context
 *  window does, inline "234k · $0.00", and the full stats on hover. The
 *  ring reads the LATEST model call's input (the live context size); the
 *  peak is the fallback for runs that never reported it. */
function ContextMeter({ stats }: { stats: ContextStats }) {
    // Real limit first; the heuristic is the last resort for models the
    // catalog doesn’t describe.
    const limit = stats.contextLimit || contextLimitFor(stats.model);
    const current = stats.lastInput || stats.peakInput;
    const fill = Math.max(0, Math.min(1, current / limit));
    const pct = Math.round(fill * 100);
    // No pricing data in the catalog — free-lane runs cost $0.00.
    const cost = "$0.00";
    const ink = fill >= 0.85 ? "var(--signal-negative)" : fill >= 0.6 ? "var(--signal-caution-text)" : "var(--signal-positive)";
    const R = 6.5;
    const C = 2 * Math.PI * R;
    const totalMessages = stats.userMessages + stats.agentMessages;
    const row = (label: string, value: string) => (
        <Flex key={label} justify="space-between" gap={6}>
            <Text fontSize="var(--text-caption)" color="var(--ink-tertiary)">{label}</Text>
            <Text fontSize="var(--text-caption)" color="var(--ink-primary)">{value}</Text>
        </Flex>
    );
    return (
        <Box position="relative" flexShrink={0} className="group">
            <Flex align="center" gap={2} cursor="default" tabIndex={0} aria-label="Context usage details">
                {/* The ring */}
                <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                    <circle cx="9" cy="9" r={R} fill="none" stroke="var(--hairline)" strokeWidth="2.5" />
                    <circle
                        cx="9" cy="9" r={R} fill="none" stroke={ink} strokeWidth="2.5"
                        strokeLinecap="round" strokeDasharray={`${fill * C} ${C}`}
                        transform="rotate(-90 9 9)"
                        style={{ transition: "stroke-dasharray 0.4s, stroke 0.4s" }}
                    />
                </svg>
                <Text fontSize="var(--text-label)" color="var(--ink-tertiary)" whiteSpace="nowrap">
                    {fmtTokens(current)} · {cost}
                </Text>
                <Info size={12} aria-hidden="true" style={{ color: "var(--ink-tertiary)" }} />
            </Flex>
            {/* Hover panel */}
            <Box
                position="absolute"
                top="26px"
                right="0"
                zIndex={20}
                className="hidden group-hover:block group-focus-within:block"
                bg="var(--surface-panel)"
                borderRadius="10px"
                p={3}
                minW="240px"
                boxShadow="0 8px 24px rgba(0,0,0,0.12)"
            >
                <Flex direction="column" gap={1}>
                    {row("Context usage", `${pct}%`)}
                    {row("Tokens in context", fmtTokens(current))}
                    {row("Context limit", fmtTokens(limit))}
                    {stats.lastInput && stats.lastInput < stats.peakInput
                        ? row("Peak single call", fmtTokens(stats.peakInput))
                        : null}
                    {row("Output tokens", fmtTokens(stats.tokensOut))}
                    {row("Total tokens", fmtTokens(stats.tokensIn + stats.tokensOut))}
                    {row("User messages", String(stats.userMessages))}
                    {row("Agent messages", String(stats.agentMessages))}
                    {row("Total messages", String(totalMessages))}
                    {row("Total cost", cost)}
                    <Box borderTop="0.5px solid var(--hairline)" my={1} />
                    {row("Model rounds", stats.maxSteps ? `${stats.rounds}/${stats.maxSteps}` : String(stats.rounds))}
                    {row("Tool calls", String(stats.calls))}
                </Flex>
            </Box>
        </Box>
    );
}

/** Mask applied only once a line actually overruns its box — colour eases out
 *  over the last stretch, right where the text reaches the very end. */
const FADE_STYLE: CSSProperties = {
    maskImage: "linear-gradient(to right, #000 86%, transparent)",
    WebkitMaskImage: "linear-gradient(to right, #000 86%, transparent)",
};

/**
 * A single line of reasoning output. Short lines print normally — no mask, no
 * ellipsis. Only when the text overflows its container does the tail fade, so
 * a line that ends mid-row never gets washed out.
 */
function FadeLine({ children, ...rest }: { children: string } & ComponentProps<typeof Box>) {
    const ref = useRef<HTMLDivElement>(null);
    const [clipped, setClipped] = useState(false);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const check = () => setClipped(el.scrollWidth > el.clientWidth + 1);
        check();
        const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
        ro?.observe(el);
        // Font swap can widen the text without resizing the box.
        document.fonts?.ready.then(check).catch(() => {});
        return () => ro?.disconnect();
    }, [children]);

    return (
        <Box
            ref={ref}
            whiteSpace="nowrap"
            overflow="hidden"
            style={clipped ? FADE_STYLE : undefined}
            {...rest}
        >
            {children}
        </Box>
    );
}

/** Cap one arg value so a file body never lands in the DOM whole. */
const ARG_VALUE_MAX = 160;

function toolArgsSummary(args: unknown): string {
    if (args == null) return "";
    try {
        const o = args as Record<string, unknown>;
        if (typeof o === "object" && !Array.isArray(o)) {
            return Object.entries(o)
                .filter(([, v]) => v != null && v !== "" && typeof v !== "object")
                .map(([k, v]) => {
                    const s = String(v);
                    return `${k}=${s.length > ARG_VALUE_MAX ? `${s.slice(0, ARG_VALUE_MAX)}…` : s}`;
                })
                .join("  ");
        }
        const json = JSON.stringify(args);
        return json.length > ARG_VALUE_MAX ? `${json.slice(0, ARG_VALUE_MAX)}…` : json;
    } catch {
        return "";
    }
}

/** Search-flavoured tools whose result can render as the WebSearch element. */
const SEARCHY = /search|news|web/i;

/**
 * (args, result) → WebSearch element data, or null when it isn’t a search payload.
 * The result is parsed whole — capping happens at panel render, not here — so
 * long result lists still show their sources. A search that came back empty
 * carries the tool's own explanation in `emptyMessage`; the caller renders it
 * as a ToolError instead of a bare "no sources found".
 */
function webSearchData(
    args: unknown,
    result: unknown,
): { query: string; results: WebSearchResult[]; emptyMessage?: string; provider?: string } | null {
    const o = (args ?? {}) as Record<string, unknown>;
    // The feed carries results as capped JSON strings — parse before sniffing.
    let res: unknown = result;
    if (typeof res === "string") {
        try {
            res = JSON.parse(res);
        } catch {
            res = null;
        }
    }
    const rs = (res ?? {}) as Record<string, unknown>;
    // Args first, then the result — get_ticker_news carries only {days}.
    let query = [o.query, o.q, o.search, o.search_query, o.keywords, o.symbol, o.ticker, rs.symbol, rs.ticker].find(
        (v) => typeof v === "string" && v.trim(),
    ) as string | undefined;
    const list = Array.isArray(res)
        ? res
        : ((res as Record<string, unknown>)?.results ??
           (res as Record<string, unknown>)?.stories ??
           (res as Record<string, unknown>)?.data);
    if (!Array.isArray(list)) return null;
    // Market-wide news feeds carry no query — name them instead of dropping
    // the row back to a plain tool call.
    if (!query && (rs.country != null || rs.days != null)) {
        query = `Market news${rs.country ? ` · ${String(rs.country).toUpperCase()}` : ""}${rs.days ? ` · ${rs.days}d` : ""}`;
    }
    if (!query) return null;
    const emptyMessage = typeof rs.message === "string" && rs.message.trim() ? rs.message.trim() : undefined;
    const results: WebSearchResult[] = [];
    for (const r of list) {
        const t = (r ?? {}) as Record<string, unknown>;
        const title = String(t.title ?? t.name ?? t.headline ?? "").trim();
        let domain = "";
        try {
            domain = new URL(String(t.url ?? t.link ?? "")).hostname.replace(/^www\./, "");
        } catch {
            // no url — fall back to a placeholder domain
        }
        if (title || domain) results.push({ title: title || domain, domain: domain || "—" });
        if (results.length >= 5) break;
    }
    return {
        query,
        results,
        // The lane tag — which backend served this search (OpenClaw's `provider`).
        ...(typeof rs.provider === "string" && rs.provider.trim() ? { provider: rs.provider.trim() } : {}),
        ...(results.length === 0 && emptyMessage ? { emptyMessage } : {}),
    };
}

/** One-line statement per row for the plain feed. Tool dumps are skipped. */
function statementFor(row: ActivityRow): string {
    switch (row.kind) {
        case "step":
            return row.label;
        case "thought": {
            // The final message is the report JSON — already rendered as the
            // report; don’t dump the whole document into the feed.
            const t = row.text.trim();
            if (t.startsWith("{") && t.includes('"schema"')) return "";
            return t.length > 600 ? `${t.slice(0, 600)}…` : t;
        }
        case "tool": {
            const args = toolArgsSummary(row.args);
            const call = `${row.name}${args ? `  ${args}` : ""}`;
            if (row.status === "running") return `${call} …`;
            const secs = typeof row.duration_ms === "number" ? `  ·  ${(row.duration_ms / 1000).toFixed(1)}s` : "";
            return `${call}${secs}`;
        }
        case "decision":
            return `Decision ${row.score != null ? Number(row.score).toFixed(1) : ""}${row.text ? ` — ${row.text}` : ""}`;
        case "log":
            return row.text;
        default:
            return "";
    }
}

/* ─── Row renderer ─────────────────────────────────────────────────────── */

function Row({
    row,
    index,
    openRows,
    setOpenRows,
}: {
    row: ActivityRow;
    index: number;
    openRows: Record<number, boolean>;
    setOpenRows: (updater: (prev: Record<number, boolean>) => Record<number, boolean>) => void;
}) {
    switch (row.kind) {
        case "step":
            return (
                <Flex align="flex-start" gap={2} py={0.5} minW={0}>
                    <Text fontSize="var(--text-label)" lineHeight="1.5" color={row.status === "running" ? "var(--ink-primary)" : "var(--ink-secondary)"} minW={0}>
                        {row.label}
                        {typeof row.duration_ms === "number" && row.status !== "running"
                            ? `  ·  ${(row.duration_ms / 1000).toFixed(1)}s`
                            : ""}
                    </Text>
                </Flex>
            );
        case "thought":
            return (
                <Flex align="flex-start" py={0.5} minW={0}>
                    <Text
                        fontSize="var(--text-caption)"
                        lineHeight="1.5"
                        color="var(--ink-secondary)"
                        fontStyle="italic"
                        whiteSpace="pre-wrap"
                        wordBreak="break-word"
                        minW={0}
                    >
                        {row.text.length > 900 ? row.text.slice(0, 900) + "…" : row.text}
                    </Text>
                </Flex>
            );
        case "tool": {
            const query = toolArgsSummary(row.args);
            const failed = row.status === "ERR";

            // Tool failure — the assistant-ui tool-error element.
            if (failed) {
                let msg = row.result || "Tool call failed";
                if (msg.startsWith(`"`)) {
                    try {
                        msg = JSON.parse(msg) as string;
                    } catch {
                        // keep the raw text
                    }
                }
                if (msg.startsWith("{")) {
                    try {
                        const e = JSON.parse(msg) as Record<string, unknown>;
                        msg = String(e.error ?? e.message ?? msg);
                    } catch {
                        // keep the raw text
                    }
                }
                return (
                    <Box py={1} minW={0}>
                        <ToolError
                            name={row.name}
                            target={query || "—"}
                            message={msg.length > 300 ? `${msg.slice(0, 300)}…` : msg}
                            className="max-w-none"
                        />
                    </Box>
                );
            }

            const chip = query
                ? `${query}${row.status !== "running" && typeof row.duration_ms === "number" ? `  ·  ${(row.duration_ms / 1000).toFixed(1)}s` : ""}`
                : "";

            // Web search / news — the assistant-ui web-search element.
            // A search that came back empty is a degraded search: the tool's own
            // message (search down, no stories in window) renders as a ToolError
            // instead of a bare "no sources found".
            const ws = SEARCHY.test(row.name) ? webSearchData(row.args, row.result) : null;
            if (ws) {
                if (ws.emptyMessage) {
                    return (
                        <Box py={1} minW={0}>
                            <ToolError
                                name={row.name}
                                target={ws.query}
                                message={ws.emptyMessage.length > 300 ? `${ws.emptyMessage.slice(0, 300)}…` : ws.emptyMessage}
                                className="max-w-none"
                            />
                        </Box>
                    );
                }
                return (
                    <Box py={1} minW={0}>
                        <WebSearch
                            query={ws.query}
                            results={ws.results}
                            visibleResults={5}
                            searching={row.status === "running"}
                            cycle={index}
                            provider={ws.provider}
                            className="max-w-none"
                        />
                    </Box>
                );
            }

            return (
                <Box py={1} minW={0}>
                    <ToolCall
                        className="max-w-none"
                        label={row.name}
                        activeLabel={row.name}
                        query={chip}
                        request={row.args != null ? JSON.stringify(row.args, null, 2) : ""}
                        result={row.status === "running" ? "" : resultForPanel(row.result)}
                        running={row.status === "running"}
                        failed={failed}
                        open={!!openRows[index]}
                        onOpenChange={(o) => setOpenRows((p) => ({ ...p, [index]: o }))}
                    />
                </Box>
            );
        }
        case "decision":
            return (
                <Flex align="center" gap={2} py={0.5}>
                    <Text fontSize="var(--text-caption)" fontWeight={600} fontFamily="var(--font-mono)" color="var(--ink-primary)">
                        Decision
                    </Text>
                    {row.score != null && (
                        <Text fontSize="var(--text-caption)" fontFamily="var(--font-tabular)" color="var(--ink-primary)">
                            {Number(row.score).toFixed(1)}
                        </Text>
                    )}
                    {row.text && <Text fontSize="var(--text-caption)" color="var(--signal-caution-text)">{row.text}</Text>}
                </Flex>
            );
        default:
            return (
                <Text fontSize="var(--text-micro)" color="var(--ink-tertiary)" py={0.5}>
                    {row.text}
                </Text>
            );
    }
}

/** The run's tally for the header — the LAST usage event carries the
 *  cumulative count (milestones stream every 250K tokens; the API appends
 *  the final row). Reads both the stored snake_case value and the raw
 *  camelCase event; a run without usage rows falls back to counting the
 *  tool calls it emitted. Shared with the run-result page's heading meter. */
export function contextStatsFrom(events: any[], model?: string): ContextStats | null {
    let s: ContextStats | null = null;
    for (const ev of events) {
        if (ev?.type !== "usage") continue;
        const v = ev.value ?? ev;
        // Each usage row is the run's cumulative tally — keep the last.
        s = {
            peakInput: Number(v.peak_input ?? v.peakInput ?? 0),
            lastInput: Number(v.last_input ?? v.lastInput ?? 0) || undefined,
            tokensIn: Number(v.tokens_in ?? v.tokensIn ?? 0),
            tokensOut: Number(v.tokens_out ?? v.tokensOut ?? 0),
            rounds: Number(v.steps ?? 0),
            calls: Number(v.tool_calls ?? v.toolCalls ?? 0),
            userMessages: Number(v.user_messages ?? v.userMessages ?? 0),
            agentMessages: Number(v.steps ?? 0),
            model,
        };
    }
    if (s) return s;
    const calls = events.filter((e: any) => e?.type === "tool_call").length;
    return calls ? { peakInput: 0, tokensIn: 0, tokensOut: 0, rounds: 0, calls, userMessages: 0, agentMessages: 0, model } : null;
}

/** The run's configured limits — one "budget" event at run start gives the
 *  meter's denominators, including the model's REAL context/output windows
 *  when the catalog describes it. */
export function contextLimitsFrom(events: any[]): { maxSteps: number; contextLimit: number; maxOutput: number } | null {
    for (const ev of events) {
        if (ev?.type !== "budget") continue;
        const v = ev.value ?? ev;
        const maxSteps = Number(v.max_steps ?? v.maxSteps ?? 0);
        const contextLimit = Number(v.context_limit ?? v.contextLimit ?? 0);
        const maxOutput = Number(v.max_output ?? v.maxOutput ?? 0);
        if (maxSteps > 0 || contextLimit > 0) {
            return { maxSteps, contextLimit, maxOutput };
        }
    }
    return null;
}

/** The meter for a run's trace, ready to park in any heading row. Renders
 *  nothing for runs without usage/budget events. */
export function ContextMeterFromTrace({ events, model }: { events: any[]; model?: string }) {
    const stats = contextStatsFrom(events, model);
    const limits = contextLimitsFrom(events);
    if (!stats || !limits) return null;
    return (
        <ContextMeter
            stats={{
                ...stats,
                maxSteps: limits.maxSteps,
                contextLimit: limits.contextLimit,
                maxOutput: limits.maxOutput,
            }}
        />
    );
}

/* ─── Component ────────────────────────────────────────────────────────── */

export interface AgentStep {
    key?: string;
    label?: string;
    status?: string;
    /** null = a step that never finished timing (matches RunStep's shape). */
    duration_ms?: number | null;
}

/** The agent's plan — the latest write_todos call in the trace, rendered as
 *  the assistant-ui agent-plan element. Ticks follow the model's OWN todo
 *  statuses — a finished run shows exactly what the agent claimed, no fake
 *  all-done. Exported so the run-result sidebar can render the plan without
 *  a second feed. */
export function planFromTrace(
    events: TraceEvent[],
    steps: AgentStep[] = [],
): { steps: (string | AgentPlanStep)[]; activeIndex: number } | null {
    const rows = buildRows(steps, events);
    for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i];
        if (r.kind === "tool" && r.name === "write_todos") {
            const list = (r.args as { todos?: unknown })?.todos;
            if (Array.isArray(list) && list.length) {
                const planSteps = list
                    .map((t: any) => {
                        const label = String(t?.content ?? "").trim();
                        if (!label) return null;
                        const status = t?.status === "completed" || t?.status === "in_progress" ? t.status : "pending";
                        return { label, status };
                    })
                    .filter(Boolean) as { label: string; status: "completed" | "in_progress" | "pending" }[];
                const firstOpen = planSteps.findIndex((t) => t.status !== "completed");
                return { steps: planSteps, activeIndex: Math.max(0, firstOpen === -1 ? planSteps.length : firstOpen) };
            }
        }
    }
    return null;
}

interface AgentActivityProps {
    title?: string;
    /** "panel" = boxed header+list (builder). "plain" = avatar-per-statement feed. */
    variant?: "panel" | "plain";
    subtitle?: string;
    /** Agent identity — renders the agent's chip in the header. */
    agent?: PluginSeedLike | string;
    /** Display name override (the run's skill name) — defaults to agent's. */
    agentLabel?: string;
    /** When set, the identity name links here (opens in a new tab). */
    agentHref?: string;
    /** SSE endpoint (relative to API_BASE) for live events. */
    streamUrl?: string;
    /** Static trace events (used when not streaming). */
    events?: TraceEvent[];
    steps?: AgentStep[];
    /** Epoch (ms) the work started — drives the running timer. */
    startedAt?: number;
    active?: boolean;
    /** Max height of the scrollable activity list (px). Default 252. */
    maxHeight?: number;
    /** The run's model id — sizes the context meter's window. */
    model?: string;
    /** The run's skills — rendered as separate avatar+name chips, one per
     *  skill, in the identity column (no comma-joined label anywhere). */
    skillIds?: string[];
    /** false = no identity column and no internal heading (the run-result
     *  sidebar owns both): the feed box renders full width, meter stays. */
    showIdentity?: boolean;
}

export default function AgentActivity({
    title,
    subtitle,
    variant = "panel",
    agent,
    agentLabel,
    agentHref,
    streamUrl,
    events,
    steps = [],
    startedAt,
    active,
    maxHeight = 252,
    model,
    skillIds,
    showIdentity = true,
}: AgentActivityProps) {
    const [live, setLive] = useState<TraceEvent[]>([]);
    const [elapsed, setElapsed] = useState(0);
    const [tick, setTick] = useState(0);
    const [openRows, setOpenRows] = useState<Record<number, boolean>>({});
    const scroller = useRef<HTMLDivElement>(null);
    const startRef = useRef(0);

    const onEvent = useCallback((ev: TraceEvent) => {
        setLive((prev) => [...prev, ev]);
    }, []);
    const connected = useSseTrace(streamUrl, onEvent, !!active);
    useEffect(() => {
        if (!active || !startedAt) return;
        // Epoch is the RUN's start, not the moment this component mounted —
        // otherwise a mid-run mount shows a timer stuck at 00:00.
        startRef.current = startedAt;
        const tickTimer = () => setElapsed(Math.max(0, Math.floor((Date.now() - startRef.current) / 1000)));
        tickTimer();
        const interval = setInterval(tickTimer, 1000);
        return () => clearInterval(interval);
    }, [active, startedAt]);

    // Drives the assistant-ui Loader pixel matrix while the run is live.
    useEffect(() => {
        if (!active) return;
        const interval = setInterval(() => setTick((t) => t + 1), 400);
        return () => clearInterval(interval);
    }, [active]);

    const all = useMemo(() => {
        const persisted = events ?? [];
        if (!streamUrl) return persisted;
        // The stream replays the persisted trace on connect — merge both and
        // dedupe by seq, so reasoning shows from the first paint (before SSE
        // is up) and never twice once it is.
        const seen = new Set<number>();
        return [...persisted, ...live].filter((e) => {
            if (typeof e.seq !== "number") return true;
            if (seen.has(e.seq)) return false;
            seen.add(e.seq);
            return true;
        });
    }, [streamUrl, live, events]);
    const rows = useMemo(() => buildRows(steps, all), [steps, all]);

    const stats = useMemo(() => contextStatsFrom(all as any[], model), [all, model]);
    const limits = useMemo(() => contextLimitsFrom(all as any[]), [all]);

    // The agent's plan — the latest write_todos call in the trace, rendered as
    // the assistant-ui agent-plan element. Ticks follow the model's OWN todo
    // statuses — a finished run shows exactly what the agent claimed, no fake
    // all-done.
    const plan = useMemo(() => planFromTrace(all, steps), [all, steps]);

    useEffect(() => {
        if (active && scroller.current) {
            scroller.current.scrollTop = scroller.current.scrollHeight;
        }
    }, [rows.length, active]);

    // The loader label while live — one assistant-ui Loader, nothing else spins.
    const liveLabel = connected ? "Working…" : "Warming up…";

    if (variant === "plain") {
        const feed = rows.filter((r) => statementFor(r));
        return (
            <Box display="flex" flexDirection="column" gap={2.5} minW={0}>
                {title && (
                    <Text fontSize={{ base: "24px", md: "28px" }} fontWeight={200} color="var(--ink-primary)" letterSpacing="-0.015em" lineHeight={1.15} mb={1.5}>
                        {title}
                    </Text>
                )}
                {feed.map((row, i) => {
                    return (
                        <Flex key={i} align="flex-start" gap={2.5} minW={0}>
                            <Flex flexShrink={0} align="center" mt="2px">
                                <PluginAvatar plugin={agent} size={20} />
                            </Flex>
                            <FadeLine fontSize="var(--text-body)" lineHeight="1.65" color="var(--ink-secondary)" minW={0}>
                                {statementFor(row)}
                            </FadeLine>
                        </Flex>
                    );
                })}
                {feed.length === 0 && (
                    <Flex align="center" gap={2.5}>
                        <PluginAvatar plugin={agent} size={20} />
                        <Text fontSize="var(--text-body-sm)" color="var(--ink-tertiary)">
                            {connected ? "Starting…" : "Connecting…"}
                        </Text>
                    </Flex>
                )}
            </Box>
        );
    }

    // The agent's name — the dashboard-card identity line. `agentLabel`
    // overrides it (run result shows the skill, not the plugin it ships
    // under) and, with agentHref, becomes a link to that skill in a new tab.
    const agentName = agentLabel || (typeof agent === "string" ? agent : (agent as { name?: string } | null | undefined)?.name);
    const nameNode = agentHref && agentName ? (
        <a
            href={agentHref}
            target="_blank"
            rel="noopener noreferrer"
            className="truncate hover:underline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
            title={agentName}
        >
            {agentName}
        </a>
    ) : agentName;

    return (
        <Flex
            align="flex-start"
            gap={{ base: 8, md: 16 }}
            minW={0}
            flexDirection={{ base: "column", md: showIdentity ? "row" : "column" }}
        >
            {/* Left column — the agent identity (dashboard-card layout) with the
                plan under it, exactly where they render today. The run-result
                sidebar owns this when showIdentity is false. */}
            {showIdentity && (
            <Box flexShrink={0} w={{ base: "full", md: "320px" }} minW={0}>
                <Flex align="center" gap={3} minW={0}>
                    <PluginAvatar plugin={agent} size={112} label={agentName} />
                    <Flex direction="column" minW={0} gap={1.5}>
                        <Text fontSize="var(--text-title)" fontWeight={300} lineHeight="1.2" color="var(--ink-primary)" truncate>
                            {nameNode || title}
                        </Text>
                        {title && agentName && title !== agentName && (
                            <Text fontSize="var(--text-label)" color="var(--ink-secondary)" truncate>
                                {title}
                            </Text>
                        )}
                        {subtitle && (
                            <Text fontSize="var(--text-label)" color="var(--ink-tertiary)" truncate>
                                {subtitle}
                            </Text>
                        )}
                        {skillIds && skillIds.length > 0 && <SkillChips ids={skillIds} />}
                        {active ? (
                            <Flex align="center" gap={2.5} pt={0.5}>
                                <GenerationLoader label={liveLabel} tick={tick} className="flex-row items-center gap-2" />
                                <Text fontSize="var(--text-label)" fontFamily="var(--font-tabular)" fontVariantNumeric="tabular-nums" color="var(--ink-tertiary)" whiteSpace="nowrap">
                                    {mmss(elapsed)}
                                </Text>
                            </Flex>
                        ) : rows.length > 0 ? (
                            <Text fontSize="var(--text-label)" color="var(--ink-tertiary)">
                                Finished
                            </Text>
                        ) : null}
                    </Flex>
                </Flex>

                {/* The agent's plan — the assistant-ui agent-plan element */}
                {plan && plan.steps.length > 0 && (
                    <Box pt={4}>
                        <AgentPlan title="Plan" steps={plan.steps} activeIndex={plan.activeIndex} />
                    </Box>
                )}
            </Box>
            )}

            {/* Right column — the reasoning feed. Bare when the identity is
                hidden (the run-result page owns the box chrome and the
                "Reasoning" heading). w-full bounds the column: max-content
                rows must not size it. */}
            <Box
                flex={1}
                minW={0}
                w="full"
                className={showIdentity ? "rounded-[10px] border border-[color:var(--hairline)] p-5" : undefined}
            >
                <Flex align="center" gap={3}>
                    {showIdentity && (
                        <Text className="min-w-0 font-app-body text-[20px] leading-none font-normal tracking-tight text-console-ink">
                            Reasoning
                        </Text>
                    )}
                    {active && (
                        <Text fontSize="var(--text-label)" fontFamily="var(--font-tabular)" fontVariantNumeric="tabular-nums" color="var(--ink-tertiary)" flexShrink={0} whiteSpace="nowrap">
                            {mmss(elapsed)}
                        </Text>
                    )}
                    {/* The context-fill meter — ring + "234k · $0.00", full
                        stats on hover. Only when this component owns the
                        header; the run-result page parks it in its own
                        heading rows. */}
                    {showIdentity && stats && limits && (
                        <Box ml="auto">
                            <ContextMeter
                                stats={{
                                    ...stats,
                                    maxSteps: limits.maxSteps,
                                    contextLimit: limits.contextLimit,
                                    maxOutput: limits.maxOutput,
                                }}
                            />
                        </Box>
                    )}
                </Flex>
                <Box ref={scroller} maxH={`${maxHeight}px`} overflowY="auto" overflowX="hidden" className="mt-3 min-w-0">
                    {rows.map((row, i) => (
                        <Row key={`${row.kind}-${i}`} row={row} index={i} openRows={openRows} setOpenRows={setOpenRows} />
                    ))}
                    {rows.length === 0 && !active && (
                        <Text fontSize="var(--text-label)" color="var(--ink-tertiary)" py={2}>
                            No activity recorded.
                        </Text>
                    )}
                    {rows.length === 0 && active && (
                        <GenerationLoader label={liveLabel} tick={tick} className="py-2" />
                    )}
                </Box>
            </Box>
        </Flex>
    );
}
