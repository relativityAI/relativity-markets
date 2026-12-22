import { useParams, useNavigate, Link } from "react-router-dom";
import { useEffect, useState, useRef, useMemo, type ReactNode } from "react";
import {
    Box,
    Flex,
    Text,
    Spinner,
    Container,
    Button,
    HStack,
} from "@/compat/ui";
import { AnalysisService, AgentService, API_BASE, type AgentCardSummary } from "@/db";
import { toaster } from "@/components/ui/toaster";
import axios from "axios";
import { formatSeconds } from "@/utils";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import AgentActivity, { planFromTrace } from "../components/shared/AgentActivity";
import { AgentPlan } from "@/components/assistant-ui/elements/agent-plan";
import { ChevronDown, RotateCw, TriangleAlert, Square } from "lucide-react";
import { DownloadIcon } from "@/components/icons/download";
import { ArrowLeftIcon } from "@/components/icons/arrow-left";
import { BrainIcon } from "@/components/icons/brain";
import { LoaderCircleIcon, type LoaderCircleIconHandle } from "@/components/icons/loader-circle";
import { useIconHover } from "@/components/icons/useIconHover";
import { ReportMarkdown } from "../components/report/ReportMarkdown";
import type { TraceSpan } from "@/components/assistant-ui/elements/trace-waterfall";
import { CostMeter, type CostLine } from "@/components/assistant-ui/elements/cost-meter";
import { ToolTimeline } from "@/components/assistant-ui/elements/tool-timeline";
import type { LucideIcon } from "lucide-react";
import { formatTokenCount } from "@/components/assistant-ui/utils/tokens";

import { SkillChips, SkillLinks, runSkillIds, skillLabel, useSkillIndex } from "@/lib/skillLinks";
import { TickerLogo } from "@/lib/sourceLogos";
import StatusTag from "@/components/shared/StatusTag";
import { ModelLogo } from "@/lib/modelLogos";
import { runIncomplete, verdictForScore, verdictPending, verdictWordFor } from "@/lib/analysisFormat";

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
            to="/research"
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
    push("Tokens in", tokens ? formatTokenCount(tokens.input) : "—");
    push("Tokens out", tokens ? formatTokenCount(tokens.output) : "—");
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

/** What the run row records — one label/value line each (the sidebar card). */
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

export default function AnalysisResult() {
    const { id } = useParams();
    const navigate = useNavigate();
    const [analysis, setAnalysis] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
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
            navigate(`/research/${encodeURIComponent(res.id)}`);
        } catch (e: any) {
            toaster.create({ title: "Couldn’t start a new run", description: e?.message, type: "error" });
        }
    };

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
                            to="/research"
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

    // Every run renders through the workspace-first view — including dead
    // runs with no report, which is where the old tabbed layout used to land.
    return <HarnessRunView run={analysis} onRetry={retryRun} onResume={resumeRun} onRerun={rerunRun} />;
}

/* ─── Sub-components ─── */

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

/** Harness run result — the workspace-first view: report (or the failure
 *  hero) on the left, the run's instruments on the right. */
/** The way out of a run that never landed a verdict: the reason in bright
 *  red, then the rerun drawn EXACTLY like the portfolio page's Add button —
 *  the `pf` scope hands it that button's own tokens (same fill, same 28px,
 *  same hover), so the recovery action is the page's most obvious control. */
function IncompleteRunLine({ why, onRerun }: { why: string; onRerun?: () => void | Promise<void> }) {
    const [busy, setBusy] = useState(false);
    return (
        <div className="flex flex-wrap items-center gap-3" data-testid="run-incomplete">
            <span className="font-app-body text-body-sm font-medium text-[#FF1744]">{why}</span>
            {onRerun && (
                <span className="pf inline-flex">
                    <button
                        type="button"
                        onClick={() => {
                            if (busy) return;
                            setBusy(true);
                            void Promise.resolve(onRerun()).finally(() => setBusy(false));
                        }}
                        title="Start this run again with the same settings"
                        className="pf-btn alert"
                    >
                        <RotateCw size={13} aria-hidden="true" className={busy ? "animate-spin" : undefined} />
                        {busy ? "Rerunning…" : "Rerun"}
                    </button>
                </span>
            )}
        </div>
    );
}

