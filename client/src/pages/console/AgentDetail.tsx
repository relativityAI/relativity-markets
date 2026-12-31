import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, BadgeCheck, ChevronDown, Pencil, Plus, Play, Pause, Trash2 } from "lucide-react";
import {
    AgentService,
    AnalysisService,
    humanize,
    payloadName,
    scheduleLabel,
    type AgentCardSummary,
    type AgentAccuracy,
    type AgentHorizon,
    type AgentInsights,
    type AgentInsightPoint,
    type AgentInsightStock,
    type CronJobRow,
} from "@/db";
import { timeUntil } from "@/lib/relativeTime";
import { SkillChips } from "@/lib/skillLinks";
import { useDefaultModel } from "@/lib/useDefaultModel";
import { VERDICT_BANDS, verdictBandIndex, verdictInk, verdictTone } from "@/lib/analysisFormat";
import { TickerLogo } from "@/lib/sourceLogos";
import { resolvedTheme, tooltipStyle } from "@/lib/echarts";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import Echart from "@/components/shared/Echart";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HORIZON_LABEL, accView } from "@/lib/accuracyView";
import { errorCopy } from "@/lib/utils";
import { sourceForTool } from "@/lib/sourceLogos";
import { toaster, useColorMode } from "@/compat/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import ScheduleDialog from "./ScheduleDialog";
import WorkspaceDesk from "./WorkspaceDesk";
import { DeskPanel } from "@/components/shared/PageDesk";

/**
 * One agent, read-only — opened by a row in the Manage drawer.
 *
 * Read as a profile, not as a settings dump: the identity comes first at
 * full size, then the agent's real run insights (stocks analyzed, latest
 * verdict per stock, the verdict trend and the price move since it), then
 * the card's fields under Details. Labels are sentence case in the reading
 * ink, values one step up in the primary ink; every face is Inter, and tool
 * ids read as words ("Quote summary"), not as code.
 */

const VALUE_CLS = "font-app-body text-body font-normal text-[var(--ink-primary)]";
const CHIP_CLS =
    "inline-flex items-center rounded-[8px] border border-[var(--hairline)] bg-transparent px-2.5 py-1 font-app-body text-label font-normal text-[var(--ink-primary)]";

/** The section heading — the page's only weight step. Sections here carry
 *  no box, so the heading does the structuring: primary ink, one size, an
 *  optional action on its right, and more air above it than below. */
function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-3">
            <h3 className="font-app-body text-body-lg font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                {children}
            </h3>
            {action}
        </div>
    );
}

/** One headline figure in the hero's stat rail: the number at weight, the
 *  label one quiet step under it. Tabular so the rail never jitters. */
function Stat({ value, label, children }: { value: ReactNode; label: string; children?: ReactNode }) {
    return (
        <div className="min-w-0">
            <p className="font-app-body text-[26px] leading-none font-semibold tabular-nums text-[var(--ink-primary)]">
                {value}
            </p>
            <p className="mt-1.5 font-app-body text-label text-[var(--ink-secondary)]">{label}</p>
            {children}
        </div>
    );
}

/** One stock's rating accuracy, sitting at the end of its row. */
function Ic({ acc }: { acc?: AgentAccuracy }) {
    const v = accView(acc);
    return (
        <span
            className="shrink-0 border-l border-[var(--hairline)] pl-3 font-app-body text-label tabular-nums"
            title={v.title}
            style={{ color: v.color }}
        >
            {v.text}
        </span>
    );
}

/** Rating accuracy in the stat rail: the rank correlation at the chosen
 *  window, with the window picker under it. Hover carries the plain
 *  English — how many directional calls actually landed. */
function AccuracyStat({
    accuracy,
    horizon,
    onHorizon,
}: {
    accuracy: AgentAccuracy | undefined;
    horizon: AgentHorizon;
    onHorizon: (h: AgentHorizon) => void;
}) {
    const v = accView(accuracy);
    return (
        <Stat
            value={
                <span title={v.title} style={{ color: v.color }}>
                    {v.text}
                </span>
            }
            label="rating accuracy"
        >
            <div className="mt-1.5 flex gap-1">
                {(Object.keys(HORIZON_LABEL) as AgentHorizon[]).map((h) => (
                    <button
                        key={h}
                        type="button"
                        aria-pressed={h === horizon}
                        aria-label={`Rating accuracy over ${HORIZON_LABEL[h]}`}
                        onClick={() => onHorizon(h)}
                        className={`cursor-pointer rounded-[6px] border border-[var(--hairline)] px-1.5 py-0.5 font-app-body text-micro transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                            h === horizon
                                ? "bg-[var(--surface-raised)] text-[var(--ink-primary)]"
                                : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
                        }`}
                    >
                        {HORIZON_LABEL[h]}
                    </button>
                ))}
            </div>
        </Stat>
    );
}

function Chips({ values, empty }: { values: string[]; empty: string }) {
    if (!values.length) return <p className={VALUE_CLS}>{empty}</p>;
    return (
        <span className="flex flex-wrap gap-1.5">
            {values.map((v) => (
                <span key={v} className={CHIP_CLS}>{humanize(v)}</span>
            ))}
        </span>
    );
}

/* ── Insights ───────────────────────────────────────────────────────────── */

