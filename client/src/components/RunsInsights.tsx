import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Activity, ChevronDown } from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Bar } from "@nivo/bar";
import { TimeRange } from "@nivo/calendar";
import { Line } from "@nivo/line";
import { SwarmPlot } from "@nivo/swarmplot";
import { TreeMap } from "@nivo/treemap";
import { TickerLogo } from "@/lib/sourceLogos";
import AgentIcon from "@/components/shared/AgentIcon";

/**
 * Runs insights — GitHub Insights' information layout (title → number →
 * chart) flattened to the house style: no card boxes, no borders, no bold,
 * whitespace and type size do the separating. The overview is the period's
 * days as a nivo calendar — one cell a day, shaded by how many runs landed
 * on it — and every figure below is a nivo plot picked for the shape of its
 * data: runs landing on each day (line), the ranked stocks (bars), how each
 * knowledge source scored (swarm), the model share (treemap) — and every
 * mark is hoverable for its own numbers.
 * Scoped by Period; the runs table keeps its own filters.
 */

const PERIODS = [
    { key: "7", label: "1 week" },
    { key: "14", label: "2 weeks" },
    { key: "30", label: "1 month" },
    { key: "all", label: "All time" },
];

const dayFmt = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** "YYYY-MM-DD" read as a local date — `new Date(string)` would parse it as UTC. */
const parseDay = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
};
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** The Sunday on or before `d` — a calendar week starts here, so every
 *  column of the overview calendar holds one whole week. */
