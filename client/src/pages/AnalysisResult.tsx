import { useParams, useNavigate, Link } from "react-router-dom";
import { useEffect, useState, useRef, useCallback, useMemo, type ReactNode } from "react";
import {
    Box,
    Flex,
    Text,
    Spinner,
    Container,
    Button,
    HStack,
    Tabs,
} from "@/compat/ui";
import { AnalysisService, AgentService, API_BASE, type AgentCardSummary } from "@/db";
import { toaster } from "@/components/ui/toaster";
import axios from "axios";
import { formatSeconds } from "@/utils";
import PluginAvatar from "@/components/shared/PluginAvatar";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import AgentActivity, { planFromTrace } from "../components/shared/AgentActivity";
import { AgentPlan } from "@/components/assistant-ui/elements/agent-plan";
import { MdInfo } from "react-icons/md";
import { ChevronDown, RotateCw, TriangleAlert, Square } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { dur, ease } from "@/lib/motion";
import { DownloadIcon } from "@/components/icons/download";
import { ArrowLeftIcon } from "@/components/icons/arrow-left";
import { BrainIcon } from "@/components/icons/brain";
import { LoaderCircleIcon, type LoaderCircleIconHandle } from "@/components/icons/loader-circle";
import { useIconHover } from "@/components/icons/useIconHover";
import { ReportBlockRenderer } from "../components/builder/ReportBlockRenderer";
import { ReportMarkdown } from "../components/report/ReportMarkdown";
import { AgentStatus } from "@/components/assistant-ui/elements/agent-status";
import type { TraceSpan } from "@/components/assistant-ui/elements/trace-waterfall";
import { CostMeter, type CostLine } from "@/components/assistant-ui/elements/cost-meter";
import { ToolTimeline } from "@/components/assistant-ui/elements/tool-timeline";
import type { LucideIcon } from "lucide-react";
import { formatTokenCount } from "@/components/assistant-ui/utils/tokens";

import SkillResultCard from "./sections/SkillResultCard";
import { useSkillLibrary } from "@/lib/skillLibrary";
import { SkillChips, SkillLinks, runSkillIds, skillLabel, skillHref, useSkillIndex } from "@/lib/skillLinks";
import { SourceMark, TickerLogo } from "@/lib/sourceLogos";
import StatusTag from "@/components/shared/StatusTag";
import { ModelLogo } from "@/lib/modelLogos";
import {
    coverageLabel,
    insufficientCoverage,
    reportVerdictWord,
    verdictForScore,
    verdictPending,
    verdictWordFor,
} from "@/lib/analysisFormat";

const TABS = ["report", "reasoning", "run info"] as const;
type Tab = (typeof TABS)[number];

const OP_SYMBOL: Record<string, string> = {
    gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=", between: "between",
};

export function tokensUsed(qualAnalysis: Record<string, any>): { input: number; output: number; total: number } | null {
    let input = 0;
    let output = 0;
    for (const entry of Object.values(qualAnalysis)) {
        const t = entry?.tokens;
        if (!t) continue;
        input += typeof t.input === "number" ? t.input : 0;
        output += typeof t.output === "number" ? t.output : 0;
    }
    if (input + output === 0) return null;
    return { input, output, total: input + output };
}

export function formatTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
}

/** Icon-only PDF export at the right end of the result navbar. The glyph
 *  drops into its tray on hover — the animated kind, played by the control. */
