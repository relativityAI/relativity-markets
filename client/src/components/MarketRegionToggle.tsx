import { ChevronDown, DollarSign, IndianRupee, type LucideIcon } from "lucide-react";
import { FlagLogo } from "@/lib/sourceLogos";
import { useMarketRegion, type MarketRegion } from "@/lib/marketRegion";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** The two markets the app covers, each with its flag, country name and
 *  currency mark — the same names the ticker tape and the home widgets
 *  use. Exported so the navbar's menu can offer the same switch below lg,
 *  where the bar has no room for it. */
export const MARKET_REGIONS: Record<MarketRegion, { label: string; flag: string; hint: string; currency: LucideIcon }> = {
    us: { label: "US", flag: "SEC", hint: "United States", currency: DollarSign },
    in: { label: "India", flag: "NSE", hint: "India", currency: IndianRupee },
};

/** The app's market switch — one dropdown in the navbar, so the ticker
 *  tape and every market surface read the same choice wherever the user
 *  is. The trigger is the watchlist's Schedule agent button — hairline
 *  border, no fill, the accent lighting the edge on hover — wearing the
 *  flag, the country and its currency mark instead of a label. The
 *  choice lives in `useMarketRegion`'s localStorage store, so it
 *  survives reloads until changed here. */
export default function MarketRegionToggle({ className }: { className?: string }) {
    const [region, setRegion] = useMarketRegion();
    const current = MARKET_REGIONS[region];
    const Currency = current.currency;

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-label={`Market region — ${current.hint}`}
                    title="Market region"
                    className={`flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--hairline)] bg-transparent px-3 font-app-body text-label font-normal text-[var(--ink-tertiary)] transition-colors hover:border-[color-mix(in_srgb,var(--accent-primary)_45%,var(--hairline))] hover:bg-[var(--surface-recessed)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${className ?? ""}`}
                >
                    <FlagLogo source={current.flag} size={16} title={current.hint} />
                    {current.label}
                    <Currency size={14} aria-hidden="true" className="text-[var(--accent-primary)]" />
                    <ChevronDown size={13} aria-hidden="true" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="end"
                sideOffset={8}
                className="min-w-[180px] rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-1.5 [&_[data-slot=dropdown-menu-item]]:cursor-pointer [&_[data-slot=dropdown-menu-item]]:rounded-[6px] [&_[data-slot=dropdown-menu-item]]:px-3 [&_[data-slot=dropdown-menu-item]]:py-2 [&_[data-slot=dropdown-menu-item]]:text-body [&_[data-slot=dropdown-menu-item]]:focus:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:focus:text-[var(--ink-primary)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:text-[var(--ink-primary)]"
            >
                <DropdownMenuRadioGroup value={region} onValueChange={(v) => setRegion(v as MarketRegion)}>
                    {(Object.keys(MARKET_REGIONS) as MarketRegion[]).map((r) => {
                        const meta = MARKET_REGIONS[r];
                        const Icon = meta.currency;
                        return (
                            <DropdownMenuRadioItem key={r} value={r} className="gap-2.5">
                                <FlagLogo source={meta.flag} size={16} title={meta.hint} />
                                {meta.hint}
                                <Icon size={14} aria-hidden="true" className="ml-auto text-[var(--ink-tertiary)]" />
                            </DropdownMenuRadioItem>
                        );
                    })}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
