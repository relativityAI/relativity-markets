import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "motion/react";
import { Radar, type GridLabelProps, type RadarCustomLayerProps } from "@nivo/radar";
import { curveCatmullRomClosed, lineRadial } from "d3-shape";
import { Avatar, Style } from "@dicebear/core";
import discoDefinition from "@dicebear/styles/disco.json";
import { ArrowUpRight, CalendarCheck, CalendarClock, ChartRadar, ChevronDown, CircleExclamationPoint, Loader2, MoreHorizontal, Play, Plus, RotateCw, Search, Star, TableDictionary, X } from "lucide-react";
import { AnalysisService, AgentService, API_BASE, WatchlistBatchService, WatchlistService, runPluginLabel, scheduleLabel, type AgentCardSummary, type CronJobRow, type PluginSummary, type ScheduleSpec, type WatchlistRow, type WatchlistItem } from "@/db";
import { skillLabel, useSkillIndex } from "@/lib/skillLinks";
import { cachedJson } from "@/lib/marketCache";
import { isOngoingStatus } from "@/lib/runStatus";
import { formatSeconds } from "@/utils";
import { FlagLogo, TickerLogo } from "@/lib/sourceLogos";
import { badgeFill, currencyForSource, runIncomplete, verdictBandIndex, verdictInk, verdictPending, verdictStars, verdictTone } from "@/lib/analysisFormat";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import ScheduleDialog from "@/pages/console/ScheduleDialog";
import ScheduleAgentButton from "@/components/schedule/ScheduleAgentButton";
import { DropdownItem } from "@/pages/shared/AnalysisControls";
import ConfirmDialog from "@/components/ConfirmDialog";
import ScrollEdge from "@/components/ScrollEdge";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toaster } from "@/compat/ui";
import { Tooltip } from "radix-ui";
import { FIELD, FIELD_SEARCH } from "@/lib/fields";

/** TradingView-style watchlist table: list switcher + add/options in the
 *  header, one hairline row per symbol (logo, ticker, status dot, tiny chart,
 *  Last/Chg%, verdict badges). Shared by the dashboard rail (`page=false`)
 *  and the full-page /watchlists route. */

/** Shared shell of every header icon button; colour comes per button so the
 *  destructive menu item can stay red without fighting the muted hover. */
const ICON_BTN = "flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors";
const ICON_BTN_MUTED =
    `${ICON_BTN} text-[var(--ink-tertiary)] hover:bg-[var(--surface-recessed)] hover:text-[var(--ink-primary)] focus-visible:text-[var(--ink-primary)]`;

/** Both menus in this panel: same rounded shell and rounded rows. */
const MENU_CLS = "rounded-[12px] [&_[data-slot=dropdown-menu-item]]:rounded-[8px]";

/** The app's card shell — top rule only, no shadow — so the page-mode
 *  card matches the dashboard's. */
const CARD_CLS = "rounded-[8px] border-t border-[var(--hairline)] bg-[var(--surface-floating)]";

/** Row remove control: a fixed 28px box, so the icon sits on the row's
 *  own action edge instead of floating at its glyph's width. */
const ROW_X =
    "ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--ink-tertiary)] opacity-0 transition-opacity hover:[background-color:var(--surface-recessed)] hover:text-[var(--ink-primary)] focus-visible:opacity-100 group-hover:opacity-100";

const disco = new Style(discoDefinition);

/** DiceBear "disco" mark for a list — seeded by list id, so every watchlist
 *  keeps its own randomly generated avatar. Fully round. */
export function ListAvatar({ seed, size = 22 }: { seed: string; size?: number }) {
    const svg = useMemo(
        () => new Avatar(disco, { seed }).toString().replace("<svg ", '<svg width="100%" height="100%" '),
        [seed],
    );
    return (
        <span
            aria-hidden="true"
            className="block shrink-0 overflow-hidden rounded-full bg-white shadow-[inset_0_0_0_1px_var(--hairline)]"
            style={{ width: size, height: size, lineHeight: 0 }}
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
}

/** The watchlist before SQLite kept only symbols under this localStorage key. */
const LEGACY_WATCH_KEY = "relativity.watchlist";
/** Last-switched list — survives reloads, like the heatmap's market key. */
const ACTIVE_KEY = "relativity.watchlist.active";

/** What a brand-new account opens with: three US names, two Indian ones.
 *  `name` is what the row shows until a run brings back its own. */
const DEFAULT_ITEMS: WatchlistItem[] = [
    { symbol: "AAPL", source: "SEC", name: "Apple Inc." },
    { symbol: "MSFT", source: "SEC", name: "Microsoft Corp." },
    { symbol: "NVDA", source: "SEC", name: "NVIDIA Corp." },
    { symbol: "RELIANCE", source: "NSE", name: "Reliance Industries Ltd" },
    { symbol: "TCS", source: "NSE", name: "Tata Consultancy Services Ltd" },
];
/** …and the agents that list starts linked to, so the radar has its
 *  axes before the first click. */
const DEFAULT_AGENTS = ["buffett-agent", "company-valuation-agent", "burry-agent"];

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
    /** The run's own status — a cancelled run keeps its axis and plots
     *  nothing on the shape. */
    status?: string;
    /** The grade is still landing — a finished run that hasn't been scored
     *  yet is on its way, not incomplete. */
    pending?: boolean;
    when: string;
    /** Last run's wall time, compact ("2m 5s"). */
    dur?: string;
    /** Where this agent's last run lives. */
    runId?: string;
    /** The newest run of this agent that actually FINISHED — where the
     *  agent's own link leads while a newer run is still in flight. */
    doneRunId?: string;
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
    /** The card's rating in stars (0…5) — what the rank sorts on. */
    stars: number;
    href: string;
};

type Quote = { pts: string; color: string; last: number | null; pct: number | null };

