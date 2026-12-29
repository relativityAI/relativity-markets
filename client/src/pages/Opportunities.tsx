/**
 * Opportunities — /opportunities — the workflow-fed feed.
 *
 * Three drawers (awesome sectors / awesome stocks / awesome portfolios) live
 * in the URL (?tab=) like every other tabbed page. Sectors and stocks read
 * their cards off the workflow engine (Run now fires one); portfolios is a
 * disabled drawer until its workflow exists. Every card points at the run
 * that produced it — the report behind the headline is one click away.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Clock, Layers, Play, TrendingUp, Wallet } from "lucide-react";
import {
    AgentService,
    AnalysisService,
    OpportunityService,
    WatchlistService,
    WorkflowService,
    type AgentCardSummary,
    type OpportunityCard as CardRow,
    type OpportunityFeedStatus,
    type WatchlistRow,
} from "@/db";
import OpportunityCard from "@/components/opportunities/OpportunityCard";
import OpportunityDetailDialog from "@/components/opportunities/OpportunityDetailDialog";
import ComingSoonBadge from "@/components/ComingSoonBadge";
import { missingStepIds } from "@/components/workflows/ready";
import { RailTab } from "@/components/shared/PageDesk";
import { useMarketRegion } from "@/lib/marketRegion";
import { toaster } from "@/components/ui/toaster";
import { Button } from "@/components/ui/button";

type TabKey = "sectors" | "stocks" | "portfolios";

const KIND: Record<Exclude<TabKey, "portfolios">, "sector" | "stock"> = {
    sectors: "sector",
    stocks: "stock",
};

/** The workflow each drawer runs — only stocks has one since the group-
 *  screening rewrite; sectors lands its cards when a workflow files them. */
const SLUG: Partial<Record<TabKey, string>> = {
    stocks: "find-awesome-stocks-market",
};

const EMPTY_COPY: Record<TabKey, { title: string; body: string }> = {
    sectors: {
        title: "No sector opportunities yet",
        body: "Cards filed by a mode run land here — start one from Research → New research.",
    },
    stocks: {
        title: "No stock opportunities yet",
        body: "Set the group in Research → New research, then run it here — it screens the group and analyses every stock it returns.",
    },
    portfolios: { title: "Portfolios are coming", body: "AI-generated portfolios will land here as their own workflow." },
};

