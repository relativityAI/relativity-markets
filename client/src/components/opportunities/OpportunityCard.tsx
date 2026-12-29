/**
 * Opportunity card — the feed's unit: a tinted (or image) strip with the
 * headline, the one-liner, who said it and when, then the card's actions.
 * The whole upper block is a link to the run that produced it — the card is
 * a pointer, the report stays the source of truth. Only the requested
 * controls live here: age badge, verdict stars, byline, and the action
 * dropdowns (watchlist / run-agent for stocks, analyze for sectors).
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Cloud, ListPlus, Play, Search } from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import { TickerLogo } from "@/lib/sourceLogos";
import { badgeAge } from "@/lib/analysisFormat";
import { sectorArtMatch } from "@/lib/sectorImages";
import type { AgentCardSummary, OpportunityCard as CardRow, WatchlistRow } from "@/db";

const STRIP_H = "h-28"; // 112px — the logo rides ~85% of it

/** The hairline action pill every footer button wears. */
const ACTION_CLS =
    "group flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--hairline)] bg-[var(--surface-floating)] px-2.5 font-app-body text-label font-normal text-[var(--ink-secondary)] transition-colors hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";

function ActionMenu({
    label,
    icon: Icon,
    children,
}: {
    label: string;
    icon: React.ComponentType<{ size?: number; className?: string }>;
    children: React.ReactNode;
}) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button type="button" className={ACTION_CLS} aria-label={label}>
                    <Icon size={12} aria-hidden className="shrink-0" />
                    <span className="truncate">{label}</span>
                    <ChevronDown
                        size={12}
                        aria-hidden
                        className="shrink-0 text-[var(--ink-tertiary)] transition-transform duration-150 group-data-[state=open]:rotate-180"
                    />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[190px]">
                {children}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Absolute stamp for the badge/title hover: "Dec 8, 2026, 5:16 PM". */
function fullDate(iso: string): string {
    const d = new Date(iso);
    return isNaN(+d) ? "" : d.toLocaleString();
}

/** >7d old research reads stale — one caution tint on the same badge. */
function ageTone(iso: string): { bg: string; color: string } {
    const days = (Date.now() - new Date(iso).getTime()) / 86_400_000;
    return days > 7
        ? { bg: "color-mix(in srgb, var(--signal-caution) 16%, var(--surface-floating))", color: "var(--signal-caution-text)" }
        : { bg: "var(--surface-floating)", color: "var(--ink-secondary)" };
}

function verdictLabel(v: CardRow["verdict"]): string | null {
    if (!v) return null;
    if (typeof v === "string") return v;
    return typeof (v as any).label === "string" ? (v as any).label : null;
}

