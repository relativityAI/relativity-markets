/**
 * Peers — the stock page's bottom card.
 *
 * A stock sits in one group per taxonomy level (sector → industry group →
 * industry/sub-industry), so the card's pill bar zooms between them: the
 * selected group names itself, and every constituent becomes one cell that
 * opens that stock's own page. Members are fetched only for the level in
 * view — no third-party embeds in a grid that can run to hundreds.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import {
    TaxonomyService,
    type GroupConstituent,
    type GroupDetail,
    type StockGroup,
} from "@/db";
import { TickerLogo } from "@/lib/sourceLogos";
import { GroupMark } from "@/components/search/EntitySearch";
import { cn, shortCompanyName } from "@/lib/utils";

const CARD_CLS = "card-shadow rounded-[8px] bg-[var(--surface-floating)]";
const FILL_CLS = "bg-[color-mix(in_srgb,var(--ink-primary)_9%,transparent)]";

const LEVEL_WORD: Record<string, string> = {
    sector: "Sector",
    industry_group: "Industry group",
    industry: "Industry",
    basic_industry: "Basic industry",
    sub_industry: "Sub-industry",
};

/** One constituent as a link into this app's own stock page — a logo, the
 *  name over the ticker, and the way out. No third-party embeds here: a
 *  sector runs to hundreds of cells, and TradingView rate-limits a grid of
 *  live widgets anyway. */
function StockTile({ constituent }: { constituent: GroupConstituent }) {
    return (
        <Link
            to={`/stock/${encodeURIComponent(constituent.symbol)}?source=${constituent.source}`}
            data-testid={`peer-${constituent.symbol}`}
            className="group/tile flex min-w-0 items-center gap-2.5 rounded-[8px] bg-[var(--surface-recessed)] px-3 py-2.5 transition-colors hover:[background-color:var(--surface-raised-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
            style={{ textDecoration: "none" }}
        >
            <TickerLogo symbol={constituent.symbol} size={28} />
            <span className="min-w-0 flex-1">
                <span className="block truncate font-app-body text-[13px] font-normal text-[var(--ink-primary)]">
                    {shortCompanyName(constituent.name, constituent.symbol)}
                </span>
                <span className="mt-0.5 block truncate font-app-body text-[11.5px] font-normal tabular-nums text-[var(--ink-tertiary)]">
                    {constituent.symbol}
                </span>
            </span>
            <ArrowUpRight
                size={13}
                aria-hidden="true"
                className="shrink-0 text-[var(--ink-tertiary)] opacity-0 transition-opacity group-hover/tile:opacity-100"
            />
        </Link>
    );
}

/** The pill bar — the home page's region switch treatment, one pill per
 *  taxonomy level this stock belongs to. */
function LevelToggle({
    groups,
    active,
    onPick,
}: {
    groups: StockGroup[];
    active: string;
    onPick: (key: string) => void;
}) {
    return (
        <div
            role="group"
            aria-label="Peer group level"
            className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-full bg-[var(--surface-recessed)] p-0.5"
        >
            {groups.map((g) => {
                const on = g.key === active;
                return (
                    <button
                        key={g.key}
                        type="button"
                        onClick={() => onPick(g.key)}
                        aria-pressed={on}
                        data-testid={`peer-level-${g.level}`}
                        className={cn(
                            "h-7 shrink-0 cursor-pointer rounded-full px-3 font-app-body text-[12.5px] transition-colors",
                            on
                                ? "bg-[var(--surface-floating)] font-medium text-[var(--ink-primary)] shadow-[inset_0_0_0_1px_var(--hairline)]"
                                : "font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                        )}
                    >
                        {LEVEL_WORD[g.level] || g.level}
                    </button>
                );
            })}
        </div>
    );
}

export default function PeersCard({ symbol, source }: { symbol: string; source: string }) {
    const [groups, setGroups] = useState<StockGroup[] | null>(null);
    const [levelKey, setLevelKey] = useState<string | null>(null);
    const [group, setGroup] = useState<GroupDetail | null>(null);

    // Which groups this stock belongs to — shallow → deep. The closest
    // (deepest) level is where peers actually compete, so it opens first.
    useEffect(() => {
        let alive = true;
        setGroups(null);
        setLevelKey(null);
        setGroup(null);
        TaxonomyService.groupsFor(symbol, source)
            .then((rows) => {
                if (!alive) return;
                setGroups(Array.isArray(rows) ? rows : []);
                if (rows.length) setLevelKey(rows[rows.length - 1].key);
            })
            .catch(() => {
                if (alive) setGroups([]);
            });
        return () => {
            alive = false;
        };
    }, [symbol, source]);

    // Members of the level in view only.
    useEffect(() => {
        if (!levelKey) {
            setGroup(null);
            return;
        }
        let alive = true;
        setGroup(null);
        TaxonomyService.group(levelKey)
            .then((g) => {
                if (alive) setGroup(g);
            })
            .catch(() => {
                if (alive) setGroup(null);
            });
        return () => {
            alive = false;
        };
    }, [levelKey]);

    // No taxonomy row for this ticker → no card at all (an empty panel
    // would be a hole where the story isn't); while it loads, the same:
    // the card arrives with its group, never as a skeleton that vanishes.
    if (!groups || groups.length === 0) return null;

    const selected = groups.find((g) => g.key === levelKey) ?? groups[groups.length - 1];

    return (
        <section
            aria-label="Peers"
            data-testid="peers"
            className={`${CARD_CLS} mt-5 p-3`}
        >
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                <h2 className="flex items-center gap-2 font-app-body text-[13px] font-normal text-[var(--ink-tertiary)]">
                    Peers
                    {selected && (
                        <span
                            aria-hidden="true"
                            className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)] font-app-body text-[10px] font-light tabular-nums text-[var(--accent-primary)]"
                        >
                            {selected.count}
                        </span>
                    )}
                    <span className="sr-only">{selected ? `${selected.count} constituents` : ""}</span>
                </h2>
                {groups && groups.length > 1 && (
                    <LevelToggle groups={groups} active={levelKey || ""} onPick={setLevelKey} />
                )}
            </div>

            {selected && (
                <>
                    {/* The group names itself: mark, name, where it sits in
                        the tree, and the way out to its own page. */}
                    <div className="mt-3.5 flex min-w-0 items-center gap-2.5 px-1">
                        <GroupMark size={24} />
                        <span className="truncate font-app-body text-[15px] font-medium text-[var(--ink-primary)]">
                            {selected.name}
                        </span>
                        <span className="hidden min-w-0 flex-1 truncate font-app-body text-[12px] font-normal text-[var(--ink-tertiary)] sm:block">
                            {/* A top-level group's path is its own name — say
                                it once. */}
                            {selected.path.length > 1 ? selected.path.slice(0, -1).join(" › ") : ""}
                        </span>
                        <Link
                            to={`/group/${encodeURIComponent(selected.key)}`}
                            className="ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-1 font-app-body text-[12px] font-normal text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none"
                        >
                            Open group
                            <ArrowUpRight size={13} aria-hidden="true" />
                        </Link>
                    </div>

                    {group == null ? (
                        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-hidden="true">
                            {Array.from({ length: 8 }).map((_, i) => (
                                <div key={i} className={`h-14 rounded-[8px] ${FILL_CLS}`} />
                            ))}
                        </div>
                    ) : (
                        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                            {group.constituents.map((c) => (
                                <StockTile
                                    key={`${c.source}:${c.symbol}`}
                                    constituent={c}
                                />
                            ))}
                        </div>
                    )}
                </>
            )}
        </section>
    );
}
