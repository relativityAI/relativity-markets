/**
 * Opportunity detail — the big popup a feed card opens.
 *
 * Cards are pointers: instead of navigating away to the run page, a click
 * opens this — the rating as a donut with its stars, the full reasoning at
 * reading size, the actions that suit the card's kind, and one link to the
 * raw run for anyone who wants the funnel output itself.
 *
 * Opened from the Opportunities grid by card id (also via ?focus=<cardId>,
 * the deep link the research result page uses).
 */
import { Link } from "react-router-dom";
import { ArrowUpRight, Layers, ListPlus, Play, Search, TrendingUp } from "lucide-react";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import ScoreDonut from "@/components/ScoreDonut";
import { TickerLogo, FlagLogo } from "@/lib/sourceLogos";
import { badgeAge } from "@/lib/analysisFormat";
import { WorkflowService, type AgentCardSummary, type OpportunityCard as CardRow, type WatchlistRow } from "@/db";
import { toaster } from "@/components/ui/toaster";

/** The taxonomy group key the card's ref carries — /group/:key accepts it. */
function groupKeyOf(card: CardRow): string {
    const key = String(card.payload?.entity || "");
    return /^(IN|US):(SECTOR|INDUSTRY_GROUP|INDUSTRY|BASIC_INDUSTRY|SUB_INDUSTRY|INDEX):/.test(key) ? key : "";
}

const ACTION_CLS =
    "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border border-[var(--hairline)] bg-[var(--surface-floating)] px-3 font-app-body text-body-sm font-normal text-[var(--ink-secondary)] transition-colors hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";