/** The banner's Retry — spins while the relaunch request is in flight, so
 *  a click always answers visibly. Secondary by design: Resume keeps what the
 *  run already gathered, so it leads and the relaunch-from-scratch action
 *  steps back. */
function RetryButton({ onRetry }: { onRetry: () => void | Promise<void> }) {
    const [retrying, setRetrying] = useState(false);
    return (
        <Button
            variant="subtle"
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

function HarnessRunView({ run, onRetry, onResume, onRerun }: { run: any; onRetry?: () => void | Promise<void>; onResume?: () => void | Promise<void>; onRerun?: () => void | Promise<void> }) {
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
    // A dead run with nothing written is its own screen: the cause, the ways
    // out and the trace belong in the main column, not behind a chip up top.
    // A partial report keeps the chip + notes panel — it annotates the report.
    const causeInHero = (failed || canceled) && !reportMarkdown;
    // A run that never reached a verdict — dead, stopped midway, or settled
    // with nothing written. Live runs and runs still waiting on their grade
    // don't count: they haven't finished yet, and may still land one.
    const incomplete = !drafting && !grading && runIncomplete(run);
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
                        {hasIssue &&
                            (causeInHero ? (
                                // The hero owns the cause and the actions; the
                                // card keeps the status itself as a plain badge
                                // (a control here would have nothing to press).
                                <span
                                    role="status"
                                    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-box)] px-2.5 font-app-body text-label font-medium"
                                    style={{
                                        color: issueTone,
                                        background: `color-mix(in srgb, ${issueTone} 12%, transparent)`,
                                    }}
                                >
                                    <TriangleAlert size={13} aria-hidden="true" />
                                    {failed ? "Run failed" : "Run stopped"}
                                </span>
                            ) : (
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
                            ))
                        }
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
                        {/* Nothing to export when the run died with no report. */}
                        {!causeInHero && <DownloadButton runId={run.id} name={run.share_name || run.symbol} />}
                    </HStack>
                </Flex>

                {/* Cause lives behind the top-right chip: no card over the report. */}
                {hasIssue && notesOpen && !causeInHero && (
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
                        <main className="min-w-0 flex-1 overflow-x-hidden lg:min-h-0 lg:overflow-y-auto">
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
                            ) : causeInHero ? (
                                <FailureHero
                                    run={run}
                                    stockHref={stockHref}
                                    ticker={ticker}
                                    issueNotes={issueNotes}
                                    keyIssue={keyIssue}
                                    plan={plan}
                                    onResume={onResume}
                                    onRetry={onRetry}
                                    onRerun={onRerun ? rerun : undefined}
                                />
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
                                    {reportMarkdown ? (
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
                                    ) : (
                                        <Box mt={6}>
                                            <EmptyState message="No report was written for this run." />
                                        </Box>
                                    )}
                                    {/* A finished run that never landed a
                                        verdict gets the same coloured way
                                        out as a dead one. */}
                                    {incomplete && (
                                        <Box mt={4}>
                                            <IncompleteRunLine
                                                why={
                                                    failed || canceled
                                                        ? "This run never completed — no verdict was recorded"
                                                        : "This run finished without a verdict"
                                                }
                                                onRerun={onRerun ? rerun : undefined}
                                            />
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
                            className={`min-w-0 overflow-x-hidden pb-10 lg:min-h-0 lg:flex-none lg:overflow-y-auto ${reasoningOpen ? "lg:w-[460px]" : "lg:w-[340px]"}`}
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
                            {/* The dead-run hero owns the feed in the main
                                column — a second copy here would say the
                                same thing twice. */}
                            {!drafting && !causeInHero && (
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
/** A run that died with nothing written. The headline says what happened,
 *  the recorded cause sits under it with the ways out, and the trace shows
 *  how far the agent actually got — no hover-only error, no verdict word for
 *  a verdict that never landed. */
function FailureHero({
    run,
    stockHref,
    ticker,
    issueNotes,
    keyIssue,
    plan,
    onResume,
    onRetry,
    onRerun,
}: {
    run: any;
    stockHref: string;
    ticker: string;
    issueNotes: string[];
    keyIssue: boolean;
    plan: ReturnType<typeof planFromTrace>;
    onResume?: () => void | Promise<void>;
    onRetry?: () => void | Promise<void>;
    onRerun?: () => void | Promise<void>;
}) {
    const status = String(run.status || "").toLowerCase();
    const failed = status === "failed" || status === "budget_exhausted" || status === "error";
    const trace: any[] = Array.isArray(run.trace) ? run.trace : [];
    const startedAt = run.started_at || run.created_at ? +new Date(run.started_at || run.created_at) : undefined;

    return (
        <div className="w-full pb-10">
            {/* The report hero's own anatomy — logo, then the word at the
                same scale — so a dead run still reads as this page. */}
            <Box mt={6} mb={7}>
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
                        color={failed ? "var(--signal-negative-text)" : "var(--ink-secondary)"}
                        minW={0}
                        className="flex h-[128px] items-center"
                    >
                        {failed ? "Run failed" : "Run stopped"}
                    </Text>
                </Flex>
            </Box>

            {/* The cause, in the open: what the run recorded, then the way
                out that matches it. */}
            <Flex direction="column" gap={3} maxW="74ch" mb={7}>
                {issueNotes.length ? (
                    issueNotes.map((line) => (
                        <Text
                            key={line}
                            fontSize="var(--text-body-lg)"
                            lineHeight={1.6}
                            color="var(--ink-primary)"
                            whiteSpace="pre-wrap"
                            wordBreak="break-word"
                        >
                            {line}
                        </Text>
                    ))
                ) : (
                    <Text fontSize="var(--text-body-lg)" lineHeight={1.6} color="var(--ink-primary)">
                        The run stopped before it could finish — no cause was recorded.
                    </Text>
                )}
                {keyIssue && (
                    <Text fontSize="var(--text-body-sm)" color="var(--ink-secondary)">
                        Check{" "}
                        <Link
                            to="/settings?tab=providers"
                            className="underline underline-offset-2 focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
                        >
                            Settings → Model Providers
                        </Link>
                        , then retry.
                    </Text>
                )}
                <HStack gap={2} pt={1}>
                    {onResume && <ResumeButton onResume={onResume} />}
                    {onRetry && <RetryButton onRetry={onRetry} />}
                </HStack>
                {/* The coloured way out — the portfolio Add button's own
                    control, under the cause. A FAILED run only: a run the
                    user stopped by hand is a decision, not a shortfall, so
                    it never gets flagged. */}
                {onRerun && failed && (
                    <Box mt={4}>
                        <IncompleteRunLine
                            why={
                                failed
                                    ? "This run failed — no verdict was recorded"
                                    : "This run stopped midway — no verdict was recorded"
                            }
                            onRerun={onRerun}
                        />
                    </Box>
                )}
            </Flex>

            <Flex align="center" gap={2} mb={4}>
                <BrainIcon size={16} aria-hidden="true" />
                <Text as="h2" fontFamily="var(--font-display)" fontSize="20px" fontWeight={400} color="var(--ink-primary)">
                    How far it got
                </Text>
                <Text fontSize="var(--text-label)" color="var(--ink-tertiary)" ml="auto">
                    {trace.length ? `${trace.length} events before the run stopped` : "Nothing recorded"}
                </Text>
            </Flex>
            {plan && plan.steps.length > 0 && (
                <Box mb={4} maxW="74ch">
                    <AgentPlan title="Plan" steps={plan.steps} activeIndex={plan.activeIndex} />
                </Box>
            )}
            {trace.length ? (
                <AgentActivity
                    showIdentity={false}
                    events={trace}
                    model={run.model}
                    startedAt={startedAt}
                    active={false}
                    maxHeight={640}
                />
            ) : (
                <Text fontSize="var(--text-body-sm)" color="var(--ink-tertiary)">
                    The run stopped before it recorded any activity.
                </Text>
            )}
        </div>
    );
}
