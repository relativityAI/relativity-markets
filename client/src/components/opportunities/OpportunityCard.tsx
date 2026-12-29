/**
 * Opportunity card — the feed's unit: a tinted (or image) strip with the
 * headline, the one-liner, who said it and when, and how the run rated it.
 *
 * The whole card is one button: a click opens the detail popup (rating,
 * reasoning, actions) instead of navigating away. The card is a pointer,
 * the popup is the short answer, the report stays the source of truth.
 */
import { useState } from "react";
import { Cloud } from "lucide-react";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import { TickerLogo, FlagLogo } from "@/lib/sourceLogos";
import { badgeAge } from "@/lib/analysisFormat";
import { sectorArtMatch } from "@/lib/sectorImages";
import type { AgentCardSummary, OpportunityCard as CardRow } from "@/db";

const STRIP_H = "h-28"; // 112px — the logo rides ~85% of it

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

export default function OpportunityCard({
    card,
    agent,
    onOpen,
}: {
    card: CardRow;
    agent?: AgentCardSummary;
    /** Open this card's detail popup — the card never navigates itself. */
    onOpen: (card: CardRow) => void;
}) {
    const isStock = card.kind === "stock";
    const isSector = card.kind === "sector";
    const name = card.payload?.name || card.share_name || card.symbol || "Opportunity";
    const source = String(card.payload?.source || card.source || "NSE");
    /** The run's 0–10 rating for this pick — the stars are drawn from it. */
    const score = typeof card.payload?.score === "number" ? card.payload.score : null;
    const tone = ageTone(card.created_at);
    const age = badgeAge(card.created_at);
    // Sector art lives in client/public/sectors/ (see lib/sectorImages.ts).
    // No match → NO image: a flat tint beats a confidently wrong picture,
    // and the card never shows a broken one either. Free-text funnel labels
    // try their own words first, then the resolved taxonomy key.
    const [artFailed, setArtFailed] = useState(false);
    const groupKey = String(card.payload?.entity || "");
    const isGroupKey = /^(IN|US):(SECTOR|INDUSTRY_GROUP|INDUSTRY|BASIC_INDUSTRY|SUB_INDUSTRY|INDEX):/.test(groupKey);
    const art =
        isSector && !artFailed
            ? sectorArtMatch(card.payload?.name || name) ?? (isGroupKey ? sectorArtMatch(groupKey) : null)
            : null;
    const onArt = !!art;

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
                    {card.payload?.cloud ? (
                        <>
                            <Cloud size={18} aria-hidden className="shrink-0 text-[var(--ink-tertiary)]" />
                            <span className="min-w-0 flex-1 truncate font-app-body text-label font-normal text-[var(--ink-secondary)]" title="Made by the weekly cloud run">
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
                    <FlagLogo source={source} size={15} />
                    <VerdictStars score={score} size={12} />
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

    return (
        <div
            data-testid={`opportunity-${card.id}`}
            className="card-shadow group flex min-w-0 flex-col overflow-hidden rounded-[10px] bg-[var(--surface-floating)]"
        >
            <button
                type="button"
                onClick={() => onOpen(card)}
                className="flex min-w-0 flex-1 cursor-pointer flex-col text-left transition-colors hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)]"
                aria-label={`Open “${card.title}”`}
            >
                {body}
            </button>
        </div>
    );
}