export default function Opportunities() {
    const [searchParams, setSearchParams] = useSearchParams();
    const rawTab = searchParams.get("tab");
    const tab: TabKey = rawTab === "stocks" || rawTab === "portfolios" ? rawTab : "sectors";

    /** The navbar's market switch — the feed carries both markets' cards;
     *  only the selected one shows. */
    const [region] = useMarketRegion();
    const feedMarket = region === "in" ? "india" : "us";

    const [cards, setCards] = useState<CardRow[]>([]);
    /** Every row the feed returned, before the region filter — a deep-linked
     *  card opens even when its own market isn't the selected one. */
    const allRows = useRef<CardRow[]>([]);
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    const [watchlists, setWatchlists] = useState<WatchlistRow[]>([]);
    const [loading, setLoading] = useState(true);
    /** The cloud feed's status — last-updated stamp, stale notice, kill switch. */
    const [feed, setFeed] = useState<OpportunityFeedStatus | null>(null);
    /** The workflow's readiness — blocked until its nodes hold every value
     *  (the group, the agents). Starts blocked; a missing def stays blocked. */
    const [runBlocked, setRunBlocked] = useState(true);
    const [starting, setStarting] = useState(false);

    const setTab = (k: TabKey) => {
        const next = new URLSearchParams(searchParams);
        if (k === "sectors") next.delete("tab");
        else next.set("tab", k);
        setSearchParams(next, { replace: true });
    };

    /** `?focus=<card id>` opens that card's popup — the deep link the
     *  research result page uses to land on one pick. The URL is the whole
     *  state: open the popup by writing it, close it by clearing it. */
    const focus = searchParams.get("focus");
    const openCard = (c: CardRow) => {
        const next = new URLSearchParams(searchParams);
        next.set("focus", c.id);
        setSearchParams(next, { replace: true });
    };
    const closeCard = () => {
        const next = new URLSearchParams(searchParams);
        next.delete("focus");
        setSearchParams(next, { replace: true });
    };
    /** The card the popup shows — the URL's id, from the visible drawer first
     *  and from every published row second. */
    const selected = focus
        ? (cards.find((c) => c.id === focus) ?? allRows.current.find((c) => c.id === focus) ?? null)
        : null;

    // A deep link lands on the drawer that holds the card — a stock's
    // popup never opens behind the industries tab.
    const selectedId = selected?.id ?? null;
    useEffect(() => {
        if (!selected) return;
        const want: TabKey = selected.kind === "stock" ? "stocks" : "sectors";
        if (want !== tab) setTab(want);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedId]);

    const refresh = useCallback(() => {
        const kind = tab === "portfolios" ? undefined : KIND[tab];
        Promise.allSettled([OpportunityService.list(kind), OpportunityService.status()]).then(([rows, status]) => {
            if (rows.status === "fulfilled" && Array.isArray(rows.value)) {
                allRows.current = rows.value;
                // Cloud rows carry their market; a row without one (an older
                // publish) shows in every region rather than nowhere.
                setCards(rows.value.filter((c) => {
                    const m = String(c.payload?.market || "");
                    return !m || m === feedMarket;
                }));
            }
            if (status.status === "fulfilled") setFeed(status.value.cloud);
            setLoading(false);
        });
    }, [tab, feedMarket]);

    // Cards land as workflows finish — re-read on tab change and every 15s
    // while the page is open (the research list's own poll interval).
    useEffect(() => {
        setLoading(true);
        refresh();
        const t = setInterval(refresh, 15_000);
        return () => clearInterval(t);
    }, [refresh]);

    useEffect(() => {
        let alive = true;
        Promise.allSettled([AgentService.list(), WatchlistService.list()]).then(([a, w]) => {
            if (!alive) return;
            if (a.status === "fulfilled" && Array.isArray(a.value)) setAgents(a.value);
            if (w.status === "fulfilled" && Array.isArray(w.value)) setWatchlists(w.value);
        });
        return () => {
            alive = false;
        };
    }, []);

    // Read the workflow's nodes: Run now stays off until they hold every
    // value (set them in Research → Workflows). A missing def stays blocked.
    useEffect(() => {
        const slug = SLUG[tab];
        if (!slug) return;
        let alive = true;
        setRunBlocked(true);
        WorkflowService.get(slug)
            .then((def) => alive && setRunBlocked(missingStepIds(def.nodes).length > 0))
            .catch(() => alive && setRunBlocked(true));
        return () => {
            alive = false;
        };
    }, [tab]);

    /** Fire the drawer's workflow — all config already lives in its nodes. */
    const runNow = async () => {
        const slug = SLUG[tab];
        if (!slug || starting || runBlocked) return;
        setStarting(true);
        try {
            await WorkflowService.run(slug);
            toaster.create({
                title: "Mode started",
                description: "Cards will appear as each report finishes — usually a few minutes.",
                type: "success",
            });
            setTimeout(refresh, 4000);
        } catch (e: any) {
            toaster.create({ title: "Couldn’t start the mode", description: e?.response?.data?.error || e?.message || "Try again.", type: "error" });
        } finally {
            setStarting(false);
        }
    };

    const addToWatchlist = async (card: CardRow, watchlistId: string) => {
        const wl = watchlists.find((w) => w.id === watchlistId);
        if (!wl) return;
        const symbol = String(card.symbol || card.payload?.entity || "").trim();
        if (!symbol) return;
        const items = wl.items || [];
        if (items.some((i) => String(i?.symbol || "").toUpperCase() === symbol.toUpperCase())) {
            toaster.create({ title: `${symbol} is already in ${wl.name}`, type: "info" });
            return;
        }
        try {
            await WatchlistService.update(wl.id, {
                items: [...items, { symbol, name: card.share_name || card.payload?.name || symbol, source: card.source || "NSE" } as any],
            });
            setWatchlists((prev) => prev.map((w) => (w.id === wl.id ? { ...w, items: [...items, { symbol } as any] } : w)));
            toaster.create({ title: `Added ${symbol} to ${wl.name}`, type: "success" });
        } catch (e: any) {
            toaster.create({ title: "Couldn't add to the watchlist", description: e?.message || "Try again.", type: "error" });
        }
    };

    const startRun = async (body: {
        symbol: string;
        source?: string;
        share_name?: string;
        agent_id?: string;
        inputs?: Record<string, string>;
    }) => {
        if (!body.symbol) return;
        try {
            await AnalysisService.startRun(body);
            toaster.create({
                title: "Run started",
                description: `${body.share_name || body.symbol} is being analyzed — it lands in Past research.`,
                type: "success",
            });
            window.dispatchEvent(new Event("runs-changed"));
        } catch (e: any) {
            toaster.create({ title: "Couldn't start the run", description: e?.response?.data?.error || e?.message || "Try again.", type: "error" });
        }
    };

    const agentFor = (card: CardRow) => agents.find((a) => a.id === card.agent_id);
    const empty = EMPTY_COPY[tab];

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-16 text-[var(--ink-primary)]">
            {/* Header — the title, the portfolios-only mark, one line of what
                this is, and the drawer's own Run now. */}
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 pt-8 pb-1">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="font-[family-name:var(--font-body)] text-[32px] leading-tight font-normal tracking-[-0.01em] text-[var(--ink-primary)]">
                            Opportunities
                        </h1>
                        <ComingSoonBadge className="px-2.5 py-1 text-caption" />
                    </div>
                    <p className="mt-2.5 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                        Market opportunities, surfaced weekly by your agents.
                    </p>
                    {/* Cloud feed line — last-updated stamp; caution tint when
                        runs are overdue or the kill switch paused the feed. */}
                    {feed?.configured && feed.last_published_at && (
                        <p
                            data-testid="opportunities-feed-status"
                            className="mt-1.5 font-app-body text-caption font-normal"
                            style={{
                                color:
                                    feed.kill_switch || feed.stale
                                        ? "var(--signal-caution-text)"
                                        : "var(--ink-tertiary)",
                            }}
                        >
                            Cloud feed · updated{" "}
                            {new Date(feed.last_published_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                            {feed.kill_switch ? " · paused" : feed.stale ? " · weekly runs are overdue" : ""}
                        </p>
                    )}
                </div>
                {SLUG[tab] && (
                    <Button
                        onClick={() => void runNow()}
                        disabled={runBlocked || starting}
                        title={runBlocked ? "Set the group in Research → New research first" : undefined}
                        className="mt-1 h-8 shrink-0 gap-2 font-app-body text-body-sm font-medium"
                        data-testid="opportunities-run"
                    >
                        <Play size={14} aria-hidden />
                        {starting ? "Starting…" : "Run now"}
                    </Button>
                )}
            </div>

            {/* The drawers — same rail every tabbed page wears. */}
            <nav aria-label="Opportunity sections" className="sticky top-0 z-20 bg-[var(--surface-canvas)] pt-6">
                <div className="flex gap-x-7 overflow-x-auto border-b border-[var(--hairline)]">
                    <RailTab
                        testid="opportunities-tab-sectors"
                        active={tab === "sectors"}
                        icon={Layers}
                        label="Awesome sectors"
                        onClick={() => setTab("sectors")}
                    />
                    <RailTab
                        testid="opportunities-tab-stocks"
                        active={tab === "stocks"}
                        icon={TrendingUp}
                        label="Awesome stocks"
                        onClick={() => setTab("stocks")}
                    />
                    <RailTab
                        testid="opportunities-tab-portfolios"
                        active={tab === "portfolios"}
                        icon={Wallet}
                        label="Awesome portfolios"
                        disabled
                        note="Soon"
                        onClick={() => setTab("portfolios")}
                    />
                </div>
            </nav>

            <section className="mt-8 min-w-0">
                {tab === "portfolios" ? (
                    <div className="card-shadow flex flex-col items-start gap-3 rounded-[10px] bg-[var(--surface-floating)] p-6">
                        <div className="flex items-center gap-2.5">
                            <Wallet size={18} aria-hidden className="text-[var(--ink-tertiary)]" />
                            <h2 className="font-app-body text-title font-normal text-[var(--ink-primary)]">{empty.title}</h2>
                        </div>
                        <p className="max-w-[52ch] font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">{empty.body}</p>
                    </div>
                ) : cards.length === 0 && !loading ? (
                    <div className="card-shadow flex flex-col items-start gap-4 rounded-[10px] bg-[var(--surface-floating)] p-6">
                        <div className="flex items-center gap-2.5">
                            <Clock size={18} aria-hidden className="text-[var(--ink-tertiary)]" />
                            <h2 className="font-app-body text-title font-normal text-[var(--ink-primary)]">{empty.title}</h2>
                        </div>
                        <p className="max-w-[56ch] font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">{empty.body}</p>
                        {SLUG[tab] && (
                            <Button
                                onClick={() => void runNow()}
                                disabled={runBlocked || starting}
                                title={runBlocked ? "Set the group in Research → New research first" : undefined}
                                className="h-8 gap-2 font-app-body text-body-sm font-medium"
                            >
                                <Play size={14} aria-hidden />
                                {starting ? "Starting…" : "Run now"}
                            </Button>
                        )}
                    </div>
                ) : (
                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="opportunities-grid">
                        {cards.map((card) => (
                            <OpportunityCard
                                key={card.id}
                                card={card}
                                agent={agentFor(card)}
                                onOpen={openCard}
                            />
                        ))}
                    </div>
                )}
            </section>

            {/* The card's popup — the rating, the reasoning and the actions,
                one click from any card (or ?focus=<card id> from anywhere). */}
            <OpportunityDetailDialog
                card={selected}
                agents={agents}
                watchlists={watchlists}
                onClose={closeCard}
                onAddToWatchlist={addToWatchlist}
                onStartRun={startRun}
            />
        </div>
    );
}