export default function OpportunityCard({
    card,
    agent,
    agents,
    watchlists,
    onAddToWatchlist,
    onStartRun,
}: {
    card: CardRow;
    agent?: AgentCardSummary;
    /** Every agent — the footer menus filter by type. */
    agents: AgentCardSummary[];
    watchlists: WatchlistRow[];
    onAddToWatchlist: (card: CardRow, watchlistId: string) => void;
    onStartRun: (body: {
        symbol: string;
        source?: string;
        share_name?: string;
        agent_id?: string;
        inputs?: Record<string, string>;
    }) => void;
}) {
    const isStock = card.kind === "stock";
    const isSector = card.kind === "sector";
    /** Cloud feed card — the browser's Supabase read tagged it; its pointer
     *  is the funnel run, not a local analysis run. */
    const isCloud = !!card.payload?.cloud;
    const name = card.payload?.name || card.share_name || card.symbol || "Opportunity";
    const runId = card.payload?.run_id || null;
    /** Taxonomy group key — `US:INDUSTRY:…`, the shape /group/:key accepts. */
    const groupKey = String(card.payload?.entity || "");
    const isGroupKey = /^(IN|US):(SECTOR|INDUSTRY_GROUP|INDUSTRY|BASIC_INDUSTRY|SUB_INDUSTRY|INDEX):/.test(groupKey);
    /** Where the card points: a local run's report; a cloud card points at
     *  the entity itself — an industry opens its constituent page, a stock
     *  its own ticker page. The reasoning behind either is one click from
     *  the stock page's "Read more" and the run drill-down. */
    const runHref = card.analysis_run_id
        ? `/research/${card.analysis_run_id}`
        : isCloud
          ? isSector && isGroupKey
              ? `/group/${encodeURIComponent(groupKey)}`
              : isStock && card.symbol
                ? `/stock/${encodeURIComponent(card.symbol)}?source=${encodeURIComponent(String(card.payload?.source || card.source || "NSE"))}`
                : runId
                  ? `/opportunities/run/${runId}`
                  : null
          : null;
    const tone = ageTone(card.created_at);
    const age = badgeAge(card.created_at);
    // Sector art lives in client/public/sectors/ (see lib/sectorImages.ts).
    // No match → NO image: a flat tint beats a confidently wrong picture,
    // and the card never shows a broken one either. Free-text funnel labels
    // try their own words first, then the resolved taxonomy key.
    const [artFailed, setArtFailed] = useState(false);
    const art =
        isSector && !artFailed
            ? sectorArtMatch(card.payload?.name || name) ?? (isGroupKey ? sectorArtMatch(groupKey) : null)
            : null;
    const onArt = !!art;

    // The footer's menus: stocks offer watchlist + the analyst clones, sectors
    // offer the analysts that dissect them. Anything else renders no footer.
    const stockAgents = agents.filter((a) => a.type === "equity-analyst" || a.type === "investor-clone");
    const sectorAgents = agents.filter((a) => a.type === "sector-analyst" || a.type === "macro-analyst");

    const body = (
        <>
            {/* The strip: sector art under a scrim, or the stock's logo at
                near-full strip height over its tint. */}
            <span className={`relative block ${STRIP_H} shrink-0 overflow-hidden`}>
                {onArt ? (
                    <>
                        <img
                            src={art ?? ""}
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
                                    "linear-gradient(to top, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0.42) 55%, rgba(0,0,0,0.22) 100%)",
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

                {/* Age badge — top-left, floating chip so it reads on art. */}
                {age && (
                    <span
                        title={fullDate(card.created_at)}
                        className="card-shadow absolute top-2.5 left-2.5 z-10 rounded-[5px] px-1.5 py-0.5 font-app-body text-micro leading-none"
                        style={{ background: onArt ? "var(--surface-floating)" : tone.bg, color: onArt ? "var(--ink-secondary)" : tone.color }}
                    >
                        {age}
                    </span>
                )}

                {/* The headline: over the art on sectors, over the tint on
                    stocks — the logo takes the right third. */}
                <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-3">
                    <span
                        className={`min-w-0 flex-1 text-left font-app-body text-[15px] leading-[1.3] font-medium ${
                            onArt ? "text-white" : "text-[var(--ink-primary)]"
                        }`}
                        style={onArt ? { textShadow: "0 1px 3px rgba(0,0,0,0.45)" } : undefined}
                    >
                        {card.title}
                    </span>
                    {isStock && card.symbol && <TickerLogo symbol={card.symbol} size={92} shadow />}
                </span>
            </span>

            {/* The words: one-liner, then who + when + how it graded. */}
            <span className="flex min-w-0 flex-1 flex-col gap-2 p-3">
                <span className="line-clamp-2 font-app-body text-label leading-[1.5] font-normal text-[var(--ink-tertiary)]">
                    {card.one_liner}
                </span>
                <span className="flex min-w-0 items-center gap-2">
                    {isCloud ? (
                        <>
                            <Cloud size={18} aria-hidden className="shrink-0 text-[var(--ink-tertiary)]" />
                            <span className="min-w-0 flex-1 truncate font-app-body text-label font-normal text-[var(--ink-secondary)]" title="Made by the daily cloud run">
                                Cloud feed
                            </span>
                        </>
                    ) : (
                        <>
                            <AgentIcon name={agent?.name || card.agent_name || "Agent"} icon={agent?.icon} size={18} />
                            <span className="min-w-0 flex-1 truncate font-app-body text-label font-normal text-[var(--ink-secondary)]">
                                {agent?.name || card.agent_name || "Agent"}
                            </span>
                        </>
                    )}
                    <VerdictStars label={verdictLabel(card.verdict)} size={12} />
                    <span
                        className="shrink-0 font-app-body text-caption font-normal tabular-nums text-[var(--ink-tertiary)]"
                        title={fullDate(card.created_at)}
                    >
                        {new Date(card.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </span>
                </span>
            </span>
        </>
    );

    const shell = `card-shadow group flex min-w-0 flex-col overflow-hidden rounded-[10px] bg-[var(--surface-floating)]`;

    return (
        <div data-testid={`opportunity-${card.id}`} className={shell}>
            {runHref ? (
                <Link
                    to={runHref}
                    className="flex min-w-0 flex-1 flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)]"
                    aria-label={`Open “${card.title}”`}
                >
                    {body}
                </Link>
            ) : (
                <span className="flex min-w-0 flex-1 flex-col">{body}</span>
            )}

            {/* Footer — the card's actions, outside the link so a click on a
                menu never navigates. */}
            {(isStock || isSector) && (
                <span className="flex min-w-0 flex-wrap items-center gap-2 border-t border-[var(--hairline)] px-3 py-2.5">
                    {isStock && watchlists.length > 0 && (
                        <ActionMenu label="Add to watchlist" icon={ListPlus}>
                            <DropdownMenuLabel className="text-label text-[var(--ink-tertiary)]">
                                Add {card.symbol || name} to
                            </DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            {watchlists.map((w) => (
                                <DropdownMenuItem
                                    key={w.id}
                                    className="cursor-pointer text-body"
                                    onSelect={() => onAddToWatchlist(card, w.id)}
                                >
                                    {w.name}
                                </DropdownMenuItem>
                            ))}
                        </ActionMenu>
                    )}
                    {isStock && stockAgents.length > 0 && (
                        <ActionMenu label="Run agent" icon={Play}>
                            <DropdownMenuLabel className="text-label text-[var(--ink-tertiary)]">
                                Analyze {card.symbol || name} with
                            </DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            {stockAgents.map((a) => (
                                <DropdownMenuItem
                                    key={a.id}
                                    className="cursor-pointer text-body"
                                    onSelect={() =>
                                        onStartRun({
                                            symbol: String(card.symbol || card.payload?.entity || ""),
                                            source: card.source || "NSE",
                                            share_name: card.share_name || undefined,
                                            agent_id: a.id,
                                            inputs: { entity: String(card.symbol || card.payload?.entity || "") },
                                        })
                                    }
                                >
                                    {a.name}
                                </DropdownMenuItem>
                            ))}
                        </ActionMenu>
                    )}
                    {isSector && sectorAgents.length > 0 && (
                        <ActionMenu label="Analyze stocks" icon={Search}>
                            <DropdownMenuLabel className="text-label text-[var(--ink-tertiary)]">
                                Dissect {name} with
                            </DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            {sectorAgents.map((a) => (
                                <DropdownMenuItem
                                    key={a.id}
                                    className="cursor-pointer text-body"
                                    onSelect={() =>
                                        onStartRun({
                                            symbol: String(card.payload?.entity || ""),
                                            source: (card.source as "NSE" | "SEC") || "NSE",
                                            share_name: name,
                                            agent_id: a.id,
                                            inputs: { entity: String(card.payload?.entity || "") },
                                        })
                                    }
                                >
                                    {a.name}
                                </DropdownMenuItem>
                            ))}
                        </ActionMenu>
                    )}
                </span>
            )}
        </div>
    );
}