function DownloadButton({ runId, name }: { runId?: string; name?: string }) {
    const [state, setState] = useState<"idle" | "busy" | "error">("idle");
    const glyph = useIconHover();
    if (!runId) return null;
    const download = async () => {
        try {
            setState("busy");
            const res = await axios.get(`${API_BASE}/analysis/${encodeURIComponent(runId)}/pdf`, { responseType: "blob" });
            if (!res.data || !(res.data instanceof Blob)) throw new Error("No PDF received");
            const url = URL.createObjectURL(res.data);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${(name || "analysis").replace(/\s+/g, "-")}.pdf`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            setState("idle");
        } catch (e) {
            setState("error");
            // The aria-label flip alone is invisible to sighted users.
            toaster.create({
                title: "Couldn’t export the PDF",
                description: (e as Error)?.message || "The download didn’t come through. Try again.",
                type: "error",
            });
        }
    };
    return (
        <button
            type="button"
            onClick={download}
            disabled={state === "busy"}
            aria-busy={state === "busy"}
            aria-label={state === "busy" ? "Generating PDF…" : state === "error" ? "Export failed — retry" : "Download as PDF"}
            onMouseEnter={glyph.onMouseEnter}
            onMouseLeave={glyph.onMouseLeave}
            className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-box)] bg-[var(--surface-recessed)] px-2.5 font-app-body text-label font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            style={{ gap: 8 }}
        >
            {state === "busy" ? (
                <>
                    <span
                        aria-hidden="true"
                        className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
                    />
                    Downloading…
                </>
            ) : (
                <DownloadIcon ref={glyph.ref} size={15} aria-hidden="true" />
            )}
        </button>
    );
}

/** Back to the runs list — the arrow nudges left when the link is hovered. */
function BackToRuns() {
    const glyph = useIconHover();
    return (
        <Link
            to="/runs"
            aria-label="Back to Runs"
            onMouseEnter={glyph.onMouseEnter}
            onMouseLeave={glyph.onMouseLeave}
            className="inline-flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-1 text-body-sm text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
        >
            <ArrowLeftIcon ref={glyph.ref} size={15} className="shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Back to Runs</span>
        </Link>
    );
}

interface MetaRow {
    label: string;
    value: ReactNode;
}

const TERMINAL = ["complete", "completed", "success", "error", "failed", "budget_exhausted", "canceled", "cancelled"];

/** Wall-clock length of a run: the recorded seconds, else start→updated. */
export function runDuration(run: any): string | null {
    if (typeof run?.duration === "number" && run.duration > 0) return formatSeconds(Math.round(run.duration));
    const started = run?.started_at || run?.created_at || null;
    if (!started) return null;
    const terminal = TERMINAL.includes(String(run?.status || "").toLowerCase());
    const end = terminal ? +new Date(run?.updated_at || started) : Date.now();
    const ms = end - +new Date(started);
    return ms >= 0 ? formatSeconds(Math.round(ms / 1000)) : null;
}

/**
 * Token usage for a run: harness rows carry a final "usage" trace event (the
 * run table has no token columns); legacy rows tally per-section tokens in
 * qualitative_analysis. Either source feeds both the cost meter and the rows.
 */
export function traceTokens(run: any): { input: number; output: number; total: number } | null {
    const trace: any[] = Array.isArray(run?.trace) ? run.trace : [];
    for (let i = trace.length - 1; i >= 0; i--) {
        const ev = trace[i];
        if (ev?.type === "usage" && ev.value) {
            const v = ev.value as { tokens_in?: number; tokens_out?: number };
            const input = Number(v.tokens_in ?? 0);
            const output = Number(v.tokens_out ?? 0);
            if (input + output > 0) return { input, output, total: input + output };
        }
    }
    return tokensUsed(run?.qualitative_analysis || {});
}

/**
 * The run info tab: tool calls, started, duration, tokens in/out, agent, stock.
 * Missing fields render as "—" rather than a guessed number.
 */
export function runMetadata(run: any): { rows: MetaRow[] } {
    const trace: any[] = Array.isArray(run?.trace) ? run.trace : [];
    const toolCalls = trace.filter((e) => e?.type === "tool_call");

    const tokens = traceTokens(run);
    // Model rounds — the final usage row carries them (harness runs); the
    // honest name for what the old "Max steps" form field set.
    let rounds = 0;
    for (let i = trace.length - 1; i >= 0; i--) {
        const s = Number((trace[i] as any)?.value?.steps ?? 0);
        if (s > 0) {
            rounds = s;
            break;
        }
    }
    const started = run?.started_at || run?.created_at || null;
    const duration = runDuration(run);
    const ts = (v: any) =>
        typeof v === "string" && v
            ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
            : null;

    const rows: MetaRow[] = [];
    const push = (label: string, value: string | null | undefined) => {
        rows.push({ label, value: value ?? "—" });
    };

    // The stock leads the record — the subject of the run, with its logo in
    // the render — then the run's state, then the mechanics.
    push("Stock", run?.symbol);

    // The run's state leads the record — the same badge the past-runs table
    // shows, so a run reads the same everywhere it appears.
    rows.push({ label: "Status", value: <StatusTag status={run?.status} /> });
    push("Tool calls", trace.length ? String(toolCalls.length) : "—");
    push("Model rounds", rounds ? String(rounds) : "—");
    push("Started", ts(started));
    push("Duration", duration);
    push("Tokens in", tokens ? formatTokens(tokens.input) : "—");
    push("Tokens out", tokens ? formatTokens(tokens.output) : "—");
    push("Model", run?.model);
    // The run's skill(s), not the plugin they ship under — each name opens
    // that SKILL.md in a new tab; legacy rows without skills keep agent_name.
    const skillIds = runSkillIds(run);
    push(
        skillIds.length ? "Skill" : "Knowledge",
        skillIds.length
            ? <SkillLinks ids={skillIds} fallback={run?.agent_name} />
            : run?.agent_name,
    );

    return { rows };
}

/** What the run row records — one label/value line each (the Run Info tab). */
/** Trace → waterfall spans: one per tool call, timed from the event timestamps. */
function waterfallFor(trace: any[], durationSec?: number): { spans: TraceSpan[]; totalMs: number } {
    const events = Array.isArray(trace) ? trace : [];
    if (!events.length) return { spans: [], totalMs: 0 };
    const t0 = typeof events[0]?.ts === "number" ? events[0].ts : 0;
    const acc: (Omit<TraceSpan, "startMs"> & { startTs: number })[] = [];
    for (const ev of events) {
        if (ev?.type === "tool_call") {
            acc.push({
                id: ev.tool_call_id || `${ev.tool}-${acc.length}`,
                name: ev.tool || "tool",
                depth: 0,
                startTs: typeof ev.ts === "number" ? ev.ts : t0,
                durationMs: 0,
                status: "running",
            });
        } else if (ev?.type === "tool_result") {
            for (let i = acc.length - 1; i >= 0; i--) {
                const s = acc[i];
                if (s.status === "running" && s.name === (ev.tool || "tool")) {
                    s.durationMs =
                        typeof ev.duration_ms === "number"
                            ? ev.duration_ms
                            : Math.max(0, (typeof ev.ts === "number" ? ev.ts : s.startTs) - s.startTs);
                    s.status = ev.status === "ERR" ? "failed" : "completed";
                    break;
                }
            }
        }
    }
    const spans: TraceSpan[] = acc.map(({ startTs, ...s }) => ({ ...s, startMs: Math.max(0, Math.round(startTs - t0)) }));
    const lastTs = typeof events[events.length - 1]?.ts === "number" ? events[events.length - 1].ts : t0;
    // ponytail: flat spans (no call nesting in the trace) — depth stays 0 until the trace records parents.
    const totalMs = Math.max(1, typeof durationSec === "number" && durationSec > 0 ? Math.round(durationSec * 1000) : Math.round(lastTs - t0));
    return { spans, totalMs };
}

/** The timeline rows render without icons — a no-op stand-in keeps the
 *  vendored tool-timeline element untouched. */
const NO_ICON = (() => null) as unknown as LucideIcon;

export function RunMetadata({ run }: { run: any }) {
    const { rows } = useMemo(() => runMetadata(run), [run]);
    const [timelineOpen, setTimelineOpen] = useState(false);

    const { spans } = useMemo(() => waterfallFor(run?.trace, typeof run?.duration === "number" ? run.duration : undefined), [run?.trace, run?.duration]);

    // Same source as the rows above — the harness "usage" trace event, else
    // legacy per-section tokens.
    const tokens = useMemo(() => traceTokens(run), [run]);

    // ponytail: the harness records no per-model pricing — the meter reads tokens, not dollars; add $ when cost data lands.
    const costLines: CostLine[] =
        tokens && run?.model
            ? [
                  {
                      model: String(run.model),
                      inputTokens: tokens.input,
                      outputTokens: tokens.output,
                      cost: `${formatTokenCount(tokens.input + tokens.output)} tok`,
                      share: 1,
                  },
              ]
            : [];

    if (!rows.length && !spans.length && !costLines.length) return null;
    return (
        <Flex direction="column" gap={4} py={2}>
            {rows.length > 0 && (
                <Flex direction="column" gap={1.5}>
                    {rows.map((r) => (
                        <Flex key={r.label} gap={3} align="baseline" minW={0}>
                            <Text w="140px" flexShrink={0} fontSize="var(--text-label)" fontWeight={300} color="var(--ink-tertiary)">
                                {r.label}
                            </Text>
                            <Text fontSize="var(--text-body-sm)" fontWeight={400} color="var(--ink-primary)" overflowWrap="anywhere" minW={0}>
                                {r.value}
                            </Text>
                        </Flex>
                    ))}
                </Flex>
            )}
            {spans.length > 0 && (
                <ToolTimeline
                    steps={spans.map((s) => ({ verb: s.name, chip: `${(s.durationMs / 1000).toFixed(1)}s`, icon: NO_ICON }))}
                    visibleSteps={12}
                    streaming={!TERMINAL.includes(String(run?.status || "").toLowerCase())}
                    open={timelineOpen}
                    onOpenChange={setTimelineOpen}
                    restingLabel={`${spans.length} tool calls`}
                    activeLabel={`${spans.length} tools so far`}
                    stats={[]}
                />
            )}
            {costLines.length > 0 && (
                <CostMeter
                    runCost={`${formatTokenCount(tokens!.total)} tok`}
                    sessionCost="—"
                    lines={costLines}
                />
            )}
        </Flex>
    );
}

/** Sticky-navbar run pill (assistant-ui agent-status): what the run is doing + elapsed. */
function AgentStatusPill({ analysis, onRetry }: { analysis: any; onRetry?: () => void | Promise<void> }) {
    const statusKey = String(analysis?.status || "").toLowerCase();
    const terminal = TERMINAL.includes(statusKey);
    const failed = ["error", "failed", "budget_exhausted"].includes(statusKey);
    const running = !!analysis && !terminal;

    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!running) return;
        const iv = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(iv);
    }, [running]);

    const label = useMemo(() => {
        if (!analysis) return "Loading…";
        if (failed) return "Run failed";
        if (statusKey === "canceled" || statusKey === "cancelled") return "Run stopped";
        if (terminal) return "Run complete";
        const trace: any[] = Array.isArray(analysis.trace) ? analysis.trace : [];
        for (let i = trace.length - 1; i >= 0; i--) {
            const ev = trace[i];
            if (ev?.type === "tool_call") return `${ev.tool || "working"}…`;
            if (ev?.type === "thought" && ev.text) {
                const t = ev.text.trim().replace(/\s+/g, " ");
                return t.length > 44 ? `${t.slice(0, 44)}…` : t;
            }
        }
        return "Working…";
    }, [analysis, failed, terminal, statusKey]);

    const elapsed = useMemo(() => {
        if (!running) return undefined;
        const t0 = analysis?.started_at
            ? +new Date(analysis.started_at)
            : analysis?.created_at
              ? +new Date(analysis.created_at)
              : now;
        return Math.max(0, Math.floor((now - t0) / 1000));
    }, [running, analysis, now]);

    return (
        <AgentStatus
            state={failed ? "failed" : terminal ? "done" : "working"}
            label={label}
            elapsed={elapsed !== undefined && elapsed > 0 ? formatSeconds(elapsed) : undefined}
            onRetry={failed && onRetry ? () => void onRetry() : undefined}
            // The cause is one hover away — no error section on the page.
            title={failed ? String(analysis?.error || "").trim() || undefined : undefined}
            aria-live="polite"
        />
    );
}

export default function AnalysisResult() {
    const { id } = useParams();
    const navigate = useNavigate();
    const reducedMotion = useReducedMotion();
    const [analysis, setAnalysis] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<Tab>("report");

    const statusKey = (analysis?.status || "").toLowerCase();
    const terminalStatuses = ["complete", "completed", "success", "error", "failed", "budget_exhausted", "canceled", "cancelled"];
    const isRunning = !!analysis && !terminalStatuses.includes(statusKey);
    const isComplete = !!analysis && terminalStatuses.includes(statusKey);

    const fetchCancelled = useRef(false);
    const fetchTimer = useRef<number | null>(null);
    useEffect(() => {
        fetchCancelled.current = false;
        const run = () => {
            if (fetchCancelled.current || !id) return;
            (async () => {
                try {
                    setLoading(true);
                    const data = await AnalysisService.readAnalysis(id);
                    if (fetchCancelled.current) return;
                    if (data) {
                        setAnalysis(data);
                        const s = (data.status || "").toLowerCase();
                        // Keep polling while the run is live — and for the
                        // seconds a finished agent run waits on its background
                        // grade (verdictPending self-expires, so this stops).
                        if (s === "pending" || s === "running" || s === "processing" || verdictPending(data)) {
                            fetchTimer.current = window.setTimeout(run, 3000);
                        }
                    } else {
                        setError("Run not found");
                    }
                } catch (e) {
                    // A missing run is a 404 from the API, not a transport
                    // failure — say so, so the state can word it as such.
                    if (!fetchCancelled.current) {
                        const status = (e as { response?: { status?: number } })?.response?.status;
                        setError(status === 404 ? "Run not found" : "Failed to load run result");
                    }
                } finally {
                    if (!fetchCancelled.current) setLoading(false);
                }
            })();
        };
        run();
        return () => {
            fetchCancelled.current = true;
            if (fetchTimer.current != null) window.clearTimeout(fetchTimer.current);
        };
    }, [id]);

    /** Re-read the run — the Retry affordance shared by the load-error state
     *  and the failed-run banner below. Keeps polling while the run is live
     *  (a retried run comes back RUNNING and must not freeze on one fetch). */
    const reload = () => {
        setError(null);
        setLoading(true);
        fetchTimer.current != null && window.clearTimeout(fetchTimer.current);
        fetchCancelled.current = false;
        (async () => {
            try {
                const data = await AnalysisService.readAnalysis(id!);
                if (fetchCancelled.current) return;
                if (data) {
                    setAnalysis(data);
                    const s = (data.status || "").toLowerCase();
                    if (s === "pending" || s === "running" || s === "processing" || verdictPending(data))
                        fetchTimer.current = window.setTimeout(reload, 3000);
                } else setError("Run not found");
            } catch {
                setError("Failed to load run result");
            } finally {
                if (!fetchCancelled.current) setLoading(false);
            }
        })();
    };

    /** The failed-run Retry: relaunch server-side, then poll the fresh run. */
    const retryRun = async () => {
        try {
            await AnalysisService.retryAnalysis(id!);
            reload();
        } catch (e: any) {
            toaster.create({ title: "Couldn’t retry the run", description: e?.message, type: "error" });
        }
    };

    /** The failed-run Resume: continue the same run from its checkpoint — one
     *  bounded "write the report now" round that keeps everything gathered. */
    const resumeRun = async () => {
        try {
            await AnalysisService.resumeAnalysis(id!);
            reload();
        } catch (e: any) {
            toaster.create({ title: "Couldn’t resume the run", description: e?.message, type: "error" });
        }
    };

    /** Rerun with the same settings: the server starts a new run and returns
     *  its id; jump to it so the new result replaces this one. */
    const rerunRun = async () => {
        try {
            const res = await AnalysisService.rerunAnalysis(id!);
            if (!res?.id) throw new Error("No run id returned");
            navigate(`/runs/${encodeURIComponent(res.id)}`);
        } catch (e: any) {
            toaster.create({ title: "Couldn’t start a new run", description: e?.message, type: "error" });
        }
    };

    // U4: the Report tab is not populated while a run is in progress.
    const reportAvailable = isComplete;

    const handleTabChange = useCallback((details: { value: string }) => {
        const tab = details.value as Tab;
        setActiveTab(tab);
        // Only scroll the tab panel into view when its top is above the
        // viewport (hidden under the sticky bar); never force-scroll otherwise.
        requestAnimationFrame(() => {
            const el = document.getElementById("tab-panels");
            if (el) {
                const top = el.getBoundingClientRect().top;
                if (top < 0) el.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
            }
        });
    }, []);

    // Resolve reported citedKeys/sourceKeys to concrete data points for captions.
    const evidenceLookup = useMemo(() => {
        const m: Record<string, string> = {};
        type QuantEntry = { metric_name?: string; operator?: string; threshold?: number | string; price_unavailable?: boolean; value?: number | string; score?: number };
        type QualEntry = { error?: string; score?: number };
        const quant = (analysis?.quantitative_analysis || {}) as Record<string, QuantEntry>;
        for (const [k, d] of Object.entries(quant)) {
            const label = d.metric_name || k;
            const rule = `${OP_SYMBOL[d.operator ?? ""] || "="} ${d.threshold ?? "—"}`;
            const line = d.price_unavailable
                ? `${label} → N/A (no live price)`
                : `${label} ${rule} → ${d.value ?? "—"} · score ${Math.round((d.score ?? 0) * 10) / 10}`;
            m[k] = line;
            m[label] = line;
        }
        const qual = (analysis?.qualitative_analysis || {}) as Record<string, QualEntry>;
        for (const [k, p] of Object.entries(qual)) {
            const line = p.error ? `score N/A (${p.error})` : `score ${Math.round((p.score ?? 0) * 10) / 10}`;
            m[k] = line;
        }
        return m;
    }, [analysis]);

    // Skill tags come from the live library, keyed by skill id — shown on the
    // hero identity line (skill runs) and in run metadata (harness runs).
    const { library: skillLibrary } = useSkillLibrary();
    const skillTags = useMemo(() => {
        const m: Record<string, string[]> = {};
        for (const s of skillLibrary) if (s.tags?.length) m[s.id] = s.tags;
        return m;
    }, [skillLibrary]);
    const runSkillTags = useMemo(() => {
        const ids: string[] = Array.isArray(analysis?.skill_ids) && analysis.skill_ids.length
            ? analysis.skill_ids
            : analysis?.skill_id ? [analysis.skill_id] : [];
        return Array.from(new Set(ids.flatMap((i) => skillTags[i] || [])));
    }, [analysis, skillTags]);

    // The run's skill name (not the plugin) — linked straight to its SKILL.md.
    const skillIdx = useSkillIndex();
    const runSkillIdList = runSkillIds(analysis);
    const runSkillName = skillLabel(runSkillIdList, skillIdx, analysis?.agent_name || "");
    const runSkillLink = (() => {
        const first = runSkillIdList[0] && skillIdx.get(runSkillIdList[0]);
        return first ? skillHref(first.pluginId, runSkillIdList[0]) : undefined;
    })();

    if (loading && !analysis) {
        // Quiet load state: one looping loader glyph and a line of text —
        // the page's geometry is unknown until the run lands, so boxes that
        // guess at it just flash. Reduced motion: the loader holds still.
        return (
            <Box bg="var(--surface-canvas)" minH="100%">
                <Flex direction="column" align="center" justify="center" minH="60vh" gap={3}>
                    <LoadingGlyph />
                    <Text fontSize="var(--text-body-sm)" color="var(--ink-tertiary)">Loading run…</Text>
                </Flex>
            </Box>
        );
    }

    if (error) {
        // One card, two pills — the app's own action pair (the raised ghost
        // and the accent fill), never a button nested inside a link.
        const notFound = error === "Run not found";
        return (
            <div className="mx-auto max-w-[560px] px-2 py-16">
                <section
                    data-testid="run-error"
                    className="card-shadow rounded-[8px] bg-[var(--surface-floating)] p-5"
                >
                    <div className="flex items-start gap-3">
                        <span
                            aria-hidden="true"
                            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full"
                            style={{ background: "color-mix(in srgb, var(--signal-negative) 14%, transparent)" }}
                        >
                            <TriangleAlert size={16} style={{ color: "var(--signal-negative-text)" }} />
                        </span>
                        <div className="min-w-0">
                            <p className="font-app-body text-body-lg font-normal text-[var(--ink-primary)]">
                                {notFound ? "This run isn’t here" : "Couldn’t load this run"}
                            </p>
                            <p className="mt-1 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                                {notFound
                                    ? "It may have been deleted, or the link is out of date."
                                    : error}
                            </p>
                        </div>
                    </div>
                    <div className="mt-5 flex flex-wrap items-center gap-2">
                        <Link
                            to="/runs"
                            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-[6px] bg-[var(--surface-raised)] px-4 font-app-body text-body-sm font-normal text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
                        >
                            <ArrowLeftIcon size={14} aria-hidden="true" />
                            Back to Runs
                        </Link>
                        <button
                            type="button"
                            onClick={reload}
                            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-[6px] bg-[var(--accent-primary)] px-4 font-app-body text-body-sm font-medium text-[var(--accent-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--accent-primary)_88%,black)]"
                        >
                            <RotateCw size={14} aria-hidden="true" />
                            Try again
                        </button>
                    </div>
                </section>
            </div>
        );
    }

    if (!analysis) return null;

    // Harness runs (and any live run, even before the first snapshot) render
    // the workspace-first view. New-shape runs carry the agent's markdown file
    // (a string, or {markdown, verdict}); legacy skill-era rows fall through.
    const fileReport = typeof analysis.report === "string" || typeof analysis.report?.markdown === "string";
    if (isRunning || analysis.report_document || fileReport || statusKey === "canceled" || statusKey === "cancelled") {
        return <HarnessRunView run={analysis} tags={runSkillTags} onRetry={retryRun} onResume={resumeRun} onRerun={rerunRun} />;
    }

    // Per-skill reports — what the skill pipeline actually produced for this run.
    const skillOutputs: any[] = Array.isArray(analysis.skill_outputs) ? analysis.skill_outputs : [];

    const traceCount = Array.isArray(analysis.trace) ? analysis.trace.length : 0;

    const totalScore: number | null = analysis.total_score;
    const coverage: number | null = analysis.coverage ?? null;
    // U2: low coverage must never show a big headline number AND a suppression
    // message — the hero reports "Unscored" and the caution callout explains why.
    const lowCoverage = insufficientCoverage(coverage);
    const showScore = totalScore != null && !lowCoverage;

    const runSubject = skillOutputs[0]?.skill_name || "Skill";

    // Hero data: the verdict leads, the identity block and score sentence hang off it.
    // The harness grade leads: agent-era rows never get a total_score, so the
    // score band on its own always resolves to "Unscored".
    const reportWord = reportVerdictWord(analysis);
    const verdict = reportWord
        ? { label: reportWord, color: verdictForScore(VERDICT_BAND_EXAMPLE[reportWord] ?? null).color }
        : verdictForScore(showScore ? totalScore : null);
    const company = analysis.share_name || analysis.symbol || "this company";
    const verdictDate = analysis.created_at
        ? new Date(analysis.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
        : "";
    const identityLine = [skillOutputs[0]?.category, ...(skillTags[skillOutputs[0]?.skill_id] || [])]
        .filter(Boolean)
        .join(" · ");
    const skillScores = skillOutputs.map((o) => ({
        name: o.skill_name as string | undefined,
        score: typeof o.score_0_100 === "number" ? Math.round(o.score_0_100) : null,
    }));

    return (
        <Box bg="var(--surface-canvas)" minH="100%">
            <Tabs.Root value={activeTab} onValueChange={handleTabChange} variant="subtle" size="sm">
            <Container maxW="full" px={0} py={6}>
                {/* Sticky identity + utility bar */}                    <Box
                    as={motion.div}
                    initial={reducedMotion ? false : { opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: dur.base, ease }}
                    position="sticky"
                    top={0}
                    zIndex={20}
                    bg="var(--surface-canvas)"
                    borderBottom="1px solid var(--hairline)"
                    pb={3}
                    pt={2}
                    mb={5}
                    data-print-hide
                >
                    <Flex align="center" gap={2} minH="44px">
                        <BackToRuns />
                        {/* One mini navbar: tabs inline, no rule under them —
                            the selected tab is a tinted rounded pill. The strip
                            scrolls itself, scrollbar hidden. */}
                        <Tabs.List
                            flex={1}
                            minW={0}
                            gap={1}
                            overflowX="auto"
                            css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
                            data-print-hide
                        >
                            {TABS.map((tab) => {
                                const disabled = tab === "report" && !reportAvailable;
                                return (
                                    <Tabs.Trigger
                                        key={tab}
                                        value={tab}
                                        fontSize="var(--text-body-sm)"
                                        fontWeight={400}
                                        color={activeTab === tab ? "var(--ink-primary)" : "var(--ink-tertiary)"}
                                        bg={activeTab === tab ? "var(--surface-recessed)" : "transparent"}
                                        textTransform="capitalize"
                                        px={3}
                                        flexShrink={0}
                                        whiteSpace="nowrap"
                                        borderRadius="6px"
                                        _hover={disabled ? {} : { color: "var(--ink-primary)" }}
                                        transition="none"
                                        disabled={disabled}
                                        opacity={disabled ? 0.55 : 1}
                                        title={disabled ? "Available when the run is complete" : undefined}
                                    >
                                        {tab}
                                    </Tabs.Trigger>
                                );
                            })}
                        </Tabs.List>
                        <HStack gap={2} align="center" flexShrink={0} ml="auto">
                            <AgentStatusPill analysis={analysis} onRetry={retryRun} />
                            {isComplete && <DownloadButton runId={id} name={analysis.share_name || analysis.symbol} />}
                        </HStack>
                    </Flex>
                </Box>

                {/* Company identity: non-sticky sub-header, visible at all widths */}
                <Box mb={5}>
                    <Flex align="center" gap={2.5} minW={0}>
                        <TickerLogo symbol={analysis.symbol} size={22} />
                        <Text
                            as="h1"
                            fontSize="var(--text-title)"
                            fontWeight={600}
                            color="var(--ink-primary)"
                            lineHeight="short"
                            truncate
                        >
                            {analysis.share_name || analysis.symbol}
                        </Text>
                        <Text
                            fontSize="var(--text-label)"
                            fontFamily="var(--font-mono)"
                            color="var(--ink-tertiary)"
                            flexShrink={0}
                        >
                            {analysis.symbol}
                        </Text>
                        <Box w="1px" h="14px" bg="var(--hairline)" flexShrink={0} />
                        <SourceMark
                            source={(analysis.source || "").toUpperCase().includes("SEC") ? "sec" : "nse"}
                            size={16}
                        />
                    </Flex>
                </Box>

                {analysis.price_data === "unavailable" && (
                    <Box mb={6}>
                        <Callout tone="caution" title="Live price data unavailable">
                            No live price feed for this instrument — valuation and technical criteria are shown as N/A.
                        </Callout>
                    </Box>
                )}

                {/* Run failure lives in the status pill (top-right) only. */}

                {/* Hero: the verdict leads — its word is the headline, the
                    identity block (avatar → actor → skills → model) and the
                    score sentence are read from it. Skill runs get the same
                    block; only the wording of the sentence changes. */}
                {isComplete && (
                    <Box mb={6} as={motion.div} initial={reducedMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: dur.base, ease }}>
                        <Text fontSize="var(--text-label)" color="var(--ink-tertiary)" mb={3} letterSpacing="0.03em">
                            {verdictDate ? `Verdict as of ${verdictDate}` : "Verdict"}
                        </Text>
                        {/* The rating under the date, over the word: five
                            stars, the verdict's own band filling them. */}
                        <VerdictStars label={verdict.label} size={26} className="mb-2" />
                        <Text
                            fontSize={{ base: "52px", md: "88px" }}
                            fontWeight={400}
                            lineHeight="0.95"
                            fontFamily="var(--font-display)"
                            color={verdict.color}
                            mb={4}
                        >
                            {verdict.label}
                        </Text>
                        <Flex align="flex-start" gap={3} mb={4}>
                            <PluginAvatar plugin={analysis.plugin_ids?.[0] || analysis.agent_name || "run"} size={56} />
                            <Box minW={0}>
                                <Text fontSize="var(--text-body-lg)" fontWeight={600} color="var(--ink-primary)" lineHeight="1.35">
                                    {runSkillLink ? (
                                        <a href={runSkillLink} target="_blank" rel="noopener noreferrer" className="hover:underline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]">
                                            {runSubject || runSkillName || "Skill"}
                                        </a>
                                    ) : (
                                        runSubject || runSkillName || "Skill"
                                    )}
                                </Text>
                                {identityLine && (
                                    <Text
                                        fontSize="var(--text-label)"
                                        fontFamily="var(--font-mono)"
                                        color="var(--ink-tertiary)"
                                        mt={1}
                                        overflowWrap="anywhere"
                                    >
                                        {identityLine}
                                    </Text>
                                )}
                                <HStack gap={1.5} mt={1} align="center">
                                    <ModelLogo model={analysis.model} size={13} />
                                    <Text fontSize="var(--text-label)" color="var(--ink-tertiary)" truncate>
                                        {analysis.model || "Unknown model"}
                                    </Text>
                                </HStack>
                            </Box>
                        </Flex>
                        <Text fontSize="var(--text-body-lg)" color="var(--ink-secondary)" lineHeight="1.6" maxW="74ch" mb={2}>
                            <ScoreSentence
                                mode="skill"
                                actor={runSubject}
                                company={company}
                                score={showScore ? totalScore : null}
                                color={verdict.color}
                                skills={skillScores}
                            />
                        </Text>
                        {/* Disclaimer: verdict provenance, kept quiet — grey, small, icon-led. */}
                        <Text
                            display="flex"
                            alignItems="flex-start"
                            gap={1.5}
                            fontSize="var(--text-caption)"
                            color="var(--ink-tertiary)"
                            lineHeight="1.5"
                            maxW="74ch"
                            mb={4}
                        >
                            <MdInfo size={13} style={{ marginTop: 2, flexShrink: 0 }} aria-hidden="true" />
                            <span>
                                The verdict is not investment advice — it depends on the quality of the{" "}
                                <Link
                                    to="/my-workspace"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-[var(--ink-tertiary)] underline decoration-[var(--hairline)] underline-offset-2 transition-colors hover:text-[var(--ink-secondary)] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                                >
                                    skills
                                </Link>
                                ; make sure their instructions are verified before running them.
                            </span>
                        </Text>
                        <HStack gap={2} flexWrap="wrap">
                            {coverage != null && (
                                <Box px={3} py={1} borderRadius="full" border="1px solid var(--hairline)" bg="var(--surface-panel)">
                                    <Text fontSize="var(--text-label)" fontFamily="var(--font-mono)" color="var(--ink-secondary)">
                                        {coverageLabel(coverage)} of rubric scored
                                    </Text>
                                </Box>
                            )}
                        </HStack>
                        {lowCoverage && (
                            <Box maxW="70ch" mt={3}>
                                <Callout tone="caution" title="Not enough of the rubric could be scored to give a reliable headline score.">
                                    Only {coverageLabel(coverage)} of the criteria had usable data. Review the breakdowns below — unscored criteria are excluded, not failed.
                                </Callout>
                            </Box>
                        )}
                    </Box>
                )}

                {/* Completed runs: report tabs (legacy skill pipeline). */}
                <Box key="report" id="tab-panels" css={{ scrollMarginTop: "64px" }}>
                    {/* tab triggers live in the sticky navbar above */}

                        {/* ── Report ── */}
                        <Tabs.Content value="report">
                            <Box>
                                {isComplete ? (
                                    <Box>
                                        {/* Decision-first order (E1): synthesis and verdict
                                            first, evidence-dense breakdowns after. */}
                                        {/* Report Section (agent runs, or skill runs that got a synthesized report) */}
                                        {(!!analysis.report) && (
                                        <Box mb={6}>
                                            {analysis.report ? (
                                                <>
                                                    <ReportBlockRenderer blocks={analysis.report.blocks} lookup={evidenceLookup} />
                                                </>
                                            ) : (
                                                <Callout tone="caution">
                                                    No executive synthesis for this run — review the parameter breakdowns below.
                                                </Callout>
                                            )}
                                        </Box>
                                        )}

                                        <Box mb={4}>
                                            {skillOutputs.length > 0 && (
                                                <Flex direction="column" gap={6}>
                                                    {skillOutputs.map((out: any, i: number) => (
                                                        <SkillResultCard key={out.skill_id || out.skill_name || i} output={out} analysisId={id} />
                                                    ))}
                                                </Flex>
                                            )}
                                        </Box>
                                        </Box>
                                ) : (
                                    <EmptyState message="Waiting for the run to complete — the report appears here when it’s done." />
                                )}
                            </Box>
                        </Tabs.Content>

                        {/* ── Reasoning (full agent trace, live while running) ── */}
                        <Tabs.Content value="reasoning">
                            <Box>
                                <SectionHeader label="Agent Reasoning" count={traceCount} />
                                {isRunning ? (
                                    <AgentActivity
                                        title={`Analyzing ${analysis.share_name || analysis.symbol || "…"}`}
                                        streamUrl={`/analysis/${id}/stream`}
                                        steps={[]}
                                        agent={analysis.agent_name || analysis.plugin_ids?.[0] || undefined}
                                        agentHref={runSkillLink}
                                        skillIds={runSkillIdList}
                                        startedAt={analysis.created_at ? +new Date(analysis.created_at) : undefined}
                                        active
                                        maxHeight={480}
                                    />
                                ) : (
                                    <AgentActivity
                                        title={`Reasoning history — ${analysis.share_name || analysis.symbol || "…"}`}
                                        subtitle="full tool and thought trace"
                                        events={analysis.trace || []}
                                        steps={[]}
                                        agent={analysis.agent_name || analysis.plugin_ids?.[0] || undefined}
                                        agentHref={runSkillLink}
                                        skillIds={runSkillIdList}
                                        active={false}
                                        maxHeight={480}
                                    />
                                )}
                            </Box>
                        </Tabs.Content>

                        {/* ── Run info — what the run recorded, one line each ── */}
                        <Tabs.Content value="run info">
                            <RunMetadata run={analysis} />
                        </Tabs.Content>
                    </Box>

            </Container>
            </Tabs.Root>
        </Box>
    );
}

/* ─── Sub-components ─── */

/** 5d: one shared callout for caution/negative/info — replaces 5 copy-pasted blocks. */

/**
 * Surfaces `artifacts.verification` (services/api/types/layout.ts): silent only when
 * the layout came straight from the model and every reference grounded — the
 * fallback sources and unresolved refs otherwise say so, so a best-effort
 * render is never mistaken for a full one.
 */
function Callout({
    tone,
    title,
    children,
}: {
    tone: "caution" | "negative" | "info";
    title?: string;
    children: React.ReactNode;
}) {
    const color =
        tone === "negative"
            ? "var(--signal-negative)"
            : tone === "caution"
              ? "var(--signal-caution)"
              : "var(--accent-primary)";
    return (
        <Box
            borderLeft={`3px solid ${color}`}
            bg="var(--surface-panel)"
            border="1px solid var(--hairline)"
            borderLeftWidth="3px"
            borderRadius="6px"
            pl={4}
            pr={4}
            py={3}
        >
            {title && (
                <Text fontSize="var(--text-body-sm)" fontWeight={500} color="var(--ink-primary)" mb={1}>
                    {title}
                </Text>
            )}
            <Text fontSize="var(--text-body-sm)" color="var(--ink-secondary)">
                {children}
            </Text>
        </Box>
    );
}

// Hard-coded score sentence, per run mode. Scores are set in the display face
// at weight 500 and tinted with the verdict colour, so colour = band only.
function ScoreSentence({
    mode,
    actor,
    company,
    score,
    color,
    skills,
}: {
    mode: "agent" | "skill";
    actor: string;
    company: string;
    score: number | null;
    color: string;
    skills: { name?: string; score: number | null }[];
}) {
    const num = (v: number, key?: string) => (
        <Text
            as="span"
            key={key}
            fontFamily="var(--font-display)"
            fontWeight={500}
            color={color}
        >
            {v}/100
        </Text>
    );

    if (score == null) {
        return (
            <span>
                {mode === "agent" ? "The agent" : `The ${actor}`} evaluated {company} — no headline score for this run.
            </span>
        );
    }

    if (mode === "skill") {
        return (
            <span>
                The {actor} skill scored {company} {num(score)}.
            </span>
        );
    }

    const perSkill = skills
        .filter((s) => s.name && s.score != null)
        .slice(0, 3)
        .map((s) => `${s.name} ${s.score}`)
        .join(" and ");

    return (
        <span>
            The agent scored {company} {num(score)}
            {perSkill ? `, with individual skill scores of ${perSkill}.` : "."}
        </span>
    );
}

// 5f: no per-header fade/slide — the only entrance animation is the hero's,
// and it’s disabled under prefers-reduced-motion.
function SectionHeader({ label, count }: { label: string; count: number }) {
    return (
        <Flex align="center" gap={2} mb={4}>
            <Text
                fontSize="var(--text-body-sm)"
                fontWeight={600}
                color="var(--ink-primary)"
                letterSpacing="0.04em"
            >
                {label}
            </Text>
            {count > 0 && (
                <Box
                    as="span"
                    fontSize="var(--text-label)"
                    fontFamily="var(--font-mono)"
                    color="var(--ink-tertiary)"
                    px={2}
                    py={0.5}
                    borderRadius="full"
                    bg="var(--surface-recessed)"
                >
                    {count}
                </Box>
            )}
            <Box flex={1} h="1px" bg="var(--hairline)" ml={2} />
        </Flex>
    );
}

function EmptyState({ message }: { message: string }) {
    return (
        <Flex
            py={16}
            justify="center"
            color="var(--ink-tertiary)"
            fontSize="var(--text-body-sm)"
        >
            {message}
        </Flex>
    );
}

/** One score inside each verdict band — keeps the big verdict's ink in sync
 *  with verdictForScore(), the single source of truth for verdict colours.
 *  The harness quality grades ride the same bands: they are the words the
 *  hero leads with when a run has a grade (and no score to derive one from). */
const VERDICT_BAND_EXAMPLE: Record<string, number> = {
    Outstanding: 95, Strong: 80, Fair: 60, Underwhelming: 45, Subpar: 20,
    Excellent: 95, Good: 80, Poor: 20, "Very Poor": 20,
};

/** The page's load state: the loader glyph spins for as long as it’s
 *  mounted (the animation loops once started). */
function LoadingGlyph() {
    const ref = useRef<LoaderCircleIconHandle>(null);
    useEffect(() => {
        ref.current?.startAnimation?.();
    }, []);
    return (
        <Box color="var(--ink-secondary)">
            <LoaderCircleIcon ref={ref} size={22} aria-hidden="true" />
        </Box>
    );
}

/** Harness run result: the typed ReportDocument + the Agent Workspace (reasoning + tool trace). */
/** The banner's Retry — spins while the relaunch request is in flight, so
 *  a click always answers visibly. */
function RetryButton({ onRetry }: { onRetry: () => void | Promise<void> }) {
    const [retrying, setRetrying] = useState(false);
    return (
        <Button
            variant="solid"
            size="sm"
            loading={retrying}
            onClick={() => {
                if (retrying) return;
                setRetrying(true);
                void Promise.resolve(onRetry()).finally(() => setRetrying(false));
            }}
        >
            Retry
        </Button>
    );
}

/** The banner's Resume — continues the run from its checkpoint (one bounded
 *  "write the report now" round) instead of relaunching it from scratch. */
function ResumeButton({ onResume }: { onResume: () => void | Promise<void> }) {
    const [resuming, setResuming] = useState(false);
    return (
        <Button
            variant="solid"
            size="sm"
            loading={resuming}
            onClick={() => {
                if (resuming) return;
                setResuming(true);
                void Promise.resolve(onResume()).finally(() => setResuming(false));
            }}
        >
            Resume
        </Button>
    );
}

function HarnessRunView({ run, onRetry, onResume, onRerun }: { run: any; tags?: string[]; onRetry?: () => void | Promise<void>; onResume?: () => void | Promise<void>; onRerun?: () => void | Promise<void> }) {
    // The report is the agent's file: a markdown string, or {markdown, verdict}
    // once grading lands. Old typed-document rows no longer render.
    const reportMarkdown =
        typeof run.report === "string"
            ? run.report
            : typeof run.report?.markdown === "string"
              ? run.report.markdown
              : null;
    // The run's skill(s) — chips in the identity block carry the links.
    const skillIdx = useSkillIndex();
    const skillIds = runSkillIds(run);
    const skillName = skillLabel(skillIds, skillIdx, run?.agent_name || "");
    const status = String(run.status || "").toLowerCase();
    const failed = status === "failed" || status === "budget_exhausted" || status === "error";
    // User-stopped via the kill switch — its own label and tone, not a defect.
    const canceled = status === "canceled" || status === "cancelled";
    // Mid-run the canvas pipeline flushes a partial document — but the report
    // stays hidden until the run is terminal; live viewing happens in the
    // reasoning feed (right column) behind a spinner.
    const drafting = status === "running" || status === "pending" || status === "processing";
    const hasTrace = Array.isArray(run.trace) && run.trace.length > 0;
    // The harness grade leads — report.verdict from whichever copy of the
    // report actually holds it (grading lands after the report is saved).
    // The score-derived word is last resort only: agent-era rows never get a
    // total_score, so on its own it always reads "Unscored". In the seconds
    // before the grade lands, show the spinner instead of that word.
    const grading = verdictPending(run);
    const verdictWord = verdictWordFor(run);
    const verdictInk = verdictForScore(VERDICT_BAND_EXAMPLE[verdictWord] ?? null).color;
    const ticker = String(run.symbol || "");
    const stockHref = `/stock/${encodeURIComponent(ticker)}${
        run.source ? `?source=${encodeURIComponent(String(run.source).toUpperCase())}` : ""
    }`;
    // `run.error` is a notes list (partial sections, open todos), not always a
    // failure — only a dead status makes it an error. The API-key fix is offered
    // only when the text actually reads like a key problem.
    // Notes split by severity: unavailable data sources / prior attempts are
    // informational (the report still shipped) — only completeness notes earn
    // the "Report incomplete" chip.
    const notes = String(run.error || "").split("\n").map((l) => l.trim()).filter(Boolean);
    const isInfoNote = (line: string) => /^(unavailable data sources:|previous attempt:)/i.test(line);
    const issueNotes = notes.filter((l) => !isInfoNote(l));
    const infoNotes = notes.filter(isInfoNote);
    const hasIssue = !drafting && (failed || canceled || issueNotes.length > 0);
    const keyIssue = /\b(401|403)\b|api[ _-]?key|unauthorized|forbidden|no provider key|authentication/i.test(
        notes.join(" "),
    );
    // A dead run shows its cause up front; a finished run with notes stays tucked away.
    const [notesOpen, setNotesOpen] = useState(failed || canceled);
    // The run usually turns failed/canceled AFTER this view mounted (the poll
    // flips it) — open the cause when that happens, since state won’t re-init.
    useEffect(() => {
        if (failed || canceled) setNotesOpen(true);
    }, [failed, canceled]);
    const issueTone = failed ? "var(--signal-negative-text)" : canceled ? "var(--ink-secondary)" : "var(--signal-caution-text)";
    // Kill switch: armed only while the analysis is running (rendered only
    // then). Stays disabled after a successful stop until the poll flips the
    // view, so a double-click can’t hit the 409.
    const [stopping, setStopping] = useState(false);
    const stopRun = async () => {
        if (stopping) return;
        setStopping(true);
        try {
            await AnalysisService.cancelAnalysis(run.id);
            toaster.create({ title: "Stopping the run", description: "Everything written so far is kept.", type: "info" });
        } catch (e: any) {
            setStopping(false);
            toaster.create({ title: "Couldn’t stop the run", description: e?.message || "Try again.", type: "error" });
        }
    };

    // The agent card — icon + name (runs store agent_name; the card carries
    // the icon). Unknown cards fall back to the monogram.
    const [agentCard, setAgentCard] = useState<AgentCardSummary | null>(null);
    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => {
                if (!alive) return;
                const hit =
                    (run.agent_id && all.find((a) => a.id === run.agent_id)) ||
                    (run.agent_name && all.find((a) => a.name === run.agent_name)) ||
                    null;
                setAgentCard(hit);
            })
            .catch(() => { /* monogram fallback */ });
        return () => { alive = false; };
    }, [run.agent_id, run.agent_name]);
    const agentName = agentCard?.name || String(run.agent_name || "") || skillName || "Agent";

    // The agent's plan (the latest write_todos) — lives inside the reasoning
    // well, above the feed.
    const plan = useMemo(() => planFromTrace((run.trace || []) as any[]), [run.trace]);

    // Reasoning — auto-open while the run works (the feed takes the report's
    // place until the report exists), collapsed once it finishes.
    const [reasoningOpen, setReasoningOpen] = useState(drafting);
    useEffect(() => {
        setReasoningOpen(drafting);
    }, [drafting]);
    const brainHover = useIconHover();
    // Rerun starts a new run with this run's settings; the parent navigates
    // to it, so the busy state only needs to survive until that call returns.
    const [rerunning, setRerunning] = useState(false);
    const rerun = () => {
        if (!onRerun || rerunning) return;
        setRerunning(true);
        void Promise.resolve(onRerun()).finally(() => setRerunning(false));
    };

    // Run metadata — the run's record, one row each. Skill/Knowledge are
    // skipped: the identity chips above already name them.
    const SIDEBAR_SKIP = new Set(["Skill", "Knowledge"]);
    const infoRows = useMemo(() => runMetadata(run).rows.filter((r) => !SIDEBAR_SKIP.has(r.label)), [run]);
    return (
        <Box bg="var(--surface-canvas)" className="run-result flex min-h-0 flex-col lg:h-full lg:overflow-hidden">
            <Container maxW="full" px={0} pt={6} pb={2} className="flex min-h-0 flex-1 flex-col">
                {/* One floating card: back · issue chip · stop · download. */}
                <Flex align="center" gap={2} minH="48px" mb={4} px={3} flexShrink={0} className="card-shadow rounded-[10px] bg-[var(--surface-floating)]">
                    <BackToRuns />
                    <HStack gap={2} flexShrink={0} ml="auto" data-print-hide>
                        {hasIssue && (
                            <Button
                                variant="subtle"
                                size="sm"
                                onClick={() => setNotesOpen((v) => !v)}
                                aria-expanded={notesOpen}
                                aria-controls="run-issue-notes"
                                style={{
                                    color: issueTone,
                                    background: `color-mix(in srgb, ${issueTone} 12%, transparent)`,
                                    gap: 6,
                                }}
                            >
                                <TriangleAlert size={13} aria-hidden="true" />
                                {failed ? "Run failed" : canceled ? "Run stopped" : "Report incomplete"}
                            </Button>
                        )}
                        {/* Kill switch — armed only while the run is live. */}
                        {drafting && (
                            <Button
                                variant="subtle"
                                size="sm"
                                onClick={() => void stopRun()}
                                disabled={stopping}
                                aria-label="Stop the run"
                                style={{
                                    color: "var(--signal-negative-text)",
                                    background: "color-mix(in srgb, var(--signal-negative) 12%, transparent)",
                                    gap: 6,
                                }}
                            >
                                <Square size={11} fill="currentColor" aria-hidden="true" />
                                {stopping ? "Stopping…" : "Stop run"}
                            </Button>
                        )}
                        <DownloadButton runId={run.id} name={run.share_name || run.symbol} />
                    </HStack>
                </Flex>

                {/* Cause lives behind the top-right chip: no card over the report. */}
                {hasIssue && notesOpen && (
                    <Box
                        id="run-issue-notes"
                        mt={2}
                        mb={3}
                        pl={3}
                        flexShrink={0}
                        borderLeft={`2px solid ${issueTone}`}
                    >
                        {issueNotes.length ? (
                            issueNotes.map((line) => (
                                <Text
                                    key={line}
                                    whiteSpace="pre-wrap"
                                    wordBreak="break-word"
                                    fontSize="var(--text-body-sm)"
                                    lineHeight={1.6}
                                    color="var(--ink-secondary)"
                                    mb={1}
                                >
                                    {line}
                                </Text>
                            ))
                        ) : (
                            <Text fontSize="var(--text-body-sm)" color="var(--ink-secondary)">
                                The run stopped before it could finish — no cause was recorded.
                            </Text>
                        )}
                        <Flex align="center" gap={3} mt={2} flexWrap="wrap">
                                            {keyIssue && (
                                <Text fontSize="var(--text-body-sm)" color="var(--ink-tertiary)">
                                    Check <Link to="/settings?tab=providers" style={{ textDecoration: "underline" }}>Settings → Model Providers</Link>, then retry.
                                </Text>
                            )}
                            {/* Resume continues THIS run from its checkpoint
                                (keeps the gathered evidence and written
                                sections); Retry relaunches it fresh. */}
                            {(failed || canceled || issueNotes.some((l) => /before the plan was finished/i.test(l))) && onResume && (
                                <ResumeButton onResume={onResume} />
                            )}
                            {failed && onRetry && <RetryButton onRetry={onRetry} />}
                        </Flex>
                    </Box>
                )}

                    {/* The reference layout: the report LEFT, the run's
                        instruments RIGHT. At lg the page is height-locked and
                        ONLY the report scrolls — the right column stays put;
                        its reasoning feed scrolls inside itself when open. */}
                    <div className="mt-4 flex min-h-0 flex-1 flex-col gap-8 lg:flex-row">
                        {/* LEFT — the report: open on the canvas (no card),
                            at the layout's full width like every other page;
                            figures and tables center within it. */}
                        <main className="min-w-0 flex-1 lg:min-h-0 lg:overflow-y-auto">
                            {drafting ? (
                                <Box className="min-w-0">
                                    <Flex align="center" gap={2} mb={4} flexWrap="wrap">
                                        <BrainIcon size={16} aria-hidden="true" />
                                        <Text as="h2" fontFamily="var(--font-display)" fontSize="20px" fontWeight={400} color="var(--ink-primary)">
                                            Reasoning
                                        </Text>
                                        <Spinner size="xs" color="var(--ink-tertiary)" aria-label="Run in progress" />
                                        <Text fontSize="var(--text-label)" color="var(--ink-tertiary)" ml="auto">
                                            The report opens here once the run completes.
                                        </Text>
                                    </Flex>
                                    {plan && plan.steps.length > 0 && (
                                        <Box mb={4}>
                                            <AgentPlan title="Plan" steps={plan.steps} activeIndex={plan.activeIndex} />
                                        </Box>
                                    )}
                                    {hasTrace ? (
                                        <AgentActivity
                                            showIdentity={false}
                                            events={run.trace || []}
                                            model={run.model}
                                            startedAt={run.started_at || run.created_at ? +new Date(run.started_at || run.created_at) : undefined}
                                            active={drafting}
                                            maxHeight={640}
                                        />
                                    ) : (
                                        <Flex justify="center" align="center" minH="40vh">
                                            <Text fontSize="var(--text-body-sm)" color="var(--ink-tertiary)">
                                                Waiting for the agent to start…
                                            </Text>
                                        </Flex>
                                    )}
                                </Box>
                            ) : (
                                <div className="w-full pb-10">
                                    {(failed || canceled) && (
                                        <Text mt={4} fontSize="var(--text-body-sm)" color="var(--ink-secondary)">
                                            {canceled
                                                ? "The run was stopped — the report below is what had been written before the stop."
                                                : "The run did not complete — the report below is partial."}
                                        </Text>
                                    )}
                                    {/* The hero: the agent's logo and the verdict word —
                                        the page's headline. Company, skill, date and
                                        duration live in the metadata card. */}
                                    {reportMarkdown && (
                                        <Box mt={6} mb={9}>
                                            <Flex align="center" gap={{ base: 5, md: 8 }}>
                                                <Link
                                                    to={stockHref}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="shrink-0 cursor-pointer focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                                                    aria-label={`Open ${ticker} stock page`}
                                                >
                                                    <TickerLogo symbol={ticker} size={128} shadow />
                                                </Link>
                                                <Text
                                                    as="h1"
                                                    fontFamily="var(--font-display)"
                                                    fontWeight={400}
                                                    fontSize={{ base: "48px", md: "76px" }}
                                                    lineHeight="0.95"
                                                    letterSpacing="-0.02em"
                                                    color={grading ? "var(--ink-tertiary)" : verdictInk}
                                                    minW={0}
                                                    className="flex h-[128px] items-center"
                                                >
                                                    {grading ? (
                                                        <Spinner size="lg" color="var(--ink-tertiary)" aria-label="Waiting for the verdict" />
                                                    ) : (
                                                        <>
                                                            {verdictWord}
                                                            {/* The word is the headline; its five stars sit beside it. */}
                                                            <VerdictStars label={verdictWord} size={40} className="ml-5" />
                                                        </>
                                                    )}
                                                </Text>
                                            </Flex>
                                        </Box>
                                    )}
                                    <Box mt={4}>
                                        <ReportMarkdown markdown={reportMarkdown} />
                                    </Box>
                                </div>
                            )}
                        </main>

                        {/* RIGHT — fixed while the report scrolls: identity,
                            the run's record in one floating card, then the
                            reasoning well in a sunken shade (it holds the
                            long feed). */}
                        <aside
                            data-testid="run-sidebar"
                            className={`min-w-0 pb-10 lg:min-h-0 lg:flex-none lg:overflow-y-auto ${reasoningOpen ? "lg:w-[460px]" : "lg:w-[340px]"}`}
                        >
                            {/* Identity — the agent and its skills. The run's
                                status leads the metadata card below. With a
                                known agent the icon + name become the way to
                                that agent's page; the skill chips stay
                                siblings so no link ever nests in a link. */}
                            <Flex direction="column" minW={0} gap={1}>
                                <Flex
                                    as={agentCard?.id ? Link : "div"}
                                    {...(agentCard?.id ? { to: `/workspace/agents/${encodeURIComponent(agentCard.id)}` } : {})}
                                    align="center"
                                    gap={3}
                                    minW={0}
                                    title={agentCard?.id ? `Open ${agentName}` : undefined}
                                    className={
                                        agentCard?.id
                                            ? "group -mx-1 cursor-pointer rounded-[8px] px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                            : undefined
                                    }
                                >
                                    <AgentIcon name={agentName} icon={agentCard?.icon} size={72} />
                                    <Text className="font-app-body group-hover:underline" fontSize="18px" fontWeight={400} lineHeight="1.25" color="var(--ink-primary)" truncate>
                                        {agentName}
                                    </Text>
                                </Flex>
                                {skillIds.length > 0 && <SkillChips ids={skillIds} />}
                            </Flex>

                            {/* Run metadata — the whole record in one floating
                                card: when, how long, what model, what stock,
                                what it cost. The skill chips above already
                                name the knowledge. */}
                            <Box mt={5} className="card-shadow rounded-[10px] bg-[var(--surface-floating)] p-4">
                                <Flex align="center" justify="space-between" gap={2} mb={3}>
                                    <Text as="h2" fontSize="var(--text-label)" letterSpacing="0.04em" color="var(--ink-tertiary)">
                                        Run metadata
                                    </Text>
                                    {onRerun && (
                                        <button
                                            type="button"
                                            onClick={rerun}
                                            disabled={rerunning || drafting}
                                            title={drafting ? "Wait for this run to finish" : "Start a new run with the same settings"}
                                            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-box)] bg-[var(--surface-recessed)] px-2.5 font-app-body text-label font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                                        >
                                            <RotateCw size={12} aria-hidden="true" className={rerunning ? "animate-spin" : undefined} />
                                            {rerunning ? "Rerunning…" : "Rerun"}
                                        </button>
                                    )}
                                </Flex>
                                {infoRows.length > 0 && (
                                    <Flex direction="column" gap={2}>
                                        {infoRows.map((r) => (
                                            <Flex key={r.label} gap={3} align="baseline" minW={0}>
                                                <Text w="96px" flexShrink={0} fontSize="var(--text-label)" color="var(--ink-tertiary)">
                                                    {r.label}
                                                </Text>
                                                <Text fontSize="var(--text-body-sm)" color="var(--ink-primary)" overflowWrap="anywhere" minW={0}>
                                                    {r.label === "Model" && typeof r.value === "string" ? (
                                                        <Flex align="center" gap={1.5}>
                                                            <ModelLogo model={r.value} size={14} />
                                                            {r.value}
                                                        </Flex>
                                                    ) : r.label === "Stock" && typeof r.value === "string" && r.value !== "—" ? (
                                                        // The stock page affordance — the logo leads, the ticker links out.
                                                        <Flex align="center" gap={1.5} minW={0}>
                                                            <TickerLogo symbol={r.value} size={14} />
                                                            <Link
                                                                to={stockHref}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                style={{ color: "var(--accent-primary)" }}
                                                                className="hover:underline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                                                            >
                                                                {r.value}
                                                            </Link>
                                                        </Flex>
                                                    ) : (
                                                        r.value
                                                    )}
                                                </Text>
                                            </Flex>
                                        ))}
                                    </Flex>
                                )}
                                {infoNotes.length > 0 && (
                                    <Box mt={4} pt={3} borderTop="1px solid var(--hairline)">
                                        <Text fontSize="var(--text-caption)" letterSpacing="0.04em" color="var(--ink-tertiary)" mb={1.5}>
                                            Run notes
                                        </Text>
                                        {infoNotes.map((line) => (
                                            <Text key={line} fontSize="var(--text-label)" color="var(--ink-tertiary)" lineHeight={1.6} mb={1}>
                                                {line}
                                            </Text>
                                        ))}
                                    </Box>
                                )}
                            </Box>

                            {/* Reasoning — finished runs only; while the run is
                                live the feed already owns the report column,
                                so the sidebar stays out of the way. */}
                            {!drafting && (
                            <Box mt={4} className="card-shadow rounded-[10px] bg-[var(--surface-sunken)] p-4">
                                <Flex align="center" gap={1.5} minW={0}>
                                    <button
                                        type="button"
                                        aria-expanded={reasoningOpen}
                                        onClick={() => setReasoningOpen((v) => !v)}
                                        onMouseEnter={brainHover.onMouseEnter}
                                        onMouseLeave={brainHover.onMouseLeave}
                                        data-testid="reasoning-toggle"
                                        className="flex cursor-pointer items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                    >
                                        <ChevronDown
                                            size={15}
                                            aria-hidden="true"
                                            style={{ transform: reasoningOpen ? undefined : "rotate(-90deg)", transition: "transform 150ms" }}
                                            className="motion-reduce:transition-none"
                                        />
                                        <BrainIcon ref={brainHover.ref} size={15} aria-hidden="true" />
                                        <Text as="h2" fontSize="var(--text-body-sm)" color="var(--ink-primary)">
                                            Reasoning
                                        </Text>
                                    </button>
                                    {drafting && (
                                        <Spinner
                                            size="xs"
                                            color="var(--ink-tertiary)"
                                            aria-label="Run in progress"
                                            data-testid="reasoning-spinner"
                                        />
                                    )}
                                </Flex>
                                {reasoningOpen && (
                                    <Box mt={3} minW={0} className="overflow-hidden">
                                        {plan && plan.steps.length > 0 && (
                                            <Box mb={3}>
                                                <AgentPlan title="Plan" steps={plan.steps} activeIndex={plan.activeIndex} />
                                            </Box>
                                        )}
                                        {hasTrace ? (
                                            <AgentActivity
                                                showIdentity={false}
                                                events={run.trace || []}
                                                model={run.model}
                                                startedAt={run.started_at || run.created_at ? +new Date(run.started_at || run.created_at) : undefined}
                                                active={drafting}
                                                maxHeight={420}
                                            />
                                        ) : (
                                            <Text mt={2} fontSize="var(--text-body-sm)" color="var(--ink-tertiary)">
                                                No activity recorded for this run.
                                            </Text>
                                        )}
                                    </Box>
                                )}
                            </Box>
                            )}
                        </aside>

                    </div>
            </Container>
        </Box>
    );
}