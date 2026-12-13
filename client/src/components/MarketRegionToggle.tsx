import { FlagLogo } from "@/lib/sourceLogos";
import { useMarketRegion, type MarketRegion } from "@/lib/marketRegion";
import { cn } from "@/lib/utils";

/** The two markets the app covers, each with its flag — the same names the
 *  ticker tape and the home widgets use. Exported so the navbar's menu can
 *  offer the same switch below lg, where the bar has no room for it. */
export const MARKET_REGIONS: Record<MarketRegion, { label: string; flag: string; hint: string }> = {
    us: { label: "US", flag: "SEC", hint: "United States" },
    in: { label: "India", flag: "NSE", hint: "India" },
};

const REGIONS = MARKET_REGIONS;

/** The app's market switch — one control in the navbar, so the ticker tape
 *  and every market surface read the same choice wherever the user is.
 *
 *  Two flags, nothing around them: no track, no thumb, no outline. The
 *  gray well the flags used to sit in read as a border around the selected
 *  one. The control is the search field's own height (h-9, 36px) so the
 *  two sit as equals in the bar, but the flag circles are held at 28px —
 *  at 36 they filled the control edge to edge and the pair read as two
 *  heavy discs rather than a switch. Selection is carried by opacity
 *  alone: the chosen market at full strength, the other one held back
 *  (and lifted on hover), so the switch still says which market is live
 *  without drawing a box around it. Buttons keep their labels for
 *  assistive tech, and the tooltip on each flag names that market. */
export default function MarketRegionToggle({ className }: { className?: string }) {
    const [region, setRegion] = useMarketRegion();
    const selected = REGIONS[region].label;

    return (
        <div
            role="group"
            aria-label="Market region"
            title={selected}
            className={`inline-flex h-9 shrink-0 items-center gap-1 ${className ?? ""}`}
        >
            {(["us", "in"] as const).map((r) => (
                <button
                    key={r}
                    type="button"
                    aria-pressed={region === r}
                    aria-label={`${REGIONS[r].hint} market`}
                    onClick={() => setRegion(r)}
                    className={cn(
                        "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition-opacity duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent-primary)] motion-reduce:transition-none",
                        region === r ? "opacity-100" : "opacity-40 hover:opacity-80",
                    )}
                >
                    {/* 28 in a 36 control: the search bar's height, with the
                        circle held off its edges instead of filling them. */}
                    <FlagLogo source={REGIONS[r].flag} size={28} title={REGIONS[r].hint} />
                </button>
            ))}
        </div>
    );
}
