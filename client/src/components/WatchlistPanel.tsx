import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "motion/react";
import { Radar, type GridLabelProps } from "@nivo/radar";
import { Avatar, Style } from "@dicebear/core";
import discoDefinition from "@dicebear/styles/disco.json";
import { ArrowUpRight, CalendarCheck, CalendarClock, ChevronDown, Loader2, MoreHorizontal, Plus, RotateCw, Search, X } from "lucide-react";
import { AnalysisService, AgentService, API_BASE, WatchlistService, runPluginLabel, scheduleLabel, type CronJobRow, type PluginSummary, type ScheduleSpec, type WatchlistRow, type WatchlistItem } from "@/db";
import { skillLabel, useSkillIndex } from "@/lib/skillLinks";
import { formatSeconds } from "@/utils";
import { FlagLogo, TickerLogo } from "@/lib/sourceLogos";
import { currencyForSource, verdictBandIndex, verdictInk, verdictTone } from "@/lib/analysisFormat";
import AgentIcon from "@/components/shared/AgentIcon";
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
                    className="relative verdict-badge flex max-w-full shrink-0 items-center gap-2 overflow-hidden rounded-[6px] px-2 py-1.5 transition-colors hover:[background-color:var(--surface-raised-hover)]"
                    data-tone={tone}
                >
                    <span aria-hidden="true" className="size-[6px] shrink-0 rounded-full" style={{ background: dot }} />
                    <span className="shrink-0 whitespace-nowrap text-[13.5px] leading-none font-normal" style={{ color: ink }}>
                        {agent.verdict || "Run"}
                    </span>
                    {showAgent && (
                        <span className="min-w-0 truncate text-[12.5px] leading-none font-normal text-[var(--ink-tertiary)]">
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
                        fontSize: "11.5px",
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
                title: "Couldn't start the run",
                description: err?.response?.data?.error || err?.message,
                type: "error",
            });
        } finally {
            setBusy(false);
        }
    };

    /** The quick-set cadence as a ScheduleSpec: daily/weekly/monthly are cron
     *  expressions at 9:00 local; biweekly has no cron shape, so it rides an
     *  anchored14-day interval. */
    const scheduleFor = (freq: string): ScheduleSpec => {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const today = new Date();
        if (freq === "weekly") return { kind: "cron", expression: `0 9 * * ${today.getDay()}`, timezone: tz };
        if (freq === "monthly") return { kind: "cron", expression: `0 9 ${today.getDate()} * *`, timezone: tz };
        if (freq === "biweekly") return { kind: "every", intervalMs: 14 * 86_400_000 };
        return { kind: "cron", expression: "0 9 * * *", timezone: tz };
    };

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
                title: "Couldn't set the schedule",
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
                title="Run again"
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
                        <div className="px-2.5 py-1.5 font-app-body text-[11px] font-normal text-[var(--ink-primary)]">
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
    n == null || n === 0 ? "var(--ink-primary)" : n > 0 ? "var(--signal-up)" : "var(--signal-down)";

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
 *  and the area is tinted by the row's average band. Every axis wears its
 *  agent's mark and name; hovering a slice names the verdict, which is the
 *  whole reason to hover. */