/** One intraday fetch per symbol (server caches 60s, the module cache rides
 *  the same TTL) — feeds the tiny chart and the Last/Chg% columns from the
 *  same numbers, so they never drift. */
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
            list.map(([symbol, source]) => {
                const url = `${API_BASE}/market/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m&source=${encodeURIComponent(source)}`;
                return cachedJson<Quote>(
                    url,
                    60_000,
                    () =>
                        fetch(url, { cache: "no-store" })
                            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
                            .then((d: { closes?: number[]; previous_close?: number | null }) => {
                                const closes: number[] = d.closes || [];
                                if (closes.length < 2) throw new Error("no points");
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
                                return { pts, color: up ? "#22C55E" : "#EF4444", last, pct } as Quote;
                            }),
                )
                    .then((q): readonly [string, Quote] => [`${symbol}:${source}`, q])
                    .catch(() => null);
            }),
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
    // This stock's newest run for this agent is still in flight: the badge
    // leads to the last run that actually FINISHED (the agent's latest
    // available), while its own "Researching" chip leads to the running one.
    const ongoing = isOngoingStatus(agent.status);
    const dot = ongoing
        ? "var(--accent-primary)"
        : tone === "good"
            ? "var(--signal-positive-text)"
            : tone === "bad"
                ? "var(--signal-negative-text)"
                : tone === "caution"
                    ? "var(--signal-caution-text)"
                    : "var(--ink-tertiary)";
    const ink = verdictInk(agent.verdict) ?? "var(--ink-primary)";
    const href = `/research/${agent.doneRunId || agent.runId}`;
    return (
        // Hover tooltip (Radix — the compat Tooltip is click-triggered):
        // instant, leads with when the last run happened. The badge itself
        // is the link to that run.
        <Tooltip.Root>
            <span className="flex max-w-full shrink-0 flex-col items-start gap-1">
                <Tooltip.Trigger asChild>
                    <Link
                        to={href}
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
                        {/* While it runs there is no verdict to name — the
                            word steps aside for the Researching chip. */}
                        {!ongoing && (
                            <span className="shrink-0 whitespace-nowrap text-body-sm leading-none font-normal" style={{ color: ink }}>
                                {agent.verdict || "Run"}
                            </span>
                        )}
                        {/* The word, then its five stars — the count is the
                            rating, the ink is the band. An unfinished run
                            fills none of them: it has no rating yet. */}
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
                {/* The live one, right beside the stars: its own link to the
                    run in progress — the badge beside it points at the last
                    run that finished. */}
                {ongoing && agent.runId && (
                    <Link
                        to={`/research/${agent.runId}`}
                        data-testid="researching-run"
                        title="Open the run in progress"
                        aria-label={`Researching — open the running ${agent.agent || "agent"} run`}
                        className="flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 py-1 font-app-body text-caption font-medium text-[var(--accent-primary)] transition-colors hover:bg-[var(--surface-raised-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                    >
                        Researching
                        <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    </Link>
                )}
            </span>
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
                    {ongoing ? "Researching…" : `Last run ${agent.when}${agent.dur ? ` · ${agent.dur}` : ""}`}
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
            window.open(`/research/${res.id}`, "_blank", "noreferrer");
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

/** A run that was stopped: its axis stays on the plot, its vertex
 *  doesn't — the shape reads only the verdicts that actually landed. */
const CANCELLED = /^(canceled|cancelled)$/i;
const isLive = (a: Agent) => !CANCELLED.test(String(a.status ?? a.verdict ?? "").trim());

/** One agent's rating in stars — null when the run is cancelled or the
 *  verdict isn't a rating this project knows. An unrated run is not a
 *  middling verdict: it never enters an average. */
const starsOf = (a: Agent) => (isLive(a) ? verdictStars(a.verdict) : null);

/** One agent's verdict as a level (0…1) on the five-band scale. */
const bandLevel = (a: Agent) => ((verdictBandIndex(a.verdict) ?? 3) - 1) / 4;

/** A stock's rating — the mean of the agents that ran AND were rated,
 *  in stars (0…5). The plot's colour, the card's average stars and the
 *  watchlist rank all read this one number, so (2,1) → 1.5 and (3,2) →
 *  2.5 can never come out equal: the unrated are left out entirely. */
export function averageStars(agents: Agent[]): number {
    const stars = agents.map(starsOf).filter((s): s is number => s != null);
    if (!stars.length) return 0;
    return stars.reduce((s, v) => s + v, 0) / stars.length;
}

/** Mean verdict band → the plot's one bright ink: red (poor) through
 *  yellow (mixed) to green (strong), two sRGB segments over the ramp. */
const RAMP = ["#ff1744", "#ffd740", "#00e676"];
export function verdictRamp(mean: number): string {
    const t = Math.min(1, Math.max(0, mean)) * (RAMP.length - 1);
    const i = Math.min(RAMP.length - 2, Math.floor(t));
    const f = t - i;
    const channels = [1, 3, 5].map((p) => {
        const a = parseInt(RAMP[i].slice(p, p + 2), 16);
        const b = parseInt(RAMP[i + 1].slice(p, p + 2), 16);
        return Math.round(a + (b - a) * f).toString(16).padStart(2, "0");
    });
    return `#${channels.join("")}`;
}

/** One radar datum — the axis's name and its verdict level (0…1). */
type RadarDatum = { agent: string; level: number };

/** The plot's own rotation. nivo's grid and labels are drawn at
 *  `rotation + i·angleStep − π/2` in plain (cos, sin) SVG space, while
 *  d3's `lineRadial` — the generator this shape's path rides — measures
 *  the same angle as (sin, −cos), which is exactly that offset away: at
 *  rotation 0 both put axis 0 straight up. So the path, the wedges and
 *  the marks all share ONE angle here (rotation + i·angleStep), and the
 *  x/y shapes convert it with sin/−cos. Reading either convention as the
 *  other spins the plot a quarter turn off its own marks. */
const ROTATION = 0;

/** A sector from the centre out to `r`, spanning ±`half` around `angle`,
 *  with every corner filleted — the two where the arc meets a radius open
 *  at 90° (a circle is perpendicular to its own radius), the one at the
 *  centre at 2·half — so the wedge reads as one soft shape instead of
 *  three spikes. Angles ride d3's radial convention (x = r·sin,
 *  y = −r·cos), the same one the polygon's lineRadial draws in. */
function wedgePath(angle: number, r: number, half: number, round = 6): string {
    // One axis: start and end coincide, so the arc is drawn as a circle.
    if (half >= Math.PI - 1e-6) {
        return `M ${-r},0 A ${r},${r} 0 1 0 ${r},0 A ${r},${r} 0 1 0 ${-r},0 Z`;
    }
    // A fillet can never eat more of an edge than the edge has.
    const rc = Math.min(round, r / 2, half * r);
    const t1 = angle - half;
    const t2 = angle + half;
    // The two radii as unit directions out of the centre…
    const d1 = { x: Math.sin(t1), y: -Math.cos(t1) };
    const d2 = { x: Math.sin(t2), y: -Math.cos(t2) };
    // …and the outer arc's tangent where it meets each of them.
    const e1 = { x: Math.cos(t1), y: Math.sin(t1) };
    const e2 = { x: Math.cos(t2), y: Math.sin(t2) };
    // Outer fillet: tangent to the radius AND to the arc, so it sits rc
    // inside both — its centre is rc off the radius and r − rc from the
    // middle, and the arc touch-point is just that centre pushed back out
    // to r.
    const rho = Math.sqrt(Math.max(0, (r - rc) ** 2 - rc * rc));
    const f1 = { x: d1.x * rho + e1.x * rc, y: d1.y * rho + e1.y * rc };
    const f2 = { x: d2.x * rho - e2.x * rc, y: d2.y * rho - e2.y * rc };
    const out1 = { x: (f1.x / (r - rc)) * r, y: (f1.y / (r - rc)) * r };
    const out2 = { x: (f2.x / (r - rc)) * r, y: (f2.y / (r - rc)) * r };
    // Centre fillet: rc off both radii, so it meets each at rc/tan(half).
    const leg = rc / Math.tan(half);
    const s1 = { x: d1.x * leg, y: d1.y * leg };
    const s2 = { x: d2.x * leg, y: d2.y * leg };
    const p = (v: { x: number; y: number }) => `${v.x},${v.y}`;
    // At two axes the centre "corner" is a straight diameter — no fillet.
    const close = 2 * half < Math.PI - 1e-3 ? `A ${rc},${rc} 0 0 0 ${p(s1)}` : `L ${p(s1)}`;
    return [
        `M ${p(s1)}`,
        `L ${p({ x: d1.x * rho, y: d1.y * rho })}`,
        `A ${rc},${rc} 0 0 1 ${p(out1)}`,
        `A ${r},${r} 0 0 1 ${p(out2)}`,
        `A ${rc},${rc} 0 0 1 ${p({ x: d2.x * rho, y: d2.y * rho })}`,
        `L ${p(s2)}`,
        close,
        `Z`,
    ].join(" ");
}

/** The radar view's plot — nivo's radar, one axis per agent that ran on
 *  this symbol and never a padded one, so a single agent is a single
 *  variable. The verdict's band (1 worst … 5 best) sets that axis's level
 *  and the area is tinted bright from the row's MEAN band — red through
 *  yellow to green — so a stock reads good or bad before any hover. Each
 *  axis wears its agent's mark with the five verdict stars under it; a
 *  cancelled run keeps its mark and stars but contributes no vertex. The
 *  names sit hidden until the plot (or a mark) is hovered; hovering a
 *  slice names the verdict, which is the whole reason to hover. */
export function RadarCell({
    agents,
    agentIcons,
    watchAgents = [],
    onRun,
    onRerun,
}: {
    agents: Agent[];
    agentIcons: Record<string, string>;
    /** The list's Watchlist agents — the ONLY axes this plot draws. An
     *  agent linked to the list but never run on this symbol still gets
     *  its axis: the mark, five empty stars and a Run button under them. */
    watchAgents?: string[];
    /** Start this agent on this stock — the axis's Run button. */
    onRun?: (agentName: string) => void;
    /** Re-fire this stock × agent — the rerun icon that rides the mark. */
    onRerun?: (agentName: string) => void | Promise<void>;
}) {
    const clipId = useId().replace(/[^A-Za-z0-9]/g, "");
    const navigate = useNavigate();
    /** Which mark is re-firing, so a double hover can't queue it twice. */
    const [rerunBusy, setRerunBusy] = useState<string | null>(null);
    const nameOf = (a: Agent) => a.agent || "Knowledge";
    /** The watchlist's own agents, deduped and capped — the axes. Empty
     *  (no agents linked yet) falls back to whatever actually ran, so an
     *  unlinked list still reads as a plot instead of a blank card. */
    const linked = watchAgents.filter((n, i) => watchAgents.indexOf(n) === i).slice(0, 8);
    /** The runs that count: newest per agent, and only for the linked
     *  ones — an agent outside the Watchlist agents is never drawn. */
    const real = agents
        .slice(0, 8)
        .filter((a) => !linked.length || linked.includes(nameOf(a)));
    const byName = new Map(real.map((a) => [nameOf(a), a]));
    /** One axis per watchlist agent, in the list's own order. */
    const axisNames = (linked.length ? linked : real.map(nameOf)).slice(0, 8);
    /** Fire the rerun once, for this axis only. */
    const fireRerun = async (name: string) => {
        if (!onRerun || rerunBusy) return;
        setRerunBusy(name);
        try { await onRerun(name); } finally { setRerunBusy(null); }
    };
    const [boxRef, chartWidth] = useBoxWidth<HTMLSpanElement>();
    /* The box hugs the plot: exactly the radius plus the ring the agent
       marks wear around it (28px out for the mark, 76px above and 72px
       below for the name that appears on hover). A fixed 320px box left a
       tall empty margin under a small radius on a narrow card — this
       height follows the width instead, capped so one card can’t tower
       over its row. */
    const inner = Math.min(Math.max(chartWidth - 112, 140), 340);
    const chartH = inner + 160;
    if (!axisNames.length) {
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

    const data = axisNames.map((name) => {
        const hit = byName.get(name);
        return { agent: name, level: hit ? bandLevel(hit) : 0 };
    });
    const verdictOf = (name: string) => byName.get(name)?.verdict || "no verdict";
    /** A cancelled OR unrated run (running, pending, an unknown status)
     *  keeps its axis — mark and stars stay on the plot — but it
     *  contributes no vertex, so the shape only reads the verdicts that
     *  actually landed as a rating. An agent that never ran on this
     *  symbol is not live either: its axis carries the mark and an empty
     *  set of stars, never a vertex. */
    const live = axisNames.map((name) => {
        const hit = byName.get(name);
        return hit ? starsOf(hit) != null : false;
    });
    /** The stock's own score: the mean verdict band in stars, and the one
     *  bright ink the plot, those stars and the rank all share — red
     *  (poor) → yellow (mixed) → green (strong). */
    const avg = averageStars(real);
    const rated = real.some((a) => starsOf(a) != null);
    /** How many axes actually carry a rating. Fewer than three cannot
     *  make a polygon worth reading — one plots nothing, two plots a
     *  degenerate loop — so those cases draw something else. */
    const ratedCount = live.filter(Boolean).length;
    /** Under three rated axes: a wedge per agent instead of a polygon —
     *  one disc for a single agent, two opposing wedges for a pair. */
    const wedgeMode = ratedCount < 3;
    const hue = verdictRamp(avg / 5);
    const label = data.map((d) => `${d.agent}: ${verdictOf(d.agent)}`).join(" · ");

    const SliceTooltip = ({ index, data: pts }: {
        index: string | number;
        data: readonly { color: string; id: string; value: number; formattedValue: string }[];
    }) => {
        const name = String(index);
        const verdict = verdictOf(name);
        const icon = agentIcons[name];
        const filled = verdictStars(verdict);
        // The band's own ink — bright enough to hold on the near-black
        // tooltip in both themes, so good reads green and poor reads red.
        const ink = badgeFill(verdict);
        /* Three lines, each its own weight: who — the mark and the name;
           what — the verdict at a size you read without leaning in; how
           much — the same five stars the rest of the app shows. */
        return (
            <div
                style={{
                    background: "var(--surface-inverse)",
                    color: "var(--ink-inverse-primary)",
                    padding: "8px 10px",
                    borderRadius: 6,
                    minWidth: 138,
                    lineHeight: 1.2,
                }}
            >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {icon ? (
                        <img src={icon} alt="" width={16} height={16} style={{ borderRadius: "50%", flexShrink: 0 }} />
                    ) : (
                        <span
                            style={{
                                width: 16, height: 16, borderRadius: "50%", flexShrink: 0,
                                background: "rgba(255,255,255,0.14)", display: "inline-flex",
                                alignItems: "center", justifyContent: "center",
                                fontSize: 10, fontWeight: 600,
                            }}
                            aria-hidden="true"
                        >
                            {name.charAt(0).toUpperCase()}
                        </span>
                    )}
                    <span style={{ fontSize: 12.5, opacity: 0.85, whiteSpace: "nowrap" }}>{name}</span>
                </div>
                <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: ink, letterSpacing: "-0.01em" }}>
                    {verdict}
                </div>
                <div style={{ display: "flex", gap: 3, marginTop: 6, color: ink }}>
                    {[1, 2, 3, 4, 5].map((s) => {
                        const on = filled != null && s <= filled;
                        return (
                            <Star
                                key={s}
                                size={14}
                                strokeWidth={1.5}
                                fill={on ? "currentColor" : "none"}
                                opacity={on ? 1 : 0.45}
                                aria-hidden="true"
                            />
                        );
                    })}
                </div>
                {/* The level rides along as fine print, never as the headline. */}
                <div style={{ fontSize: 11, opacity: 0.55, marginTop: 5, fontVariantNumeric: "tabular-nums" }}>
                    {pts[0]?.formattedValue}
                </div>
            </div>
        );
    };

    /** The shape itself. nivo's own polygon layer would draw every axis,
     *  so the cancelled ones are dropped here and the curve is smoothed
     *  (catmull-rom, closed) through what's left — the vertex dots are
     *  gone too: the verdict reads as the stars under each mark. With
     *  fewer than three rated axes there is no polygon to draw, so each
     *  verdict becomes its own wedge from the centre, capped with a dot
     *  at its level: a gauge, not a broken loop. */
    const PlotLayer = ({ data: series, radiusScale, angleStep, centerX, centerY }: RadarCustomLayerProps<RadarDatum>) => {
        const pts = series
            .map((d, i) => ({ a: ROTATION + i * angleStep, r: radiusScale(d.level), ok: live[i] }))
            .filter((p) => p.ok);
        if (wedgeMode) {
            const half = angleStep / 2;
            return (
                <g transform={`translate(${centerX},${centerY})`}>
                    {pts.map((p, i) => (
                        <g key={i}>
                            <path
                                d={wedgePath(p.a, p.r, half)}
                                fill={hue}
                                fillOpacity={0.28}
                                stroke={hue}
                                strokeWidth={2}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                            />
                            <circle
                                cx={Math.sin(p.a) * p.r}
                                cy={-Math.cos(p.a) * p.r}
                                r={4}
                                fill={hue}
                            />
                        </g>
                    ))}
                </g>
            );
        }
        const shape =
            pts.length > 1
                ? lineRadial<{ a: number; r: number }>()
                      .angle((d) => d.a)
                      .radius((d) => d.r)
                      .curve(curveCatmullRomClosed)(pts.map((p) => ({ a: p.a, r: p.r })))
                : null;
        return (
            <g transform={`translate(${centerX},${centerY})`}>
                {shape && <path d={shape} fill={hue} fillOpacity={0.28} stroke={hue} strokeWidth={2} />}
            </g>
        );
    };

    return (
        /* The axis names are named by their OWN mark's hover (plain CSS in
           index.css) — the shape reads first, the words arrive on demand,
           one at a time. Named, so the card's own `group` (which reveals
           its remove button) doesn't leak the names out. */
        <span ref={boxRef} className="block w-full min-w-0">
            {/* The stock's own score over the shape: the mean verdict
                band as the same five stars, inked in the plot's colour —
                the number and the shape read as one thing. */}
            {rated && (
                <span className="mb-1.5 flex items-center gap-1.5">
                    <VerdictStars value={avg} ink={hue} size={13} />
                    <span className="font-app-body text-caption tabular-nums text-[var(--ink-tertiary)]">
                        {avg.toFixed(1)}/5
                    </span>
                </span>
            )}
            <Radar
                width={chartWidth}
                height={chartH}
                data={data}
                keys={["level"]}
                indexBy="agent"
                maxValue={1}
                /* The shape's angles are read off this same rotation. */
                rotation={ROTATION}
                /* The label ring sits 28px outside the outer grid line —
                    clear of it, so the 48px marks never land on a ring. */
                margin={{ top: 76, right: 56, bottom: 84, left: 56 }}
                gridLevels={4}
                gridShape="circular"
                gridLabelOffset={28}
                /* The polygon is this chart's own layer: nivo's would draw
                   every axis, cancelled or not, and straight at that. */
                layers={["grid", PlotLayer, "slices"]}
                colors={[hue]}
                isInteractive
                animate={false}
                theme={{ grid: { line: { stroke: "var(--hairline)" } } }}
                sliceTooltip={SliceTooltip}
                role="img"
                ariaLabel={`Radar of agent verdicts — ${label}`}
                /* The agent, at the head of its own axis: its mark in a
                   hairline disc with the five verdict stars under it, its
                   name on the outward side — revealed on hover. */
                gridLabel={({ id, x, y }: GridLabelProps) => {
                    const name = String(id);
                    const icon = agentIcons[name];
                    const hit = byName.get(name);
                    /** Linked to the list but never run on this symbol:
                     *  the mark and empty stars, plus a Run button. */
                    const missing = !hit;
                    // Clicking the AGENT opens the newest run that actually
                    // finished — while a newer one is still in flight, its
                    // own spinner (beside the stars) opens that one instead.
                    const latest = hit?.doneRunId || hit?.runId;
                    const href = latest ? `/research/${encodeURIComponent(latest)}` : undefined;
                    const liveHref = hit?.runId ? `/research/${encodeURIComponent(hit.runId)}` : undefined;
                    // In flight — even before its run id comes back from
                    // the server, so the spinner lands on the same press
                    // as the click that started it.
                    const researching = isOngoingStatus(hit?.status);
                    const key = `${clipId}${name.replace(/[^A-Za-z0-9]/g, "")}`;
                    const verdict = verdictOf(name);
                    const filled = verdictStars(verdict);
                    const starInk = verdictInk(verdict) ?? "var(--ink-tertiary)";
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
                    // plot — and clear of the stars everywhere else. A
                    // researching row sits under the stars, so a lower
                    // axis's name steps down past it.
                    const up = y < -Math.abs(x) * 0.4;
                    // A not-yet-run agent wears its Run button where a
                    // lower axis would put its name, so the name steps
                    // past it.
                    const nameY = up ? -32 : missing ? 72 : researching ? 70 : 48;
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
                                page, on a plain hairline: the verdict is
                                the five stars under it, the same five every
                                other surface shows. */}
                            <circle
                                r={24}
                                fill="var(--surface-raised)"
                                stroke="var(--hairline)"
                                strokeWidth={1.5}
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
                            {/* The verdict as the five stars the rest of
                                the app shows — always on, right under the
                                mark, the rating filling them. */}
                            {[1, 2, 3, 4, 5].map((s) => {
                                const on = filled != null && s <= filled;
                                return (
                                    <Star
                                        key={s}
                                        x={-24.5 + (s - 1) * 10}
                                        y={29}
                                        size={9}
                                        strokeWidth={1.75}
                                        absoluteStrokeWidth
                                        fill={on ? "currentColor" : "none"}
                                        opacity={on ? 1 : 0.35}
                                        style={{ color: starInk }}
                                        aria-hidden
                                    />
                                );
                            })}
                            {/* A run that never happened on this symbol:
                                the button, right under the mark and its
                                five empty stars — one agent, one run, no
                                hunting for it in a menu. */}
                            {missing && (
                                <g
                                    className="cursor-pointer"
                                    role="button"
                                    aria-label={`Run ${name} on this symbol`}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onRun?.(name);
                                    }}
                                    style={{ pointerEvents: onRun ? "all" : "none" }}
                                >
                                    <title>{`Run ${name}`}</title>
                                    {/* The mark's own size, not a pill: a
                                        50×18 chip, the alert mark at its
                                        left, the word optically centered
                                        in what's left of it. */}
                                    <rect x={-25} y={42} width={50} height={18} rx={5} fill="var(--surface-raised)" stroke="var(--hairline)" strokeWidth={1} />
                                    <CircleExclamationPoint
                                        x={-17}
                                        y={45}
                                        size={12}
                                        strokeWidth={2}
                                        color="var(--ink-tertiary)"
                                    />
                                    {/* Inline style, not the attribute: a
                                        stylesheet beats a presentation
                                        attribute, and an inherited/16px
                                        default here pushed the word into
                                        the chip's top edge. Baseline at
                                        the box's centre + 0.35em is the
                                        optical centre for any size. */}
                                    <text
                                        x={7.5}
                                        y={51}
                                        dy="0.35em"
                                        textAnchor="middle"
                                        fontSize={9}
                                        style={{ fontSize: 9, fontWeight: 600 }}
                                        fill="var(--ink-primary)"
                                    >
                                        Run
                                    </text>
                                </g>
                            )}
                            {/* A run that DID happen: its own rerun icon,
                                riding the mark's shoulder and revealed by
                                hovering THIS axis — one stock, one agent,
                                fired again on the same settings. */}
                            {!missing && (
                                <g
                                    data-rerun=""
                                    className="cursor-pointer"
                                    role="button"
                                    aria-label={`Rerun ${name} on this symbol`}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        void fireRerun(name);
                                    }}
                                >
                                    <title>{rerunBusy === name ? "Starting a new run…" : `Rerun ${name}`}</title>
                                    <circle
                                        cx={22}
                                        cy={-22}
                                        r={11}
                                        fill="var(--surface-raised)"
                                        stroke="var(--hairline)"
                                        strokeWidth={1.5}
                                    />
                                    <RotateCw
                                        x={14}
                                        y={-30}
                                        size={16}
                                        strokeWidth={2}
                                        color={rerunBusy === name ? "var(--accent-primary)" : "var(--ink-primary)"}
                                    />
                                </g>
                            )}
                            {/* Still in flight: "Researching" with its
                                spinner sits on its OWN line under the
                                stars (which fill none — no rating yet).
                                The label is the target: a generous
                                invisible disc under it, so the click
                                always lands — it opens the running run,
                                while a click on the agent itself opens
                                the last finished one. */}
                            {researching && (() => {
                                // One badge, centred under the mark: the
                                // spinner and its word ride the same chip
                                // the Run button wears (same y, radius,
                                // fill and hairline), so an axis reads the
                                // same whether it's waiting or already ran.
                                const BW = 78;
                                const BH = 16;
                                const BY = 42;
                                const cy = BY + BH / 2;
                                return (
                                    <g
                                        className={liveHref ? "cursor-pointer" : undefined}
                                        role={liveHref ? "link" : undefined}
                                        aria-label={liveHref ? "Researching — open the run in progress" : undefined}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            if (liveHref) navigate(liveHref);
                                        }}
                                        style={{ pointerEvents: liveHref ? "all" : "none" }}
                                    >
                                        <title>Researching — open the run in progress</title>
                                        <rect
                                            x={-BW / 2}
                                            y={BY}
                                            width={BW}
                                            height={BH}
                                            rx={5}
                                            fill="var(--surface-raised)"
                                            stroke="var(--hairline)"
                                            strokeWidth={1}
                                        />
                                        <g
                                            className="animate-spin"
                                            style={{ transformBox: "fill-box", transformOrigin: "center" }}
                                        >
                                            <circle
                                                cx={-28}
                                                cy={cy}
                                                r={4.5}
                                                fill="none"
                                                stroke="var(--accent-primary)"
                                                strokeWidth={2}
                                                strokeLinecap="round"
                                                strokeDasharray="18 10"
                                            />
                                        </g>
                                        <text
                                            x={7}
                                            y={cy}
                                            dy="0.35em"
                                            textAnchor="middle"
                                            fontSize={9}
                                            style={{ fontSize: 9, fontWeight: 600 }}
                                            fill="var(--ink-primary)"
                                        >
                                            Researching
                                        </text>
                                    </g>
                                );
                            })()}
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