const shortDay = (iso?: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(+d) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const pctText = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%`;

function VerdictChip({ label }: { label: string | null }) {
    const ink = verdictInk(label);
    return (
        <span
            className="inline-flex max-w-full shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 rounded-[6px] px-1.5 py-0.5 font-app-body text-caption font-medium whitespace-nowrap"
            style={{
                color: ink ?? "var(--ink-tertiary)",
                background: ink
                    ? `color-mix(in srgb, ${ink} 12%, transparent)`
                    : "var(--surface-raised)",
            }}
        >
            {label || "Unscored"}
            <VerdictStars label={label} size={10} className="ml-1" />
        </span>
    );
}

/* ── Verdict trend ───────────────────────────────────────────────────────── */

/** The five bands, worst first — the plot's y-axis, so a verdict's height
 *  is its grade and every hover reads against one scale. The words are the
 *  harness's own (VERDICT_BANDS): a local list once spelled the first band
 *  "Very poor", a word the server never emits. */
const BANDS: string[] = [...VERDICT_BANDS];

/** A stock's runs: the distinct days it carries a verdict on — two
 *  verdicts the same day are still one run. */
function runCount(s: { points: { at: number }[] }): number {
    return new Set(s.points.map((p) => new Date(p.at).toDateString())).size;
}

/** One stock's history as plot points: the instant, the band it sits on and
 *  the word itself for the tooltip. A verdict with no band cannot be placed
 *  on the axis, so it drops out rather than landing on a guessed line. */
function trendSeries(stocks: AgentInsightStock[]) {
    return stocks
        .map((s) => ({
            name: s.symbol,
            points: s.history
                .map((p) => ({ p, band: verdictBandIndex(p.verdict) }))
                .filter(
                    (x): x is { p: AgentInsightPoint; band: number } =>
                        x.band != null && Number.isFinite(+new Date(x.p.date)),
                )
                .map(({ p, band }) => ({ at: +new Date(p.date), band, verdict: p.verdict }))
                // Steps only read left to right — the API's order is not
                // a promise, so the line sorts by instant itself.
                .sort((a, b) => a.at - b.at),
        }))
        .filter((s) => s.points.length > 0)
        // Highest first: a stock's runs are the days it has verdicts on,
        // so the busiest history tops the logo row, the dropdown and the
        // plot's colour order alike. Ties fall back to raw points, then to
        // the symbol so the order never depends on the API's own.
        .sort((a, b) => runCount(b) - runCount(a) || b.points.length - a.points.length || a.name.localeCompare(b.name));
}

/** Which stocks a plot has switched off, per agent, in localStorage — a
 *  preference the page remembers between visits. Anything unreadable
 *  (private mode, an old shape, a corrupted value) reads as "nothing
 *  hidden" rather than taking the section down. */
const HIDDEN_KEY = "agent-plot-hidden:";

function readHidden(storageKey?: string): ReadonlySet<string> {
    if (!storageKey) return new Set();
    try {
        const raw = localStorage.getItem(HIDDEN_KEY + storageKey);
        const list: unknown = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
    } catch {
        return new Set();
    }
}

/**
 * The agent's verdict trend — a real plot, not the dot strips it replaces.
 * Dates run left to right, the five bands bottom to top, each marker wearing
 * its verdict's ink on its stock's line. The legend is a row of the stock
 * logos currently plotted, and a dropdown beside it chooses which stocks
 * those are. Hover reads only the line under the cursor — one stock, one
 * verdict, never the whole column.
 */
function VerdictTrend({ stocks, storageKey }: { stocks: AgentInsightStock[]; storageKey?: string }) {
    const { colorMode } = useColorMode();
    const series = useMemo(() => trendSeries(stocks), [stocks]);

    // Resolved once per theme flip: a fresh theme object every render would
    // re-push the option on every tick of the page's 30s clock.
    const t = useMemo(() => resolvedTheme(colorMode === "dark"), [colorMode]);

    const [hidden, setHidden] = useState<ReadonlySet<string>>(() => readHidden(storageKey));

    // The picker is a preference, not a session: it comes back the next
    // time this agent's page is opened (and follows the agent id, so two
    // agents never share a selection).
    useEffect(() => {
        setHidden(readHidden(storageKey));
    }, [storageKey]);

    useEffect(() => {
        if (!storageKey) return;
        try {
            localStorage.setItem(HIDDEN_KEY + storageKey, JSON.stringify([...hidden]));
        } catch {
            /* private mode or a full quota — the choice simply won't stick */
        }
    }, [hidden, storageKey]);

    /** The plotted series, each carrying its index in the full list so the
     *  line colour still matches the logo's dot after a filter. */
    const shown = useMemo(
        () => series.map((s, i) => ({ s, i })).filter(({ s }) => !hidden.has(s.name)),
        [series, hidden],
    );

    const toggle = useCallback((name: string) => {
        setHidden((prev) => {
            const next = new Set(prev);
            if (next.has(name)) next.delete(name);
            else next.add(name);
            return next;
        });
    }, []);

    const option = useMemo(() => {
        const inkFor = (verdict: string) => {
            switch (verdictTone(verdict)) {
                case "good":
                    return t.signals.positive;
                case "caution":
                    return t.signals.caution;
                case "bad":
                    return t.signals.negative;
                default:
                    return t.ink.tertiary;
            }
        };
        const tt = tooltipStyle(t);

        // Ticks: dates for a run that spans days, times within a day — a
        // range of hours would otherwise print the same date on every tick.
        // Every stock switched off leaves no instants at all, so the range
        // guards itself rather than printing an empty axis at Infinity.
        const times = shown.flatMap(({ s }) => s.points.map((p) => p.at));
        const earliest = times.length ? Math.min(...times) : 0;
        const latest = times.length ? Math.max(...times) : 0;
        const DAY = 86_400_000;
        const withinTwoDays = times.length > 0 && latest - earliest < 2 * DAY;

        const startOfDay = (ms: number) => {
            const d = new Date(ms);
            d.setHours(0, 0, 0, 0);
            return d.getTime();
        };

        return {
            animation: false,
            // The logo row above the chart owns the top of the section, so
            // the grid only clears the date labels riding the bottom.
            grid: { left: 6, right: 16, top: 14, bottom: 24, containLabel: true },
            // The legend is the logo row outside the plot — the chart's own
            // would list every stock as text again.
            legend: { show: false },
            xAxis: {
                type: "time",
                // A one-day plot reads as whole days with their times; a
                // longer one is forced to whole-day ticks so the same date
                // never prints twice in a row.
                ...(withinTwoDays
                    ? { min: startOfDay(earliest), max: startOfDay(latest) + DAY }
                    : times.length
                        ? { minInterval: DAY }
                        : {}),
                axisLine: { lineStyle: { color: t.hairline } },
                axisTick: { show: false },
                axisLabel: {
                    color: t.ink.tertiary,
                    fontSize: 10,
                    fontFamily: t.fonts.body,
                    hideOverlap: true,
                    formatter: (v: number) => {
                        const d = new Date(v);
                        // Inside two days the day alone repeats on every
                        // tick, so each label carries its time as well.
                        return withinTwoDays
                            ? d.toLocaleString(undefined, {
                                  month: "short",
                                  day: "numeric",
                                  hour: "2-digit",
                                  minute: "2-digit",
                              })
                            : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
                    },
                },
                splitLine: { show: false },
            },
            yAxis: {
                type: "category",
                data: BANDS,
                axisLine: { show: false },
                axisTick: { show: false },
                axisLabel: { color: t.ink.tertiary, fontSize: 10.5, fontFamily: t.fonts.body },
                splitLine: { lineStyle: { color: t.gridLine, type: "dashed" } },
            },
            tooltip: {
                ...tt,
                // Inter at regular weight — the shared style's mono reads
                // as code, not as a plot label.
                textStyle: { ...tt.textStyle, fontFamily: t.fonts.body, fontWeight: 400 },
                // One item at a time: the line or dot under the cursor speaks
                // for itself, instead of the axis firing every stock on the
                // day at once.
                trigger: "item",
                alwaysShowContent: false,
                formatter: (params: unknown) => {
                    const rows = (Array.isArray(params) ? params : [params]) as {
                        seriesName: string;
                        axisValue?: unknown;
                        data?: { value?: unknown };
                    }[];
                    if (!rows.length) return "";
                    // The instant comes from our own data item first — the
                    // axis value is whatever the time axis chose to expose.
                    const own = rows[0].data?.value;
                    const at = Array.isArray(own) && typeof own[0] === "number"
                        ? own[0]
                        : typeof rows[0].axisValue === "number"
                            ? rows[0].axisValue
                            : NaN;
                    const day = Number.isFinite(at)
                        ? new Date(at as number).toLocaleDateString(undefined, {
                              weekday: "short",
                              month: "short",
                              day: "numeric",
                          })
                        : "";
                    const lines = rows.map((r) => {
                        const item = r.data?.value;
                        const band = Array.isArray(item) && typeof item[1] === "number" ? item[1] : null;
                        // The verdict word is API data reaching the tooltip's
                        // HTML — spell it out, never pass it through whole.
                        const word = String(
                            (r.data as { verdict?: string } | undefined)?.verdict ??
                                (band != null ? BANDS[band] : ""),
                        ).replace(/[<>]/g, "");
                        return `${r.seriesName} · <span style="color:${inkFor(word)}">${word}</span>`;
                    });
                    return `${day ? `${day}<br/>` : ""}${lines.join("<br/>")}`;
                },
            },
            series: shown.map(({ s, i }) => ({
                name: s.name,
                type: "line",
                // The nivo bump read: one curve per stock, swinging between
                // the bands instead of stair-stepping them.
                smooth: true,
                data: s.points.map((p) => ({
                    value: [p.at, p.band - 1],
                    verdict: p.verdict,
                    itemStyle: { color: inkFor(p.verdict) },
                })),
                showSymbol: true,
                symbol: "circle",
                symbolSize: 9,
                lineStyle: { width: 2.5, color: t.chart[i % t.chart.length] },
                itemStyle: { borderColor: t.surface.panel, borderWidth: 1.5 },
                // Hovering one line dims the rest — the tooltip already
                // speaks for that stock alone.
                emphasis: { focus: "series" },
                blur: { opacity: 0.15 },
            })),
        };
    }, [shown, t]);

    // The section draws the calendar under the chart for every case,
    // so an unplottable history shows that scaffold rather than a hole.
    if (!series.length) return null;

    return (
        <div>
            {/* The legend: the logos of what's actually plotted — each one
                switches its stock off — and the picker that puts it back. */}
            {series.length > 1 && (
                <div className="mb-2.5 flex flex-wrap items-center gap-2">
                    {shown.map(({ s, i }) => (
                        <button
                            key={s.name}
                            type="button"
                            title={`${s.name} — hide from the plot`}
                            aria-pressed="true"
                            onClick={() => toggle(s.name)}
                            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--hairline)] bg-transparent px-2.5 font-app-body text-label text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                        >
                            <TickerLogo symbol={s.name} size={16} />
                            <span className="max-w-[10ch] truncate">{s.name}</span>
                            <span
                                className="size-2 shrink-0 rounded-full"
                                style={{ background: t.chart[i % t.chart.length] }}
                                aria-hidden
                            />
                        </button>
                    ))}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                aria-label="Choose which stock trends to plot"
                                title="Choose which stock trends to plot"
                                className="ml-auto flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--hairline)] bg-transparent px-2.5 font-app-body text-label text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            >
                                {shown.length} of {series.length}
                                <ChevronDown size={13} aria-hidden />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            sideOffset={6}
                            className="min-w-[200px] rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-1.5"
                        >
                            <DropdownMenuLabel className="px-2.5 py-1 font-app-body text-label text-[var(--ink-tertiary)]">
                                Stock trends
                            </DropdownMenuLabel>
                            {series.map(({ name }) => (
                                <DropdownMenuCheckboxItem
                                    key={name}
                                    checked={!hidden.has(name)}
                                    onCheckedChange={() => toggle(name)}
                                    // Keep the menu open — this is a multi-select.
                                    onSelect={(e) => e.preventDefault()}
                                    className="gap-2.5 rounded-[6px] pr-2.5 pl-9 font-app-body text-body text-[var(--ink-primary)] data-[state=checked]:font-medium"
                                >
                                    <TickerLogo symbol={name} size={16} />
                                    <span className="truncate">{name}</span>
                                </DropdownMenuCheckboxItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}
            <Echart
                option={option}
                height={230}
                ariaLabel="Verdict trend: this agent's verdicts over time, plotted from Very Poor at the bottom to Excellent at the top"
            />
        </div>
    );
}

/**
 * The section's calendar — always on. The last twelve weeks as day cells
 * over the runs-per-day legend, shaded in bands by HOW MANY runs landed
 * on a day (0 / 1-3 / 4-10 / 11-14 / 15+, one accent ramp, never a
 * verdict colour: the calendar answers "how often", the plot above
 * answers "how good"), with the exact run count and the number of unique
 * stocks behind it on every hover. An empty cell is a day the agent did
 * not run; today carries a ring; days not yet reached stay blank. `note`
 * speaks only for the empty state — with runs on the board the cells say
 * it themselves.
 */
export function RunCalendar({
    points = [],
    note,
}: {
    points?: Array<AgentInsightPoint & { symbol?: string }>;
    note?: string;
}) {
    // One cell per local calendar day: how many runs landed on it and
    // which stocks those were. Days without a run stay absent.
    const byDay = new Map<string, { runs: number; stocks: Set<string> }>();
    for (const p of points) {
        const d = new Date(p.date);
        if (Number.isNaN(+d)) continue;
        const key = keyOf(d);
        let day = byDay.get(key);
        if (!day) {
            day = { runs: 0, stocks: new Set() };
            byDay.set(key, day);
        }
        day.runs += 1;
        if (p.symbol) day.stocks.add(p.symbol);
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // Columns are weeks, Monday first; the grid opens eleven weeks before
    // today's week so the last column always holds the week in progress.
    const start = new Date(today);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 7 * 11);

    const cells: { date: Date; future: boolean }[] = [];
    for (let i = 0; i < 12 * 7; i++) {
        const date = new Date(start);
        date.setDate(start.getDate() + i);
        cells.push({ date, future: date.getTime() > today.getTime() });
    }
    const runDays = cells.filter((c) => (byDay.get(keyOf(c.date))?.runs ?? 0) > 0).length;

    return (
        <div className="mt-4">
            <div
                className="flex gap-1.5"
                role="img"
                aria-label={`Calendar of the last twelve weeks — ${runDays ? `${runDays} day${runDays > 1 ? "s" : ""} with runs` : "no runs yet"}`}
            >
                {/* Weekday ticks on the rows that carry a letter. */}
                <div
                    aria-hidden
                    className="flex flex-col gap-1 font-app-body text-micro leading-[14px] text-[var(--ink-tertiary)]"
                >
                    {["M", "", "W", "", "F", "", ""].map((label, i) => (
                        <span key={i} className="h-[14px]">{label}</span>
                    ))}
                </div>
                <div className="grid grid-flow-col grid-rows-7 gap-1">
                    {cells.map(({ date, future }) => {
                        const entry = byDay.get(keyOf(date));
                        const runs = entry?.runs ?? 0;
                        const label = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
                        // The hover answers both questions: how many runs,
                        // and how many distinct stocks they covered.
                        const title = future
                            ? undefined
                            : entry
                                ? `${label} · ${runs} run${runs > 1 ? "s" : ""}${
                                      entry.stocks.size
                                          ? ` · ${entry.stocks.size} stock${entry.stocks.size > 1 ? "s" : ""}`
                                          : ""
                                  }`
                                : `${label} · no runs`;
                        return (
                            <span
                                key={keyOf(date)}
                                className={`size-[14px] rounded-[3px] ${future ? "invisible" : ""}`}
                                title={title}
                                style={{
                                    background: freqBg(runs),
                                    boxShadow:
                                        date.getTime() === today.getTime()
                                            ? "0 0 0 1.5px var(--ink-secondary)"
                                            : undefined,
                                }}
                            />
                        );
                    })}
                </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-app-body text-caption text-[var(--ink-secondary)]">Runs per day</span>
                {FREQ_BANDS.map(([n, label]) => (
                    <span key={label} className="flex items-center gap-1.5">
                        <span className="size-2 rounded-[3px]" style={{ background: freqBg(n) }} />
                        <span className="font-app-body text-caption text-[var(--ink-secondary)]">{label}</span>
                    </span>
                ))}
            </div>
            {note ? (
                <p className="mt-2 font-app-body text-body-sm text-[var(--ink-tertiary)]">{note}</p>
            ) : null}
        </div>
    );
}

/** The local day a cell stands for — the key both the map and the grid use. */
function keyOf(d: Date) {
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** The legend's bands — a representative run count and its label, cut
 *  at the same edges freqBg shades by. */
const FREQ_BANDS: [number, string][] = [
    [0, "0"],
    [1, "1-3"],
    [4, "4-10"],
    [11, "11-14"],
    [15, "15+"],
];

/** Cell shading for how many runs landed on a day — banded, one accent
 *  ramp, never a verdict colour: the calendar answers "how often", the
 *  plot above answers "how good". A zero day stays flat, so a day with
 *  no runs still reads as empty next to the lightest band. */
const freqBg = (runs: number) =>
    runs <= 0
        ? "var(--surface-recessed)"
        : `color-mix(in srgb, var(--accent-primary) ${
              runs <= 3 ? 25 : runs <= 10 ? 50 : runs <= 14 ? 72 : 92
          }%, var(--surface-recessed))`;

function InsightsSection({
    agentId,
    data,
    horizon,
    onRetry,
}: {
    agentId: string;
    data: AgentInsights | null | undefined;
    horizon: AgentHorizon;
    onRetry: () => void;
}) {
    if (data === undefined) {
        return (
            <section aria-label="Insights" className="min-w-0">
                <SectionTitle>Insights</SectionTitle>
                <div className="mt-4 flex items-center justify-center gap-2 py-10" role="status" aria-label="Loading insights">
                    <span className="size-4 animate-spin rounded-full border-2 border-[var(--ink-tertiary)] border-t-transparent" />
                    <span className="sr-only">Loading insights</span>
                </div>
            </section>
        );
    }

    if (data === null) {
        return (
            <section aria-label="Insights" className="min-w-0">
                <SectionTitle>Insights</SectionTitle>
                <div className="mt-4 flex items-center gap-2 py-6">
                    <span className="font-app-body text-body-sm text-[var(--ink-tertiary)]">Couldn’t load insights.</span>
                    <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
                </div>
            </section>
        );
    }

    return (
        <section aria-label="Insights" className="min-w-0">
            <SectionTitle>Insights</SectionTitle>

            {/* The chart only when there is something to curve; the
                calendar is the section's constant — shaded by each day's
                run count, a scaffold with the runs-per-day legend when
                there are none. */}
            {trendSeries(data.stocks).length > 0 ? (
                <div className="mt-4">
                    <VerdictTrend stocks={data.stocks} storageKey={agentId} />
                </div>
            ) : null}
            <RunCalendar
                points={data.stocks.flatMap((s) =>
                    s.history.map((p) => ({ ...p, symbol: s.symbol })),
                )}
                note={
                    data.stocks.length === 0
                        ? "No runs yet — verdicts land here the day the agent runs."
                        : undefined
                }
            />
            {data.stocks.length === 0 ? null : (
                <ul className="mt-4 flex flex-col gap-2">
                    {data.stocks.map((s) => (
                        <li
                            key={`${s.source || ""}:${s.symbol}`}
                            className="flex h-11 items-center gap-3 overflow-hidden rounded-[10px] border border-[var(--hairline)] bg-transparent px-3.5"
                        >
                            <a
                                href={`/stock/${encodeURIComponent(s.symbol)}?source=${encodeURIComponent(s.source || "")}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`Open ${s.symbol} stock page`}
                                className="flex shrink-0 items-center gap-2 rounded-[6px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                            >
                                <TickerLogo symbol={s.symbol} size={20} />
                                <span className="truncate font-app-body text-body font-medium text-[var(--ink-primary)] hover:underline">
                                    {s.symbol}
                                </span>
                            </a>
                            <span className="flex min-w-0 items-center gap-2">
                                <VerdictChip label={s.last_verdict} />
                                {s.last_verdict_date ? (
                                    <span className="shrink-0 font-app-body text-label text-[var(--ink-secondary)]">
                                        {shortDay(s.last_verdict_date)}
                                    </span>
                                ) : null}
                            </span>
                            <span className="ml-auto flex shrink-0 items-baseline gap-1.5">
                                <span
                                    className="font-app-body text-body-sm tabular-nums"
                                    style={{
                                        color: s.price
                                            ? s.price.change_pct >= 0
                                                ? "var(--signal-positive-text)"
                                                : "var(--signal-negative-text)"
                                            : "var(--ink-secondary)",
                                    }}
                                >
                                    {s.price ? pctText(s.price.change_pct) : "—"}
                                </span>
                                <span className="font-app-body text-micro text-[var(--ink-secondary)]">
                                    since verdict
                                </span>
                            </span>
                            <Ic acc={s.accuracy?.[horizon]} />
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

