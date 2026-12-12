/**
 * Opportunities — /opportunities — the opportunities feed.
 *
 * The feature hasn't launched, so the page is honest about it: one
 * "Coming soon" mark in the header, and the cards themselves sketched at
 * their real shape (image, headline, standfirst, the agent behind it and
 * when it surfaced). Each card is a link to the run that produced it — the
 * run doesn't exist yet, which is exactly what the mark says.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Image as ImageIcon } from "lucide-react";
import { AgentService, type AgentCardSummary } from "@/db";
import AgentIcon from "@/components/shared/AgentIcon";
import ComingSoonBadge from "@/components/ComingSoonBadge";

const CARD_CLS = "card-shadow rounded-[8px] bg-[var(--surface-floating)]";

type Opportunity = {
    /** The run the card opens. */
    id: string;
    headline: string;
    standfirst: string;
    when: string;
};

/** Six sketches of the feed — real words on the story (what the agent saw),
 *  nothing else. Widths and lengths vary so the grid reads as headlines. */
const FEED: Opportunity[] = [
    {
        id: "opp-cloud-capex",
        headline: "Capex guidance resets higher across the cloud majors",
        standfirst:
            "Spending plans moved up again this quarter — the read-through for equipment suppliers is the trade the agent is watching.",
        when: "2h ago",
    },
    {
        id: "opp-defensive-rotation",
        headline: "Defensive rotation builds ahead of the inflation print",
        standfirst:
            "Breadth is narrowing while yields drift: the agent reads it as positioning rather than panic, and prefers quality balance sheets.",
        when: "4h ago",
    },
    {
        id: "opp-rail-freight",
        headline: "Rail freight volumes point to a softer industrial quarter",
        standfirst:
            "Car loadings have lagged the seasonal norm for three weeks running, and cyclicals are the first place the weakness shows up.",
        when: "7h ago",
    },
    {
        id: "opp-gold-miners",
        headline: "Gold miners diverge as the metal consolidates near its high",
        standfirst:
            "Bullion is flat but the equity beta is not — the agent separates operating leverage from simply riding the metal.",
        when: "12h ago",
    },
    {
        id: "opp-private-credit",
        headline: "Private credit spreads narrow for a third straight week",
        standfirst:
            "Refinancing demand is pulling prices in, and the listed proxies are only now starting to catch up to the private marks.",
        when: "1d ago",
    },
    {
        id: "opp-freight-rates",
        headline: "Shipping rates ease as the peak season lands early",
        standfirst:
            "Container spot rates rolled over ahead of schedule; the agent is watching whether the fade holds through the quarter.",
        when: "1d ago",
    },
];

/** One card: the image block, the words, then who said it and when. */
function OpportunityCard({ item, agent }: { item: Opportunity; agent?: AgentCardSummary }) {
    const agentName = agent?.name && agent.name !== "Default" ? agent.name : "Relativity agent";
    return (
        <Link
            to={`/runs/${encodeURIComponent(item.id)}`}
            data-testid={`opportunity-${item.id}`}
            className={`group/card flex min-w-0 flex-col overflow-hidden ${CARD_CLS} transition-colors hover:[background-color:var(--surface-raised-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]`}
            style={{ textDecoration: "none" }}
        >
            {/* The image slot: gray art, because there is no image yet —
                an empty state, not an illustration. A band, not a box: at
                card width a full 16:9 would out-weigh the headline it sits
                above. */}
            <span
                aria-hidden="true"
                className="flex aspect-[12/5] shrink-0 items-center justify-center bg-[var(--surface-recessed)]"
            >
                <ImageIcon size={22} strokeWidth={1.75} className="text-[var(--ink-secondary)] opacity-60" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col p-3">
                <span className="font-app-body text-[14.5px] leading-[1.35] font-medium text-[var(--ink-primary)]">
                    {item.headline}
                </span>
                <span className="mt-1.5 line-clamp-2 font-app-body text-[12.5px] leading-[1.5] font-normal text-[var(--ink-tertiary)]">
                    {item.standfirst}
                </span>
                {/* One line: the agent, then the time. No bar under a real
                    name — the row is the row. */}
                <span className="mt-auto flex min-w-0 items-center gap-2 pt-3">
                    <AgentIcon name={agentName} icon={agent?.icon} size={20} />
                    <span className="min-w-0 flex-1 truncate font-app-body text-[12px] font-normal text-[var(--ink-secondary)]">
                        {agentName}
                    </span>
                    <span className="shrink-0 font-app-body text-[11.5px] font-normal tabular-nums text-[var(--ink-tertiary)]">
                        {item.when}
                    </span>
                </span>
            </span>
        </Link>
    );
}

export default function Opportunities() {
    const [agents, setAgents] = useState<AgentCardSummary[]>([]);

    // The cards name the agents that will write them — the same list the
    // home inbox shows, so a name here is a name elsewhere. The built-in
    // Default is not a byline, so it never signs a card.
    useEffect(() => {
        let alive = true;
        AgentService.list()
            .then((rows) => { if (alive && Array.isArray(rows)) setAgents(rows); })
            .catch(() => {});
        return () => { alive = false; };
    }, []);

    const writers = agents.filter((a) => a.name && a.name !== "Default");

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-16 text-[var(--ink-primary)]">
            {/* Header — one title, the mark, one line of what this is. */}
            <div className="pt-8 pb-1">
                <div className="flex flex-wrap items-center gap-3">
                    <h1 className="font-app-body text-[30px] leading-none font-light tracking-tight">
                        Opportunities
                    </h1>
                    <ComingSoonBadge className="px-2.5 py-1 text-[11px]" />
                </div>
                <p className="mt-2.5 font-app-body text-[13px] font-normal text-[var(--ink-tertiary)]">
                    Market opportunities, surfaced daily by your agents.
                </p>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {FEED.map((item, i) => (
                    <OpportunityCard key={item.id} item={item} agent={writers[i] ?? writers[0]} />
                ))}
            </div>
        </div>
    );
}