/** Table or radar — the one control that picks a list's format, by icon:
 *  a dictionary table over a radar chart. Shared with the stock page's
 *  agent runs rail. Icon-only, so each state keeps its word as the
 *  accessible name (and the hover title). */
const VIEW_ICON = { table: TableDictionary, radar: ChartRadar } as const;
const VIEW_LABEL = { table: "Table", radar: "Radar" } as const;

export function ViewToggle({ view, onView, label = "Watchlist view" }: {
    view: "table" | "radar";
    onView: (v: "table" | "radar") => void;
    label?: string;
}) {
    return (
        <div
            role="group"
            aria-label={`${label} — Table Radar`}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-[8px] bg-[var(--surface-recessed)] p-0.5"
        >
            {(["table", "radar"] as const).map((v) => {
                const Icon = VIEW_ICON[v];
                const on = view === v;
                return (
                    <button
                        key={v}
                        type="button"
                        aria-pressed={on}
                        aria-label={VIEW_LABEL[v]}
                        title={VIEW_LABEL[v]}
                        onClick={() => onView(v)}
                        className={`flex size-7 cursor-pointer items-center justify-center rounded-[6px] transition-colors focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-primary)] ${
                            on
                                ? "bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-[inset_0_0_0_1px_var(--hairline)]"
                                : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] hover:[background-color:var(--surface-raised-hover)]"
                        }`}
                    >
                        <Icon size={16} aria-hidden="true" />
                    </button>
                );
            })}
        </div>
    );
}