const BACK_CLS =
    "inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 font-app-body text-body-sm text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";

export default function AgentDetail() {
    const { id = "" } = useParams();
    const defaultModel = useDefaultModel();
    // undefined = loading; null = not found.
    const [card, setCard] = useState<AgentCardSummary | null | undefined>(undefined);
    // undefined = loading, null = failed; the card still renders without it.
    const [insights, setInsights] = useState<AgentInsights | null | undefined>(undefined);
    // Which window the rating accuracy reads over — the toggle lives in the
    // stat rail, the number follows it down into the stock rows. 1W first:
    // it's the only window fresh verdicts can have aged past.
    const [horizon, setHorizon] = useState<AgentHorizon>("1w");

    // Schedules for this agent
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [jobsLoading, setJobsLoading] = useState(true);
    const [scheduleOpen, setScheduleOpen] = useState(false);
    const [deletingJob, setDeletingJob] = useState<CronJobRow | null>(null);
    /** The job the dialog is open to edit — null = creating a new one. */
    const [editingJob, setEditingJob] = useState<CronJobRow | null>(null);
    const [busyJobId, setBusyJobId] = useState<string | null>(null);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((all) => { if (alive) setCard(all.find((a) => a.id === id) ?? null); })
            .catch(() => { if (alive) setCard(null); });
        return () => { alive = false; };
    }, [id]);

    const loadInsights = useCallback(() => {
        setInsights(undefined);
        AgentService.insights(id)
            .then(setInsights)
            .catch(() => setInsights(null));
    }, [id]);

    useEffect(() => {
        loadInsights();
    }, [loadInsights]);

    const loadJobs = useCallback(() => {
        setJobsLoading(true);
        AnalysisService.listCronJobs()
            .then((r) => {
                const all = Array.isArray(r) ? r : [];
                // filter to this agent
                setJobs(all.filter((j) => j.payload.kind === "agentTurn" && j.payload.agent_id === id));
            })
            .catch(() => setJobs([]))
            .finally(() => setJobsLoading(false));
    }, [id]);

    useEffect(() => {
        loadJobs();
        window.addEventListener("cron-jobs-changed", loadJobs);
        return () => window.removeEventListener("cron-jobs-changed", loadJobs);
    }, [loadJobs]);

    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(t);
    }, []);

    const toggleJob = async (job: CronJobRow) => {
        setBusyJobId(job.id);
        try {
            await AnalysisService.setCronJobEnabled(job.id, !job.enabled);
        } catch (e) {
            toaster.create({ title: "Couldn’t update the schedule", description: errorCopy(e, "The schedule change didn’t save — try again."), type: "error" });
        } finally {
            setBusyJobId(null);
        }
    };

    const confirmDeleteJob = async () => {
        if (!deletingJob) return;
        setBusyJobId(deletingJob.id);
        try {
            await AnalysisService.deleteCronJob(deletingJob.id);
            toaster.create({ title: "Schedule deleted", type: "success" });
            setDeletingJob(null);
        } catch (e) {
            toaster.create({ title: "Couldn’t delete the schedule", description: errorCopy(e, "The schedule didn’t delete — try again."), type: "error" });
        } finally {
            setBusyJobId(null);
        }
    };

    if (card === undefined) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="space-y-3 px-4 py-4" role="status" aria-label="Loading agent">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-9 animate-pulse rounded-[6px] bg-[var(--surface-recessed)]" />
                        ))}
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }
    if (!card) {
        return (
            <WorkspaceDesk section="agents">
                <DeskPanel heading="Agent">
                    <div className="flex flex-col items-center justify-center px-5 py-14 text-center">
                        <p className="font-app-body text-body-lg text-[var(--ink-primary)]">Agent not found.</p>
                        <Button className="mt-4" variant="outline" size="sm" asChild>
                            <Link to="/workspace/agents">Back to Agents</Link>
                        </Button>
                    </div>
                </DeskPanel>
            </WorkspaceDesk>
        );
    }

    const typeLabel = humanize(card.type);

    return (
        <WorkspaceDesk section="agents">
            <DeskPanel
                heading="Agent"
                actions={
                    <span className="flex items-center gap-2">
                        {!card.built_in && (
                            <Button asChild size="sm" className="h-8 gap-1.5 px-3.5">
                                <Link to={`/workspace/agents/${encodeURIComponent(card.id)}/edit`}>
                                    <Pencil className="size-3.5" /> Edit
                                </Link>
                            </Button>
                        )}
                        <Link to="/workspace/agents" className={BACK_CLS}>
                            <ArrowLeft className="size-3.5" aria-hidden /> Agents
                        </Link>
                    </span>
                }
            >
                <div className="flex flex-col gap-8 px-5 pb-10 pt-5 md:gap-10 md:px-7 md:pb-12 md:pt-7">
                    {/* Hero: identity and the headline numbers — one band, no box */}
                    <header className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between md:gap-8">
                        <div className="flex min-w-0 items-center gap-5">
                            <AgentIcon name={card.name} icon={card.icon} size={112} className="shrink-0" />
                            <div className="flex min-w-0 flex-col gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                                    <span className="min-w-0 truncate font-app-body text-[26px] md:text-[32px] font-semibold leading-tight tracking-[-0.02em] text-[var(--ink-primary)]">
                                        {card.name}
                                    </span>
                                    {card.built_in && (
                                        <span
                                            className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 font-app-body text-body-sm font-medium leading-none"
                                            style={{
                                                background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                                color: "var(--accent-primary)",
                                            }}
                                        >
                                            <BadgeCheck className="size-4" aria-hidden /> Built-in
                                        </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <span
                                        className="shrink-0 rounded-full px-2 py-0.5 font-app-body text-label font-normal"
                                        style={{
                                            background: "color-mix(in srgb, var(--accent-primary) 12%, transparent)",
                                            color: "var(--accent-primary)",
                                        }}
                                    >
                                        {typeLabel}
                                    </span>
                                    <span className="font-app-body text-body-sm font-normal text-[var(--ink-secondary)]">
                                        {card.built_in ? "Ships with Relativity" : "Your agent"}
                                    </span>
                                </div>
                                {card.description && (
                                    <p className="max-w-[58ch] font-app-body text-body-sm leading-[1.5] text-[var(--ink-secondary)]">
                                        {card.description}
                                    </p>
                                )}
                            </div>
                        </div>
                        {/* Stat rail: the numbers the hero exists to frame */}
                        <div className="flex shrink-0 flex-wrap items-start gap-7 md:gap-9 md:pt-1.5">
                            <Stat
                                value={insights == null ? "—" : insights.stocks_analyzed}
                                label="stocks analyzed"
                            />
                            <Stat
                                value={jobsLoading ? "—" : jobs.length}
                                label={jobs.length === 1 ? "schedule" : "schedules"}
                            />
                            <AccuracyStat
                                accuracy={insights?.accuracy?.[horizon]}
                                horizon={horizon}
                                onHorizon={setHorizon}
                            />
                        </div>
                    </header>

                    {/* The field: wide Insights left; Schedules and Details
                        stacked right — sections sit bare on the panel, held by
                        tint and air, never by a box around them */}
                    <div className="grid gap-8 md:grid-cols-[1.6fr_1fr] md:gap-10">
                        <InsightsSection agentId={id} data={insights} horizon={horizon} onRetry={loadInsights} />

                        <div className="flex min-w-0 flex-col gap-8 md:gap-10">
                            {/* Schedules */}
                            <section className="min-w-0">
                                <SectionTitle
                                    action={
                                        <Button size="sm" className="h-8 shrink-0 gap-1.5 px-3.5" onClick={() => { setEditingJob(null); setScheduleOpen(true); }}>
                                            <Plus className="size-4" /> New schedule
                                        </Button>
                                    }
                                >
                                    Schedules
                                </SectionTitle>
                                <p className="mt-1.5 font-app-body text-label text-[var(--ink-secondary)]">
                                    Runs set for this agent
                                </p>
                                <div className="mt-4">
                                    {jobsLoading ? (
                                        <div className="py-6 font-app-body text-body-sm text-[var(--ink-secondary)]">Loading schedules</div>
                                    ) : jobs.length === 0 ? (
                                        <div className="py-5">
                                            <p className="font-app-body text-body text-[var(--ink-primary)]">No schedules yet</p>
                                            <p className="mt-1 font-app-body text-body-sm text-[var(--ink-secondary)]">Set this agent to run on a schedule.</p>
                                        </div>
                                    ) : (
                                        <ul className="flex flex-col gap-2">
                                            {jobs.map((job) => {
                                                const name = payloadName(job.payload);
                                                const symbol = job.payload.kind === "agentTurn" ? job.payload.symbol : null;
                                                const source = job.payload.kind === "agentTurn" ? job.payload.source : "";
                                                const running = job.state?.runningAtMs != null;
                                                const paused = !job.enabled;
                                                const when = running ? "Now" : paused ? "Paused" : job.state?.nextRunAtMs != null ? timeUntil(job.state.nextRunAtMs, now) : "—";
                                                return (
                                                    <li key={job.id} className="flex h-11 items-center gap-3 overflow-hidden rounded-[10px] border border-[var(--hairline)] bg-transparent px-3.5">
                                                        {symbol && (
                                                            <a
                                                                href={`/stock/${encodeURIComponent(symbol)}?source=${encodeURIComponent(source || "")}`}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                title={`Open ${symbol} stock page`}
                                                                className="flex min-w-0 items-center gap-2 rounded-[6px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                            >
                                                                <TickerLogo symbol={symbol} size={20} />
                                                                <span className="min-w-0 truncate font-app-body text-body font-medium text-[var(--ink-primary)] hover:underline">
                                                                    {symbol}
                                                                </span>
                                                            </a>
                                                        )}
                                                        {!symbol && (
                                                            <span className="min-w-0 truncate font-app-body text-body font-medium text-[var(--ink-primary)]">
                                                                {name}
                                                            </span>
                                                        )}
                                                        <span className="min-w-0 truncate font-app-body text-label text-[var(--ink-secondary)]">
                                                            {scheduleLabel(job.schedule)}
                                                        </span>
                                                        <span className="ml-auto shrink-0 font-app-body text-label tabular-nums text-[var(--ink-secondary)]">{when}</span>
                                                        <button
                                                            type="button"
                                                            aria-label={`Edit schedule for ${name}`}
                                                            disabled={busyJobId === job.id}
                                                            onClick={() => { setEditingJob(job); setScheduleOpen(true); }}
                                                            className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                        >
                                                            <Pencil size={16} aria-hidden />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            aria-label={paused ? `Resume ${name}` : `Pause ${name}`}
                                                            disabled={busyJobId === job.id}
                                                            onClick={() => void toggleJob(job)}
                                                            className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                        >
                                                            {paused ? <Play size={16} aria-hidden /> : <Pause size={16} aria-hidden />}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            aria-label={`Delete schedule for ${name}`}
                                                            disabled={busyJobId === job.id}
                                                            onClick={() => setDeletingJob(job)}
                                                            className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                        >
                                                            <Trash2 size={16} aria-hidden />
                                                        </button>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    )}
                                </div>
                            </section>

                            {/* Details */}
                            <section className="min-w-0">
                                <SectionTitle>Details</SectionTitle>
                                <div className="mt-4 flex flex-col gap-6">
                                    <div>
                                        <p className="font-app-body text-label text-[var(--ink-secondary)]">Skills</p>
                                        <div className="mt-2.5">
                                            {card.skills.length ? <SkillChips ids={card.skills} /> : <p className={VALUE_CLS}>None</p>}
                                        </div>
                                    </div>
                                    <div>
                                        <p className="font-app-body text-label text-[var(--ink-secondary)]">Configuration</p>
                                        <dl className="mt-2.5 grid grid-cols-[124px_minmax(0,1fr)] gap-x-3 gap-y-2 font-app-body text-body-sm">
                                            <dt className="text-[var(--ink-secondary)]">Model</dt>
                                            <dd className="min-w-0 break-words text-[var(--ink-primary)]">{card.llm === "default_llm" ? defaultModel || "default" : card.llm}</dd>
                                            <dt className="text-[var(--ink-secondary)]">Rate limit</dt>
                                            <dd className="text-[var(--ink-primary)]">{card.max_rpm != null ? `${card.max_rpm} calls/min` : "None"}</dd>
                                            <dt className="text-[var(--ink-secondary)]">Retries</dt>
                                            <dd className="text-[var(--ink-primary)]">{card.max_retry_limit ?? "None"}</dd>
                                            <dt className="text-[var(--ink-secondary)]">Code execution</dt>
                                            <dd className="text-[var(--ink-primary)]">{card.allow_code_execution ? "Allowed" : "Off"}</dd>
                                            <dt className="text-[var(--ink-secondary)]">Todo list</dt>
                                            <dd className="text-[var(--ink-primary)]">{card.todo_list ? "On" : "Off"}</dd>
                                            <dt className="text-[var(--ink-secondary)]">Subagents</dt>
                                            <dd className="text-[var(--ink-primary)]">{card.subagents.length ? `${card.subagents.length} configured` : "None"}</dd>
                                            <dt className="text-[var(--ink-secondary)]">Permissions</dt>
                                            <dd className="text-[var(--ink-primary)]">{card.permissions.length ? `${card.permissions.length} rules` : "Default"}</dd>
                                        </dl>
                                    </div>
                                    <div>
                                        <p className="font-app-body text-label text-[var(--ink-secondary)]">Default tools</p>
                                        <div className="mt-2.5">
                                            {/* yfinance rides every run via the New Run
                                                toggle — not card config, so not listed. */}
                                            <Chips
                                                values={card.tools.filter((t) => sourceForTool(t) !== "yahoo")}
                                                empty="Every configured tool"
                                            />
                                        </div>
                                    </div>
                                    {card.instructions && (
                                        <div>
                                            <p className="font-app-body text-label text-[var(--ink-secondary)]">Instructions</p>
                                            <details className="mt-2.5 rounded-[10px] bg-[var(--surface-recessed)] p-4">
                                                <summary className="cursor-pointer font-app-body text-body-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]">
                                                    Show instructions
                                                </summary>
                                                <div className="mt-3 max-h-[420px] overflow-y-auto whitespace-pre-wrap font-app-body text-body-sm leading-[1.6] text-[var(--ink-secondary)]">
                                                    {card.instructions}
                                                </div>
                                            </details>
                                        </div>
                                    )}
                                </div>
                            </section>
                        </div>
                    </div>
                </div>
                {/* Mounted per open, so the form starts from the job it is
                    editing rather than a stale draft. */}
                {scheduleOpen && (
                    <ScheduleDialog
                        open
                        onOpenChange={(o) => {
                            setScheduleOpen(o);
                            if (!o) {
                                setEditingJob(null);
                                loadJobs();
                            }
                        }}
                        presetAgentId={id}
                        job={editingJob ?? undefined}
                    />
                )}
                <ConfirmDialog
                    open={!!deletingJob}
                    title="Delete schedule?"
                    message="This stops future runs for this schedule. This can’t be undone."
                    confirmLabel="Delete schedule"
                    busy={busyJobId === deletingJob?.id}
                    onCancel={() => setDeletingJob(null)}
                    onConfirm={() => void confirmDeleteJob()}
                />
            </DeskPanel>
        </WorkspaceDesk>
    );
}
