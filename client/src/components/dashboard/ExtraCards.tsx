import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { AgentService, OpportunityService, type AgentCardSummary, type OpportunityCard as CardRow } from "@/db";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import { TickerLogo, FlagLogo } from "@/lib/sourceLogos";
import { badgeAge } from "@/lib/analysisFormat";
import { sectorImage } from "@/lib/sectorImages";
import { useMarketRegion } from "@/lib/marketRegion";
import RunsInsights from "@/components/RunsInsights";

/** The heading every dashboard-owned card wears — the same line the
 *  scheduled card has always had: title left, the way to the full page
 *  right, on one edge with the rows below. `pill` swaps the arrow for
 *  DESIGN.md's mini med button ("View all") where the card asked for it. */
function CardHeading({ title, to, label, pill }: { title: string; to: string; label: string; pill?: boolean }) {
    const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";
    return (
        <div className="flex items-start justify-between gap-2 px-2 pb-2.5">
            {/* The strip carries the visible title; this keeps the heading
                in the outline without painting it twice. */}
            <h2 className="sr-only">{title}</h2>
            {pill ? (
                <Link
                    to={to}
                    className={`btn-light ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 py-1 font-app-body text-caption whitespace-nowrap font-normal transition-colors ${focusRing}`}
                >
                    {label}
                </Link>
            ) : (
                <Link
                    to={to}
                    aria-label={label}
                    title={label}
                    className={`-mt-0.5 ml-auto flex shrink-0 cursor-pointer items-center justify-center rounded-[6px] p-1 text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised)] hover:text-[var(--ink-primary)] ${focusRing}`}
                >
                    <ArrowUpRight size={16} aria-hidden="true" />
                </Link>
            )}
        </div>
    );
}

/** Opportunities — the feed's freshest few as the page's own listing
 *  shape, miniaturised: art (or the stock's tint + logo) under the
 *  headline, the age badge floating over it, agent and rating beneath.
 *  Rows fetch their own list so the card mounts on its own. */
