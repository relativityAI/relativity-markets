import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChevronDown, LayoutGrid, Plus } from "lucide-react";
import { ALL_CARDS, CARD_ICONS, CARD_TITLES, DashboardCard, TitleChip, type CardId } from "@/components/dashboard/DashboardCard";
import { FlagLogo } from "@/lib/sourceLogos";

/** The quiet button the dashboard's two menus share — the hairline chip
 *  every toolbar control on the page wears (DESIGN.md's light button). */
const BTN =
    "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--hairline)] bg-[var(--surface-floating)] px-3 font-app-body text-body-sm font-normal text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]";

/** The grid's controls, right-aligned above it: add a hidden card back,
 *  and pick the arrangement's column count. */
export function DashboardToolbar({
    hidden,
    columns,
    region,
    onAdd,
    onColumns,
}: {
    /** Cards currently removed, in default order for a stable menu. */
    hidden: CardId[];
    columns: 1 | 2 | 3;
    /** The active market — the boards' menu entries wear its flag, the
     *  same mark their strip titles carry. */
    region: "us" | "in";
    onAdd: (id: CardId) => void;
    onColumns: (columns: 1 | 2 | 3) => void;
}) {
    return (
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <DropdownMenu>
                <DropdownMenuTrigger className={BTN} aria-label="Add a card">
                    <Plus size={14} aria-hidden="true" />
                    Add card
                    <ChevronDown size={12} aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {hidden.length === 0 ? (
                        <DropdownMenuItem disabled>All cards added</DropdownMenuItem>
                    ) : (
                        ALL_CARDS.filter((id) => hidden.includes(id)).map((id) => (
                            <DropdownMenuItem key={id} onSelect={() => onAdd(id)} className="gap-2">
                                {/* The same lead the strip wears: chip for
                                    flag-less cards, the region mark for the
                                    two boards — one look in both places. */}
                                {CARD_ICONS[id] ? (
                                    <TitleChip icon={CARD_ICONS[id]} size={20} glyph={13} />
                                ) : (
                                    <FlagLogo source={region === "in" ? "NSE" : "SEC"} size={16} />
                                )}
                                {CARD_TITLES[id]}
                            </DropdownMenuItem>
                        ))
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
                <DropdownMenuTrigger className={BTN} aria-label="Columns per row">
                    <LayoutGrid size={14} aria-hidden="true" />
                    {columns} col
                    <ChevronDown size={12} aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup value={String(columns)} onValueChange={(v) => onColumns(Number(v) as 1 | 2 | 3)}>
                        <DropdownMenuRadioItem value="1">1 column</DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="2">2 columns</DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="3">3 columns</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}