function RadarCell({ agents, agentIcons }: { agents: Agent[]; agentIcons: Record<string, string> }) {
    const real = agents.slice(0, 8);
    const clipId = useId().replace(/[^A-Za-z0-9]/g, "");
    const navigate = useNavigate();
    const [boxRef, chartWidth] = useBoxWidth<HTMLSpanElement>();
    if (!real.length) {
        // No runs yet: the scaffold still draws, so the card reads as a
        // radar with nothing on it rather than a hole in the layout.
        const S = 240;
        const C = S / 2;
        const R = S / 2 - 6;
        return (
            <span ref={boxRef} className="flex h-[320px] w-full min-w-0 flex-col items-center justify-center gap-4">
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
                <span className="font-app-body text-[13.5px] font-normal text-[var(--ink-tertiary)]">
                    No agent runs yet
                </span>
            </span>
        );
    }

    const level = (a: Agent) => ((verdictBandIndex(a.verdict) ?? 3) - 1) / 4;
    const nameOf = (a: Agent) => a.agent || "Knowledge";
    const data = real.map((a) => ({ agent: nameOf(a), level: level(a) }));
    const verdictOf = (name: string) => real.find((a) => nameOf(a) === name)?.verdict || "no verdict";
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
            {String(index)} — {verdictOf(String(index))}
            <span style={{ opacity: 0.6, marginLeft: 6 }}>{pts[0]?.formattedValue}</span>
        </div>
    );

    return (
        <span ref={boxRef} className="block h-[320px] w-full min-w-0">
            <Radar
                width={chartWidth}
                height={320}
                data={data}
                keys={["level"]}
                indexBy="agent"
                maxValue={1}
                margin={{ top: 40, right: 48, bottom: 40, left: 48 }}
                gridLevels={4}
                gridShape="circular"
                gridLabelOffset={16}
                enableDots
                dotSize={6}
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
                   disc, its name under it. */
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
                    return (
                        <g
                            data-axis={name}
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
                                    y={18}
                                    width={Math.max(1, boxR - boxL)}
                                    height={18}
                                >
                                    <rect x={boxL} y={18} width={Math.max(1, boxR - boxL)} height={18} fill={`url(#f${key})`} />
                                </mask>
                                <clipPath id={`c${key}`}>
                                    <circle r={15} />
                                </clipPath>
                            </defs>
                            <circle r={16} fill="var(--surface-raised)" />
                            {icon ? (
                                <image
                                    href={icon}
                                    x={-15}
                                    y={-15}
                                    width={30}
                                    height={30}
                                    clipPath={`url(#c${key})`}
                                    preserveAspectRatio="xMidYMid slice"
                                />
                            ) : (
                                <text
                                    textAnchor="middle"
                                    dy="0.35em"
                                    fontSize={17}
                                    fontWeight={500}
                                    fill="var(--ink-primary)"
                                >
                                    {name.charAt(0).toUpperCase() || "?"}
                                </text>
                            )}
                            <text
                                y={31}
                                x={shift}
                                textAnchor="middle"
                                style={{ fontSize: 14 }}
                                fontSize={14}
                                fill="var(--ink-tertiary)"
                                mask={`url(#m${key})`}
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

/** Table or radar — the one control that picks the watchlist's format. */
function ViewToggle({ view, onView }: { view: "table" | "radar"; onView: (v: "table" | "radar") => void }) {
    return (
        <div
            role="group"
            aria-label="Watchlist view"
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--surface-recessed)] p-0.5"
        >
            {(["table", "radar"] as const).map((v) => (
                <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => onView(v)}
                    className={`h-7 cursor-pointer rounded-full px-3 font-app-body text-[12.5px] capitalize transition-colors ${
                        view === v
                            ? "bg-[var(--surface-floating)] font-medium text-[var(--ink-primary)] shadow-[0_1px_3px_rgba(0,0,0,0.12)]"
                            : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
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
            })
            .catch(() => {});
    }, []);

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
        el?.scrollIntoView?.({ block: "nearest" }); // ?. — jsdom doesn't implement it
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
            toaster.create({ title: "Couldn't save watchlist", description: e?.message, type: "error" });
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
            toaster.create({ title: "Couldn't delete watchlist", description: e?.message, type: "error" });
        }
    };

    const saveItems = async (items: WatchlistItem[]) => {
        if (!active) return;
        try { replace(await WatchlistService.update(active.id, { items })); }
        catch (e: any) {
            const status = e?.response?.status;
            toaster.create({
                title: "Couldn't update watchlist",
                description: status ? `Server returned ${status}. Try again in a moment.` : "The change wasn't saved. Try again in a moment.",
                type: "error",
            });
        }
    };

    // Drag to reorder — native HTML5 DnD, no dependency. rowsFor() is
    // items.map(), so the render index IS the items index.
    const dragFrom = useRef<number | null>(null);
    const dropAt = (to: number) => {
        const from = dragFrom.current;
        dragFrom.current = null;
        if (from === null || from === to || !active) return;
        const items = [...active.items];
        const [moved] = items.splice(from, 1);
        items.splice(to, 0, moved);
        void saveItems(items);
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
        <section aria-label="Watchlist" className="pb-12">
            {/* Page masthead — same shape as the Runs page's. */}
            {page && (
                <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-4 pt-8">
                    <div className="min-w-0">
                        <h1 className="font-app-body text-[30px] leading-none font-light tracking-tight text-[var(--ink-primary)]">
                            Watchlist
                        </h1>
                    </div>
                    <motion.div whileHover={{ y: -1 }} whileTap={{ scale: 0.97 }} className="shrink-0">
                        {/* The accent pill — the home page's "Run agent"
                            treatment, so a primary action looks like one
                            everywhere instead of a bordered Chakra button. */}
                        <button
                            type="button"
                            onClick={startCreate}
                            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 font-app-body text-[13px] font-medium text-[var(--accent-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--accent-primary)_88%,black)]"
                        >
                            <Plus size={15} aria-hidden="true" /> New watchlist
                        </button>
                    </motion.div>
                </header>
            )}

            {/* Page mode sits the whole list on one card — the shell every
                other page's table lives in. The homepage rail already sits
                in a card, so it stays bare. */}
            <div className={page ? "card-shadow rounded-[8px] bg-[var(--surface-floating)] p-3" : undefined}>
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
                            className="h-8 w-48 max-w-full rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-recessed)] px-2.5 font-[family-name:var(--font-body)] text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-tertiary)]"
                        />
                        <button
                            type="button" onClick={() => void saveName()} disabled={!nameDraft.trim()}
                            className="h-8 shrink-0 rounded-[6px] bg-[var(--surface-raised)] px-3 font-app-body text-[13px] text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-raised-hover)] disabled:cursor-not-allowed disabled:opacity-40"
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
                        <span className="font-app-body text-[13px] font-normal">Loading watchlists…</span>
                    </div>
                ) : (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button" aria-label="Switch watchlist" title="Switch watchlist"
                                className="group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1 text-left transition-colors hover:[background-color:var(--surface-raised-hover)]"
                            >
                                {/* The avatar matches the two lines beside it —
                                    name over count — so the head reads as one
                                    block, not a disc and some text. */}
                                <ListAvatar seed={active?.id || "watchlist"} size={30} />
                                <span className="flex min-w-0 flex-col gap-1">
                                    <span className="truncate text-[15px] leading-tight font-normal text-[var(--ink-primary)]">
                                        {active?.name || "Watchlist"}
                                    </span>
                                    <span className="text-[12.5px] leading-tight font-normal text-[var(--ink-tertiary)]">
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
                                    <span className="shrink-0 font-normal text-[11px] text-[var(--ink-primary)]">{l.items.length}</span>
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

                <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-1 gap-y-2">
                    {/* The format switch sits with the actions — it changes
                        what the rows below render, so it lives on the list. */}
                    {active && rows.length > 0 && <ViewToggle view={view} onView={setView} />}
                    {/* Empty-list nudge — the arrow's head sits right
                        against the + it is pointing at. */}
                    {showFirstHint && (
                        <span className="rel-hint mr-1.5 flex select-none items-center gap-1 whitespace-nowrap">
                            <span className="font-app-body text-[13px] font-normal text-[var(--ink-primary)]">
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

            {loadError && !loading && (
                <p role="alert" className="mt-2 font-app-body text-[13px] text-[var(--signal-negative-text)]">
                    Couldn't load your watchlists. Refresh to retry.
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
                        className="h-9 w-full rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-recessed)] pl-8 pr-2.5 font-[family-name:var(--font-body)] text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-tertiary)]"
                    />
                    {query.trim() !== "" && (
                        <div id="watchlist-stock-listbox" role="listbox" aria-label="Stock results" className="listbox-panel absolute left-0 top-[calc(100%+6px)] z-50 max-h-[280px] w-full overflow-y-auto rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-canvas)] py-1 shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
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
                                return (
                                    <div
                                        key={`${row.symbol}-${row.source || ""}`}
                                        {...dragProps(i)}
                                        className="group rounded-[8px] bg-[var(--surface-recessed)] p-3"
                                    >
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
                                                    className="block truncate font-app-body text-[15px] font-medium text-[var(--ink-primary)] hover:opacity-80"
                                                >
                                                    {row.symbol}
                                                </Link>
                                                <span className="flex items-baseline gap-1.5 whitespace-nowrap font-app-body text-[14px] tabular-nums">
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
                                                onClick={() => void saveItems(active.items.filter((it) => it.symbol !== row.symbol))}
                                                className="ml-auto shrink-0 text-[var(--ink-tertiary)] opacity-0 transition-opacity hover:text-[var(--ink-primary)] focus-visible:opacity-100 group-hover:opacity-100"
                                            >
                                                <X size={16} />
                                            </button>
                                        </div>
                                        <div className="mt-1">
                                            <RadarCell agents={row.agents} agentIcons={agentIcons} />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                    <Tooltip.Provider delayDuration={0}>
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
                                <th scope="col" className="py-2 px-2 text-left font-app-body text-[12.5px] font-normal text-[var(--ink-tertiary)]">Symbol</th>
                                {page && (
                                    <th scope="col" className="py-2 px-2 text-center font-app-body text-[12.5px] font-normal text-[var(--ink-tertiary)]">Chart</th>
                                )}
                                {agentCols.map((a) => (
                                    <th
                                        key={a}
                                        scope="col"
                                        title={a}
                                        className="py-2 px-2 text-left font-app-body text-[12.5px] font-normal text-[var(--ink-tertiary)]"
                                    >
                                        {/* The agent, by its mark and its
                                            name — one agent, one column. */}
                                        <span className="flex items-center gap-2">
                                            <AgentIcon name={a} icon={agentIcons[a]} size={20} />
                                            <span className="min-w-0 truncate text-[15px] font-medium text-[var(--ink-primary)]">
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
                                return (
                                    <tr key={`${row.symbol}-${row.source || ""}`} {...dragProps(i)} className="group transition-colors hover:bg-[var(--surface-recessed)]">
                                        {/* Symbol cell — the whole quote block:
                                            a logo tall enough to sit against
                                            both lines, the ticker over the
                                            price and the day's change in the
                                            instrument's own currency. */}
                                        <th scope="row" className="py-3 px-2 text-left align-middle font-normal">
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
                                                        className="block truncate font-app-body text-[15px] font-medium text-[var(--ink-primary)] hover:opacity-80"
                                                    >
                                                        {row.symbol}
                                                    </Link>
                                                    <span className="flex items-baseline gap-1.5 whitespace-nowrap font-app-body text-[14px] tabular-nums">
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
                                                    onClick={() => void saveItems(active.items.filter((it) => it.symbol !== row.symbol))}
                                                    className="ml-auto shrink-0 text-[var(--ink-tertiary)] opacity-0 transition-opacity hover:text-[var(--ink-primary)] focus-visible:opacity-100 group-hover:opacity-100"
                                                >
                                                    <X size={15} />
                                                </button>
                                            </div>
                                        </th>
                                        {page && (
                                            <td className="py-3 px-2 align-middle">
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
                                                            className="py-3 px-2 align-middle font-app-body text-[13.5px] font-normal text-[var(--ink-tertiary)]"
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
                    </Tooltip.Provider>
                    )}
                </div>
            ) : null}

            </div>

            <ConfirmDialog
                open={confirmDelete}
                title="Delete watchlist?"
                message={active
                    ? `“${active.name}” and its ${active.items.length} stock${active.items.length === 1 ? "" : "s"} will be permanently removed.`
                    : "This watchlist will be permanently removed."}
                onCancel={() => setConfirmDelete(false)}
                onConfirm={() => void removeList()}
            />
        </section>
    );
}

