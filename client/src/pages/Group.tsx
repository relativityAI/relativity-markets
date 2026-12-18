/**
 * Group page — /group/:key — one sector/industry group's constituent listing.
 *
 * Header card: the group's mark, its name with the level chip, where it sits
 * in the taxonomy tree, and the two things you can do with it (run the group,
 * save it as a watchlist). Below, the constituents as the app's table —
 * hairline rows, quiet header, hover-recessed — with a filter for the long
 * lists. Deliberately NOT a watchlist: a row click goes to that stock.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowUpRight, ListPlus, Play, Search } from "lucide-react";
import { TaxonomyService, WatchlistService, type GroupDetail } from "@/db";
import { toaster, Spinner } from "@/compat/ui";
import { shortCompanyName } from "@/lib/utils";
import { TickerLogo, FlagLogo } from "@/lib/sourceLogos";
import { GroupMark, TypeTag } from "@/components/search/EntitySearch";

const LEVEL_WORD: Record<string, string> = {
    sector: "Sector",
    industry_group: "Industry group",
    industry: "Industry",
    basic_industry: "Basic industry",
    sub_industry: "Sub-industry",
};

const CARD_CLS = "card-shadow rounded-[8px] bg-[var(--surface-floating)]";

export default function Group() {
    const { key } = useParams();
    const navigate = useNavigate();
    const [group, setGroup] = useState<GroupDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [filter, setFilter] = useState("");

    useEffect(() => {
        setGroup(null);
        setError(null);
        setFilter("");
        TaxonomyService.group(String(key || ""))
            .then(setGroup)
            .catch((e) => setError(e?.response?.data?.error || e?.message || "Couldn’t load this group."));
    }, [key]);

    const createWatchlist = async () => {
        if (!group || creating) return;
        setCreating(true);
        try {
            await WatchlistService.create(
                group.name,
                group.constituents.map((c) => ({ symbol: c.symbol, source: c.source, name: c.name })),
            );
            toaster.create({
                title: `Watchlist "${group.name}" created`,
                description: `${group.count} stocks — open it from Watchlists.`,
                type: "success",
            });
            navigate("/watchlists");
        } catch (e: any) {
            toaster.create({
                title: "Couldn’t create the watchlist",
                description: e?.response?.data?.error || e?.message,
                type: "error",
            });
        } finally {
            setCreating(false);
        }
    };

    const needle = filter.trim().toLowerCase();
    const rows = useMemo(() => {
        const list = group?.constituents ?? [];
        if (!needle) return list;
        return list.filter((c) => `${c.name} ${c.symbol}`.toLowerCase().includes(needle));
    }, [group, needle]);

    return (
        <div className="min-h-full bg-[var(--surface-canvas)] pb-16 text-[var(--ink-primary)]">
            <section className="pt-8">
                {error && (
                    <p className="font-app-body text-body-sm font-normal text-[var(--signal-negative-text)]">
                        {error}
                    </p>
                )}
                {!error && !group && (
                    <div className="flex items-center justify-center gap-3 py-20 text-[var(--ink-secondary)]">
                        <Spinner size="sm" borderWidth="2px" />
                        <span className="font-app-body text-body-sm font-normal">Loading group…</span>
                    </div>
                )}

                {group && (
                    <>
                        {/* Header card — mark, name, level chip, the tree it
                            sits in, and the two actions on the right. */}
                        <div className={`${CARD_CLS} p-4`}>
                            <div className="flex flex-wrap items-start gap-4">
                                <GroupMark size={56} />
                                <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2.5">
                                        <h1 className="font-app-display text-[26px] leading-tight font-normal tracking-tight text-[var(--ink-primary)]">
                                            {group.name}
                                        </h1>
                                        <TypeTag>{LEVEL_WORD[group.level] || group.level}</TypeTag>
                                    </div>
                                    <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-app-body text-label font-normal text-[var(--ink-tertiary)]">
                                        <FlagLogo source={group.market} size={13} />
                                        <span>{group.market === "NSE" ? "India" : "United States"}</span>
                                        {group.path.length > 1 && (
                                            <>
                                                <span aria-hidden="true">·</span>
                                                <span className="truncate">{group.path.slice(0, -1).join(" › ")}</span>
                                            </>
                                        )}
                                        <span aria-hidden="true">·</span>
                                        <span className="tabular-nums">{group.count} stocks</span>
                                    </div>
                                </div>
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <Link
                                        to={`/new-run?group=${encodeURIComponent(group.key)}`}
                                        data-testid="group-run"
                                        className="flex h-9 cursor-pointer items-center gap-1.5 rounded-[6px] bg-[var(--accent-primary)] px-4 font-app-body text-body-sm font-medium text-[var(--accent-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--accent-primary)_88%,black)]"
                                    >
                                        <Play size={14} aria-hidden /> Run analysis
                                    </Link>
                                    <button
                                        type="button"
                                        data-testid="group-watchlist"
                                        onClick={() => void createWatchlist()}
                                        disabled={creating}
                                        aria-busy={creating || undefined}
                                        className="flex h-9 cursor-pointer items-center gap-1.5 rounded-[6px] bg-[var(--surface-raised)] px-4 font-app-body text-body-sm font-normal text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] disabled:cursor-default disabled:opacity-60"
                                    >
                                        {creating ? <Spinner size="xs" borderWidth="2px" /> : <ListPlus size={14} aria-hidden />}
                                        Create a watchlist
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Constituents — the app's table: hairline rows,
                            quiet header, hover-recessed; a filter for the
                            groups that run long. */}
                        <div className={`${CARD_CLS} mt-5 p-3`}>
                            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                                <h2 className="flex items-center gap-2 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                                    Constituents
                                    <span
                                        aria-hidden="true"
                                        className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)] font-app-body text-micro font-normal tabular-nums text-[var(--accent-primary)]"
                                    >
                                        {group.count}
                                    </span>
                                </h2>
                                <div className="relative">
                                    <Search
                                        aria-hidden="true"
                                        className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]"
                                    />
                                    <input
                                        type="text"
                                        value={filter}
                                        onChange={(e) => setFilter(e.target.value)}
                                        placeholder="Filter companies…"
                                        aria-label="Filter companies"
                                        className="h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)] pr-3 pl-8 font-app-body text-body-sm font-normal text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-tertiary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:w-56"
                                    />
                                </div>
                            </div>

                            <div className="mt-2 overflow-x-auto">
                                <table className="w-full border-collapse text-left">
                                    <thead>
                                        <tr className="border-b border-[var(--hairline)]">
                                            <th scope="col" className="py-2 pr-2 micro-label font-app-body text-caption text-[var(--ink-tertiary)]">
                                                Company
                                            </th>
                                            <th scope="col" className="py-2 text-right micro-label font-app-body text-caption text-[var(--ink-tertiary)]">
                                                Symbol
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {rows.map((c) => (
                                            <tr
                                                key={`${c.source}:${c.symbol}`}
                                                className="group/row border-b border-[var(--hairline)] transition-colors last:border-b-0 hover:bg-[var(--surface-recessed)]"
                                            >
                                                <td className="py-2.5 pr-2 align-middle">
                                                    <Link
                                                        to={`/stock/${encodeURIComponent(c.symbol)}?source=${c.source}`}
                                                        data-testid={`group-stock-${c.symbol}`}
                                                        className="flex min-w-0 items-center gap-2.5 hover:opacity-80"
                                                        style={{ textDecoration: "none" }}
                                                    >
                                                        <TickerLogo symbol={c.symbol} size={28} />
                                                        <span className="truncate font-app-body text-body font-normal text-[var(--ink-primary)]">
                                                            {shortCompanyName(c.name, c.symbol)}
                                                        </span>
                                                    </Link>
                                                </td>
                                                <td className="py-2.5 text-right align-middle">
                                                    <span className="flex items-center justify-end gap-2 font-app-body text-body-sm font-normal tabular-nums text-[var(--ink-tertiary)]">
                                                        {c.symbol}
                                                        <ArrowUpRight
                                                            size={13}
                                                            aria-hidden="true"
                                                            className="shrink-0 opacity-0 transition-opacity group-hover/row:opacity-100"
                                                        />
                                                    </span>
                                                </td>
                                            </tr>
                                        ))}
                                        {rows.length === 0 && (
                                            <tr>
                                                <td
                                                    colSpan={2}
                                                    className="py-6 text-center font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]"
                                                >
                                                    {needle ? "No companies match your filter." : "No constituents in this group."}
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </>
                )}
            </section>
        </div>
    );
}
