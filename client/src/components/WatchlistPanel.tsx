import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { Radar, type GridLabelProps } from "@nivo/radar";
import { Avatar, Style } from "@dicebear/core";
import discoDefinition from "@dicebear/styles/disco.json";
import { ArrowUpRight, Bot, CalendarCheck, CalendarClock, ChevronDown, Loader2, MoreHorizontal, Play, Plus, RotateCw, Search, X } from "lucide-react";
import { AnalysisService, AgentService, API_BASE, WatchlistBatchService, WatchlistService, runPluginLabel, scheduleLabel, type AgentCardSummary, type BatchProgress, type BatchRunEntry, type CronJobRow, type PluginSummary, type ScheduleSpec, type WatchlistRow, type WatchlistItem } from "@/db";
import { WaffleHtml } from "@nivo/waffle";
import { skillLabel, useSkillIndex } from "@/lib/skillLinks";
import { formatSeconds } from "@/utils";
import { FlagLogo, TickerLogo } from "@/lib/sourceLogos";
import { badgeFill, currencyForSource, verdictBandIndex, verdictInk, verdictStars, verdictTone } from "@/lib/analysisFormat";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import WatchlistScheduleDialog from "@/components/schedule/WatchlistScheduleDialog";
import { DropdownItem } from "@/pages/shared/AnalysisControls";
import ConfirmDialog from "@/components/ConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toaster } from "@/compat/ui";
import { Tooltip } from "radix-ui";

/** TradingView-style watchlist table: list switcher + add/options in the
 *  header, one hairline row per symbol (logo, ticker, status dot, tiny chart,
 *  Last/Chg%, verdict badges). Shared by the homepage rail (`page=false`)
 *  and the full-page /watchlists route. */

/** Shared shell of every header icon button; colour comes per button so the
 *  destructive menu item can stay red without fighting the muted hover. */
const ICON_BTN = "flex h-7 w-7 items-center justify-center rounded-[6px] transition-colors";
const ICON_BTN_MUTED =
    `${ICON_BTN} text-[var(--ink-tertiary)] hover:bg-[var(--surface-recessed)] hover:text-[var(--ink-primary)] focus-visible:text-[var(--ink-primary)]`;

/** Both menus in this panel: same rounded shell and rounded rows. */
const MENU_CLS = "rounded-[12px] [&_[data-slot=dropdown-menu-item]]:rounded-[8px]";

/** The app's card shell — top rule only, no shadow — so the page-mode
 *  card matches the homepage's. */
const CARD_CLS = "rounded-[8px] border-t border-[var(--hairline)] bg-[var(--surface-floating)]";

/** Row remove control: a fixed 28px box, so the icon sits on the row's
 *  own action edge instead of floating at its glyph's width. */
const ROW_X =
    "ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--ink-tertiary)] opacity-0 transition-opacity hover:[background-color:var(--surface-recessed)] hover:text-[var(--ink-primary)] focus-visible:opacity-100 group-hover:opacity-100";

const disco = new Style(discoDefinition);

/** DiceBear "disco" mark for a list — seeded by list id, so every watchlist
 *  keeps its own randomly generated avatar. Fully round. */
