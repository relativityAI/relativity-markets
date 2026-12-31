/**
 * Opportunity card — the feed's unit as a post: the run's art under a
 * dark scrim (or the stock's own tint) as the ground, who ran it with the
 * rating and the market on the top line, then the name big, the one line,
 * and when it landed.
 *
 * The whole card is one button: a click opens the detail popup (rating,
 * reasoning, actions) instead of navigating away. The card is a pointer,
 * the popup is the short answer, the report stays the source of truth.
 */
import { useState } from "react";
import AgentIcon from "@/components/shared/AgentIcon";
import VerdictStars from "@/components/VerdictStars";
import { FlagLogo } from "@/lib/sourceLogos";
import { feedStamp } from "@/lib/analysisFormat";
import { sectorArtMatch } from "@/lib/sectorImages";
import type { AgentCardSummary, OpportunityCard as CardRow } from "@/db";

/** Full stamp for the date's hover: "Dec 8, 2026, 5:16 PM". */
function fullDate(iso: string): string {
    const d = new Date(iso);
    return isNaN(+d) ? "" : d.toLocaleString();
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
    const isSector = card.kind === "sector";
    const name = card.payload?.name || card.share_name || card.symbol || "Opportunity";
    const source = String(card.payload?.source || card.source || "NSE");
    /** The run's 0–10 rating for this pick — the stars are drawn from it. */
    const score = typeof card.payload?.score === "number" ? card.payload.score : null;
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
    const stamp = feedStamp(card.created_at);
    /** Over art every word is white (with the scrim's shadow); over the
     *  stock's light tint it's the normal ink — no grays either way. */
    const ink = onArt ? "text-white" : "text-[var(--ink-primary)]";
    const shadow = onArt ? { textShadow: "0 1px 3px rgba(0,0,0,0.45)" } : undefined;
    /** Who to credit: the local agent when one ran it, else the platform
     *  itself — the cloud feed ships without an agent of its own. */
    const who = card.payload?.cloud ? "Relativity" : agent?.name || card.agent_name || "Agent";

    const body = (
        <>
            {/* The ground: sector art under the same dark scrim, or the
                stock's tint — it fills the card, post and all. */}
            <span className="absolute inset-0">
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
            </span>

            {/* The post — who ran it and how it graded on one line, then
                the name, the one line, and when it landed. */}
            <span className="relative z-10 flex min-w-0 flex-1 flex-col gap-2 p-3">
                <span className="flex min-w-0 items-center gap-2">
                    <AgentIcon name={who} icon={agent?.icon} size={18} />
                    <span className={`min-w-0 flex-1 truncate font-app-body text-label ${ink}`} style={shadow}>
                        {who}
                    </span>
                    <VerdictStars score={score} size={13} />
                    <FlagLogo source={source} size={16} />
                </span>
                <span
                    className={`truncate font-app-body text-[26px] leading-[1.15] font-medium ${ink}`}
                    style={shadow}
                >
                    {card.title}
                </span>
                <span
                    className={`line-clamp-1 font-app-body text-label leading-[1.5] ${ink}`}
                    style={shadow}
                >
                    {card.one_liner}
                </span>
                <span
                    className={`mt-auto font-app-body text-caption tabular-nums ${ink}`}
                    style={shadow}
                    title={fullDate(card.created_at)}
                >
                    {stamp}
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
                className="relative flex min-w-0 flex-1 cursor-pointer flex-col overflow-hidden text-left transition-[filter] hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)]"
                aria-label={`Open “${card.title}”`}
            >
                {body}
            </button>
        </div>
    );
}