export function OpportunitiesCard() {
    const [cards, setCards] = useState<CardRow[] | null>(null);
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);
    /** The navbar's market switch — this card shows the selected market. */
    const [region] = useMarketRegion();
    const feedMarket = region === "in" ? "india" : "us";
    useEffect(() => {
        let alive = true;
        OpportunityService.list()
            .then((rows) => {
                if (!alive) return;
                const list = Array.isArray(rows) ? rows : [];
                setCards(list.filter((c) => {
                    const m = String(c.payload?.market || "");
                    return !m || m === feedMarket;
                }));
            })
            .catch(() => {
                if (alive) setCards([]);
            });
        AgentService.list()
            .then((rows) => {
                if (alive && Array.isArray(rows)) setAgents(rows);
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [feedMarket]);

    const agentOf = (c: CardRow): AgentCardSummary | undefined =>
        (c.agent_id && agents.find((a) => a.id === c.agent_id)) ||
        (c.agent_name && agents.find((a) => a.name === c.agent_name)) ||
        undefined;

    const top = (() => {
        const list = cards || [];
        // The mix: industries first (they publish before the stocks, so a
        // plain "newest six" is always all stocks), then the rest filled
        // with stocks. One side empty → the other fills the card.
        const industries = list.filter((c) => c.kind === "sector").slice(0, 3);
        const taken = new Set(industries.map((c) => c.id));
        const stocks = list.filter((c) => !taken.has(c.id)).slice(0, 6 - industries.length);
        return [...industries, ...stocks];
    })();
    return (
        <section aria-label="Opportunities" data-testid="opportunities-card" className="p-3">
            <CardHeading title="Opportunities" to="/opportunities" label="View all" pill />
            {cards === null ? (
                <p className="px-2 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">Loading…</p>
            ) : top.length ? (
                <ul className="flex flex-col gap-2">
                    {top.map((c) => (
                        <OpportunityTile key={c.id} card={c} agent={agentOf(c)} />
                    ))}
                </ul>
            ) : (
                <p className="px-2 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                    No opportunities yet — run a workflow to fill this card.
                </p>
            )}
        </section>
    );
}

/** One listing: the page's card reduced to its strip — everything the
 *  tile says (age, headline, byline, rating) sits on the art itself. */
function OpportunityTile({ card, agent }: { card: CardRow; agent?: AgentCardSummary }) {
    const isStock = card.kind === "stock";
    const name = card.payload?.name || card.share_name || card.symbol || "Opportunity";
    /** Cloud tiles point at the entity itself — a stock its page, an
     *  industry its constituent page — like the Opportunities cards. */
    const isCloud = !!card.payload?.cloud;
    const groupKey = String(card.payload?.entity || "");
    const href = card.analysis_run_id
        ? `/research/${encodeURIComponent(card.analysis_run_id)}`
        : isCloud && isStock && card.symbol
            ? `/stock/${encodeURIComponent(card.symbol)}?source=${encodeURIComponent(String(card.payload?.source || card.source || "NSE"))}`
            : isCloud && /^(IN|US):(SECTOR|INDUSTRY_GROUP|INDUSTRY|BASIC_INDUSTRY|SUB_INDUSTRY|INDEX):/.test(groupKey)
                ? `/group/${encodeURIComponent(groupKey)}`
                : "/opportunities";
    /** The run's 0–10 rating — the stars are drawn from it. */
    const score = typeof card.payload?.score === "number" ? card.payload.score : null;
    const age = badgeAge(card.created_at);
    // Sector art lives in client/public/sectors/; a miss degrades to the
    // stock-style tint so the tile never shows a broken image.
    const [artFailed, setArtFailed] = useState(false);
    const onArt = !isStock && !artFailed;
    // Cloud cards have no local agent — the run that made them says so.
    const agentName = isCloud ? "Weekly cloud run" : agent?.name || card.agent_name || "Agent";

    return (
        <li>
            <Link
                to={href}
                className="relative block h-20 overflow-hidden rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
            >
                {/* The art: sector photo under a scrim, or the stock's own
                    tint — one surface for every word the tile carries. */}
                {onArt ? (
                    <>
                        <img
                            src={sectorImage(card.payload?.name || name)}
                            alt=""
                            loading="lazy"
                            onError={() => setArtFailed(true)}
                            className="absolute inset-0 h-full w-full object-cover"
                        />
                        <span
                            aria-hidden
                            className="absolute inset-0"
                            style={{
                                background:
                                    "linear-gradient(to top, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.5) 55%, rgba(0,0,0,0.3) 100%)",
                            }}
                        />
                    </>
                ) : (
                    <span
                        aria-hidden
                        className="absolute inset-0"
                        style={{ background: "color-mix(in srgb, var(--accent-primary) 13%, var(--surface-floating))" }}
                    />
                )}

                {/* Age stamp — floating, top-left. */}
                {age && (
                    <span
                        title={new Date(card.created_at).toLocaleString()}
                        className="card-shadow absolute top-1.5 left-1.5 z-10 rounded-[5px] bg-[var(--surface-floating)] px-1.5 py-0.5 font-app-body text-micro leading-none text-[var(--ink-secondary)]"
                    >
                        {age}
                    </span>
                )}

                {/* The stock's logo rides the right edge, clear of the text. */}
                {isStock && card.symbol && (
                    <span className="absolute right-2 bottom-2 z-10">
                        <TickerLogo symbol={card.symbol} size={40} shadow />
                    </span>
                )}

                {/* Every word, over the art: headline, then byline + rating. */}
                <span className="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-1 p-2">
                    <span
                        className={`min-w-0 truncate font-app-body text-[13px] leading-[1.3] font-medium ${
                            onArt ? "text-white" : "text-[var(--ink-primary)]"
                        }`}
                        style={onArt ? { textShadow: "0 1px 3px rgba(0,0,0,0.45)" } : undefined}
                    >
                        {card.title}
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                        <AgentIcon name={agentName} icon={agent?.icon} size={16} />
                        <span
                            className={`min-w-0 flex-1 truncate font-app-body text-caption font-normal ${
                                onArt ? "text-white/85" : "text-[var(--ink-secondary)]"
                            }`}
                            style={onArt ? { textShadow: "0 1px 3px rgba(0,0,0,0.45)" } : undefined}
                        >
                            {agentName}
                        </span>
                        <VerdictStars score={score} size={11} />
                        <FlagLogo source={String(card.payload?.source || card.source || "NSE")} size={14} />
                    </span>
                </span>
            </Link>
        </li>
    );
}

/** My research — the last week's runs as the indices table's own row
 *  shape: the run's agent icon and name up front, who ran it, and a
 *  how-long-ago badge. The full history sits one pill away. */
export function MyResearchCard({ runs, agents }: { runs: any[]; agents: AgentCardSummary[] }) {
    const cardFor = (a: any): AgentCardSummary | undefined =>
        (a?.agent_id && agents.find((c) => c.id === a.agent_id)) ||
        (a?.agent_name && agents.find((c) => c.name === a.agent_name)) ||
        undefined;

    // The card answers "what did I run this week" — seven days back,
    // newest first; the older runs belong to the full page.
    const cutoff = Date.now() - 7 * 86_400_000;
    const week = [...runs]
        .filter((r) => r?.created_at && +new Date(r.created_at) >= cutoff)
        .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));

    return (
        <section aria-label="My research" data-testid="my-research-card" className="p-3 pb-0">
            <CardHeading title="My research" to="/research" label="View all" pill />
            {week.length ? (
                <div className="dt-scroll -mx-3 rounded-b-[8px]">
                    <table className="dt dt-plain dt-flat dt-board" aria-label="Runs from the last week">
                        <thead>
                            <tr>
                                <th scope="col">Run</th>
                                <th scope="col">Agent</th>
                                <th scope="col" className="num">
                                    When
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {week.map((r, i) => {
                                const id = r?.id || r?.analysis_id;
                                const name = r?.share_name || r?.symbol || r?.agent_name || "Run";
                                const agent = cardFor(r);
                                const agentName = agent?.name || r?.agent_name || r?.plugin_id || "Agent";
                                const age = badgeAge(r.created_at);
                                return (
                                    <tr key={String(id ?? i)} className="group/row transition-colors">
                                        <td>
                                            <Link
                                                to={`/research/${encodeURIComponent(String(id ?? ""))}`}
                                                className="flex min-w-0 items-center gap-2.5 hover:opacity-80"
                                                style={{ textDecoration: "none" }}
                                            >
                                                <AgentIcon name={agentName} icon={agent?.icon} size={28} />
                                                <span className="min-w-0 truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                    {name}
                                                </span>
                                            </Link>
                                        </td>
                                        <td className="font-app-body text-body-sm text-[var(--ink-secondary)]">
                                            <span className="block truncate">{agentName}</span>
                                        </td>
                                        <td className="num">
                                            <span
                                                title={new Date(r.created_at).toLocaleString()}
                                                className="inline-flex shrink-0 items-center rounded-[5px] bg-[var(--surface-recessed)] px-1.5 py-0.5 font-app-body text-caption leading-none font-normal tabular-nums text-[var(--ink-tertiary)]"
                                            >
                                                {age}
                                            </span>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            ) : (
                <p className="px-2 pb-3 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                    No runs this week — press N to run your first analysis.
                </p>
            )}
        </section>
    );
}

/** Research insights — the plots the research page owns, at card size:
 *  RunsInsights renders the charts and the empty state itself; the page's
 *  own title/range/period line stays off (the card's strip titles it). */
export function InsightsCard({ runs, agents }: { runs: any[]; agents: AgentCardSummary[] }) {
    const cardFor = (a: any): AgentCardSummary | undefined =>
        (a?.agent_id && agents.find((c) => c.id === a.agent_id)) ||
        (a?.agent_name && agents.find((c) => c.name === a.agent_name)) ||
        undefined;
    return (
        <section aria-label="Research insights" data-testid="insights-card" className="p-3">
            <CardHeading title="Research insights" to="/research?tab=insights" label="Open research insights" />
            <RunsInsights
                runs={runs}
                header={false}
                labelPlugin={(a) => String(cardFor(a)?.name || a?.agent_name || a?.plugin_id || "Run")}
                agentIcon={(a) => cardFor(a)?.icon}
            />
        </section>
    );
}