function ListAvatar({ seed, size = 22 }: { seed: string; size?: number }) {
    const svg = useMemo(
        () => new Avatar(disco, { seed }).toString().replace("<svg ", '<svg width="100%" height="100%" '),
        [seed],
    );
    return (
        <span
            aria-hidden="true"
            className="block shrink-0 overflow-hidden rounded-full bg-[var(--surface-recessed)]"
            style={{ width: size, height: size, lineHeight: 0 }}
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
}

/** The watchlist before SQLite kept only symbols under this localStorage key. */
const LEGACY_WATCH_KEY = "relativity.watchlist";
/** Last-switched list — survives reloads, like the heatmap's market key. */
const ACTIVE_KEY = "relativity.watchlist.active";

function legacyWatchSymbols(): string[] {
    try {
        const raw = localStorage.getItem(LEGACY_WATCH_KEY);
        const v = raw ? JSON.parse(raw) : [];
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
}

function timeAgo(dateStr: string): string {
    if (!dateStr) return "";
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(dateStr).toLocaleDateString();
}

/** Verdict word → status band — delegates to the app's canonical
 *  verdictTone (harness five-band + score words + buy/sell vocabulary),
 *  so a "Good"/"Poor" run bands the same here as everywhere else. */

type Agent = {
    agent?: string;
    verdict?: string;
    when: string;
    /** Last run's wall time, compact ("2m 5s"). */
    dur?: string;
    /** Where this agent's last run lives. */
    runId?: string;
    /** Run config carried forward so the cell can re-run / schedule it. */
    pluginIds?: string[];
    skills?: string[];
    /** ISO wall time of the last run — feeds the badge's age. */
    createdAt?: string;
};

type RowData = {
    symbol: string;
    name: string;
    source?: string;
    agents: Agent[];
    href: string;
};

type Quote = { pts: string; color: string; last: number | null; pct: number | null };

/** One intraday fetch per symbol (server caches 60s) — feeds the tiny chart
 *  and the Last/Chg% columns from the same numbers, so they never drift. */
function useQuotes(pairs: { symbol: string; source?: string }[]): Record<string, Quote> {
    const key = JSON.stringify(pairs.map((p) => [p.symbol, p.source || ""]));
    const [map, setMap] = useState<Record<string, Quote>>({});

    useEffect(() => {
        let alive = true;
        const list: [string, string][] = JSON.parse(key);
        // Empty list: nothing to fetch; stale per-symbol entries are never
        // read again because rows only look up their own symbol key.
        if (!list.length) return;
        Promise.all(
            list.map(([symbol, source]) =>
                fetch(`${API_BASE}/market/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m&source=${encodeURIComponent(source)}`, { cache: "no-store" })
                    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
                    .then((d: { closes?: number[]; previous_close?: number | null }) => {
                        const closes: number[] = d.closes || [];
                        if (closes.length < 2) return null;
                        const min = Math.min(...closes);
                        const max = Math.max(...closes);
                        const span = max - min || 1;
                        const pts = closes
                            .map((c, i) => `${((i / (closes.length - 1)) * 100).toFixed(1)},${(37 - ((c - min) / span) * 34).toFixed(1)}`)
                            .join(" ");
                        const last = closes[closes.length - 1];
                        const prev = typeof d.previous_close === "number" ? d.previous_close : null;
                        const pct = prev ? ((last - prev) / prev) * 100 : null;
                        const up = prev ? last >= prev : last >= closes[0];
                        return [`${symbol}:${source}`, { pts, color: up ? "#22C55E" : "#EF4444", last, pct }] as const;
                    })
                    .catch(() => null),
            ),
        ).then((entries) => {
            if (!alive) return;
            const out: Record<string, Quote> = {};
            for (const e of entries) if (e) out[e[0]] = e[1];
            setMap(out);
        });
        return () => { alive = false; };
    }, [key]);

    return map;
}

/** The whole chart: ~56×24, line only — big enough to read the shape. */
function SparkSvg({ pts, color }: { pts: string; color: string }) {
    return (
        <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-6 w-14" aria-hidden="true">
            <polyline
                points={pts}
                fill="none"
                stroke={color}
                strokeWidth="1.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
            />
        </svg>
    );
}

/** The verdict, redrawn quiet: a band-coloured dot, the word in the band's
 *  text-safe ink, and the agent that ran it — no pill, no glyph, no time
 *  (the tooltip carries when it ran). The badge itself is the link to that
 *  run. `data-tone` carries the band so styling and tests can key off it. */
function VerdictBadge({ agent, showAgent = true }: { agent: Agent; showAgent?: boolean }) {
    const tone = verdictTone(agent.verdict);
    const dot =
        tone === "good"
            ? "var(--signal-positive-text)"
            : tone === "bad"
                ? "var(--signal-negative-text)"
                : tone === "caution"
                    ? "var(--signal-caution-text)"
                    : "var(--ink-tertiary)";
    const ink = verdictInk(agent.verdict) ?? "var(--ink-primary)";
    return (
        // Hover tooltip (Radix — the compat Tooltip is click-triggered):
        // instant, leads with when the last run happened. The badge itself
        // is the link to that run.
        <Tooltip.Root>
            <Tooltip.Trigger asChild>
                <Link
                    to={`/runs/${agent.runId}`}
                    target="_blank" rel="noreferrer"
                    // `relative` pins the sr-only span (absolutely positioned
                    // by Tailwind) to the badge — without a positioned
                    // ancestor its containing block is the body, so it
                    // escapes main's clip and adds dead scroll past the page
                    // end that shoves the navbar up.
                    className="relative verdict-badge flex max-w-full shrink-0 flex-wrap items-center gap-x-2 gap-y-1 overflow-hidden rounded-[6px] px-2 py-1.5 transition-colors hover:[background-color:var(--surface-raised-hover)]"
                    data-tone={tone}
                >
                    <span aria-hidden="true" className="size-[6px] shrink-0 rounded-full" style={{ background: dot }} />
                    <span className="shrink-0 whitespace-nowrap text-body-sm leading-none font-normal" style={{ color: ink }}>
                        {agent.verdict || "Run"}
                    </span>
                    {/* The word, then its five stars — the count is the
                        rating, the ink is the band. */}
                    <VerdictStars label={agent.verdict} size={12} className="shrink-0" />
                    {showAgent && (
                        <span className="min-w-0 truncate text-label leading-none font-normal text-[var(--ink-tertiary)]">
                            {agent.agent || "Knowledge"}
                        </span>
                    )}
                    {/* Screen readers get the hover-only info as text. */}
                    <span className="sr-only"> — last run {agent.when}{agent.dur ? ` · ${agent.dur}` : ""}</span>
                </Link>
            </Tooltip.Trigger>
            <Tooltip.Portal>
                <Tooltip.Content
                    sideOffset={6}
                    style={{
                        background: "var(--surface-inverse)",
                        color: "var(--ink-inverse-primary)",
                        fontSize: "var(--text-caption)",
                        padding: "5px 8px",
                        borderRadius: 4,
                        maxWidth: 260,
                        zIndex: 60,
                    }}
                >
                    Last run {agent.when}{agent.dur ? ` · ${agent.dur}` : ""}
                </Tooltip.Content>
            </Tooltip.Portal>
        </Tooltip.Root>
    );
}

/** Schedule presets for the per-verdict quick actions. */
const SCHEDULE_FREQS = [
    ["daily", "Daily"],
    ["weekly", "Weekly"],
    ["biweekly", "Biweekly"],
    ["monthly", "Monthly"],
] as const;

/** The quick-set cadence as a ScheduleSpec: daily/weekly/monthly are cron
 *  expressions at 9:00 local; biweekly has no cron shape, so it rides an
 *  anchored 14-day interval. */
const scheduleAt9 = (freq: string): ScheduleSpec => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = new Date();
    if (freq === "weekly") return { kind: "cron", expression: `0 9 * * ${today.getDay()}`, timezone: tz };
    if (freq === "monthly") return { kind: "cron", expression: `0 9 ${today.getDate()} * *`, timezone: tz };
    if (freq === "biweekly") return { kind: "every", intervalMs: 14 * 86_400_000 };
    return { kind: "cron", expression: "0 9 * * *", timezone: tz };
};

/** Run-state buckets for one (stock × agent) pair — mirrors
 *  client/src/lib/runStatus.ts: anything unknown is still running. */
const runState = (status: string | null | undefined): "done" | "failed" | "running" => {
    const key = String(status || "").trim().toLowerCase();
    if (key === "completed" || key === "complete" || key === "success") return "done";
    if (["error", "failed", "canceled", "cancelled", "timeout", "budget_exhausted"].includes(key)) return "failed";
    return "running";
};

/** The cell ink for a strip cell: done cells wear the verdict's band, so the
 *  strip doubles as a mini verdict matrix; running pulses amber, failed is
 *  red, pending is an empty ghost. */
function agentCellColor(state: "done" | "failed" | "running" | "pending", verdict?: string | null): string | undefined {
    if (state === "running") return "var(--signal-caution)";
    if (state === "failed") return "var(--signal-negative)";
    if (state === "pending") return undefined;
    const tone = verdictTone(verdict ?? undefined);
    if (tone === "good") return "var(--signal-positive-text)";
    if (tone === "bad") return "var(--signal-negative-text)";
    if (tone === "caution") return "var(--signal-caution-text)";
    return "var(--ink-tertiary)";
}

const STATE_LABEL = { done: "Completed", running: "Running", failed: "Failed", pending: "Pending" } as const;

/** Shared empty roster for a stock the batch never touched. */
const EMPTY_ENTRIES = new Map<string, BatchRunEntry>();

/** The stock's agent roster as a mini-waffle: one cell per linked agent at
 *  the card's bottom-left, colored by that agent's run on THIS stock.
 *  One cell per agent, one hover each: that agent's name, state and
 *  verdict — and a cell with a run is a link straight to it. */
function AgentStrip({ symbol, agents, entries }: {
    symbol: string;
    agents: AgentCardSummary[];
    /** agent_id → this stock's run in the latest batch. */
    entries: Map<string, BatchRunEntry>;
}) {
    return (
        <span
            role="img"
            aria-label={`Agent status for ${symbol}: ${agents
                .map((a) => `${a.name} ${STATE_LABEL[entries.has(a.id) ? runState(entries.get(a.id)?.status) : "pending"]}`)
                .join(", ")}`}
            className="flex shrink-0 items-center gap-1"
        >
            {agents.map((a) => {
                const entry = entries.get(a.id);
                const state: "done" | "failed" | "running" | "pending" = entry ? runState(entry.status) : "pending";
                const cell = (
                    <span
                        aria-hidden="true"
                        className={`block size-3.5 rounded-[3px] transition-colors ${state === "running" ? "animate-pulse" : ""}`}
                        style={
                            state === "pending"
                                ? { background: "var(--surface-raised)", boxShadow: "inset 0 0 0 1px var(--hairline)" }
                                : { background: agentCellColor(state, entry?.verdict) }
                        }
                    />
                );
                // One cell, one tooltip: hovering a mark names THAT agent —
                // not the whole roster. The roster stays in the aria-label.
                const mark = entry?.run_id ? (
                    <Link
                        to={`/runs/${encodeURIComponent(entry.run_id)}`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${a.name} — ${STATE_LABEL[state]}${entry.verdict ? ` · ${entry.verdict}` : ""} — open run`}
                        className="rounded-[3px] transition-transform hover:scale-110"
                    >
                        {cell}
                    </Link>
                ) : (
                    <span className="rounded-[3px]">{cell}</span>
                );
                return (
                    <Tooltip.Root key={a.id}>
                        <Tooltip.Trigger asChild>{mark}</Tooltip.Trigger>
                        <Tooltip.Portal>
                            <Tooltip.Content
                                sideOffset={6}
                                style={{
                                    background: "var(--surface-inverse)",
                                    color: "var(--ink-inverse-primary)",
                                    fontSize: "var(--text-caption)",
                                    padding: "6px 9px",
                                    borderRadius: 6,
                                    maxWidth: 260,
                                    zIndex: 60,
                                }}
                            >
                                <span className="flex items-center gap-1.5 whitespace-nowrap">
                                    <span
                                        aria-hidden="true"
                                        className="block size-2 shrink-0 rounded-[2px]"
                                        style={
                                            state === "pending"
                                                ? { boxShadow: "inset 0 0 0 1px rgba(255,255,255,.4)" }
                                                : { background: agentCellColor(state, entry?.verdict) }
                                        }
                                    />
                                    <span>{a.name}</span>
                                    <span style={{ opacity: 0.7 }}>
                                        — {STATE_LABEL[state]}
                                        {entry?.verdict ? ` · ${entry.verdict}` : ""}
                                    </span>
                                </span>
                            </Tooltip.Content>
                        </Tooltip.Portal>
                    </Tooltip.Root>
                );
            })}
        </span>
    );
}

/** Coverage — the whole list's batch as one nivo waffle: every (stock ×
 *  agent) run is a cell, filled row-major (Completed → Running → Failed),
 *  empty cells are pending. Hovering a band names its count; the sweep
 *  crawls while runs are live. Grid pitch is fixed so cells stay square. */
function Coverage({ batch }: { batch: BatchProgress }) {
    const reduced = useReducedMotion();
    const [ref, boxWidth] = useBoxWidth<HTMLDivElement>();
    const PITCH = 11; // cell + gap, px
    const maxCols = Math.max(1, Math.floor(boxWidth / PITCH));
    // Prefer a divisor of total so the grid holds exactly the pairs (no
    // ghost cells reading as pending); fall back to a near-fit.
    let cols = Math.min(batch.total, maxCols);
    for (let c = cols; c > Math.ceil(batch.total / 8); c--) {
        if (batch.total % c === 0) { cols = c; break; }
    }
    const rows = Math.ceil(batch.total / cols);
    const grid = cols * rows;
    const data = [
        { id: "Completed", label: "Completed", value: batch.completed },
        { id: "Running", label: "Running", value: batch.ongoing },
        { id: "Failed", label: "Failed", value: batch.failed },
    ].filter((d) => d.value > 0);
    const INK = {
        Completed: "var(--signal-positive)",
        Running: "var(--signal-caution)",
        Failed: "var(--signal-negative)",
    } as const;
    return (
        <div
            ref={ref}
            className={`relative w-full overflow-hidden rounded-[4px]${batch.ongoing > 0 ? " batch-live" : ""}`}
        >
            <WaffleHtml
                animate={!reduced}
                width={cols * PITCH}
                height={rows * PITCH}
                data={data}
                total={grid}
                rows={rows}
                columns={cols}
                fillDirection="bottom"
                padding={1}
                borderRadius={2}
                motionStagger={8}
                colors={(d) => INK[d.id as keyof typeof INK] ?? "var(--ink-tertiary)"}
                emptyColor="var(--ink-tertiary)"
                emptyOpacity={0.22}
                ariaLabel={`Batch coverage: ${batch.completed} of ${batch.total} runs completed`}
                tooltip={({ data: d }: { data: { label: string; value: number; color: string } }) => (
                    <div
                        style={{
                            background: "var(--surface-inverse)",
                            color: "var(--ink-inverse-primary)",
                            fontSize: "var(--text-caption)",
                            padding: "5px 8px",
                            borderRadius: 4,
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                        }}
                    >
                        <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: d.color }} />
                        {d.label} — {d.value} run{d.value === 1 ? "" : "s"}
                    </div>
                )}
            />
        </div>
    );
}

const ACTION_BTN =
    "flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--surface-recessed)] hover:text-[var(--ink-primary)] focus-visible:text-[var(--ink-primary)] disabled:opacity-50";

/** The badge's row-hover sidekicks: ↻ relaunches this agent on this symbol,
 *  📅 sets a cadence (9:00 AM local, starting today). Icons only appear for
 *  agents whose run config we can re-fire (plugin or skill ids). */
function AgentActions({ row, agent, job, onScheduled }: {
    row: RowData;
    agent: Agent;
    /** This symbol+agent's existing cron job, when it has one. */
    job?: CronJobRow;
    onScheduled: (j: CronJobRow) => void;
}) {
    const navigate = useNavigate();
    const [busy, setBusy] = useState(false);

    const runAgain = async () => {
        if (busy) return;
        setBusy(true);
        try {
            const res = await AnalysisService.runAnalysis({
                symbol: row.symbol,
                source: String(row.source || "SEC").toUpperCase(),
                share_name: row.name,
                plugin_ids: agent.pluginIds || [],
                skills: agent.skills,
            });
            toaster.create({ title: "Run started", description: `${row.symbol} · ${agent.agent || "agent"}`, type: "success" });
            window.open(`/runs/${res.id}`, "_blank", "noreferrer");
        } catch (e) {
            const err = e as { message?: string; response?: { data?: { error?: string } } };
            toaster.create({
                title: "Couldn’t start the run",
                description: err?.response?.data?.error || err?.message,
                type: "error",
            });
        } finally {
            setBusy(false);
        }
    };

    /** The quick-set cadence — shared with the watchlist-level scheduler. */
    const scheduleFor = scheduleAt9;

    const schedule = async (freq: string) => {
        try {
            const created = await AnalysisService.createCronJob({
                schedule: scheduleFor(freq),
                payload: {
                    kind: "agentTurn",
                    symbol: row.symbol,
                    share_name: row.name,
                    source: String(row.source || "SEC").toUpperCase(),
                    plugin_ids: agent.pluginIds || [],
                    skills: agent.skills,
                },
            });
            onScheduled(created);
            const label = SCHEDULE_FREQS.find(([v]) => v === freq)?.[1] || freq;
            toaster.create({ title: `${label} schedule set`, description: `${row.symbol} · 9:00 AM`, type: "success" });
        } catch (e) {
            const err = e as { message?: string; response?: { data?: { error?: string } } };
            toaster.create({
                title: "Couldn’t set the schedule",
                description: err?.response?.data?.error || err?.message,
                type: "error",
            });
        }
    };

    return (
        <span className="flex shrink-0 items-center gap-1">
            <button
                type="button"
                aria-label={`Run ${row.symbol} with ${agent.agent || "agent"} again`}
                title="Start a new run"
                disabled={busy}
                onClick={() => void runAgain()}
                className={ACTION_BTN}
            >
                {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RotateCw size={14} aria-hidden="true" />}
            </button>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button
                        type="button"
                        aria-label={job
                            ? `Schedule ${row.symbol} with ${agent.agent || "agent"} — scheduled`
                            : `Schedule ${row.symbol} with ${agent.agent || "agent"}`}
                        title={job ? `Scheduled — ${scheduleLabel(job.schedule)}` : "Schedule"}
                        className={ACTION_BTN}
                    >
                        {job
                            ? <CalendarCheck size={14} aria-hidden="true" />
                            : <CalendarClock size={14} aria-hidden="true" />}
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className={`min-w-[190px] ${MENU_CLS}`}>
                    {job && (
                        <div className="px-2.5 py-1.5 font-app-body text-caption font-normal text-[var(--ink-primary)]">
                            Scheduled — {scheduleLabel(job.schedule)}
                        </div>
                    )}
                    {SCHEDULE_FREQS.map(([value, label]) => (
                        <DropdownMenuItem key={value} onSelect={() => void schedule(value)}>
                            {label} · 9:00 AM
                        </DropdownMenuItem>
                    ))}
                    <DropdownMenuItem onSelect={() => navigate("/workspace/agents?tab=schedule")}>
                        Manage schedules
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </span>
    );
}

const fmtLast = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });
const fmtPct = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
const changeColor = (n: number | null) =>
    n == null || n === 0 ? "var(--ink-primary)" : n > 0 ? "var(--signal-up-text)" : "var(--signal-down)";

/** The width of the element the radar draws in — nivo's own responsive
 *  wrapper measures with AutoSizer, which never resolves in a DOM without
 *  layout, so the chart would simply not render there. Read once before
 *  paint, then follow resizes; a floor covers a DOM with no layout. */
function useBoxWidth<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    const [width, setWidth] = useState(0);
    // Re-read after every render: the card re-flows when the list changes
    // without any window resize to catch it.
    useLayoutEffect(() => {
        const el = ref.current;
        if (el && el.clientWidth > 0) setWidth(el.clientWidth);
    });
    // …and follow the resizes no render tells us about.
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const read = () => setWidth(el.clientWidth);
        if (typeof ResizeObserver === "undefined") {
            window.addEventListener("resize", read);
            return () => window.removeEventListener("resize", read);
        }
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    return [ref, width > 0 ? width : 320] as const;
}

/** The radar view's plot — nivo's radar, one axis per agent that ran on
 *  this symbol and never a padded one, so a single agent is a single
 *  variable. The verdict's band (1 worst … 5 best) sets that axis's level
 *  and the area is tinted by the row's average band. Each axis is also
 *  inked in its OWN verdict's colour — the vertex dot and the ring around
 *  the mark run green through amber to red — so a poor axis reads poor
 *  before any hover. The names sit hidden until the plot (or a mark) is
 *  hovered; hovering a slice names the verdict, coloured the same way,
 *  which is the whole reason to hover. */
export function RadarCell({ agents, agentIcons }: { agents: Agent[]; agentIcons: Record<string, string> }) {
    const real = agents.slice(0, 8);
    const clipId = useId().replace(/[^A-Za-z0-9]/g, "");
    const navigate = useNavigate();
    const [boxRef, chartWidth] = useBoxWidth<HTMLSpanElement>();
    /* The box hugs the plot: exactly the radius plus the ring the agent
       marks wear around it (28px out for the mark, 76px above and 72px
       below for the name that appears on hover). A fixed 320px box left a
       tall empty margin under a small radius on a narrow card — this
       height follows the width instead, capped so one card can’t tower
       over its row. */
    const inner = Math.min(Math.max(chartWidth - 112, 140), 208);
    const chartH = inner + 148;
    if (!real.length) {
        // No runs yet: the scaffold still draws, so the card reads as a
        // radar with nothing on it rather than a hole in the layout.
        const S = 240;
        const C = S / 2;
        const R = S / 2 - 6;
        return (
            <span ref={boxRef} style={{ height: chartH }} className="flex w-full min-w-0 flex-col items-center justify-center gap-4">
                <svg
                    viewBox={`0 0 ${S} ${S}`}
                    className="h-[190px] w-[190px]"
                    role="img"
                    aria-label="Radar of agent verdicts — no runs yet"
                >
                    <g fill="none" style={{ stroke: "var(--hairline)" }}>
                        {[1, 0.66, 0.33].map((t) => (
                            <circle key={t} cx={C} cy={C} r={R * t} />
                        ))}
                    </g>
                    <g style={{ stroke: "var(--hairline)" }}>
                        {[0, 1, 2].map((i) => {
                            const a = (Math.PI * 2 * i) / 3 - Math.PI / 2;
                            return (
                                <line
                                    key={i}
                                    x1={C}
                                    y1={C}
                                    x2={C + Math.cos(a) * R}
                                    y2={C + Math.sin(a) * R}
                                />
                            );
                        })}
                    </g>
                </svg>
                <span className="font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                    No agent runs yet
                </span>
            </span>
        );
    }

    const level = (a: Agent) => ((verdictBandIndex(a.verdict) ?? 3) - 1) / 4;
    const nameOf = (a: Agent) => a.agent || "Knowledge";
    const data = real.map((a) => ({ agent: nameOf(a), level: level(a) }));
    const verdictOf = (name: string) => real.find((a) => nameOf(a) === name)?.verdict || "no verdict";
    /** The verdict's own colour for one axis — the five bands in their
     *  BRIGHT twins (badgeFill's pastels are tuned for pale badges and go
     *  muddy on the plot's dark fill), so a red ring reads red and a green
     *  dot reads green at a glance: 1 worst … 5 best. */
    const BRIGHT_BAND = ["#FF1744", "#FF5252", "#FFD740", "#69F0AE", "#00E676"];
    const bandColorOf = (name: string) => {
        const stars = verdictStars(verdictOf(name));
        return stars ? BRIGHT_BAND[stars - 1] : "#9AA0A6";
    };
    const mean = data.reduce((s, d) => s + d.level, 0) / data.length;
    const hue =
        mean >= 0.625 ? "var(--signal-positive)" : mean >= 0.375 ? "var(--signal-caution)" : "var(--signal-negative)";
    const label = data.map((d) => `${d.agent}: ${verdictOf(d.agent)}`).join(" · ");

    const SliceTooltip = ({ index, data: pts }: {
        index: string | number;
        data: readonly { color: string; id: string; value: number; formattedValue: string }[];
    }) => (
        <div
            style={{
                background: "var(--surface-inverse)",
                color: "var(--ink-inverse-primary)",
                padding: "6px 9px",
                borderRadius: 6,
                fontSize: 12,
                lineHeight: 1.35,
                maxWidth: 240,
            }}
        >
            {String(index)} —{" "}
            {/* The verdict carries its band's colour — the badgeFill ramp
                is bright enough to hold on the near-black tooltip in both
                themes, so good reads green and poor reads red here too. */}
            <span style={{ color: badgeFill(verdictOf(String(index))), fontWeight: 600 }}>
                {verdictOf(String(index))}
            </span>
            <span style={{ opacity: 0.6, marginLeft: 6 }}>{pts[0]?.formattedValue}</span>
        </div>
    );

    return (
        /* The axis names are named by their OWN mark's hover (plain CSS in
           index.css) — the shape reads first, the words arrive on demand,
           one at a time. Named, so the card's own `group` (which reveals
           its remove button) doesn't leak the names out. */
        <span ref={boxRef} className="block w-full min-w-0">
            <Radar
                width={chartWidth}
                height={chartH}
                data={data}
                keys={["level"]}
                indexBy="agent"
                maxValue={1}
                /* The label ring sits 28px outside the outer grid line —
                    clear of it, so the 48px marks never land on a ring. */
                margin={{ top: 76, right: 56, bottom: 72, left: 56 }}
                gridLevels={4}
                gridShape="circular"
                gridLabelOffset={28}
                enableDots
                dotSize={8}
                /* Each vertex dot takes its own axis's verdict colour — the
                    one place on the plot where a poor call can read red and
                    a strong one green at a glance. */
                dotColor={(d) => bandColorOf(String(d.index))}
                dotBorderWidth={2}
                dotBorderColor="var(--surface-floating)"
                fillOpacity={0.28}
                borderWidth={2}
                colors={[hue]}
                isInteractive
                animate={false}
                theme={{ grid: { line: { stroke: "var(--hairline)" } } }}
                sliceTooltip={SliceTooltip}
                role="img"
                ariaLabel={`Radar of agent verdicts — ${label}`}
                /* The agent, at the head of its own axis: its mark in a
                   disc ringed by its verdict's colour, its name on the
                   outward side of the disc — revealed on hover. */
                gridLabel={({ id, x, y }: GridLabelProps) => {
                    const name = String(id);
                    const icon = agentIcons[name];
                    // Clicking the axis opens the run this verdict came
                    // from, for this stock.
                    const runId = real.find((a) => nameOf(a) === name)?.runId;
                    const href = runId ? `/runs/${encodeURIComponent(runId)}` : undefined;
                    const key = `${clipId}${name.replace(/[^A-Za-z0-9]/g, "")}`;
                    // The name is drawn whole; when it runs past the canvas
                    // its right end dissolves, so the start always reads.
                    const absX = chartWidth / 2 + x;
                    const boxL = Math.max(4 - absX, -110);
                    const boxR = Math.min(chartWidth - 4 - absX, 110);
                    // Rough width of the 14px label — enough to keep the
                    // head clear of the left edge.
                    const w = name.length * 8;
                    const shift = Math.max(0, boxL + w / 2);
                    // The name rides on the OUTWARD side of the mark: above
                    // it on the upper axes — below would drop it inside the
                    // plot — and below it everywhere else.
                    const up = y < -Math.abs(x) * 0.4;
                    const nameY = up ? -32 : 36;
                    const maskY = nameY - 13;
                    return (
                        <g
                            data-axis={name}
                            className="group/axis"
                            transform={`translate(${x},${y})`}
                            role={href ? "link" : undefined}
                            aria-label={href ? `${name} — open run` : undefined}
                            style={{ cursor: href ? "pointer" : undefined }}
                            onClick={href ? () => navigate(href) : undefined}
                        >
                            <defs>
                                {/* The box is opaque everywhere except its
                                    last 22px, where a long name dissolves:
                                    only the right end ever fades. */}
                                <linearGradient
                                    id={`f${key}`}
                                    gradientUnits="userSpaceOnUse"
                                    x1={boxR - 22}
                                    y1="0"
                                    x2={boxR}
                                    y2="0"
                                >
                                    <stop offset="0" stopColor="#fff" />
                                    <stop offset="1" stopColor="#000" />
                                </linearGradient>
                                <mask
                                    id={`m${key}`}
                                    maskUnits="userSpaceOnUse"
                                    x={boxL}
                                    y={maskY}
                                    width={Math.max(1, boxR - boxL)}
                                    height={18}
                                >
                                    <rect x={boxL} y={maskY} width={Math.max(1, boxR - boxL)} height={18} fill={`url(#f${key})`} />
                                </mask>
                                <clipPath id={`c${key}`}>
                                    <circle r={23} />
                                </clipPath>
                            </defs>
                            {/* The mark at the size it wears on the agents
                                page, ringed in this axis's verdict colour —
                                green through amber to red, so the ring
                                alone says how good this call was. */}
                            <circle
                                r={24}
                                fill="var(--surface-raised)"
                                stroke={bandColorOf(name)}
                                strokeWidth={2.5}
                            />
                            {icon ? (
                                <image
                                    href={icon}
                                    x={-23}
                                    y={-23}
                                    width={46}
                                    height={46}
                                    clipPath={`url(#c${key})`}
                                    preserveAspectRatio="xMidYMid slice"
                                />
                            ) : (
                                <text
                                    textAnchor="middle"
                                    dy="0.35em"
                                    fontSize={26}
                                    fontWeight={500}
                                    fill="var(--ink-primary)"
                                >
                                    {name.charAt(0).toUpperCase() || "?"}
                                </text>
                            )}
                            {/* The name is drawn whole but stays out of the
                                way until THIS mark is hovered — one agent,
                                one name; the plot going quiet is what keeps
                                the shape readable. When it runs past the
                                canvas its right end dissolves, so the start
                                always reads. */}
                            <text
                                y={nameY}
                                x={shift}
                                textAnchor="middle"
                                style={{ fontSize: 14 }}
                                fontSize={14}
                                fill="var(--ink-tertiary)"
                                mask={`url(#m${key})`}
                                data-axis-name=""
                            >
                                {name}
                            </text>
                        </g>
                    );
                }}
            />
        </span>
    );
}

/** Table or radar — the one control that picks a list's format. Shared with
 *  the stock page's agent runs rail. */
export function ViewToggle({ view, onView, label = "Watchlist view" }: {
    view: "table" | "radar";
    onView: (v: "table" | "radar") => void;
    label?: string;
}) {
    return (
        <div
            role="group"
            aria-label={`${label} — Table Radar`}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--surface-recessed)] p-0.5"
        >
            {(["table", "radar"] as const).map((v) => (
                <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => onView(v)}
                    className={`h-7 cursor-pointer rounded-full px-3 font-app-body text-label capitalize transition-colors ${
                        view === v
                            ? "bg-[var(--surface-floating)] font-medium text-[var(--ink-primary)] shadow-[inset_0_0_0_1px_var(--hairline)]"
                            : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] hover:[background-color:var(--surface-raised-hover)]"
                    }`}
                >
                    {v}
                </button>
            ))}
        </div>
    );
}

/** Stock-search result row (shared with the navbar's picker shape). */
type StockRow = { ticker?: string; SYMBOL?: string; name?: string; NAME?: string; source?: string };

/** `reorder` (home rail only): ↑/↓ in the icon row move this card in the
 *  homepage's stack — `up`/`down` disable the dead direction. */
export default function WatchlistPanel({ runs, plugins, page = false }: { runs: any[]; plugins: PluginSummary[]; page?: boolean }) {
    const [lists, setLists] = useState<WatchlistRow[]>([]);
    const [activeId, setActiveId] = useState<string | null>(() => {
        try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; }
    });
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    // StrictMode runs this effect twice; a ref keeps the second run from
    // racing the first and creating two empty default lists.
    const bootstrapped = useRef(false);
    const [editor, setEditor] = useState<{ kind: "create" } | { kind: "rename"; id: string } | null>(null);
    const [nameDraft, setNameDraft] = useState("");
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [adding, setAdding] = useState(false);
    /** Table or radar — the format the list below renders in. Radar is
     *  what a reader sees first: one chart per stock, not a grid of cells. */
    const [view, setView] = useState<"table" | "radar">("radar");
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<StockRow[]>([]);
    const [searching, setSearching] = useState(false);
    /** Highlighted row of the search results — moved with ArrowUp/ArrowDown. */
    const [cursor, setCursor] = useState(-1);
    /** Cron jobs — so a scheduled cell shows its check instead of re-asking. */
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    /** Agents linked to the active list — what "Run all" fans out over. */
    const [linkedAgents, setLinkedAgents] = useState<AgentCardSummary[]>([]);
    /** Every card the user owns — the pool the link menu offers. */
    const [allAgents, setAllAgents] = useState<AgentCardSummary[]>([]);
    /** Latest batch progress for the active list — feeds every progress bar. */
    const [batch, setBatch] = useState<BatchProgress | null>(null);
    /** Bump to refetch progress immediately (right after starting a batch). */
    const [batchNonce, setBatchNonce] = useState(0);
    const [runAllBusy, setRunAllBusy] = useState(false);
    /** The watchlist schedule dialog — opened by its own header button. */
    const [scheduleOpen, setScheduleOpen] = useState(false);
    /** Skill id → name: agent columns read as skills, not plugins. */
    const skillIdx = useSkillIndex();
    const searchRef = useRef<HTMLDivElement>(null);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const abortRef = useRef<AbortController | null>(null);

    // The last-opened list wins — one list shows at a time, picked from the
    // switcher by its name.
    const active = lists.find((l) => l.id === activeId) || lists[0];

    useEffect(() => {
        AnalysisService.listCronJobs()
            .then((r) => { if (Array.isArray(r)) setJobs(r); })
            .catch(() => {});
    }, []);

    /** Agent name → its card icon, so the radar's axes wear the same mark
     *  the library shows. Labels that match no card fall back to it. */
    const [agentIcons, setAgentIcons] = useState<Record<string, string>>({});
    useEffect(() => {
        AgentService.list()
            .then((list) => {
                const map: Record<string, string> = {};
                for (const a of list) map[a.name] = a.icon || "";
                setAgentIcons(map);
                setAllAgents(list);
            })
            .catch(() => {});
    }, []);

    // Linked agents for the active list — refetched on switch and after edits.
    useEffect(() => {
        if (!activeId) return;
        let alive = true;
        setBatch(null); // never show the previous list's bars on switch
        WatchlistBatchService.agents(activeId)
            .then((a) => { if (alive) setLinkedAgents(a); })
            .catch(() => {});
        return () => { alive = false; };
    }, [activeId]);

    // Batch progress: initial fetch + poll — 2.5s while runs are live (the
    // navbar badge's cadence), 10s at idle so a scheduled fire still lands.
    useEffect(() => {
        if (!activeId) return;
        let alive = true;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            let delay = 10_000;
            try {
                const p = await WatchlistBatchService.progress(activeId);
                if (alive) {
                    setBatch(p);
                    if (p && p.ongoing > 0) delay = 2_500;
                }
            } catch { /* transient — retry on the next tick */ }
            if (alive) timer = setTimeout(poll, delay);
        };
        void poll();
        return () => { alive = false; clearTimeout(timer); };
    }, [activeId, batchNonce]);

    /** symbol → (agent_id → run): one pass over the batch's run rows, so
     *  each stock's strip reads its own roster without re-scanning. */
    const entriesBySymbol = useMemo(() => {
        const out = new Map<string, Map<string, BatchRunEntry>>();
        for (const r of batch?.runs ?? []) {
            if (!r.agent_id) continue;
            let m = out.get(r.symbol);
            if (!m) {
                m = new Map();
                out.set(r.symbol, m);
            }
            m.set(r.agent_id, r);
        }
        return out;
    }, [batch]);

    useEffect(() => {
        if (bootstrapped.current) return;
        bootstrapped.current = true;
        (async () => {
            setLoading(true);
            setLoadError(false);
            try {
                let rows = await WatchlistService.list();

                // One-time import of the pre-SQLite watchlist (symbols only).
                const legacy = legacyWatchSymbols();
                if (legacy.length) {
                    const items = legacy.map((symbol) => ({ symbol }));
                    if (rows.length) {
                        if (!rows.some((r) => r.items.length)) {
                            const updated = await WatchlistService.update(rows[0].id, { items });
                            rows = rows.map((r) => (r.id === updated.id ? updated : r));
                        }
                    } else {
                        rows = [await WatchlistService.create("My Watchlist", items)];
                    }
                    try { localStorage.removeItem(LEGACY_WATCH_KEY); } catch { /* private mode */ }
                }

                // Earlier bootstrap could create two empty defaults in one
                // mount. Hide the extra ones before the user can click them,
                // then delete them in the background.
                const emptyDefaults = rows.filter((r) => r.name === "My Watchlist" && r.items.length === 0);
                const duplicates = emptyDefaults.slice(1);
                if (!rows.length) rows = [await WatchlistService.create("My Watchlist")];
                rows = rows.filter((r) => !duplicates.some((d) => d.id === r.id));
                setLists(rows);
                // Keep the remembered list when it still exists; else first.
                setActiveId((prev) => (prev && rows.some((r) => r.id === prev) ? prev : rows[0].id));
                for (const dup of duplicates) void WatchlistService.delete(dup.id).catch(() => {});
            } catch {
                // Never read a failed request as "no watchlists" — that looks
                // exactly like the data disappeared.
                setLoadError(true);
            } finally {
                setLoading(false);
            }
        })();
    }, []);

    // Last choice survives reloads — same pattern as the heatmap's market key.
    useEffect(() => {
        if (!activeId) return;
        try { localStorage.setItem(ACTIVE_KEY, activeId); } catch { /* private mode */ }
    }, [activeId]);

    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (searchRef.current && !searchRef.current.contains(e.target as Node)) setAdding(false);
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, []);

    // Same debounced /stocks/search as the navbar picker.
    useEffect(() => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        abortRef.current?.abort();
        const q = query.trim();
        if (!q) { setResults([]); setCursor(-1); setSearching(false); return; }
        debounceRef.current = setTimeout(async () => {
            setSearching(true);
            const controller = new AbortController();
            abortRef.current = controller;
            try {
                const res = await fetch(`${API_BASE}/stocks/search?${new URLSearchParams({ query: q })}`, { signal: controller.signal });
                const data = await res.json();
                if (!controller.signal.aborted) { setResults(Array.isArray(data) ? data : []); setCursor(0); }
            } catch {
                if (!controller.signal.aborted) { setResults([]); setCursor(-1); }
            } finally {
                if (!controller.signal.aborted) setSearching(false);
            }
        }, 300);
        return () => clearTimeout(debounceRef.current);
    }, [query]);

    // Keep the keyboard-highlighted row visible inside the scroll panel.
    useEffect(() => {
        if (cursor < 0) return;
        const el = document.getElementById(`stock-opt-${cursor}`);
        el?.scrollIntoView?.({ block: "nearest" }); // ?. — jsdom doesn’t implement it
    }, [cursor]);

    const replace = (row: WatchlistRow) =>
        setLists((prev) => prev.map((l) => (l.id === row.id ? row : l)));

    const startCreate = () => { setNameDraft(""); setEditor({ kind: "create" }); };
    const startRename = () => {
        if (!active) return;
        setNameDraft(active.name);
        setEditor({ kind: "rename", id: active.id });
    };

    const saveName = async () => {
        const name = nameDraft.trim();
        if (!name) return;
        try {
            if (editor?.kind === "create") {
                const row = await WatchlistService.create(name);
                setLists((prev) => [...prev, row]);
                setActiveId(row.id);
            } else if (editor?.kind === "rename") {
                replace(await WatchlistService.update(editor.id, { name }));
            }
        } catch (e: any) {
            toaster.create({ title: "Couldn’t save watchlist", description: e?.message, type: "error" });
        }
        setEditor(null); setNameDraft("");
    };

    const removeList = async () => {
        setConfirmDelete(false);
        if (!active) return;
        try {
            await WatchlistService.delete(active.id);
            const remaining = lists.filter((l) => l.id !== active.id);
            setLists(remaining);
            setActiveId(remaining[0]?.id || null);
        } catch (e: any) {
            toaster.create({ title: "Couldn’t delete watchlist", description: e?.message, type: "error" });
        }
    };

    const saveItems = async (items: WatchlistItem[]) => {
        if (!active) return;
        try { replace(await WatchlistService.update(active.id, { items })); }
        catch (e: any) {
            const status = e?.response?.status;
            toaster.create({
                title: "Couldn’t update watchlist",
                description: status ? `Server returned ${status}. Try again in a moment.` : "The change wasn’t saved. Try again in a moment.",
                type: "error",
            });
        }
    };

    /** Reorder by drag: one mover shared by the card and row views. */
    const moveItem = (from: number, to: number) => {
        if (!active || from === to || to < 0 || to >= active.items.length) return;
        const items = [...active.items];
        const [moved] = items.splice(from, 1);
        items.splice(to, 0, moved);
        void saveItems(items);
    };

    /** The row X is destructive: remove with a one-tap undo rather than a
        confirm dialog on every row. */
    const removeItemWithUndo = (symbol: string) => {
        if (!active) return;
        const before = active.items;
        void saveItems(before.filter((it) => it.symbol !== symbol));
        toaster.create({
            title: `Removed ${symbol} from ${active.name}`,
            type: "info",
            duration: 6000,
            action: { label: "Undo", onClick: () => void saveItems(before) },
        });
    };

    // ── Batch runs: link/unlink agents and run all ───────────────────────────
    const refreshAgents = (id: string) =>
        WatchlistBatchService.agents(id).then(setLinkedAgents).catch(() => {});

    const agentErr = (e: any, title: string) =>
        toaster.create({ title, description: e?.response?.data?.error || e?.message, type: "error" });

    const linkAgent = async (agentId: string) => {
        if (!active) return;
        try {
            await WatchlistBatchService.linkAgent(active.id, agentId);
            await refreshAgents(active.id);
        } catch (e) { agentErr(e, "Couldn’t link the agent"); }
    };

    const unlinkAgent = async (agentId: string) => {
        if (!active) return;
        try {
            await WatchlistBatchService.unlinkAgent(active.id, agentId);
            await refreshAgents(active.id);
        } catch (e) { agentErr(e, "Couldn’t unlink the agent"); }
    };

    const runAll = async () => {
        if (!active || runAllBusy) return;
        setRunAllBusy(true);
        try {
            const out = await WatchlistBatchService.start(active.id);
            toaster.create({
                title: "Batch started",
                description: `${out.total} runs queued across ${linkedAgents.length} agent${linkedAgents.length === 1 ? "" : "s"}`,
                type: "success",
            });
            setBatchNonce((n) => n + 1);
        } catch (e) { agentErr(e, "Couldn’t start the batch"); }
        finally { setRunAllBusy(false); }
    };

    /** The active list's own watchlistBatch cron job, when it has one. */
    const listJob = jobs.find((j) => j.payload.kind === "watchlistBatch" && j.payload.watchlist_id === active?.id);

    // Drag to reorder — native HTML5 DnD, no dependency. rowsFor() is
    // items.map(), so the render index IS the items index.
    const dragFrom = useRef<number | null>(null);
    const dropAt = (to: number) => {
        const from = dragFrom.current;
        dragFrom.current = null;
        if (from === null) return;
        moveItem(from, to);
    };
    const dragProps = (i: number) => ({
        draggable: true,
        onDragStart: (e: DragEvent<HTMLElement>) => {
            dragFrom.current = i;
            e.dataTransfer.effectAllowed = "move";
        },
        onDragOver: (e: DragEvent<HTMLElement>) => {
            if (dragFrom.current !== null) e.preventDefault();
        },
        onDrop: (e: DragEvent<HTMLElement>) => { e.preventDefault(); dropAt(i); },
        onDragEnd: () => { dragFrom.current = null; },
    });

    const addStock = (stock: StockRow) => {
        const symbol = stock.ticker || stock.SYMBOL || "";
        if (!symbol || !active) return;
        if (!active.items.some((i) => i.symbol === symbol)) {
            void saveItems([...active.items, {
                symbol,
                source: String(stock.source || "").toUpperCase(),
                name: stock.name || stock.NAME,
            }]);
        }
        setAdding(false); setQuery(""); setResults([]);
    };

    const rowsFor = (list: WatchlistRow): RowData[] => list.items.map((item) => {
        const rs = runs.filter((r) => r.symbol === item.symbol)
            .sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at));
        const agents: Agent[] = [];
        const seen = new Set<string>();
        for (const r of rs) {
            const ids = Array.isArray(r.skill_ids) ? r.skill_ids.map(String) : [];
            // The run's own agent leads: a column and a radar axis are one
            // agent, not the list of skills it happened to run with.
            const a = r.agent_name
                || r.agent
                || skillLabel(ids, skillIdx, runPluginLabel(r.plugin_ids, plugins, null) || "Knowledge");
            if (seen.has(a)) continue;
            seen.add(a);
            agents.push({
                agent: a,
                verdict: r.verdict || r.status,
                when: timeAgo(r.created_at),
                dur: typeof r.duration === "number" && r.duration > 0 ? formatSeconds(Math.round(r.duration)) : undefined,
                runId: r.id || r.analysis_id,
                pluginIds: Array.isArray(r.plugin_ids) ? r.plugin_ids.map(String) : undefined,
                skills: Array.isArray(r.skill_ids) ? r.skill_ids.map(String) : undefined,
                createdAt: r.created_at,
            });
        }
        return {
            symbol: item.symbol,
            name: rs[0]?.share_name || item.name || item.symbol,
            source: item.source || rs[0]?.source,
            agents,
            // Ticker/logo always land on the stock page; the run lives behind
            // the verdict badge.
            href: `/stock/${encodeURIComponent(item.symbol)}?source=${encodeURIComponent(item.source || "")}`,
        };
    });

    const rows = active ? rowsFor(active) : [];
    // One column per agent that actually ran on THIS list's symbols — never
    // the whole plugin library.
    const agentColumns = Array.from(new Set(rows.flatMap((r) => r.agents.map((a) => a.agent || "Knowledge"))))
        .sort((a, b) => a.localeCompare(b));
    /** Radar view drops the per-agent columns for the one chart; table
     *  view gives every agent that ran on this list a column of its own. */
    const isRadar = view === "radar";
    const agentCols = isRadar ? [] : agentColumns;
    const quotes = useQuotes(rows.map((r) => ({ symbol: r.symbol, source: r.source })));
    const quoteOf = (row: RowData) => quotes[`${row.symbol}:${row.source || ""}`];

    /** The active list as CSV — symbol/name/source, the live quote columns,
     *  then one column per agent verdict. */
    const exportCsv = () => {
        if (!active) return;
        const cell = (v: unknown) => {
            const s = String(v ?? "");
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const head = ["Symbol", "Name", "Source", "Last", "Chg%", ...agentColumns];
        const body = rows.map((r) => {
            const q = quoteOf(r);
            return [
                r.symbol,
                r.name || "",
                r.source || "",
                q?.last ?? "",
                q?.pct ?? "",
                ...agentColumns.map((a) => r.agents.find((x) => (x.agent || "Knowledge") === a)?.verdict || ""),
            ]
                .map(cell)
                .join(",");
        });
        const csv = [[head.map(cell).join(","), ...body].join("\r\n")];
        const url = URL.createObjectURL(new Blob(csv, { type: "text/csv;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url;
        const slug =
            (active.name || "watchlist")
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "") || "watchlist";
        a.download = `${slug}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2_000);
    };

    // The nudge is for a fresh, empty list only — and not while the user is
    // already naming a list or searching for a stock to add.
    const showFirstHint = !loading && !loadError && !editor && !adding && !!active && rows.length === 0;

    return (
        // One provider for every hover readout in the panel — verdict badges
        // and the batch progress bars.
        <Tooltip.Provider delayDuration={150}>
        <section aria-label="Watchlist" className="pb-12">
            {/* Page masthead — same shape as the Runs page's. */}
            {page && (
                <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-4 pt-8">
                    <div className="min-w-0">
                        <h1 className="font-app-display text-[30px] leading-none font-light tracking-tight text-[var(--ink-primary)]">
                            Watchlist
                        </h1>
                    </div>
                    <motion.div whileHover={{ y: -1 }} whileTap={{ scale: 0.96 }} className="shrink-0">
                        {/* The accent pill — the home page's "Run agent"
                            treatment, so a primary action looks like one
                            everywhere instead of a bordered Chakra button. */}
                        <button
                            type="button"
                            onClick={startCreate}
                            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 font-app-body text-body-sm font-medium text-[var(--accent-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--accent-primary)_88%,black)]"
                        >
                            <Plus size={15} aria-hidden="true" /> New watchlist
                        </button>
                    </motion.div>
                </header>
            )}

            {/* Page mode sits the whole list on one card — the shell every
                other page's table lives in. The homepage rail already sits
                in a card, so it stays bare. */}
            <div className={page ? `${CARD_CLS} p-3` : undefined}>
            {/* Header — list switcher left, then the icon row (+ / open /
                export / rename / delete), with the empty-list nudge
                tucked in front of the + when the list is still empty. */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                {editor ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <input
                            autoFocus value={nameDraft} onChange={(e) => setNameDraft(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") void saveName();
                                if (e.key === "Escape") { setEditor(null); setNameDraft(""); }
                            }}
                            placeholder="Watchlist name" aria-label="Watchlist name"
                            className="h-8 w-48 max-w-full rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-recessed)] px-2.5 font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)] outline-none focus:border-[var(--ink-tertiary)]"
                        />
                        <button
                            type="button" onClick={() => void saveName()} disabled={!nameDraft.trim()}
                            className="h-8 shrink-0 rounded-[6px] bg-[var(--surface-raised)] px-3 font-app-body text-body-sm text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-raised-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            {editor.kind === "create" ? "Create" : "Save"}
                        </button>
                        <button
                            type="button" aria-label="Cancel" onClick={() => { setEditor(null); setNameDraft(""); }}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
                        >
                            <X size={14} />
                        </button>
                    </div>
                ) : loading ? (
                    <div role="status" aria-label="Loading watchlists" className="flex h-8 items-center gap-2 text-[var(--ink-primary)]">
                        <Loader2 size={16} className="animate-spin" />
                        <span className="font-app-body text-body-sm font-normal">Loading watchlists…</span>
                    </div>
                ) : (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button" aria-label={`Switch watchlist — ${active?.name || "Watchlist"} ${active?.items.length ?? 0} stocks`} title="Switch watchlist"
                                className="group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1 text-left transition-colors hover:[background-color:var(--surface-raised-hover)]"
                            >
                                {/* The avatar matches the two lines beside it —
                                    name over count — so the head reads as one
                                    block, not a disc and some text. */}
                                <ListAvatar seed={active?.id || "watchlist"} size={30} />
                                <span className="flex min-w-0 flex-col gap-1">
                                    <span className="truncate text-body-lg leading-tight font-normal text-[var(--ink-primary)]">
                                        {active?.name || "Watchlist"}
                                    </span>
                                    {" "}
                                    <span className="text-label leading-tight font-normal text-[var(--ink-tertiary)]">
                                        {active?.items.length ?? 0} stocks
                                    </span>
                                </span>
                                {/* The title IS the menu trigger — the mini
                                    dropdown that picks which list shows. */}
                                <ChevronDown size={15} className="shrink-0 text-[var(--ink-tertiary)] transition-colors group-hover:text-[var(--ink-primary)]" aria-hidden="true" />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className={`min-w-[240px] ${MENU_CLS}`}>
                            {lists.map((l) => (
                                <DropdownMenuItem
                                    key={l.id}
                                    onSelect={() => { setActiveId(l.id); setAdding(false); setEditor(null); }}
                                    data-selected={l.id === active?.id}
                                    className="gap-2.5"
                                >
                                    <ListAvatar seed={l.id} size={20} />
                                    <span className="min-w-0 flex-1 truncate font-normal">{l.name}</span>
                                    <span className="shrink-0 font-normal text-caption text-[var(--ink-primary)]">{l.items.length}</span>
                                </DropdownMenuItem>
                            ))}
                            <DropdownMenuItem onSelect={startCreate} className="gap-2.5">
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden="true">
                                    <Plus size={14} />
                                </span>
                                <span className="min-w-0 flex-1 truncate font-normal">New watchlist</span>
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}

                {/* `pr-2` puts the action cluster on the table's own right
                    edge (20px in), so the header and every row end together. */}
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-1 gap-y-2 pr-2">
                    {/* The format switch sits with the actions — it changes
                        what the rows below render, so it lives on the list. */}
                    {active && rows.length > 0 && <ViewToggle view={view} onView={setView} />}
                    {/* Run every linked agent on every stock — one batch. */}
                    {active && linkedAgents.length > 0 && rows.length > 0 && (
                        <button
                            type="button"
                            onClick={() => void runAll()}
                            disabled={runAllBusy || (batch?.ongoing ?? 0) > 0}
                            title={`Run ${linkedAgents.length} agent${linkedAgents.length === 1 ? "" : "s"} on ${rows.length} stocks`}
                            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-3 font-app-body text-label font-medium text-[var(--accent-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--accent-primary)_88%,black)] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            <Play size={13} aria-hidden="true" /> Run all
                        </button>
                    )}
                    {/* Agents linked to this list + its schedule — the CRUD
                        surface for "agents for that watchlist". */}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                aria-label="Watchlist agents and schedules"
                                title="Agents & schedules"
                                className={ICON_BTN_MUTED}
                            >
                                <Bot size={16} />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className={`min-w-[250px] ${MENU_CLS}`}>
                            <div className="px-2.5 py-1.5 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">
                                Agents · {linkedAgents.length} linked
                            </div>
                            {linkedAgents.length === 0 && (
                                <div className="px-2.5 py-1.5 font-app-body text-label font-normal text-[var(--ink-tertiary)]">
                                    None linked yet — add one below.
                                </div>
                            )}
                            {linkedAgents.map((a) => (
                                <DropdownMenuItem key={a.id} onSelect={() => void unlinkAgent(a.id)} className="justify-between gap-2">
                                    <span className="min-w-0 truncate font-normal">{a.name}</span>
                                    <X size={12} className="shrink-0 text-[var(--ink-tertiary)]" aria-hidden="true" />
                                </DropdownMenuItem>
                            ))}
                            {allAgents.filter((a) => !linkedAgents.some((l) => l.id === a.id)).length > 0 && (
                                <>
                                    <div className="mt-1 border-t border-[var(--hairline)] px-2.5 py-1.5 font-app-body text-caption font-normal text-[var(--ink-tertiary)]">
                                        Link an agent
                                    </div>
                                    {allAgents
                                        .filter((a) => !linkedAgents.some((l) => l.id === a.id))
                                        .map((a) => (
                                            <DropdownMenuItem key={a.id} onSelect={() => void linkAgent(a.id)} className="gap-2">
                                                <Plus size={12} className="shrink-0" aria-hidden="true" />
                                                <span className="min-w-0 truncate font-normal">{a.name}</span>
                                            </DropdownMenuItem>
                                        ))}
                                </>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    {/* The list's schedule — one icon with its state on the
                        face: calendar-check when live, clock when unset or
                        paused. Opens the cadence dialog (chips + preview +
                        next run + pause/delete, all in place). */}
                    <button
                        type="button"
                        onClick={() => setScheduleOpen(true)}
                        aria-label="Schedule this list"
                        title={
                            listJob
                                ? `Scheduled — ${scheduleLabel(listJob.schedule)}${listJob.enabled ? "" : " · paused"}`
                                : "Schedule this list"
                        }
                        className={ICON_BTN_MUTED}
                    >
                        {listJob?.enabled ? <CalendarCheck size={16} aria-hidden /> : <CalendarClock size={16} aria-hidden />}
                    </button>
                    {/* Empty-list nudge — the arrow's head sits right
                        against the + it is pointing at. */}
                    {showFirstHint && (
                        <span className="rel-hint mr-1.5 flex select-none items-center gap-1 whitespace-nowrap">
                            <span className="font-app-body text-body-sm font-normal text-[var(--ink-primary)]">
                                add stocks to watchlist
                            </span>
                            <span
                                aria-hidden="true"
                                className="rel-hint-arrow block size-8 shrink-0 -rotate-[10deg] text-[var(--ink-primary)]"
                            />
                        </span>
                    )}
                    <button
                        type="button" onClick={() => setAdding((v) => !v)}
                        aria-label="Add stock" title="Add stock" aria-expanded={adding}
                        className={ICON_BTN_MUTED}
                    >
                        <Plus size={16} />
                    </button>
                    {!page && (
                        <a
                            href="/watchlists" target="_blank" rel="noreferrer"
                            aria-label="Open full watchlist in a new tab" title="Open full watchlist"
                            className={ICON_BTN_MUTED}
                        >
                            <ArrowUpRight size={16} />
                        </a>
                    )}
                    {/* Export / rename / delete — the rarer actions, kept one
                        menu behind the two the list lives by (add, open). */}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button" aria-label="More options" title="More options"
                                className={ICON_BTN_MUTED}
                            >
                                <MoreHorizontal size={16} />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className={`min-w-[150px] ${MENU_CLS}`}>
                            <DropdownMenuItem onSelect={exportCsv} disabled={!active}>
                                Export CSV
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={startRename} disabled={!active}>
                                Rename
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onSelect={() => setConfirmDelete(true)}
                                disabled={!active}
                                className="text-[var(--signal-negative-text)]"
                            >
                                Delete
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </div>

            {/* Coverage — the batch as one nivo waffle: each (stock × agent)
                run is a cell, filled row-major; empty cells are pending.
                Hover a band for its count; the sweep crawls while live. */}
            {active && batch && batch.total > 0 && (
                <div className="mt-3">
                    <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="flex items-center gap-1.5 font-app-body text-caption font-normal tracking-[0.08em] text-[var(--ink-tertiary)] uppercase">
                            Coverage
                            <span className="font-app-body text-label tracking-normal text-[var(--ink-primary)] tabular-nums">
                                {batch.completed}/{batch.total}
                            </span>
                            {batch.ongoing > 0 && (
                                <Loader2 size={11} className="animate-spin text-[var(--accent-primary)]" aria-hidden="true" />
                            )}
                        </span>
                        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-0.5 font-app-body text-caption text-[var(--ink-tertiary)] tabular-nums">
                            <span className="flex items-center gap-1">
                                <span className="block size-2 rounded-[2px]" style={{ background: "var(--signal-positive)" }} aria-hidden="true" />
                                {batch.completed} completed
                            </span>
                            <span className="flex items-center gap-1">
                                <span className="block size-2 rounded-[2px]" style={{ background: "var(--signal-caution)" }} aria-hidden="true" />
                                {batch.ongoing} running
                            </span>
                            {batch.failed > 0 && (
                                <span className="flex items-center gap-1">
                                    <span className="block size-2 rounded-[2px]" style={{ background: "var(--signal-negative)" }} aria-hidden="true" />
                                    {batch.failed} failed
                                </span>
                            )}
                            {batch.pending > 0 && (
                                <span className="flex items-center gap-1">
                                    <span className="block size-2 rounded-[2px]" style={{ background: "var(--ink-tertiary)", opacity: 0.35 }} aria-hidden="true" />
                                    {batch.pending} pending
                                </span>
                            )}
                        </span>
                    </div>
                    <Coverage batch={batch} />
                </div>
            )}

            {loadError && !loading && (
                <p role="alert" className="mt-2 font-app-body text-body-sm text-[var(--signal-negative-text)]">
                    Couldn’t load your watchlists. Refresh to retry.
                </p>
            )}

            {/* Symbol search — TradingView's + opens the picker in place. */}
            {adding && (
                <div ref={searchRef} className="relative mt-2">
                    <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-tertiary)]" />
                    <input
                        autoFocus value={query}
                        onChange={(e) => { setQuery(e.target.value); }}
                        placeholder="Search stocks…" aria-label="Search stocks to add"
                        role="combobox" aria-expanded={query.trim() !== ""}
                        aria-controls="watchlist-stock-listbox"
                        aria-activedescendant={cursor >= 0 && results[cursor] ? `stock-opt-${cursor}` : undefined}
                        aria-autocomplete="list"
                        onKeyDown={(e) => {
                            if (!results.length) return;
                            if (e.key === "ArrowDown") {
                                e.preventDefault(); setCursor((c) => Math.min(c + 1, results.length - 1));
                            } else if (e.key === "ArrowUp") {
                                e.preventDefault(); setCursor((c) => Math.max(c - 1, 0));
                            } else if (e.key === "Enter") {
                                const pick = results[Math.max(cursor, 0)];
                                if (pick) { e.preventDefault(); addStock(pick); }
                            } else if (e.key === "Escape") {
                                setAdding(false); setQuery(""); setResults([]); setCursor(-1);
                            }
                        }}
                        className="h-9 w-full rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-recessed)] pl-8 pr-2.5 font-[family-name:var(--font-body)] text-body-sm text-[var(--ink-primary)] outline-none focus:border-[var(--ink-tertiary)]"
                    />
                    {query.trim() !== "" && (
                        <div id="watchlist-stock-listbox" role="listbox" aria-label="Stock results" className="listbox-panel absolute left-0 top-[calc(100%+6px)] z-50 max-h-[280px] w-full overflow-y-auto rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-floating)] py-1">
                            {searching && (
                                <div className="px-3 py-2.5 font-[family-name:var(--font-body)] text-xs font-normal text-[var(--ink-primary)]">Searching…</div>
                            )}
                            {!searching && results.length === 0 && (
                                <div className="px-3 py-2.5 font-[family-name:var(--font-body)] text-xs font-normal text-[var(--ink-primary)]">
                                    Nothing matches “{query}”.
                                </div>
                            )}
                            {!searching && results.map((stock, i) => {
                                const sym = stock.ticker || stock.SYMBOL || "";
                                const india = String(stock.source || "").toLowerCase() === "nse";
                                return (
                                    <DropdownItem
                                        key={`${stock.source}-${sym}`}
                                        id={`stock-opt-${i}`}
                                        active={i === cursor}
                                        label={stock.name || stock.NAME || sym}
                                        sub={
                                            <span className="flex items-center gap-1">
                                                <FlagLogo source={stock.source} size={14} />
                                                {india ? "NSE" : "SEC"}:{sym}
                                            </span>
                                        }
                                        logo={<TickerLogo symbol={sym} size={24} />}
                                        onClick={() => addStock(stock)}
                                    />
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {active && rows.length > 0 ? (
                <div className="mt-2 w-full">
                    {/* Radar view is a grid of cards, two across: the quote
                        block over that stock's chart, one card per row. */}
                    {isRadar ? (
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="watchlist-radar">
                            {rows.map((row, i) => {
                                const q = quoteOf(row);
                                const bc = batch?.by_symbol?.[row.symbol];
                                return (
                                    <div
                                        key={`${row.symbol}-${row.source || ""}`}
                                        {...dragProps(i)}
                                        className="group relative rounded-[8px] bg-[var(--surface-recessed)] p-3"
                                    >
                                        {/* The reposition cue, pointer-only:
                                            how a row says it can be dragged
                                            now that the arrows are gone. */}
                                        <span className="pointer-events-none absolute right-3 bottom-1.5 font-app-body text-caption text-[var(--ink-tertiary)] opacity-0 transition-opacity group-hover:opacity-100">
                                            Hold and drag
                                        </span>
                                        <div className="flex items-center gap-3">
                                            <Link
                                                to={row.href} target="_blank" rel="noreferrer"
                                                title={row.name}
                                                aria-label={`Open ${row.symbol} stock page`}
                                                className="block shrink-0 rounded-full transition-opacity hover:opacity-80"
                                            >
                                                <TickerLogo symbol={row.symbol} size={44} />
                                            </Link>
                                            <div className="flex min-w-0 flex-col gap-0.5">
                                                <Link
                                                    to={row.href} target="_blank" rel="noreferrer"
                                                    title={row.name}
                                                    className="block truncate font-app-body text-body-lg font-medium text-[var(--ink-primary)] hover:opacity-80"
                                                >
                                                    {row.symbol}
                                                </Link>
                                                <span className="flex items-baseline gap-1.5 whitespace-nowrap font-app-body text-body tabular-nums">
                                                    <span className="text-[var(--ink-primary)]">
                                                        {q?.last != null
                                                            ? `${currencyForSource(row.source) === "INR" ? "₹" : "$"}${fmtLast(q.last)}`
                                                            : "—"}
                                                    </span>
                                                    {q?.pct != null && (
                                                        <span style={{ color: changeColor(q.pct) }}>{fmtPct(q.pct)}</span>
                                                    )}
                                                </span>
                                            </div>
                                            <button
                                                type="button"
                                                aria-label={`Remove ${row.symbol} from watchlist`}
                                                title="Remove from watchlist"
                                                onClick={() => removeItemWithUndo(row.symbol)}
                                                className={ROW_X}
                                            >
                                                <X size={16} />
                                            </button>
                                        </div>
                                        <div className="mt-1">
                                            <RadarCell agents={row.agents} agentIcons={agentIcons} />
                                        </div>
                                        {/* Bottom-left: this stock's agent
                                            roster — one cell per linked
                                            agent, hover for verdicts. */}
                                        {batch && linkedAgents.length > 0 && (
                                            <div className="mt-2 flex items-center gap-2">
                                                <AgentStrip
                                                    symbol={row.symbol}
                                                    agents={linkedAgents}
                                                    entries={entriesBySymbol.get(row.symbol) ?? EMPTY_ENTRIES}
                                                />
                                                <span className="shrink-0 font-app-body text-caption text-[var(--ink-tertiary)] tabular-nums">
                                                    {bc?.completed ?? 0}/{linkedAgents.length}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                    <>
                    {/* Fixed layout: the table can never exceed the card, so
                        nothing pokes past the edge and no column squeezes its
                        neighbour — every track truncates inside itself. No
                        rules between rows: the rows are read by their own
                        spacing, not by lines. */}
                    <table className="w-full table-fixed border-collapse text-left">
                        <colgroup>
                            <col className={page ? "w-[30%]" : "w-[42%]"} />
                            {page && <col className="w-[14%]" />}
                            {agentCols.map((a) => <col key={a} />)}
                        </colgroup>
                        <thead>
                            <tr className="border-b border-[var(--hairline)]">
                                <th scope="col" className="py-2 px-2 text-left font-app-body text-label font-normal text-[var(--ink-tertiary)]">Symbol</th>
                                {page && (
                                    <th scope="col" className="py-2 px-2 text-center font-app-body text-label font-normal text-[var(--ink-tertiary)]">Chart</th>
                                )}
                                {agentCols.map((a) => (
                                    <th
                                        key={a}
                                        scope="col"
                                        title={a}
                                        className="py-2 px-2 text-left font-app-body text-label font-normal text-[var(--ink-tertiary)]"
                                    >
                                        {/* The agent, by its mark and its
                                            name — one agent, one column. */}
                                        <span className="flex items-center gap-2">
                                            <AgentIcon name={a} icon={agentIcons[a]} size={20} />
                                            <span className="min-w-0 truncate text-body-lg font-medium text-[var(--ink-primary)]">
                                                {a}
                                            </span>
                                        </span>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row, i) => {
                                const q = quoteOf(row);
                                const bc = batch?.by_symbol?.[row.symbol];
                                return (
                                    <tr key={`${row.symbol}-${row.source || ""}`} {...dragProps(i)} className="group transition-colors hover:[background-color:var(--surface-recessed)]">
                                        {/* Symbol cell — the whole quote block:
                                            a logo tall enough to sit against
                                            both lines, the ticker over the
                                            price and the day's change in the
                                            instrument's own currency. */}
                                        <th scope="row" className="relative py-2.5 px-2 text-left align-middle font-normal">
                                            <span className="pointer-events-none absolute right-2 bottom-1 font-app-body text-caption text-[var(--ink-tertiary)] opacity-0 transition-opacity group-hover:opacity-100">
                                                Hold and drag
                                            </span>
                                            <div className="flex items-center gap-2.5">
                                                {/* The logo is a link too — same
                                                    target as the ticker, so any
                                                    part of the row head opens
                                                    the stock page. */}
                                                <Link
                                                    to={row.href} target="_blank" rel="noreferrer"
                                                    title={row.name}
                                                    aria-label={`Open ${row.symbol} stock page`}
                                                    className="block shrink-0 rounded-full transition-opacity hover:opacity-80"
                                                >
                                                    <TickerLogo symbol={row.symbol} size={40} />
                                                </Link>
                                                <div className="flex min-w-0 flex-col gap-0.5">
                                                    <Link
                                                        to={row.href} target="_blank" rel="noreferrer" data-solid=""
                                                        title={row.name}
                                                        className="block truncate font-app-body text-body-lg font-medium text-[var(--ink-primary)] hover:opacity-80"
                                                    >
                                                        {row.symbol}
                                                    </Link>
                                                    <span className="flex items-baseline gap-1.5 whitespace-nowrap font-app-body text-body tabular-nums">
                                                        <span className="text-[var(--ink-primary)]">
                                                            {q?.last != null
                                                                ? `${currencyForSource(row.source) === "INR" ? "₹" : "$"}${fmtLast(q.last)}`
                                                                : "—"}
                                                        </span>
                                                        {q?.pct != null && (
                                                            <span style={{ color: changeColor(q.pct) }}>{fmtPct(q.pct)}</span>
                                                        )}
                                                    </span>
                                                    {/* Bottom-left roster: one
                                                        cell per linked agent. */}
                                                    {batch && linkedAgents.length > 0 && (
                                                        <span className="mt-1 flex items-center gap-1.5">
                                                            <AgentStrip
                                                                symbol={row.symbol}
                                                                agents={linkedAgents}
                                                                entries={entriesBySymbol.get(row.symbol) ?? EMPTY_ENTRIES}
                                                            />
                                                            <span className="font-app-body text-caption text-[var(--ink-tertiary)] tabular-nums">
                                                                {bc?.completed ?? 0}/{linkedAgents.length}
                                                            </span>
                                                        </span>
                                                    )}
                                                </div>
                                                <button
                                                    type="button"
                                                    aria-label={`Remove ${row.symbol} from watchlist`}
                                                    title="Remove from watchlist"
                                                    onClick={() => removeItemWithUndo(row.symbol)}
                                                    className={ROW_X}
                                                >
                                                    <X size={15} />
                                                </button>
                                            </div>
                                        </th>
                                        {page && (
                                            <td className="py-2.5 px-2 align-middle">
                                                <div className="flex justify-center">
                                                    {q ? <SparkSvg pts={q.pts} color={q.color} /> : <span className="block h-6 w-14" aria-hidden="true" />}
                                                </div>
                                            </td>
                                        )}
                                        {/* One column per agent: that agent's
                                            verdict on this symbol, or a dash
                                            where it has never run. Its hover
                                            actions (run again / schedule)
                                            float at the cell's own edge. */}
                                        {agentCols.map((name) => {
                                                const hit = row.agents.find((a) => (a.agent || "Knowledge") === name);
                                                if (!hit) {
                                                    return (
                                                        <td
                                                            key={name}
                                                            className="py-3 px-2 align-middle font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]"
                                                        >
                                                            —
                                                        </td>
                                                    );
                                                }
                                                const job = jobs.find((j) =>
                                                    j.enabled
                                                    && j.payload.kind === "agentTurn"
                                                    && j.payload.symbol === row.symbol
                                                    && (j.payload.plugin_ids || []).some((p) => hit.pluginIds?.includes(p)));
                                                const canFire = !!hit.pluginIds?.length || !!hit.skills?.length;
                                                return (
                                                    <td key={name} className="group/vb py-2.5 px-2 align-middle">
                                                        <div className="relative flex max-w-full items-center">
                                                            <VerdictBadge agent={hit} showAgent={false} />
                                                            {canFire && (
                                                                <span className="absolute left-full top-1/2 z-10 ml-1 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/vb:opacity-100">
                                                                    <AgentActions
                                                                        row={row}
                                                                        agent={hit}
                                                                        job={job}
                                                                        onScheduled={(j) => setJobs((prev) => [...prev.filter((x) => x.id !== j.id), j])}
                                                                    />
                                                                </span>
                                                            )}
                                                        </div>
                                                    </td>
                                                );
                                            })}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    </>
                    )}
                </div>
            ) : null}

            </div>

            <ConfirmDialog
                open={confirmDelete}
                title="Delete watchlist?"
                message={active
                    ? `“${active.name}” and its ${active.items.length} stock${active.items.length === 1 ? "" : "s"} will be permanently removed. This can’t be undone.`
                    : "This watchlist will be permanently removed. This can’t be undone."}
                confirmLabel="Delete watchlist"
                onCancel={() => setConfirmDelete(false)}
                onConfirm={() => void removeList()}
            />

            {/* The schedule dialog mounts per open, so its cadence draft
                always starts from this list's saved schedule. */}
            {scheduleOpen && active && (
                <WatchlistScheduleDialog
                    open
                    onOpenChange={setScheduleOpen}
                    watchlist={{ id: active.id, name: active.name, stocks: rows.length, agents: linkedAgents.length }}
                    job={listJob}
                    onSaved={(j) => setJobs((prev) => [...prev.filter((x) => x.id !== j.id), j])}
                    onRemoved={(id) => setJobs((prev) => prev.filter((x) => x.id !== id))}
                />
            )}
        </section>
        </Tooltip.Provider>
    );
}

