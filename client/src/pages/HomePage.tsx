import { useEffect, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Plus, Newspaper } from "lucide-react";
import { ClockIcon } from "@/components/icons/clock";
import { PlayIcon } from "@/components/icons/play";
import { BotIcon } from "@/components/icons/bot";
import { useIconHover } from "@/components/icons/useIconHover";
import { AnalysisService, AgentService, API_BASE, PluginService, scheduleLabel, type AgentCardSummary, type CronJobRow, type PluginSummary } from "@/db";
import sp500Logo from "@/assets/indices/s-and-p-500.svg";
import nasdaq100Logo from "@/assets/indices/nasdaq-100.svg";
import sensexLogo from "@/assets/indices/bse-sensex.svg";
import WatchlistPanel from "@/components/WatchlistPanel";
import ComingSoonBadge from "@/components/ComingSoonBadge";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";
import AgentIcon from "@/components/shared/AgentIcon";
import { TickerLogo, FlagLogo } from "@/lib/sourceLogos";

/** Shared card shell: the inbox, opportunities, the market overview and
 *  every watchlist on home. */
const CARD_CLS = "card-shadow rounded-[8px] bg-[var(--surface-floating)]";

/** Skeleton bar ink — a translucent step of the page ink, so the same
 *  value reads as a quiet fill on the white card and the dark one alike. */
const FILL_CLS = "bg-[color-mix(in_srgb,var(--ink-primary)_9%,transparent)]";

/** Big borderless pill shown under an empty section. */
function BigGhost({ to, icon: Icon, children }: { to: string; icon: ComponentType<{ size?: number }>; children: ReactNode }) {
    return (
        <Link
            to={to}
            className="mt-3 flex h-12 w-full items-center justify-center gap-2.5 rounded-[10px] border-0 bg-[var(--surface-raised)] font-app-body text-[14px] font-normal text-[var(--ink-secondary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)]"
        >
            <Icon size={16} />
            {children}
        </Link>
    );
}

/** Compact label for a wall-clock ms: "in 2h" when it points forward,
 *  "2h ago" back, "now"/"just now" inside the first minute. */
function fmtWhen(ms: number, future: boolean): string {
    const diff = Math.abs(ms - Date.now());
    const mins = Math.floor(diff / 60_000);
    if (mins < 1) return future ? "now" : "just now";
    let out: string;
    if (mins < 60) out = `${mins}m`;
    else if (mins < 60 * 24) out = `${Math.floor(mins / 60)}h`;
    else out = `${Math.floor(mins / (60 * 24))}d`;
    return future ? `in ${out}` : `${out} ago`;
}

const PASSED = ["success", "complete", "completed", "ok"];
const FAILED = ["error", "failed", "timeout", "canceled", "cancelled"];

/** The agent a scheduled run rides: the payload's agent card, falling back
 *  to the built-in Default, then to the raw id spelled out. */
function agentFor(job: CronJobRow, agents: AgentCardSummary[]): AgentCardSummary | undefined {
    if (job.payload.kind !== "agentTurn") return undefined;
    const id = job.payload.agent_id;
    return agents.find((a) => a.id === id) ?? agents.find((a) => a.id === "default");
}

/** Scheduled agents as an inbox — one row per recurring run, read like a
 *  status from a coworker: the agent's mark, its name, a one-line status
 *  (cadence · last outcome) and the time on the right. Rows sort live
 *  runs first, then by next run, paused last. */