/** Stock-search result row (shared with the navbar's picker shape). */
type StockRow = { ticker?: string; SYMBOL?: string; name?: string; NAME?: string; source?: string };

/** `reorder` (home rail only): ↑/↓ in the icon row move this card in the
 *  dashboard's stack — `up`/`down` disable the dead direction. */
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
    /** Agents linked to the active list — what "Run all agents" fans out over. */
    const [linkedAgents, setLinkedAgents] = useState<AgentCardSummary[]>([]);
    /** Every card the user owns — the pool the link menu offers. */
    const [allAgents, setAllAgents] = useState<AgentCardSummary[]>([]);
    const [runAllBusy, setRunAllBusy] = useState(false);
    /** Runs this panel fired, keyed `${symbol}:${agent}` — the axis swaps
     *  its Run button for a spinner on the press itself, before any
     *  round trip, and retires the entry once the real run lands. */
    const [started, setStarted] = useState<Record<string, { runId?: string }>>({});
    /** The schedule popup — the same one the workspace's Schedule tab opens. */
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
        WatchlistBatchService.agents(activeId)
            .then((a) => { if (alive) setLinkedAgents(a); })
            .catch(() => {});
        return () => { alive = false; };
    }, [activeId]);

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
                if (!rows.length) {
                    const seeded = await WatchlistService.create("My Watchlist", DEFAULT_ITEMS);
                    // Linked before first paint — the radar draws only the
                    // list's own agents, so a new account sees its axes.
                    await Promise.allSettled(DEFAULT_AGENTS.map((agentId) => WatchlistBatchService.linkAgent(seeded.id, agentId)));
                    rows = [seeded];
                }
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
        } catch (e) { agentErr(e, "Couldn’t start the batch"); }
        finally { setRunAllBusy(false); }
    };

    /** One agent, one stock: start it fresh — the radar axis's Run button
     *  for a linked agent this symbol has never run. */
    const runOnStock = async (row: RowData, agentName: string) => {
        const card = linkedAgents.find((a) => a.name === agentName);
        if (!card) return;
        const key = `${row.symbol}:${agentName}`;
        // The axis turns over on the PRESS: the Run button is gone and the
        // spinner is up before the request even resolves — no waiting on
        // a refetch the page never makes.
        setStarted((prev) => ({ ...prev, [key]: {} }));
        try {
            const res = await AnalysisService.runAnalysis({
                symbol: row.symbol,
                source: String(row.source || "SEC").toUpperCase(),
                share_name: row.name,
                agent_id: card.id,
            });
            // …and now the axis can link to the run it just started.
            setStarted((prev) => ({ ...prev, [key]: { runId: res.id } }));
            toaster.create({
                title: "Run started",
                description: `${row.symbol} · ${agentName}`,
                type: "success",
            });
        } catch (e) {
            // Nothing started: give the button back.
            setStarted((prev) => {
                const next = { ...prev };
                delete next[key];
                return next;
            });
            agentErr(e, "Couldn’t start the run");
        }
    };

    /** The mark's hover rerun: re-fire this stock × agent's own run —
     *  same plugins, skills and model as the run that's already there. */
    const rerunOnStock = async (row: RowData, agentName: string) => {
        const hit = row.agents.find((a) => (a.agent || "Knowledge") === agentName);
        try {
            if (hit?.runId) {
                await AnalysisService.rerunAnalysis(hit.runId);
            } else {
                await runOnStock(row, agentName);
                return;
            }
            toaster.create({
                title: "Run started",
                description: `${row.symbol} · ${agentName}`,
                type: "success",
            });
        } catch (e) { agentErr(e, "Couldn’t start the run"); }
    };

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
        /** The run's own agent leads: a column and a radar axis are one
         *  agent, not the list of skills it happened to run with. */
        const labelOf = (r: any) =>
            r.agent_name
            || r.agent
            || skillLabel(
                Array.isArray(r.skill_ids) ? r.skill_ids.map(String) : [],
                skillIdx,
                runPluginLabel(r.plugin_ids, plugins, null) || "Knowledge",
            );
        /** Newest run per agent that actually FINISHED — the agent's own
         *  link leads there while a newer one is still researching. */
        const doneByAgent = new Map<string, string>();
        for (const r of rs) {
            if (isOngoingStatus(r.status)) continue;
            const a = labelOf(r);
            if (!doneByAgent.has(a)) doneByAgent.set(a, r.id || r.analysis_id || "");
        }
        const agents: Agent[] = [];
        const seen = new Set<string>();
        for (const r of rs) {
            const a = labelOf(r);
            if (seen.has(a)) continue;
            seen.add(a);
            agents.push({
                agent: a,
                verdict: r.verdict || r.status,
                status: r.status ?? undefined,
                pending: verdictPending(r),
                when: timeAgo(r.created_at),
                dur: typeof r.duration === "number" && r.duration > 0 ? formatSeconds(Math.round(r.duration)) : undefined,
                runId: r.id || r.analysis_id,
                doneRunId: doneByAgent.get(a) || undefined,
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
            stars: averageStars(agents),
            // Ticker/logo always land on the stock page; the run lives behind
            // the verdict badge.
            href: `/stock/${encodeURIComponent(item.symbol)}?source=${encodeURIComponent(item.source || "")}`,
        };
    });

    const rows = active ? rowsFor(active) : [];
    /** The list's Watchlist agents, by name — the radar draws these and
     *  only these, one axis each. */
    const watchNames = linkedAgents.map((a) => a.name);

    /** A row's agents plus the run this panel just fired for it: the
     *  axis is live from the first press, no refetch required. */
    const withStarted = (row: RowData): Agent[] => {
        const prefix = `${row.symbol}:`;
        const extra: Agent[] = [];
        for (const [k, v] of Object.entries(started)) {
            if (!k.startsWith(prefix)) continue;
            const name = k.slice(prefix.length);
            if (row.agents.some((a) => (a.agent || "Knowledge") === name)) continue;
            extra.push({
                agent: name,
                verdict: "Researching",
                status: "RUNNING",
                when: "just now",
                runId: v.runId,
            });
        }
        return extra.length ? [...row.agents, ...extra] : row.agents;
    };

    /** The real run has landed in the parent's list — the optimistic
     *  entry has done its job and retires itself. Returning `prev`
     *  unchanged keeps this effect from looping on rows' fresh identity. */
    useEffect(() => {
        setStarted((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const k of Object.keys(prev)) {
                const i = k.indexOf(":");
                const row = rows.find((r) => r.symbol === k.slice(0, i));
                if (row?.agents.some((a) => (a.agent || "Knowledge") === k.slice(i + 1))) {
                    delete next[k];
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [rows]);

    /** Runs otherwise only arrive on a page load — so while one of ours
     *  is in flight, ask the page for them again until it has it. */
    const startedCount = Object.keys(started).length;
    useEffect(() => {
        if (!startedCount) return;
        const poke = () => window.dispatchEvent(new Event("runs-changed"));
        const timer = setInterval(poke, 4000);
        return () => clearInterval(timer);
    }, [startedCount]);
    /** Every run this list shows — one per stock × agent, the latest for
     *  that pair. The banner's denominator is this, so "x/y" always counts
     *  the cells a reader can see. */
    const listRuns = rows.flatMap((r) => r.agents);
    /** Runs whose rerun already fired: the notice steps aside the moment the
     *  recovery starts, and only comes back if a NEW run fails again. */
    const [dismissed, setDismissed] = useState<Set<string>>(new Set());
    const cellKey = (a: Agent) => a.runId || `${a.agent}:${a.createdAt || ""}`;
    /** …and the ones that never reached a verdict: failed, stopped midway,
     *  or settled with nothing written. Still-running runs don't count —
     *  they're on their way, not incomplete — and neither do runs the user
     *  cancelled by hand: a cancel is a decision, not a shortfall. */
    const incompleteRuns = listRuns.filter(
        (a) =>
            !a.pending &&
            !dismissed.has(cellKey(a)) &&
            runIncomplete({ status: a.status ?? a.verdict, verdict: a.verdict }),
    );
    /** Rerun only the runs that fell short — one fresh run each, same
     *  settings, so a partial batch is repaired instead of re-fanned. */
    const [rerunBusy, setRerunBusy] = useState(false);
    const rerunIncomplete = async () => {
        if (rerunBusy || !incompleteRuns.length) return;
        const batch = incompleteRuns;
        setRerunBusy(true);
        try {
            const jobs = batch
                .map((a) => a.runId)
                .filter((x): x is string => !!x)
                .map((x) => AnalysisService.rerunAnalysis(x));
            await Promise.all(jobs);
            // The recovery is under way: clear the notice now. If any of the
            // fresh runs dies too, it carries its own run id and brings it back.
            setDismissed((prev) => {
                const next = new Set(prev);
                for (const a of batch) next.add(cellKey(a));
                return next;
            });
            toaster.create({
                title: "Rerun started",
                description: `${jobs.length} incomplete run${jobs.length === 1 ? "" : "s"} queued again`,
                type: "success",
            });
        } catch (e) { agentErr(e, "Couldn’t rerun the incomplete runs"); }
        finally { setRerunBusy(false); }
    };
    // One column per agent that actually ran on THIS list's symbols — never
    // the whole plugin library, and never an agent the list doesn't watch:
    // the table shows the Watchlist agents, in the list's own order. An
    // unlinked list falls back to whatever actually ran, exactly as the
    // radar does — otherwise a list with no linked agents loses every
    // verdict column and the table reads as symbol/price only.
    const ran = Array.from(new Set(rows.flatMap((r) => r.agents.map((a) => a.agent || "Knowledge"))));
    const agentColumns = watchNames.length ? watchNames.filter((n) => ran.includes(n)) : ran;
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
        // One provider for every hover readout in the panel — verdict badges.
        <Tooltip.Provider delayDuration={150}>
        <section aria-label="Watchlist" className="pb-12">
            {/* Page masthead — same shape as the Runs page's. */}
            {page && (
                <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-4 pt-8">
                    <div className="min-w-0">
                        <h1 className="font-[family-name:var(--font-body)] text-[32px] leading-tight font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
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
                other page's table lives in. The dashboard rail already sits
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
                            className={`${FIELD} h-8 w-48 max-w-full font-app-body`}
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
                                    <span className="truncate text-title leading-tight font-normal text-[var(--ink-primary)]">
                                        {active?.name || "Watchlist"}
                                    </span>
                                    {" "}
                                    <span className="text-label leading-tight font-normal tabular-nums text-[var(--ink-tertiary)]">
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
                                    <span className="shrink-0 font-normal text-caption tabular-nums text-[var(--ink-primary)]">{l.items.length}</span>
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
                    edge (20px in), so the header and every row end together.
                    Two groups a comfortable step apart: what the list DOES
                    (format, run, schedule) and what the list IS (add, open,
                    options) — the row reads as two decisions instead of six
                    controls in a line. */}
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 pr-2">
                    <div className="flex shrink-0 items-center gap-1.5">
                        {/* The format switch sits with the actions — it changes
                            what the rows below render, so it lives on the list.
                            Run all and Schedule moved up to the Watchlist
                            agents strip, next to the agents they act on. */}
                        {active && rows.length > 0 && <ViewToggle view={view} onView={setView} />}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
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
                        {/* Roster link/unlink rides with the rarer list
                            actions — the roster row's own + opens the
                            schedule popup instead. */}
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    type="button" aria-label="More options" title="More options"
                                    className={ICON_BTN_MUTED}
                                >
                                    <MoreHorizontal size={16} />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className={`min-w-[180px] ${MENU_CLS}`}>
                                {active && (linkedAgents.length > 0 || allAgents.length > 0) && (
                                    <>
                                        <div className="px-2.5 pt-1.5 pb-1 font-app-body text-caption text-[var(--ink-tertiary)]">
                                            Agents · {linkedAgents.length} linked
                                        </div>
                                        {linkedAgents.length === 0 && (
                                            <div className="px-2.5 pb-1.5 font-app-body text-label text-[var(--ink-tertiary)]">
                                                None linked yet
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
                                                <div className="mt-1 border-t border-[var(--hairline)] px-2.5 py-1.5 font-app-body text-caption text-[var(--ink-tertiary)]">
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
                                        <div className="my-1 h-px bg-[var(--hairline)]" />
                                    </>
                                )}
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
            </div>

            {/* Watchlist agents — the list's own row, shaped like the
                header's: who runs on the left (one mark each), the two
                things you do with them on the right edge the header's
                controls end on. One row, so the strip adds a line rather
                than a band. The `pf` scope hands the buttons the portfolio
                page's own tokens, so Run all IS the "+ Add trade" button —
                same font, same 28px, same fill. The Schedule tab owns the
                detail; this is the glance. The two type sizes are the
                switcher's name over the section's own label. */}
            {active && (
                <div className="pf mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2" data-testid="watchlist-agents">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                        <h2 className="font-app-body text-body-lg leading-[1.3] font-medium text-[var(--ink-primary)]">
                            Watchlist agents
                        </h2>
                        <div className="flex flex-wrap items-center gap-1.5">
                        {linkedAgents.map((a) => (
                            <Link
                                key={a.id}
                                to={`/workspace/agents/${encodeURIComponent(a.id)}`}
                                title={`${a.name} — open agent`}
                                aria-label={`${a.name} — open agent`}
                                className="rounded-[6px] p-0.5 transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            >
                                <AgentIcon name={a.name} icon={a.icon} size={22} />
                            </Link>
                        ))}
                        {linkedAgents.length === 0 && (
                            <span className="font-app-body text-label font-normal text-[var(--ink-tertiary)]">
                                No agents linked yet
                            </span>
                        )}
                        {/* Select/deselect — every agent in the pool, a check
                            on the ones this list runs. Same shell as the
                            other menus; it stays open so a whole set can be
                            toggled in one pass. */}
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    type="button"
                                    aria-label="Select watchlist agents"
                                    title="Select watchlist agents"
                                    className="ml-0.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] border border-dashed border-[var(--hairline)] text-[var(--ink-tertiary)] transition-colors hover:border-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                >
                                    <Plus size={14} aria-hidden="true" />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start" className={`min-w-[220px] ${MENU_CLS}`}>
                                <DropdownMenuLabel className="font-app-body text-caption font-normal text-[var(--ink-tertiary)]">
                                    Watchlist agents · {linkedAgents.length} of {allAgents.length}
                                </DropdownMenuLabel>
                                {allAgents.length === 0 && (
                                    <div className="px-2.5 pb-1.5 font-app-body text-label font-normal text-[var(--ink-tertiary)]">
                                        No agents yet
                                    </div>
                                )}
                                {allAgents.map((a) => {
                                    const on = linkedAgents.some((l) => l.id === a.id);
                                    return (
                                        <DropdownMenuCheckboxItem
                                            key={a.id}
                                            checked={on}
                                            // link and unlink are one gesture —
                                            // the check is the list's own state,
                                            // read fresh each render.
                                            onCheckedChange={() => void (on ? unlinkAgent(a.id) : linkAgent(a.id))}
                                            onSelect={(e) => e.preventDefault()}
                                            className="font-app-body text-body-sm"
                                        >
                                            <AgentIcon name={a.name} icon={a.icon} size={16} />
                                            <span className="min-w-0 truncate font-normal">{a.name}</span>
                                        </DropdownMenuCheckboxItem>
                                    );
                                })}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        </div>
                    </div>
                    {/* `pr-2` lands the pair on the same right edge as the
                        header's icon cluster above it. The agents row and
                        these two stay on ONE line — the notice below never
                        moves them. */}
                    <div className="flex shrink-0 flex-wrap items-center gap-2 pr-2">
                        <button
                            type="button"
                            onClick={() => void runAll()}
                            disabled={runAllBusy || !linkedAgents.length || !rows.length}
                            title={`Run ${linkedAgents.length} agent${linkedAgents.length === 1 ? "" : "s"} on ${rows.length} stocks`}
                            className="pf-btn primary"
                        >
                            <Play size={13} aria-hidden="true" /> Run all agents
                        </button>
                        {/* h-7, not the default h-8: next to Run all agents the
                            pair has to sit flush. */}
                        <ScheduleAgentButton onClick={() => setScheduleOpen(true)} className="h-7" />
                    </div>

                    {/* …and the shortfall, `basis-full` so it drops to its
                        own line UNDER the two buttons without moving the
                        agents row: bright red, with the rerun in the
                        portfolio Add button's shape. */}
                    {incompleteRuns.length > 0 && (
                        <div
                            role="status"
                            data-testid="watchlist-incomplete"
                            className="flex basis-full flex-wrap items-center justify-end gap-2 pr-2"
                        >
                            <span className="font-app-body text-body-sm font-medium text-[#FF1744]">
                                {incompleteRuns.length}/{listRuns.length} runs were incomplete
                            </span>
                            <span className="pf inline-flex">
                                <button
                                    type="button"
                                    onClick={() => void rerunIncomplete()}
                                    disabled={rerunBusy}
                                    title="Start these runs again with the same settings"
                                    className="pf-btn alert"
                                >
                                    <RotateCw size={13} aria-hidden="true" className={rerunBusy ? "animate-spin" : undefined} />
                                    {rerunBusy ? "Rerunning…" : "Rerun"}
                                </button>
                            </span>
                        </div>
                    )}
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
                        className={`${FIELD_SEARCH} h-9 w-full pr-2.5 font-app-body`}
                    />
                    {query.trim() !== "" && (
                        <div id="watchlist-stock-listbox" role="listbox" aria-label="Stock results" className="listbox-panel absolute left-0 top-[calc(100%+6px)] z-50 max-h-[280px] w-full overflow-y-auto rounded-[6px] border border-[var(--hairline)] bg-[var(--surface-floating)] py-1">
                            {searching && (
                                <div className="px-3 py-2.5 font-app-body text-label font-normal text-[var(--ink-primary)]">Searching…</div>
                            )}
                            {!searching && results.length === 0 && (
                                <div className="px-3 py-2.5 font-app-body text-label font-normal text-[var(--ink-primary)]">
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
                    {/* Radar view is a grid of cards, two across on
                        desktop: the quote block over that stock's chart,
                        one card per row. Two across keeps each plot as
                        wide as the cap allows. */}
                    {isRadar ? (
                        <div className="grid gap-3 grid-cols-1 md:grid-cols-2" data-testid="watchlist-radar">
                            {/* Ranked by average verdict — the stock the
                                agents rate highest leads the row. The drag
                                index stays the row's real position, so a
                                drop still lands on the list's own order. */}
                            {[...rows]
                                .map((row, i) => ({ row, i }))
                                .sort((a, b) => b.row.stars - a.row.stars)
                                .map(({ row, i }, rank) => {
                                const q = quoteOf(row);
                                return (
                                    <div
                                        key={`${row.symbol}-${row.source || ""}`}
                                        {...dragProps(i)}
                                        className="group relative rounded-[8px] bg-[var(--surface-recessed)] p-3"
                                    >
                                        {/* The rank, bottom left, always on:
                                            the number the cards are sorted
                                            by — highest average verdict
                                            first. */}
                                        <span className="pointer-events-none absolute bottom-1.5 left-3 font-app-body text-caption tabular-nums text-[var(--ink-tertiary)]">
                                            Watchlist Rank: {rank + 1}
                                        </span>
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
                                            <RadarCell
                                                agents={withStarted(row)}
                                                agentIcons={agentIcons}
                                                watchAgents={watchNames}
                                                onRun={(name) => void runOnStock(row, name)}
                                                onRerun={(name) => rerunOnStock(row, name)}
                                            />
                                        </div>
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
                    <ScrollEdge label="watchlist" className="dt-scroll">
                    <table
                        className="dt table-fixed dt-plain"
                        style={{ minWidth: 260 + (page ? 120 : 0) + agentCols.length * 120 }}
                        aria-label={active ? `Watchlist ${active.name}` : "Watchlist"}
                    >
                        {/* Fixed tracks: the quote block and the chart hold
                            their width, the agents split what is left, so a
                            new agent never squeezes the symbol. */}
                        <colgroup>
                            <col className="w-[260px]" />
                            {page && <col className="w-[120px]" />}
                            {agentCols.map((a) => <col key={a} />)}
                        </colgroup>
                        <thead>
                            <tr>
                                <th scope="col">Symbol</th>
                                {page && <th scope="col">Chart</th>}
                                {/* The agent, by its mark and its name — one
                                    agent, one column. The name wraps rather
                                    than truncates: a half-read agent name is
                                    a column you cannot trust. */}
                                {agentCols.map((a) => (
                                    <th key={a} scope="col" className="dt-wrap-label">
                                        <span className="flex flex-col items-center gap-1.5">
                                            <AgentIcon name={a} icon={agentIcons[a]} size={40} />
                                            <span>{a}</span>
                                        </span>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row, i) => {
                                const q = quoteOf(row);
                                return (
                                    <tr key={`${row.symbol}-${row.source || ""}`} {...dragProps(i)} className="group transition-colors">
                                        {/* Symbol cell — the whole quote block:
                                            a logo tall enough to sit against
                                            both lines, the ticker over the
                                            price and the day's change in the
                                            instrument's own currency. */}
                                        <th scope="row" className="relative">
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
                                            <td>
                                                <div className="flex">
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
                                                            className="text-body-sm text-[var(--ink-tertiary)]"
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
                                                    <td key={name} className="group/vb">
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
                    </ScrollEdge>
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

            {/* The schedule popup mounts per open, so its cadence draft
                always starts clean. Same dialog as the Schedule tab. */}
            {scheduleOpen && <ScheduleDialog open onOpenChange={setScheduleOpen} />}
        </section>
        </Tooltip.Provider>
    );
}