export default function OpportunityDetailDialog({
    card,
    agents,
    watchlists,
    onClose,
    onAddToWatchlist,
    onStartRun,
}: {
    card: CardRow | null;
    agents: AgentCardSummary[];
    watchlists: WatchlistRow[];
    onClose: () => void;
    onAddToWatchlist: (card: CardRow, watchlistId: string) => void;
    onStartRun: (body: {
        symbol: string;
        source?: string;
        share_name?: string;
        agent_id?: string;
        inputs?: Record<string, string>;
    }) => void;
}) {
    if (!card) return null;

    const isStock = card.kind === "stock";
    const isSector = card.kind === "sector";
    const name = card.payload?.name || card.share_name || card.symbol || "Opportunity";
    const source = String(card.payload?.source || card.source || "NSE");
    const runId = String(card.payload?.run_id || "");
    const groupKey = groupKeyOf(card);

    const score = typeof card.payload?.score === "number" ? card.payload.score : null;
    const reasoning = String(card.payload?.rationale || card.one_liner || "").trim();
    const rank = typeof card.payload?.rank === "number" ? card.payload.rank : null;
    const age = badgeAge(card.created_at);

    const stockAgents = agents.filter((a) => a.type === "equity-analyst" || a.type === "investor-clone");
    const sectorAgents = agents.filter((a) => a.type === "sector-analyst" || a.type === "macro-analyst");

    /** Fire the industry's own screener — the workflow takes the group as
     *  its input, exactly as the run form would collect it. */
    const findStocks = async () => {
        const symbol = groupKey || String(card.payload?.entity || card.symbol || "");
        if (!symbol) return;
        try {
            await WorkflowService.run("find-awesome-stocks-industry", {
                input: { symbol, name, source },
            });
            toaster.create({
                title: "Screen started",
                description: `${name} is being screened — it lands in Past research.`,
                type: "success",
            });
            window.dispatchEvent(new Event("runs-changed"));
        } catch (e) {
            const detail =
                (e as { response?: { data?: { error?: string } } })?.response?.data?.error ||
                (e instanceof Error ? e.message : "Try again.");
            toaster.create({
                title: "Couldn't start the screen",
                description: detail,
                type: "error",
            });
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[88vh] max-w-[720px] overflow-y-auto sm:max-w-[720px]">
                <DialogHeader>
                    <DialogTitle className="flex min-w-0 flex-wrap items-center gap-2.5 pr-6 font-app-body text-title font-normal text-[var(--ink-primary)]">
                        <FlagLogo source={source} size={18} />
                        <span className="min-w-0">{card.title}</span>
                        {isStock && card.symbol && <TickerLogo symbol={card.symbol} size={26} shadow />}
                    </DialogTitle>
                    <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 font-app-body text-caption text-[var(--ink-tertiary)]">
                        <span className="inline-flex items-center gap-1.5">
                            {isStock ? <TrendingUp size={13} aria-hidden /> : <Layers size={13} aria-hidden />}
                            {isStock ? "Stock" : "Industry"}
                        </span>
                        {rank != null && <span>Rank #{rank} of this run</span>}
                        {age && <span title={new Date(card.created_at).toLocaleString()}>Published {age} ago</span>}
                        <span className="tabular-nums">{new Date(card.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
                    </DialogDescription>
                </DialogHeader>

                {/* The rating: the number as a ring, then the reasoning in
                    full — this is what the card exists to deliver. */}
                <div className="mt-1 flex flex-col gap-5 sm:flex-row sm:items-start">
                    <div className="flex shrink-0 flex-col items-center gap-1.5">
                        <ScoreDonut score={score} />
                        <span className="font-app-body text-caption text-[var(--ink-tertiary)]">
                            {isStock ? "Stock rating" : "Industry rating"}
                        </span>
                    </div>
                    <div className="min-w-0 flex-1">
                        <h3 className="font-app-body text-label font-medium text-[var(--ink-secondary)]">Why this rating</h3>
                        <p className="mt-2 font-app-body text-body leading-[1.65] whitespace-pre-line text-[var(--ink-primary)]">
                            {reasoning || "The run published no reasoning for this pick."}
                        </p>
                    </div>
                </div>

                {/* The actions: what you can do with this pick, from here. */}
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--hairline)] pt-4">
                    {isSector && (
                        <button type="button" className={ACTION_CLS} onClick={() => void findStocks()}>
                            <Search size={14} aria-hidden />
                            Find awesome stocks
                        </button>
                    )}
                    {isSector && groupKey && (
                        <Link to={`/group/${encodeURIComponent(groupKey)}`} className={ACTION_CLS} onClick={onClose}>
                            <Layers size={14} aria-hidden />
                            Constituent page
                            <ArrowUpRight size={13} aria-hidden />
                        </Link>
                    )}
                    {isStock && watchlists.length > 0 && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button type="button" className={ACTION_CLS}>
                                    <ListPlus size={14} aria-hidden />
                                    Add to watchlist
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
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
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    {isStock && stockAgents.length > 0 && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button type="button" className={ACTION_CLS}>
                                    <Play size={14} aria-hidden />
                                    Run agent
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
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
                                                source,
                                                share_name: card.share_name || undefined,
                                                agent_id: a.id,
                                                inputs: { entity: String(card.symbol || card.payload?.entity || "") },
                                            })
                                        }
                                    >
                                        {a.name}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    {isSector && sectorAgents.length > 0 && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button type="button" className={ACTION_CLS}>
                                    <Play size={14} aria-hidden />
                                    Analyze stocks
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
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
                                                source: source as "NSE" | "SEC",
                                                share_name: name,
                                                agent_id: a.id,
                                                inputs: { entity: String(card.payload?.entity || "") },
                                            })
                                        }
                                    >
                                        {a.name}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    {runId && (
                        <Link
                            to={`/opportunities/run/${runId}`}
                            onClick={onClose}
                            className="ml-auto flex h-8 shrink-0 items-center gap-1.5 font-app-body text-body-sm text-[var(--accent-primary)] hover:underline"
                        >
                            Open full run
                            <ArrowUpRight size={14} aria-hidden />
                        </Link>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