function ScheduledAgentsCard({ jobs, agents }: { jobs: CronJobRow[]; agents: AgentCardSummary[] }) {
    const sorted = [...jobs].sort((a, b) => {
        const rank = (j: CronJobRow) => (j.state?.runningAtMs != null ? 0 : j.enabled ? 1 : 2);
        const next = (j: CronJobRow) => j.state?.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
        return rank(a) - rank(b) || next(a) - next(b);
    });

    return (
        <section aria-label="Scheduled agents" data-testid="scheduled-agents" className={`${CARD_CLS} h-full p-3`}>
            <div className="flex items-center justify-between px-1">
                <h2 className="font-app-body text-[13px] font-normal text-[var(--ink-tertiary)]">Scheduled agents</h2>
                <Link
                    to="/workspace/agents?tab=schedule"
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-1 font-app-body text-[12px] font-normal text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none"
                >
                    <Plus size={13} aria-hidden="true" />
                    Schedule
                </Link>
            </div>

            {sorted.length > 0 ? (
                <ul className="mt-1.5">
                    {sorted.map((job) => {
                        const agent = agentFor(job, agents);
                        const running = job.state?.runningAtMs != null;
                        const symbol = job.payload.kind === "agentTurn" ? job.payload.symbol : null;
                        const status = String(job.state?.lastStatus || "").toLowerCase();
                        const outcome = running
                            ? "Running now"
                            : !status
                                ? "Waiting for the first run"
                                : PASSED.includes(status)
                                    ? "Last run passed"
                                    : FAILED.includes(status)
                                        ? "Last run failed"
                                        : `Last run ${job.state.lastStatus}`;
                        const when = running
                            ? "now"
                            : !job.enabled
                                ? "Paused"
                                : job.state?.nextRunAtMs != null
                                    ? fmtWhen(job.state.nextRunAtMs, true)
                                    : job.state?.lastRunAtMs != null
                                        ? fmtWhen(job.state.lastRunAtMs, false)
                                        : "—";
                        const href = job.state?.lastRunId
                            ? `/runs/${encodeURIComponent(job.state.lastRunId)}`
                            : agent
                                ? `/workspace/agents/${encodeURIComponent(agent.id)}`
                                : "/workspace/agents?tab=schedule";
                        const preview = `${outcome} · ${scheduleLabel(job.schedule)}`;
                        // The time tag reads as a mini card: paused sits quiet
                        // and recessed, an armed schedule wears the accent,
                        // a live run the live signal.
                        const whenTone = !job.enabled
                            ? { bg: "var(--surface-recessed)", color: "var(--ink-secondary)" }
                            : running
                                ? { bg: "color-mix(in srgb, var(--signal-live) 14%, transparent)", color: "var(--signal-live)" }
                                : { bg: "color-mix(in srgb, var(--accent-primary) 12%, transparent)", color: "var(--accent-primary)" };

                        return (
                            <li
                                key={job.id}
                                className="relative flex items-center gap-3 rounded-[8px] px-2 py-2.5 transition-colors hover:[background-color:var(--surface-raised-hover)]"
                            >
                                <Link
                                    to={href}
                                    aria-label={`${!agent?.name || agent.name === "Default" ? "Relativity agent" : agent.name} — ${outcome}`}
                                    title={job.state?.lastError || preview}
                                    className="absolute inset-0 rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                                />
                                <AgentIcon name={agent?.name || "Default"} icon={agent?.icon} size={36} />
                                <span className="flex min-w-0 flex-1 flex-col gap-1">
                                    <span className="flex min-w-0 items-baseline gap-2">
                                        <span className="truncate font-app-body text-[13.5px] font-normal text-[var(--ink-primary)]">
                                            {!agent?.name || agent.name === "Default" ? "Relativity agent" : agent.name}
                                        </span>
                                        {symbol && (
                                            <span className="shrink-0 font-app-body text-[11px] font-normal text-[var(--ink-tertiary)]">
                                                {symbol}
                                            </span>
                                        )}
                                    </span>
                                    <span className="flex min-w-0 items-center gap-1.5">
                                        {running && (
                                            <span
                                                aria-hidden="true"
                                                className="size-[6px] shrink-0 animate-pulse rounded-full"
                                                style={{ background: "var(--signal-live)" }}
                                            />
                                        )}
                                        <span className="truncate font-app-body text-[12px] font-normal text-[var(--ink-tertiary)]">
                                            {outcome}
                                            {/* The cadence is the line's live
                                                part — it wears the accent. */}
                                            <span className="text-[var(--accent-primary)]">
                                                {" · "}{scheduleLabel(job.schedule)}
                                            </span>
                                        </span>
                                    </span>
                                </span>
                                <span
                                    className="card-shadow shrink-0 rounded-[6px] px-1.5 py-0.5 font-app-body text-[11px] font-normal tabular-nums"
                                    style={{ background: whenTone.bg, color: whenTone.color }}
                                >
                                    {when}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <BigGhost to="/workspace/agents?tab=schedule" icon={ClockIcon}>
                    Schedule your first agent
                </BigGhost>
            )}
        </section>
    );
}

/** Opportunities — a news carousel that hasn't launched. The header carries
 *  the "Coming soon" mark; the body sketches the cards that will live here
 *  (thumbnail + two lines, widths varied so it reads as headlines), so the
 *  shape of the feature is visible without faking content. */
function OpportunitiesCard() {
    const rows = [
        { w: "72%", s: "42%" },
        { w: "58%", s: "34%" },
        { w: "66%", s: "50%" },
    ];
    return (
        <section aria-label="Opportunities" data-testid="opportunities" className={`${CARD_CLS} h-full p-3`}>
            <div className="flex items-center justify-between px-1">
                <h2 className="flex items-center gap-1.5 font-app-body text-[13px] font-normal text-[var(--ink-tertiary)]">
                    <Newspaper size={14} aria-hidden="true" />
                    Opportunities
                </h2>
                <ComingSoonBadge />
            </div>
            <div className="mt-3 flex flex-col gap-3.5 px-1 pb-2">
                {rows.map((r, i) => (
                    <div key={i} className="flex items-center gap-3" aria-hidden="true">
                        <span className={`size-9 shrink-0 rounded-[6px] ${FILL_CLS}`} />
                        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <span className={`h-2 rounded-full ${FILL_CLS}`} style={{ width: r.w }} />
                            <span className={`h-2 rounded-full ${FILL_CLS}`} style={{ width: r.s }} />
                        </span>
                    </div>
                ))}
            </div>
            <p className="mt-1 px-1 font-app-body text-[12px] font-normal text-[var(--ink-tertiary)]">
                Market opportunities, surfaced daily by your agents.
            </p>
        </section>
    );
}

/** The home section switch, above the watchlist. Portfolios has no feature
 *  behind it yet, so it renders disabled: visible, honest, inert. */
function SectionToggle() {
    return (
        <div
            role="group"
            aria-label="Home sections"
            className="section-toggle inline-flex w-fit items-center gap-0.5 rounded-full p-0.5"
        >
            <button
                type="button"
                aria-pressed="true"
                className="h-7 cursor-pointer rounded-full bg-[var(--surface-floating)] px-3.5 font-app-body text-[12.5px] font-medium text-[var(--ink-primary)]"
            >
                Watchlist
            </button>
            <button
                type="button"
                disabled
                aria-disabled="true"
                title="Portfolios — coming soon"
                className="h-7 cursor-not-allowed rounded-full px-3.5 font-app-body text-[12.5px] font-normal text-[var(--ink-tertiary)] opacity-60"
            >
                Portfolios
            </button>
        </div>
    );
}

/** The market overview's region switch — the same two markets the rest of
 *  the app covers, each with its flag. The track is the recessed ink so the
 *  selected side reads against the card it sits on. */
function RegionToggle({ region, onRegion }: { region: "us" | "in"; onRegion: (r: "us" | "in") => void }) {
    return (
        <div
            role="group"
            aria-label="Market region"
            className="inline-flex items-center gap-0.5 rounded-full bg-[var(--surface-recessed)] p-0.5"
        >
            {(["us", "in"] as const).map((r) => (
                <button
                    key={r}
                    type="button"
                    aria-pressed={region === r}
                    onClick={() => onRegion(r)}
                    className={`flex h-6 cursor-pointer items-center gap-1.5 rounded-full px-2.5 font-app-body text-[11px] transition-colors ${
                        region === r
                            ? "bg-[var(--surface-floating)] font-medium text-[var(--ink-primary)] shadow-[0_1px_3px_rgba(0,0,0,0.12)]"
                            : "text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
                    }`}
                >
                    <FlagLogo source={r === "in" ? "NSE" : "SEC"} size={13} />
                    {REGIONS[r].label}
                </button>
            ))}
        </div>
    );
}

/** Indices per region — the same two markets the run sources cover. */
const REGIONS: Record<"us" | "in", { label: string; indices: { symbol: string; name: string; logo?: string }[] }> = {
    us: {
        label: "US",
        indices: [
            { symbol: "^GSPC", name: "S&P 500", logo: sp500Logo },
            { symbol: "^NDX", name: "Nasdaq 100", logo: nasdaq100Logo },
            { symbol: "^DJI", name: "Dow Jones" },
        ],
    },
    in: {
        label: "India",
        indices: [
            { symbol: "^BSESN", name: "Sensex", logo: sensexLogo },
            { symbol: "^NSEI", name: "Nifty 50" },
        ],
    },
};

type IndexQuote = { last: number | null; pct: number | null };

/** One intraday fetch per index (server caches 60s) — the tile's Last and
 *  day change read the same closes, so they never drift. */
function useIndexQuotes(region: "us" | "in"): Record<string, IndexQuote> {
    const [map, setMap] = useState<Record<string, IndexQuote>>({});
    const symbols = REGIONS[region].indices.map((i) => i.symbol).join(",");

    useEffect(() => {
        let alive = true;
        Promise.all(
            symbols.split(",").map((symbol) =>
                fetch(`${API_BASE}/market/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m`, { cache: "no-store" })
                    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
                    .then((d: { closes?: number[]; previous_close?: number | null }) => {
                        const closes: number[] = d.closes || [];
                        if (closes.length < 2) return [symbol, null] as const;
                        const last = closes[closes.length - 1];
                        const prev = typeof d.previous_close === "number" ? d.previous_close : null;
                        const pct = prev ? ((last - prev) / prev) * 100 : null;
                        return [symbol, { last, pct }] as const;
                    })
                    .catch(() => [symbol, null] as const),
            ),
        ).then((entries) => {
            if (!alive) return;
            const out: Record<string, IndexQuote> = {};
            for (const [symbol, q] of entries) if (q) out[symbol] = q;
            setMap(out);
        });
        return () => { alive = false; };
    }, [symbols]);

    return map;
}

/** Market overview — the image's card: a region switch and one tile per
 *  index (logo, name, last, day change). The region is owned by the page
 *  so the TradingView widgets below follow it. */
function MarketOverviewCard({ region, onRegion }: { region: "us" | "in"; onRegion: (r: "us" | "in") => void }) {
    const quotes = useIndexQuotes(region);
    const indices = REGIONS[region].indices;

    return (
        <section aria-label="Market overview" data-testid="market-overview" className={`${CARD_CLS} p-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <h2 className="font-app-body text-[13px] font-normal text-[var(--ink-tertiary)]">Market overview</h2>
                <RegionToggle region={region} onRegion={onRegion} />
            </div>
            <div className={`mt-2.5 grid gap-2.5 ${region === "in" ? "sm:grid-cols-[repeat(2,minmax(0,1fr))]" : "sm:grid-cols-[repeat(3,minmax(0,1fr))]"}`}>
                {indices.map((idx) => {
                    const q = quotes[idx.symbol];
                    const pct = q?.pct;
                    return (
                        <div key={idx.symbol} className="flex min-w-0 items-center gap-2 rounded-[8px] bg-[var(--surface-recessed)] p-2.5">
                            {idx.logo ? (
                                <img src={idx.logo} alt="" aria-hidden="true" className="size-6 shrink-0 rounded-full object-contain" />
                            ) : (
                                <TickerLogo symbol={idx.symbol} size={24} />
                            )}
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
                                <span className="truncate font-app-body text-[11px] font-normal text-[var(--ink-tertiary)]">{idx.name}</span>
                                <span className="truncate whitespace-nowrap font-app-body text-[13px] font-normal text-[var(--ink-primary)]">
                                    {/* Five-figure indices drop the decimals so the value never truncates */}
                                    {q?.last != null ? q.last.toLocaleString(undefined, { maximumFractionDigits: q.last >= 10000 ? 0 : 2 }) : "—"}
                                </span>
                            </div>
                            <span
                                className="w-12 shrink-0 text-right font-app-body text-[11.5px] font-normal tabular-nums"
                                style={{ color: pct == null ? "var(--ink-tertiary)" : pct >= 0 ? "var(--signal-up)" : "var(--signal-down)" }}
                            >
                                {pct != null ? `${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(2)}%` : "—"}
                            </span>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

/** One TradingView embed in a card shell: the heatmap, the market overview
 *  and the stock screener, side by side. The script re-injects on theme
 *  change (TvWidget handles that); the height lives on the wrapper because
 *  the embed overwrites its own container with height:100%. */
function WidgetCard({ name, config, testId }: { name: string; config: Record<string, unknown>; testId: string }) {
    return (
        <div className={`${CARD_CLS} h-[360px] overflow-hidden p-1.5`} data-testid={testId}>
            <TvWidget
                src={EMBED(name)}
                config={config}
                className="h-full w-full"
            />
        </div>
    );
}

const HEATMAP_CONFIG = {
    exchanges: [],
    dataSource: "SPX500",
    grouping: "sector",
    blockSize: "market_cap_basic",
    blockColor: "change",
    symbolUrl: "",
    hasTopBar: false,
    isDataSetEnabled: false,
    isZoomEnabled: true,
    hasSymbolTooltip: true,
    isMonoSize: false,
};

const OVERVIEW_TABS = [
    {
        title: "Indices",
        symbols: [
            { s: "FOREXCOM:SPXUSD", d: "S&P 500" },
            { s: "FOREXCOM:NSXUSD", d: "Nasdaq 100" },
            { s: "BSE:SENSEX", d: "Sensex" },
            { s: "FTSE:UKX", d: "FTSE 100" },
            { s: "FOREXCOM:NI225", d: "Nikkei 225" },
        ],
    },
    {
        title: "Stocks",
        symbols: [
            { s: "NASDAQ:AAPL", d: "Apple" },
            { s: "NASDAQ:NVDA", d: "NVIDIA" },
            { s: "NASDAQ:MSFT", d: "Microsoft" },
            { s: "NASDAQ:AMZN", d: "Amazon" },
            { s: "NASDAQ:TSLA", d: "Tesla" },
        ],
    },
];

const SCREENER_CONFIG = {
    defaultColumn: "overview",
    defaultScreen: "most_capitalized",
    showToolbar: false,
};

/** India's tabs for the market-overview embed — the same shape as the US
 *  ones (the region switch swaps the whole config, and the embed re-injects). */
const OVERVIEW_TABS_IN = [
    {
        title: "Indices",
        symbols: [
            { s: "BSE:SENSEX", d: "Sensex" },
            { s: "NSE:NIFTY", d: "Nifty 50" },
            { s: "NSE:BANKNIFTY", d: "Bank Nifty" },
        ],
    },
    {
        title: "Stocks",
        symbols: [
            { s: "NSE:RELIANCE", d: "Reliance" },
            { s: "NSE:TCS", d: "TCS" },
            { s: "NSE:HDFCBANK", d: "HDFC Bank" },
            { s: "NSE:INFY", d: "Infosys" },
            { s: "NSE:SBIN", d: "SBI" },
        ],
    },
];

export default function HomePage() {
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [runs, setRuns] = useState<any[]>([]);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    // Market region — the overview's tiles AND the three TradingView
    // widgets below it all read from this one switch.
    const [region, setRegion] = useState<"us" | "in">("us");
    // The CTAs' icons are the animated kind — hovering the pill plays the
    // glyph (the clock winds, the play triangle nudges into its frame, the
    // bot nods).
    const scheduleHover = useIconHover();
    const runHover = useIconHover();
    const exploreHover = useIconHover();
    const navigate = useNavigate();

    // The CTA's "N" hint has to be true: press N anywhere outside a field.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
            navigate("/new-run");
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [navigate]);

    // The watchlist panel fetches its own lists; home feeds it the runs and
    // knowledge it reads verdicts and agent names from.
    useEffect(() => {
        Promise.allSettled([
            AnalysisService.listCronJobs(),
            AnalysisService.listAnalyses(),
            PluginService.list(),
            AgentService.list(),
        ]).then(([s, r, a, g]) => {
            if (s.status === "fulfilled" && Array.isArray(s.value)) setJobs(s.value);
            if (r.status === "fulfilled" && Array.isArray(r.value)) setRuns(r.value);
            if (a.status === "fulfilled" && Array.isArray(a.value)) setPlugins(a.value);
            if (g.status === "fulfilled" && Array.isArray(g.value)) setAgents(g.value);
        });
    }, []);

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
            <div className="pb-12 pt-2">
                {/* The image's grid: two content columns over the market row,
                    the watchlist column beside all of it. Row 1 carries the
                    run actions and the section toggle, each left-aligned to
                    the columns they introduce. */}
                <div className="grid gap-y-4 gap-x-5 pb-2 pt-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,28rem)] lg:gap-y-5">
                    {/* Run actions — left-aligned to the columns below, as
                        in the reference. Each pill wears the scheduled
                        agents' time badge's own treatment — a translucent
                        wash of its hue, the hue as ink, the cards' shadow
                        — so the row reads as objects rather than one loud
                        one. Hover via .cta-pill: the global kill-switch
                        strips every hover:bg utility. */}
                    <div className="flex items-center justify-start gap-2.5 lg:col-span-2">
                        <Link
                            to="/workspace/agents?tab=schedule"
                            onMouseEnter={scheduleHover.onMouseEnter}
                            onMouseLeave={scheduleHover.onMouseLeave}
                            className="cta-pill card-shadow flex h-9 cursor-pointer items-center gap-2.5 rounded-full px-4 font-app-body text-[13.5px] font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                            style={{ "--cta-hue": "var(--signal-positive)", "--cta-ink": "var(--signal-positive-text)" } as CSSProperties}
                        >
                            <ClockIcon ref={scheduleHover.ref} size={24} className="shrink-0" aria-hidden="true" />
                            Schedule agent
                        </Link>
                        <Link
                            to="/new-run"
                            onMouseEnter={runHover.onMouseEnter}
                            onMouseLeave={runHover.onMouseLeave}
                            className="cta-pill card-shadow flex h-9 cursor-pointer items-center gap-2.5 rounded-full px-4 font-app-body text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                            style={{ "--cta-hue": "var(--accent-primary)", "--cta-ink": "var(--accent-primary)" } as CSSProperties}
                        >
                            <PlayIcon ref={runHover.ref} size={24} className="shrink-0" aria-hidden="true" />
                            Run agent
                            <kbd
                                aria-hidden="true"
                                className="ml-0.5 hidden rounded-[4px] px-1.5 py-0.5 font-app-body text-[10.5px] font-normal leading-none md:block"
                                style={{ background: "color-mix(in srgb, var(--accent-primary) 22%, transparent)" }}
                            >
                                N
                            </kbd>
                        </Link>
                        {/* The library's door — the one bright pill of the
                            row, its bot nodding under the pointer. */}
                        <Link
                            to="/workspace/agents"
                            onMouseEnter={exploreHover.onMouseEnter}
                            onMouseLeave={exploreHover.onMouseLeave}
                            className="cta-pill card-shadow flex h-9 cursor-pointer items-center gap-2.5 rounded-full px-4 font-app-body text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
                            style={{ "--cta-hue": "var(--signal-warning)", "--cta-ink": "var(--signal-caution-text)" } as CSSProperties}
                        >
                            <BotIcon ref={exploreHover.ref} size={15} className="shrink-0" aria-hidden="true" />
                            Explore agents
                        </Link>
                    </div>

                    {/* Section toggle — left-aligned over the watchlist column */}
                    <div className="flex justify-start">
                        <SectionToggle />
                    </div>

                    {/* Scheduled agents — the inbox */}
                    <div className="min-w-0 lg:col-start-1 lg:row-start-2">
                        <ScheduledAgentsCard jobs={jobs} agents={agents} />
                    </div>

                    {/* Opportunities — beside the inbox */}
                    <div className="min-w-0 lg:col-start-2 lg:row-start-2">
                        <OpportunitiesCard />
                    </div>

                    {/* Watchlist — one list at a time (the switcher by the
                        name picks which), beside everything, spanning down. */}
                    <div className="flex min-w-0 flex-col lg:col-start-3 lg:row-span-3 lg:row-start-2">
                        <div className={`${CARD_CLS} flex-1 p-3 [&>section]:pb-0`}>
                            <WatchlistPanel runs={runs} plugins={plugins} />
                        </div>
                    </div>

                    {/* Market overview — under the two boxes */}
                    <div className="min-w-0 lg:col-span-2 lg:col-start-1 lg:row-start-3">
                        <MarketOverviewCard region={region} onRegion={setRegion} />
                    </div>

                    {/* The three TradingView widgets — heatmap, market
                        overview, stock screener — re-embed for the region.
                        Three-across only when there's room for them (xl):
                        below that each gets the full row. */}
                    <div className="grid min-w-0 gap-5 xl:grid-cols-3 lg:col-span-2 lg:col-start-1 lg:row-start-4">
                        <WidgetCard
                            name="stock-heatmap"
                            testId="widget-heatmap"
                            config={{ ...HEATMAP_CONFIG, dataSource: region === "in" ? "SENSEX" : "SPX500" }}
                        />
                        <WidgetCard
                            name="market-overview"
                            testId="widget-overview"
                            config={{
                                showChart: true,
                                dateRange: "12M",
                                showSymbolLogo: true,
                                showFloatingTooltip: false,
                                largeChartUrl: "",
                                tabs: region === "in" ? OVERVIEW_TABS_IN : OVERVIEW_TABS,
                            }}
                        />
                        <WidgetCard
                            name="screener"
                            testId="widget-screener"
                            config={{ ...SCREENER_CONFIG, market: region === "in" ? "india" : "america" }}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}
