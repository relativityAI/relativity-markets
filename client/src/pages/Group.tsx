/**
 * Group page — /group/:key — one sector/industry group's constituent listing.
 *
 * Header card: the group's mark, its name with the level chip, where it sits
 * in the taxonomy tree, and the two things you can do with it (run the group,
 * save it as a watchlist). Below, the constituents as the app's table —
 * hairline rows, quiet header, hover-recessed — with a filter for the long
 * lists. Deliberately NOT a watchlist: a row click goes to that stock.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ListPlus, Play, Search } from "lucide-react";
import { TaxonomyService, WatchlistService, type FundamentalsRow, type GroupConstituent, type GroupDetail } from "@/db";
import { toaster, Spinner } from "@/compat/ui";
import { shortCompanyName } from "@/lib/utils";
import { TickerLogo, FlagLogo } from "@/lib/sourceLogos";
import { GroupMark, TypeTag } from "@/components/search/EntitySearch";
import { FIELD_SEARCH } from "@/lib/fields";

const LEVEL_WORD: Record<string, string> = {
    sector: "Sector",
    industry_group: "Industry group",
    industry: "Industry",
    basic_industry: "Basic industry",
    sub_industry: "Sub-industry",
    index: "Index",
};

const CARD_CLS = "card-shadow rounded-[8px] bg-[var(--surface-floating)]";

export default function Group() {
    const { key } = useParams();
    const navigate = useNavigate();
    const [group, setGroup] = useState<GroupDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [filter, setFilter] = useState("");
    /** The fundamentals table — null until Yahoo answers for this group. */
    const [funds, setFunds] = useState<FundamentalsRow[] | null>(null);
    const [fundError, setFundError] = useState<string | null>(null);
    /** Members the fundamentals call resolved for an index group — the
     *  taxonomy ships indices with none, so whichever fetch lands second
     *  still has to see them. */
    const resolvedRef = useRef<GroupConstituent[]>([]);
    const withMembers = (g: GroupDetail | null): GroupDetail | null =>
        g && resolvedRef.current.length
            ? { ...g, constituents: resolvedRef.current, count: resolvedRef.current.length }
            : g;

    useEffect(() => {
        setGroup(null);
        setError(null);
        setFilter("");
        setFunds(null);
        setFundError(null);
        resolvedRef.current = [];
        TaxonomyService.group(String(key || ""))
            .then((g) => setGroup(withMembers(g)))
            .catch((e) => setError(e?.response?.data?.error || e?.message || "Couldn’t load this group."));
        TaxonomyService.fundamentals(String(key || ""))
            .then((d) => {
                setFunds(d.rows);
                if (d.constituents.length) {
                    resolvedRef.current = d.constituents;
                    setGroup((prev) =>
                        prev ? { ...prev, constituents: d.constituents, count: d.constituents.length } : prev,
                    );
                }
            })
            .catch((e) => {
                // No coverage for this market — the listing still stands,
                // every number just reads "—".
                setFundError(e?.response?.data?.error || e?.message || "Couldn’t load fundamentals.");
                setFunds([]);
            });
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
        // The constituents are the listing; the fundamentals enrich them.
        // Every member shows — one Yahoo call per row is capped server-side,
        // so the rest stand in with "—" instead of vanishing from the table.
        const found = funds ?? [];
        const bySym = new Map(found.map((f) => [f.symbol, f]));
        const members = group?.constituents ?? [];
        const blank = (c: GroupConstituent): FundamentalsRow => ({
            symbol: c.symbol,
            name: c.name,
            source: c.source,
            market_cap: null,
            trailing_pe: null,
            forward_pe: null,
            trailing_eps: null,
            total_revenue: null,
            sector: "",
            industry: "",
        });
        const base: FundamentalsRow[] = members.length ? members.map((c) => bySym.get(c.symbol) ?? blank(c)) : found;
        if (!needle) return base;
        return base.filter((c) => `${c.name} ${c.symbol} ${c.sector} ${c.industry}`.toLowerCase().includes(needle));
    }, [funds, group, needle]);

    /** Yahoo prints big numbers raw — "2.94T", "385.12B". */
    /** Big numbers, in the market's own words: an Indian group reads Cr/L,
     *  everything else T/B/M/K. */
    const compact = (v: number | null) => {
        if (v == null || !Number.isFinite(v)) return "—";
        const abs = Math.abs(v);
        if (group?.market === "NSE") {
            if (abs >= 1e7) return `${(v / 1e7).toFixed(2)}Cr`;
            if (abs >= 1e5) return `${(v / 1e5).toFixed(2)}L`;
            if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
            return String(Math.round(v));
        }
        if (abs >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
        if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
        if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
        if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
        return String(Math.round(v));
    };
    const dec = (v: number | null, digits = 2) =>
        v == null || !Number.isFinite(v) ? "—" : v.toFixed(digits);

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
                                        <h1 className="font-[family-name:var(--font-body)] text-[26px] leading-tight font-normal tracking-tight text-[var(--ink-primary)]">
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
                                {/* An index page is a read-only listing — no
                                    run to fire on a whole index, no watchlist
                                    worth saving out of it. */}
                                {group.level !== "index" && (
                                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                                        <Link
                                            to={`/new-run?group=${encodeURIComponent(group.key)}`}
                                            data-testid="group-run"
                                            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-[6px] bg-[var(--accent-primary)] px-4 font-app-body text-body-sm font-normal text-[var(--accent-ink)] transition-colors hover:[background-color:color-mix(in_srgb,var(--accent-primary)_88%,black)]"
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
                                )}
                            </div>
                        </div>

                        {/* Fundamentals — the constituents with the numbers
                            Yahoo carries for them, behind a spinner while
                            the quotes land. A row's action is the reason the
                            page exists: send this stock to an agent. */}
                        <div className={`${CARD_CLS} mt-5 p-3`}>
                            <div className="flex flex-wrap items-center justify-between gap-3 px-3">
                                <h2 className="flex items-center gap-2 font-app-body text-body-sm font-normal text-[var(--ink-tertiary)]">
                                    Fundamentals
                                    <span
                                        aria-hidden="true"
                                        className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--accent-primary)_14%,transparent)] font-app-body text-micro font-normal tabular-nums text-[var(--accent-primary)]"
                                    >
                                        {rows.length}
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
                                        className={`${FIELD_SEARCH} h-8 w-full font-app-body sm:w-56`}
                                    />
                                </div>
                            </div>

                            {funds === null ? (
                                <div
                                    role="status"
                                    aria-label="Loading fundamentals"
                                    className="flex items-center justify-center gap-3 py-14 text-[var(--ink-tertiary)]"
                                >
                                    <Spinner size="sm" borderWidth="2px" />
                                    <span className="font-app-body text-body-sm font-normal">Loading fundamentals…</span>
                                </div>
                            ) : (
                                <>
                                    {fundError && (
                                        <p className="px-3 pt-2 font-app-body text-caption text-[var(--ink-tertiary)]">
                                            {fundError} Showing the constituents only.
                                        </p>
                                    )}
                                    <div className="mt-2 dt-scroll">
                                    <table className="dt" aria-label="Group fundamentals" style={{ minWidth: 1080 }}>
                                        <thead>
                                            <tr>
                                                <th scope="col">Company</th>
                                                <th scope="col" className="num">Mkt cap</th>
                                                <th scope="col" className="num">Trailing P/E</th>
                                                <th scope="col" className="num">Forward P/E</th>
                                                <th scope="col" className="num">EPS</th>
                                                <th scope="col" className="num">Revenue</th>
                                                <th scope="col">Sector</th>
                                                <th scope="col">Industry</th>
                                                <th scope="col" className="num">
                                                    <span className="sr-only">Actions</span>
                                                </th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {rows.map((c) => (
                                                <tr key={`${c.source}:${c.symbol}`} className="group/row transition-colors">
                                                    <td>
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
                                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-secondary)]">
                                                        {compact(c.market_cap)}
                                                    </td>
                                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-secondary)]">
                                                        {dec(c.trailing_pe)}
                                                    </td>
                                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-secondary)]">
                                                        {dec(c.forward_pe)}
                                                    </td>
                                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-secondary)]">
                                                        {dec(c.trailing_eps)}
                                                    </td>
                                                    <td className="num font-app-body text-body-sm tabular-nums text-[var(--ink-secondary)]">
                                                        {compact(c.total_revenue)}
                                                    </td>
                                                    <td className="font-app-body text-body-sm text-[var(--ink-tertiary)]">{c.sector || "—"}</td>
                                                    <td className="font-app-body text-body-sm text-[var(--ink-tertiary)]">{c.industry || "—"}</td>
                                                    <td className="num">
                                                        <Link
                                                            to={`/research?tab=new-run&card=analyze&symbol=${encodeURIComponent(c.symbol)}&source=${c.source}`}
                                                            data-testid={`group-run-agent-${c.symbol}`}
                                                            className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--hairline)] px-2.5 py-1 font-app-body text-caption whitespace-nowrap text-[var(--ink-secondary)] opacity-0 transition-all group-hover/row:opacity-100 hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] hover:text-[var(--ink-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                                                        >
                                                            <Play size={12} aria-hidden />
                                                            Run an agent
                                                        </Link>
                                                    </td>
                                                </tr>
                                            ))}
                                            {rows.length === 0 && (
                                                <tr>
                                                    <td colSpan={9} className="dt-message text-body-sm text-[var(--ink-tertiary)]">
                                                        {needle ? "No companies match your filter." : "No constituents in this group."}
                                                    </td>
                                                </tr>
                                            )}
                                        </tbody>
                                    </table>
                                    </div>
                                </>
                            )}
                        </div>
                    </>
                )}
            </section>
        </div>
    );
}