const startOfWeek = (d: Date) => addDays(d, -d.getDay());
const fmtDur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`);
/** Token counts read as money does: 940, 12.4k, 3.2M — never a wall of digits. */
const fmtTok = (n: number) => {
    const v = Math.max(0, Math.round(n));
    if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
    if (v >= 1e4) return `${Math.round(v / 1e3)}k`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
    return String(v);
};
const isFailed = (s: string) => s === "failed" || s === "error";
/** Same 70/40 bands the runs table uses. */
const tone = (score: number) => (score >= 70 ? "var(--gh-green)" : score >= 40 ? "var(--gh-amber)" : "var(--gh-red)");

/** Round tick values under `max` — a short chart's auto ticks crowd. */
function roundTicks(max: number, count: number): number[] {
    const rough = Math.max(max, 1) / count;
    const mag = Math.pow(10, Math.floor(Math.log10(rough)));
    const norm = rough / mag;
    const step = Math.max(1, (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag);
    const out: number[] = [];
    for (let v = 0; v <= max + 1e-9; v += step) out.push(v);
    return out.length ? out : [0, Math.max(1, Math.round(max))];
}

/** nivo's own chrome, in the page's tokens: quiet labels, dashed hairlines. */
const NIVO_THEME = {
    text: { fontFamily: "var(--font-app-body, sans-serif)", fontSize: 11, fill: "var(--gh-muted)" },
    axis: {
        domain: { line: { stroke: "var(--gh-muted)", strokeOpacity: 0.45 } },
        ticks: { text: { fontSize: 11, fill: "var(--gh-muted)" } },
        legend: { text: { fontSize: 11, fill: "var(--gh-muted)" } },
    },
    grid: { line: { stroke: "var(--gh-muted)", strokeOpacity: 0.3, strokeDasharray: "3 3" } },
    labels: { text: { fontSize: 11, fill: "var(--gh-muted)" } },
};

/** The overview calendar's ramp — four steps of the accent, dark enough to
 *  read as "busier" against both the light and the dark canvas. */
const DAY_RAMP = ["#cfe6ff", "#86b9ff", "#3d8bfd", "#1c5fd0"];
/** A day nobody ran: a whisper of the muted ink, never a band of its own. */
const DAY_EMPTY = "color-mix(in srgb, var(--gh-muted) 16%, transparent)";

/** One cell per local calendar day: how many runs landed on it and which
 *  stocks those were — a calendar's data and its hover. */
function buildByDay(list: any[]) {
    const m = new Map<string, { runs: number; stocks: Set<string> }>();
    list.forEach((a) => {
        if (!a.created_at) return;
        const k = dayKey(new Date(a.created_at));
        let day = m.get(k);
        if (!day) {
            day = { runs: 0, stocks: new Set() };
            m.set(k, day);
        }
        day.runs += 1;
        const sym = a.symbol || a.share_name;
        if (sym) day.stocks.add(String(sym));
    });
    return m;
}

export default function RunsInsights({
    runs,
    labelPlugin,
    agentIcon,
    header = true,
}: {
    runs: any[];
    /** Resolve a run to its plugin display name (page owns the lookup). */
    labelPlugin: (a: any) => string;
    /** Resolve a run to its agent card's icon (page owns the lookup). */
    agentIcon?: (a: any) => string | undefined;
    /** The page's own title / range / period line. The dashboard card
     *  passes false — its strip already titles the card and the plots
     *  speak for themselves. */
    header?: boolean;
}) {
    const [period, setPeriod] = useState("7");
    /** The calendar's year — null picks the newest year that has runs. */
    const [year, setYear] = useState<string | null>(null);
    const reduced = useReducedMotion();

    const inPeriod = useMemo(() => {
        if (period === "all") return runs;
        const cutoff = Date.now() - Number(period) * 86400000;
        return runs.filter((a) => a.created_at && +new Date(a.created_at) >= cutoff);
    }, [runs, period]);

    // Calendar days covered by the selection, oldest → newest (capped so an
    // all-time span with an ancient row can’t build a huge axis).
    const days = useMemo(() => {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        let start: Date;
        if (period === "all") {
            const ts = inPeriod.map((a) => +new Date(a.created_at || 0)).filter((t) => t > 0);
            start = ts.length ? new Date(Math.min(...ts)) : new Date(today);
            start.setHours(0, 0, 0, 0);
        } else {
            start = new Date(today.getTime() - (Number(period) - 1) * 86400000);
        }
        const out: Date[] = [];
        for (let d = start; d <= today && out.length < 366; d = new Date(d.getTime() + 86400000)) {
            out.push(new Date(d));
        }
        return out;
    }, [inPeriod, period]);

    const total = inPeriod.length;
    const failed = inPeriod.filter((a) => isFailed(String(a.status || "").toLowerCase())).length;

    const byDay = useMemo(() => buildByDay(inPeriod), [inPeriod]);

    /* ── The Calendar ─────────────────────────────────────────────────────
       A year at a time, chosen from every year between the first run ever
       and the current one. The plots below keep the period picker; the
       calendar answers "how did that year go". */

    /** Every year the picker offers: the current year down to the first. */
    const years = useMemo(() => {
        const cur = new Date().getFullYear();
        let first = cur;
        runs.forEach((a) => {
            if (!a.created_at) return;
            const y = new Date(a.created_at).getFullYear();
            if (y < first) first = y;
        });
        const out: string[] = [];
        for (let y = cur; y >= first; y--) out.push(String(y));
        return out;
    }, [runs]);

    /** Open on the newest year that actually has runs, else this one. */
    const activeYear = useMemo(() => {
        const cur = new Date().getFullYear();
        let latest: number | null = null;
        runs.forEach((a) => {
            if (!a.created_at) return;
            const y = new Date(a.created_at).getFullYear();
            if (latest === null || y > latest) latest = y;
        });
        return year ?? String(latest ?? cur);
    }, [year, runs]);

    /** Jan 1 → Dec 31 of the chosen year (today, when it is this one). */
    const calendarDays = useMemo(() => {
        const y = Number(activeYear);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const start = new Date(y, 0, 1);
        const end = y === today.getFullYear() ? today : new Date(y, 11, 31);
        const out: Date[] = [];
        for (let d = start; d <= end && out.length < 366; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
            out.push(new Date(d));
        }
        return out;
    }, [activeYear]);

    const yearRuns = useMemo(
        () => runs.filter((a) => a.created_at && new Date(a.created_at).getFullYear() === Number(activeYear)),
        [runs, activeYear]
    );

    const calendarByDay = useMemo(() => buildByDay(yearRuns), [yearRuns]);

    /** The numbers beside the calendar are the chosen year's, so they match
     *  the grid they sit on rather than the period picker's selection. */
    const yearStats = useMemo(() => {
        const ds = yearRuns
            .map((a) => a.duration)
            .filter((d: any) => typeof d === "number" && d >= 0)
            .sort((x: number, y: number) => x - y);
        const m = Math.floor(ds.length / 2);
        return {
            total: yearRuns.length,
            stocks: new Set(yearRuns.map((a) => a.symbol || a.share_name).filter(Boolean)).size,
            median: ds.length ? (ds.length % 2 ? ds[m] : Math.round((ds[m - 1] + ds[m]) / 2)) : null,
        };
    }, [yearRuns]);

    // Runs per calendar day, for the line chart.
    const perDay = useMemo(() => {
        const m = new Map<string, number>();
        byDay.forEach((v, k) => m.set(k, v.runs));
        return m;
    }, [byDay]);

    const topStocks = useMemo(() => {
        const m = new Map<string, { label: string; symbol: string; count: number; scores: number[] }>();
        inPeriod.forEach((a) => {
            const label = String(a.share_name || a.symbol || "").trim();
            if (!label) return;
            const e = m.get(label) ?? { label, symbol: "", count: 0, scores: [] };
            e.count += 1;
            if (!e.symbol) e.symbol = String(a.symbol || "").trim();
            if (typeof a.total_score === "number") e.scores.push(a.total_score);
            m.set(label, e);
        });
        return Array.from(m.values()).sort((a, b) => b.count - a.count).slice(0, 5);
    }, [inPeriod]);

    const topPlugins = useMemo(() => {
        const m = new Map<string, { name: string; icon?: string; seed: any; count: number; scores: number[]; last: number }>();
        inPeriod.forEach((a) => {
            const named = labelPlugin(a);
            // A row whose card/prompt didn't resolve still counts — under the
            // agent it ran as, else the model it ran on, so this never reads
            // empty on a page that has runs.
            const name = named && named !== "—" ? named : String(a.agent_name || a.model || "").trim() || "unknown";
            const e =
                m.get(name) ??
                { name, seed: a.plugin_ids?.[0] || a.agent_name || a.system_prompt || name, count: 0, scores: [], last: 0 };
            e.count += 1;
            if (!e.icon) e.icon = agentIcon?.(a);
            if (typeof a.total_score === "number") e.scores.push(a.total_score);
            e.last = Math.max(e.last, a.created_at ? +new Date(a.created_at) : 0);
            m.set(name, e);
        });
        return Array.from(m.values()).sort((a, b) => b.count - a.count).slice(0, 5);
    }, [inPeriod, labelPlugin, agentIcon]);

    const topModels = useMemo(() => {
        const m = new Map<string, number>();
        inPeriod.forEach((a) => m.set(a.model || "unknown", (m.get(a.model || "unknown") || 0) + 1));
        return Array.from(m.entries())
            .map(([model, count]) => ({ model, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 5);
    }, [inPeriod]);

    const range = days.length > 0 ? `${dayFmt(days[0])} – ${dayFmt(days[days.length - 1])}` : "";
    const empty = total === 0;

    /* ── Token usage ─────────────────────────────────────────────────────
       Two readings off the same tallies: the period's days as a bar a day
       (input beside output), and the fixed buckets a spending question
       actually asks — today, this week, this month. */

    /** input/output per calendar day of the period. */
    const tokensByDay = useMemo(() => {
        const m = new Map<string, { input: number; output: number }>();
        inPeriod.forEach((a) => {
            const input = Number(a.tokens_in) || 0;
            const output = Number(a.tokens_out) || 0;
            if ((!input && !output) || !a.created_at) return;
            const k = dayKey(new Date(a.created_at));
            const e = m.get(k) ?? { input: 0, output: 0 };
            e.input += input;
            e.output += output;
            m.set(k, e);
        });
        return m;
    }, [inPeriod]);

    const periodTokens = useMemo(() => {
        let input = 0;
        let output = 0;
        inPeriod.forEach((a) => {
            input += Number(a.tokens_in) || 0;
            output += Number(a.tokens_out) || 0;
        });
        return { input, output };
    }, [inPeriod]);

    /** Today / last 7 days / last 30 days, from every run regardless of the
     *  period filter — the three numbers that answer "what am I spending". */
    const tokenBuckets = useMemo(() => {
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const bucket = (label: string, since: number) => {
            let input = 0;
            let output = 0;
            runs.forEach((a) => {
                if (!a.created_at || +new Date(a.created_at) < since) return;
                input += Number(a.tokens_in) || 0;
                output += Number(a.tokens_out) || 0;
            });
            return { label, input, output };
        };
        return [
            bucket("Today", +startOfToday),
            bucket("Last 7 days", Date.now() - 7 * 86400000),
            bucket("Last 30 days", Date.now() - 30 * 86400000),
        ];
    }, [runs]);

    const hasTokens = tokenBuckets.some((b) => b.input + b.output > 0) || periodTokens.input + periodTokens.output > 0;

    return (
        <section className="flex flex-col gap-9">
            {header && (
                <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                        <h2 className="font-app-body text-[32px] leading-none font-normal tracking-tight text-[var(--gh-fg)]">
                            Insights
                        </h2>
                        {range && <span className="text-body text-[var(--gh-muted)]">{range}</span>}
                    </div>
                    <InsightSelect
                        value={period}
                        ariaLabel="Period"
                        options={PERIODS.map((p) => ({ value: p.key, label: p.label }))}
                        onChange={setPeriod}
                    />
                </div>
            )}

            {/* Overview — the period's days as one calendar, each cell
                shaded by how many runs landed on it, with the headline
                numbers beside it. No stat boxes. */}
            <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <h3 className="text-[20px] leading-none font-medium tracking-tight text-[var(--gh-fg)]">
                        Calendar
                    </h3>
                    <InsightSelect
                        value={activeYear}
                        ariaLabel="Calendar year"
                        options={years.map((y) => ({ value: y, label: y }))}
                        onChange={setYear}
                    />
                </div>
                {yearStats.total === 0 ? (
                    <InsightEmpty />
                ) : (
                    <DayCalendar days={calendarDays} byDay={calendarByDay} reduced={reduced}>
                        <p
                            data-testid="insights-summary"
                            className="flex flex-wrap items-baseline gap-x-8 gap-y-2 text-body text-[var(--gh-muted)]"
                        >
                            <span>
                                <span className="text-[24px] font-normal text-[var(--gh-fg)]">
                                    {yearStats.total}
                                </span>{" "}
                                runs
                            </span>
                            <span>
                                <span className="text-[24px] font-normal text-[var(--gh-fg)]">
                                    {yearStats.stocks}
                                </span>{" "}
                                stocks covered
                            </span>
                            <span>
                                <span className="text-[24px] font-normal text-[var(--gh-fg)]">
                                    {yearStats.median != null ? fmtDur(yearStats.median) : "—"}
                                </span>{" "}
                                median run
                            </span>
                        </p>
                    </DayCalendar>
                )}
            </div>

            {/* Token usage — the period's daily tokens beside the buckets a
                spending question asks: today, this week, this month. */}
            <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                    <h3 className="text-[20px] leading-none font-medium tracking-tight text-[var(--gh-fg)]">
                        Token usage
                    </h3>
                    <div className="flex items-center gap-4 text-body text-[var(--gh-muted)]">
                        <Swatch color="var(--gh-blue)" label="input" />
                        <Swatch color="var(--gh-green)" label="output" />
                    </div>
                </div>
                {!hasTokens ? (
                    empty ? (
                        <InsightEmpty />
                    ) : (
                        <p className="text-body-sm text-[var(--gh-muted)]">
                            No token tallies recorded yet — they land here as runs finish.
                        </p>
                    )
                ) : (
                    <>
                        <p className="flex flex-wrap items-baseline gap-x-8 gap-y-1 text-body text-[var(--gh-muted)]">
                            <span>
                                <span className="text-[24px] font-normal text-[var(--gh-fg)]">
                                    {fmtTok(periodTokens.input)}
                                </span>{" "}
                                input
                            </span>
                            <span>
                                <span className="text-[24px] font-normal text-[var(--gh-fg)]">
                                    {fmtTok(periodTokens.output)}
                                </span>{" "}
                                output
                            </span>
                        </p>
                        <div
                            data-testid="insights-token-buckets"
                            className="grid gap-x-10 gap-y-4 sm:grid-cols-3"
                        >
                            {tokenBuckets.map((b) => (
                                <div key={b.label} className="flex flex-col gap-1.5">
                                    <span className="text-body-sm text-[var(--gh-muted)]">{b.label}</span>
                                    <span className="flex flex-wrap items-baseline gap-x-3 text-body text-[var(--gh-muted)]">
                                        <span className="text-[22px] font-normal text-[var(--gh-fg)]">
                                            {fmtTok(b.input)}
                                        </span>{" "}
                                        in
                                        <span className="text-[22px] font-normal text-[var(--gh-fg)]">
                                            {fmtTok(b.output)}
                                        </span>{" "}
                                        out
                                    </span>
                                </div>
                            ))}
                        </div>
                        <TokensBars days={days} byDay={tokensByDay} reduced={reduced} />
                    </>
                )}
            </div>

            {/* The four charts fill the panel's width: two columns at lg —
                the day line beside the stocks, the knowledge beside the
                models. Below lg they stack in reading order. */}
            <div className="grid gap-x-14 gap-y-10 lg:grid-cols-2">
                {/* Runs over time — a point a day, down to zero on the days
                    nobody ran */}
                <div className="flex min-w-0 flex-col gap-3">
                    <h3 className="text-[20px] leading-none font-medium tracking-tight text-[var(--gh-fg)]">Runs over time</h3>
                    {empty ? (
                        <InsightEmpty />
                    ) : (
                        <>
                            <p className="text-body text-[var(--gh-muted)]">
                                <span className="text-[22px] font-normal text-[var(--gh-fg)]">{total}</span> runs ·{" "}
                                {failed} failed
                            </p>
                            <RunsLine days={days} counts={perDay} reduced={reduced} />
                        </>
                    )}
                </div>

                {/* Top stocks — the period's tickers, logos first, then the
                    count beside each one */}
                <div className="flex min-w-0 flex-col gap-3">
                    <h3 className="text-[20px] leading-none font-medium tracking-tight text-[var(--gh-fg)]">Past run stocks</h3>
                    {topStocks.length === 0 ? (
                        <InsightEmpty />
                    ) : (
                        <>
                            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                                {topStocks.map((s) => {
                                    const sym = String(s.symbol || s.label);
                                    return (
                                        <span
                                            key={String(s.label)}
                                            title={String(s.label)}
                                            className="inline-flex items-center gap-1.5 text-body-sm text-[var(--gh-muted)]"
                                        >
                                            <TickerLogo symbol={sym} size={18} />
                                            {String(s.label)}
                                        </span>
                                    );
                                })}
                            </div>
                            <StockBars stocks={topStocks} reduced={reduced} />
                        </>
                    )}
                </div>

                {/* Top agents — every graded run as one dot, by score */}
                <div className="flex min-w-0 flex-col gap-3">
                    <h3 className="text-[20px] leading-none font-medium tracking-tight text-[var(--gh-fg)]">Top agents</h3>
                    {topPlugins.length === 0 ? (
                        <InsightEmpty />
                    ) : (
                        <KnowledgeSwarm plugins={topPlugins} reduced={reduced} />
                    )}
                </div>

                {/* Most used models */}
                <div className="flex min-w-0 flex-col gap-3">
                    <h3 className="text-[20px] leading-none font-medium tracking-tight text-[var(--gh-fg)]">Most used models</h3>
                    {topModels.length === 0 ? (
                        <InsightEmpty />
                    ) : (
                        <ModelTreemap models={topModels} reduced={reduced} />
                    )}
                </div>
            </div>
        </section>
    );
}

/* ── Period control ─────────────────────────────────────────────────────── */

/**
 * Every choice on this card opens the same way — the navbar's market
 * switch, generalised: a hairline trigger with a chevron, and the
 * floating menu beneath it, one value picked from a list.
 */
function InsightSelect({
    value,
    options,
    onChange,
    ariaLabel,
}: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (v: string) => void;
    ariaLabel: string;
}) {
    const label = options.find((o) => o.value === value)?.label ?? value;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-label={ariaLabel}
                    title={ariaLabel}
                    className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--hairline)] bg-transparent px-3 font-app-body text-label font-normal text-[var(--ink-tertiary)] transition-colors hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] hover:bg-[var(--surface-recessed)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                >
                    {label}
                    <ChevronDown size={13} aria-hidden="true" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="end"
                sideOffset={8}
                className="min-w-[180px] rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-1.5 [&_[data-slot=dropdown-menu-item]]:cursor-pointer [&_[data-slot=dropdown-menu-item]]:rounded-[6px] [&_[data-slot=dropdown-menu-item]]:px-3 [&_[data-slot=dropdown-menu-item]]:py-2 [&_[data-slot=dropdown-menu-item]]:text-body [&_[data-slot=dropdown-menu-item]]:focus:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:focus:text-[var(--ink-primary)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:text-[var(--ink-primary)]"
            >
                <DropdownMenuLabel className="text-caption font-medium tracking-wide text-[var(--ink-tertiary)] uppercase">
                    {ariaLabel}
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
                    {options.map((o) => (
                        <DropdownMenuRadioItem key={o.value} value={o.value} className="gap-2.5">
                            {o.label}
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function InsightEmpty() {
    return (
        <div className="flex flex-col items-start gap-1 py-3">
            <Activity className="size-5 text-[var(--gh-muted)]" aria-hidden />
            <p className="text-body-lg font-normal text-[var(--gh-fg)]">Not enough data yet.</p>
            <p className="text-body-sm text-[var(--gh-muted)]">Runs in this period will show up here.</p>
        </div>
    );
}

/* ── nivo plots ─────────────────────────────────────────────────────────── */

/**
 * Every plot measures its own box rather than leaning on nivo's responsive
 * wrapper: the wrapper's AutoSizer never resolves in a DOM without layout,
 * and it only re-reads on window resize, so a card that re-flows when the
 * list changes would keep a stale width. Nothing draws until the box has
 * been measured — a plot that mounted small and grew would have to animate
 * every mark to catch up. A DOM with no layout at all (tests) still gets a
 * floor so the chart renders something.
 */
function useBoxWidth<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        const el = ref.current;
        if (el) setWidth(el.clientWidth > 0 ? el.clientWidth : 320);
    });
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const read = () => setWidth(el.clientWidth > 0 ? el.clientWidth : 320);
        if (typeof ResizeObserver === "undefined") {
            window.addEventListener("resize", read);
            return () => window.removeEventListener("resize", read);
        }
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    return [ref, width] as const;
}

/** The near-black pill every nivo tooltip wears, so hover reads the same
 *  across all six plots. */
function Tip({ title, rows }: { title: ReactNode; rows: { label: string; value: string; color?: string }[] }) {
    return (
        <div
            style={{
                background: "var(--surface-inverse)",
                color: "var(--ink-inverse-primary)",
                fontSize: 11.5,
                lineHeight: 1.45,
                padding: "6px 8px",
                borderRadius: 4,
                minWidth: 104,
            }}
        >
            <div style={{ fontWeight: 500 }}>{title}</div>
            {rows.map((r) => (
                <div key={r.label} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                    {r.color ? (
                        <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: r.color }} />
                    ) : null}
                    <span style={{ opacity: 0.75 }}>{r.label}</span>
                    <span style={{ marginLeft: "auto", paddingLeft: 12, fontVariantNumeric: "tabular-nums" }}>
                        {r.value}
                    </span>
                </div>
            ))}
        </div>
    );
}

/** One legend dot — the chart colours, named, above the plot. */
function Swatch({ color, label }: { color: string; label: string }) {
    return (
        <span className="inline-flex items-center gap-1.5">
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: color }} />
            {label}
        </span>
    );
}

/** Overview: the period's days as one nivo calendar — a cell a day,
 *  shaded by how many runs landed on it, weeks across and weekdays down.
 *  The grid is sized so its cells stay square whatever the period spans,
 *  and the headline numbers sit beside it. */
function DayCalendar({
    days,
    byDay,
    reduced,
    children,
}: {
    days: Date[];
    byDay: Map<string, { runs: number; stocks: Set<string> }>;
    reduced: boolean;
    children?: ReactNode;
}) {
    const [ref, width] = useBoxWidth<HTMLDivElement>();
    const CELL = 15;
    const GAP = 2;
    const LEGEND = 34; // the weekday gutter nivo reserves inside the width
    const TOP = 22; // room above the grid for the month labels
    const BOTTOM = 4;
    const RIGHT = 4;
    // Whole weeks, Sunday first, so every column holds one complete week.
    const from = startOfWeek(days[0]);
    const to = addDays(days[days.length - 1], 1); // exclusive
    const weeks = Math.max(1, Math.ceil((+to - +from) / 604800000));
    // Widen only as far as the weeks need — a short period stays a compact
    // strip instead of stretching its cells across the panel.
    const chartW = Math.min(width, LEGEND + RIGHT + GAP * (weeks + 1) + CELL * weeks);
    const H = TOP + 7 * (CELL + GAP) + GAP + BOTTOM;
    const maxRuns = Math.max(1, ...days.map((d) => byDay.get(dayKey(d))?.runs ?? 0));
    // Every day of the period, quiet ones included, so each one answers on
    // hover; days outside it stay unmarked.
    const data = days.map((d) => ({ day: dayKey(d), value: byDay.get(dayKey(d))?.runs ?? 0 }));
    const colorScale = Object.assign(
        (v: number) =>
            v <= 0
                ? DAY_EMPTY
                : DAY_RAMP[Math.min(DAY_RAMP.length - 1, Math.floor(((v - 1) / maxRuns) * DAY_RAMP.length))],
        { ticks: () => [] as number[] }
    );
    const runDays = data.filter((d) => d.value > 0).length;
    const runTotal = data.reduce((s, d) => s + d.value, 0);

    return (
        <div ref={ref} className="flex flex-wrap items-start gap-x-10 gap-y-5">
            <div
                style={{ width: chartW, height: H }}
                className="shrink-0"
                role="img"
                aria-label={`Calendar of ${days.length} days — ${runDays} with runs, ${runTotal} in total`}
            >
                {width > 0 && (
                    <TimeRange
                        width={chartW}
                        height={H}
                        data={data}
                        from={dayKey(from)}
                        to={dayKey(to)}
                        firstWeekday="sunday"
                        weekdays={["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]}
                        weekdayTicks={[1, 3, 5]}
                        weekdayLegendOffset={LEGEND}
                        daySpacing={GAP}
                        square
                        dayBorderWidth={0}
                        colorScale={colorScale}
                        emptyColor={DAY_EMPTY}
                        margin={{ top: TOP, right: RIGHT, bottom: BOTTOM, left: 0 }}
                        theme={NIVO_THEME}
                        animate={!reduced}
                        tooltip={({
                            day,
                            value,
                            color,
                        }: {
                            day: string;
                            value: string | number;
                            color: string;
                        }) => {
                            const n = Number(value) || 0;
                            const stocks = byDay.get(day)?.stocks.size ?? 0;
                            return (
                                <Tip
                                    title={dayFmt(parseDay(day))}
                                    rows={[
                                        {
                                            label: n === 1 ? "run" : "runs",
                                            value: String(n),
                                            color: n > 0 ? color : undefined,
                                        },
                                        ...(stocks
                                            ? [{ label: stocks === 1 ? "stock" : "stocks", value: String(stocks) }]
                                            : []),
                                    ]}
                                />
                            );
                        }}
                    />
                )}
            </div>
            <div className="flex min-w-[220px] flex-1 flex-col gap-2 pt-0.5">{children}</div>
        </div>
    );
}


/** Runs over time: a point a day across the whole period, the line
 *  dropping to zero on the days nobody ran — hover anywhere and the day
 *  names itself. */
function RunsLine({ days, counts, reduced }: { days: Date[]; counts: Map<string, number>; reduced: boolean }) {
    const [ref, width] = useBoxWidth<HTMLDivElement>();
    const H = 152;
    const series = [
        {
            id: "runs",
            data: days.map((d) => {
                const k = dayKey(d);
                return { x: k, y: counts.get(k) || 0 };
            }),
        },
    ];
    const maxY = Math.max(1, ...series[0].data.map((d) => d.y));
    const dots = days.length <= 45;
    const runTotal = series[0].data.reduce((s, d) => s + d.y, 0);
    // A day every few, so seven days label every one and a year labels six.
    const tickStep = Math.max(1, Math.ceil(days.length / 6));
    const tickValues = days.filter((_, i) => i % tickStep === 0).map((d) => dayKey(d));
    const yTicks = roundTicks(maxY, 4);

    return (
        <div ref={ref} style={{ height: H }} className="min-w-0">
            {width > 0 && (
                <Line
                    width={width}
                    height={H}
                    data={series}
                    xScale={{ type: "point" }}
                    yScale={{ type: "linear", min: 0, max: maxY, nice: true }}
                    margin={{ top: 14, right: 26, bottom: 30, left: 42 }}
                    colors={["var(--gh-blue)"]}
                    enableArea
                    areaOpacity={0.12}
                    lineWidth={2}
                    enablePoints={dots}
                    pointSize={4}
                    pointColor="var(--gh-blue)"
                    pointBorderWidth={2}
                    pointBorderColor="var(--surface-floating)"
                    enableGridX={false}
                    enableGridY
                    gridYValues={yTicks}
                    axisBottom={{
                        tickValues,
                        tickSize: 0,
                        tickPadding: 8,
                        format: (v) => dayFmt(parseDay(String(v))),
                    }}
                    axisLeft={{ tickValues: yTicks, tickSize: 0, tickPadding: 6 }}
                    useMesh
                    enableSlices="x"
                    enableCrosshair
                    crosshairType="x"
                    theme={NIVO_THEME}
                    animate={!reduced}
                    role="img"
                    ariaLabel={`${runTotal} runs across ${days.length} days`}
                    sliceTooltip={({ slice }: { slice: { points: { data: { x: string; y: number } }[] } }) => {
                        const p = slice.points[0];
                        return (
                            <Tip
                                title={dayFmt(parseDay(String(p.data.x)))}
                                rows={[{ label: "runs", value: String(p.data.y), color: "var(--gh-blue)" }]}
                            />
                        );
                    }}
                    tooltip={({ point }: { point: { data: { x: string; y: number } } }) => (
                        <Tip
                            title={dayFmt(parseDay(String(point.data.x)))}
                            rows={[{ label: "runs", value: String(point.data.y), color: "var(--gh-blue)" }]}
                        />
                    )}
                />
            )}
        </div>
    );
}

/** Token usage: input and output as a line a day across the period. A mesh,
 *  not bars — a zero day has no bar to hit, and the mesh answers on hover
 *  anywhere in the plot, zero or not. */
function TokensBars({
    days,
    byDay,
    reduced,
}: {
    days: Date[];
    byDay: Map<string, { input: number; output: number }>;
    reduced: boolean;
}) {
    const [ref, width] = useBoxWidth<HTMLDivElement>();
    const H = 200;
    const series = [
        {
            id: "input",
            data: days.map((d) => {
                const k = dayKey(d);
                return { x: k, y: byDay.get(k)?.input ?? 0 };
            }),
        },
        {
            id: "output",
            data: days.map((d) => {
                const k = dayKey(d);
                return { x: k, y: byDay.get(k)?.output ?? 0 };
            }),
        },
    ];
    const maxY = Math.max(1, ...series.flatMap((s) => s.data.map((p) => p.y)));
    const yTicks = roundTicks(maxY, 4);
    const tickStep = Math.max(1, Math.ceil(days.length / 6));
    const tickValues = days.filter((_, i) => i % tickStep === 0).map((d) => dayKey(d));
    const totalIn = series[0].data.reduce((s, p) => s + p.y, 0);
    const totalOut = series[1].data.reduce((s, p) => s + p.y, 0);
    const dots = days.length <= 45;

    return (
        <div ref={ref} style={{ height: H }} className="min-w-0">
            {width > 0 && (
                <Line
                    width={width}
                    height={H}
                    data={series}
                    xScale={{ type: "point" }}
                    yScale={{ type: "linear", min: 0, max: maxY, nice: true }}
                    margin={{ top: 16, right: 18, bottom: 32, left: 58 }}
                    colors={["var(--gh-blue)", "var(--gh-green)"]}
                    lineWidth={2}
                    enableArea={false}
                    enablePoints={dots}
                    pointSize={5}
                    pointColor={{ from: "color" }}
                    pointBorderWidth={2}
                    pointBorderColor="var(--surface-floating)"
                    enableGridX={false}
                    enableGridY
                    gridYValues={yTicks}
                    axisBottom={{
                        tickValues,
                        tickSize: 0,
                        tickPadding: 8,
                        format: (v) => dayFmt(parseDay(String(v))),
                    }}
                    /* Compact ticks — a raw 1000000 clips to "000000". */
                    axisLeft={{
                        tickValues: yTicks,
                        tickSize: 0,
                        tickPadding: 6,
                        format: (v) => fmtTok(Number(v)),
                    }}
                    useMesh
                    enableSlices="x"
                    enableCrosshair
                    crosshairType="x"
                    theme={NIVO_THEME}
                    animate={!reduced}
                    role="img"
                    ariaLabel={`Token usage across ${days.length} days: ${totalIn} input, ${totalOut} output tokens`}
                    sliceTooltip={({ slice }: { slice: { points: any[] } }) => (
                        <Tip
                            title={dayFmt(parseDay(String(slice.points[0]?.data?.x)))}
                            rows={slice.points.map((p) => ({
                                label: String(p.seriesId ?? p.id),
                                value: fmtTok(Number(p.data?.y) || 0),
                                color: String(p.seriesId) === "output" ? "var(--gh-green)" : "var(--gh-blue)",
                            }))}
                        />
                    )}
                />
            )}
        </div>
    );
}

/** Top stocks: ranked bars, the count written above each one, tinted by
 *  the run's 70/40 band so a well-scored stock reads green before you
 *  hover it. */
function StockBars({ stocks, reduced }: { stocks: any[]; reduced: boolean }) {
    const [ref, width] = useBoxWidth<HTMLDivElement>();
    const H = 172;
    // Two rows can carry the same symbol; merge them so the band scale
    // never gets two bars fighting over one slot.
    const merged = new Map<string, { key: string; name: string; runs: number; scores: number[] }>();
    stocks.forEach((s) => {
        const key = String(s.symbol || s.label);
        const e = merged.get(key) ?? { key, name: String(s.label), runs: 0, scores: [] as number[] };
        e.runs += Number(s.count) || 0;
        if (Array.isArray(s.scores)) e.scores.push(...s.scores);
        merged.set(key, e);
    });
    const data = Array.from(merged.values())
        .sort((a, b) => b.runs - a.runs)
        .slice(0, 5)
        .map((e) => ({
            key: e.key,
            name: e.name,
            runs: e.runs,
            avg: e.scores.length ? Math.round(e.scores.reduce((a, b) => a + b, 0) / e.scores.length) : -1,
        }));
    const maxRuns = Math.max(1, ...data.map((d) => d.runs));
    const yTicks = roundTicks(maxRuns, 4);

    return (
        <div ref={ref} style={{ height: H }} className="min-w-0">
            {width > 0 && (
                <Bar
                    width={width}
                    height={H}
                    data={data}
                    keys={["runs"]}
                    indexBy="key"
                    layout="vertical"
                    padding={0.34}
                    borderRadius={0}
                    margin={{ top: 28, right: 10, bottom: 32, left: 34 }}
                    enableGridX={false}
                    enableGridY
                    gridYValues={yTicks}
                    colors={(d) => (d.data.avg >= 0 ? tone(d.data.avg) : "var(--gh-blue)")}
                    /* The count rides just above its own bar — never inside
                       one, where the band colour would fight the digits. */
                    labelPosition="end"
                    labelOffset={12}
                    labelTextColor="var(--gh-muted)"
                    axisBottom={{ tickSize: 0, tickPadding: 8 }}
                    axisLeft={{ tickValues: yTicks, tickSize: 0, tickPadding: 6 }}
                    theme={NIVO_THEME}
                    animate={!reduced}
                    role="img"
                    ariaLabel={`Runs per stock: ${data.map((d) => `${d.key} ${d.runs}`).join(", ")}`}
                    tooltip={({
                        data: d,
                        value,
                        color,
                    }: {
                        data: { name: string; runs: number; avg: number };
                        value: number;
                        color: string;
                    }) => (
                        <Tip
                            title={d.name}
                            rows={[
                                { label: "runs", value: String(value), color },
                                ...(d.avg >= 0 ? [{ label: "avg score", value: String(d.avg) }] : []),
                            ]}
                        />
                    )}
                />
            )}
        </div>
    );
}

/** Top agents before any run is scored: ranked by run count, bar and all,
 *  so the panel still says who did the work. */
function AgentCounts({ plugins }: { plugins: { name: string; icon?: string; count: number }[] }) {
    const max = Math.max(1, ...plugins.map((p) => p.count));
    return (
        <ul className="flex flex-col gap-3 pt-1">
            {plugins.map((p) => (
                <li key={p.name} className="flex items-center gap-3">
                    <AgentIcon name={p.name} icon={p.icon} size={18} className="shrink-0" />
                    <span
                        className="w-36 shrink-0 truncate text-body text-[var(--gh-fg)]"
                        title={p.name}
                    >
                        {p.name}
                    </span>
                    <span
                        className="h-2.5 min-w-0 flex-1"
                        style={{
                            borderRadius: 2,
                            background: "color-mix(in srgb, var(--gh-muted) 16%, transparent)",
                        }}
                    >
                        <span
                            className="block h-2.5"
                            style={{
                                borderRadius: 2,
                                width: `${Math.max(6, (p.count / max) * 100)}%`,
                                background: "var(--gh-blue)",
                            }}
                        />
                    </span>
                    <span className="w-6 shrink-0 text-right text-body tabular-nums text-[var(--gh-muted)]">
                        {p.count}
                    </span>
                </li>
            ))}
        </ul>
    );
}

/** Top agents: every graded run of every source as one dot on the
 *  score axis — the spread says more than an average, and the dots wear
 *  the same 70/40 bands the runs table grades with. */
function KnowledgeSwarm({ plugins, reduced }: { plugins: any[]; reduced: boolean }) {
    const [ref, width] = useBoxWidth<HTMLDivElement>();
    const H = 176;
    const groups = plugins.map((p) => p.name);
    const data = plugins.flatMap((p, i) => p.scores.map((s: number, j: number) => ({ id: `${i}-${j}`, group: p.name, score: s })));

    if (data.length === 0) {
        // Nothing graded yet — answer the question the panel asks anyway:
        // which agents ran, and how often.
        return <AgentCounts plugins={plugins} />;
    }

    return (
        <div className="flex flex-col gap-3">
            {/* The icon each agent wears in the library, beside its name —
                an axis that says only "group 1" doesn't. */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                {plugins.map((p) => (
                    <span
                        key={p.name}
                        className="inline-flex items-center gap-1.5 text-body-sm text-[var(--gh-muted)]"
                    >
                        <AgentIcon name={p.name} icon={p.icon} size={16} />
                        {p.name}
                    </span>
                ))}
            </div>
            <div
                ref={ref}
                style={{ height: H }}
                className="min-w-0"
                role="img"
                aria-label={`Scores per agent: ${groups.join(", ")}`}
            >
                {width > 0 && (
                <SwarmPlot
                    width={width}
                    height={H}
                    data={data}
                    groups={groups}
                    id="id"
                    value="score"
                    groupBy="group"
                    valueScale={{ type: "linear", min: 0, max: 100 }}
                    size={11}
                    spacing={2}
                    layout="vertical"
                    colors={(d) => tone(Number(d.value))}
                    borderWidth={1}
                    borderColor="var(--surface-floating)"
                    enableGridX={false}
                    enableGridY
                    gridYValues={[0, 50, 100]}
                    axisBottom={{ tickSize: 0, tickPadding: 8, tickRotation: -18 }}
                    axisLeft={{ tickSize: 0, tickPadding: 6 }}
                    margin={{ top: 12, right: 14, bottom: 48, left: 30 }}
                    theme={NIVO_THEME}
                    animate={!reduced}
                    tooltip={({
                        group,
                        formattedValue,
                        color,
                    }: {
                        group: string;
                        formattedValue: string;
                        color: string;
                    }) => <Tip title={group} rows={[{ label: "score", value: formattedValue, color }]} />}
                />
                )}
            </div>
        </div>
    );
}

/** Most used models: the run share as blocks — area is the count, so the
 *  model that carries the period is the block you cannot miss. */
function ModelTreemap({ models, reduced }: { models: any[]; reduced: boolean }) {
    const [ref, width] = useBoxWidth<HTMLDivElement>();
    const H = 160;
    const share = models.reduce((s, m) => s + m.count, 0) || 1;

    return (
        <div ref={ref} style={{ height: H }} className="min-w-0">
            {width > 0 && (
                <TreeMap
                    width={width}
                    height={H}
                    data={{ id: "models", children: models.map((m) => ({ id: m.model, value: m.count })) }}
                    identity="id"
                    value="value"
                    leavesOnly
                    innerPadding={3}
                    outerPadding={2}
                    colors={() => "var(--gh-blue)"}
                    nodeOpacity={0.95}
                    borderWidth={0}
                    enableParentLabel={false}
                    enableLabel
                    label="id"
                    labelSkipSize={30}
                    /* The accent runs dark in the light theme and bright in the
                       dark one, so the canvas ink holds contrast on it either way. */
                    labelTextColor="var(--surface-canvas)"
                    theme={NIVO_THEME}
                    animate={!reduced}
                    role="img"
                    ariaLabel={`Runs per model: ${models.map((m) => `${m.model} ${m.count}`).join(", ")}`}
                    tooltip={({ node }: { node: { id: string; value: number } }) => (
                        <Tip
                            title={node.id}
                            rows={[
                                { label: "runs", value: String(node.value) },
                                { label: "share", value: `${Math.round((node.value / share) * 100)}%` },
                            ]}
                        />
                    )}
                />
            )}
        </div>
    );
}

/* ── Motion ─────────────────────────────────────────────────────────────── */

/** nivo springs every mark in; under `prefers-reduced-motion` it all lands
 *  in place instead. */
function useReducedMotion() {
    const [reduced, setReduced] = useState(() =>
        typeof window !== "undefined" && typeof window.matchMedia === "function"
            ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
            : false
    );
    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
        const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
        const read = () => setReduced(mq.matches);
        read();
        if (mq.addEventListener) {
            mq.addEventListener("change", read);
            return () => mq.removeEventListener("change", read);
        }
        return undefined;
    }, []);
    return reduced;
}
