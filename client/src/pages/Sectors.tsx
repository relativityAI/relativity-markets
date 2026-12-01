/**
 * Sectors — /sectors — the browsable groups index. Market toggle (India/US,
 * with flags), then a level select below — sector / industry group / industry /
 * basic industry for India, sector / industry group / sub-industry for the US.
 * One card per group at the chosen level: mark, name, what lives under it and
 * how many stocks — a card is a link into the group page.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Search } from "lucide-react";
import { Box, Flex, Spinner, Text } from "@/compat/ui";
import { TaxonomyService, type SectorRow } from "@/db";
import { FlagLogo } from "@/lib/sourceLogos";
import { cn } from "@/lib/utils";
import { GroupMark } from "@/components/search/EntitySearch";

const MARKETS = [
    { id: "NSE", label: "India" },
    { id: "SEC", label: "United States" },
] as const;

const LEVELS: Record<string, { value: string; label: string; child: string }> = {
    NSE: {
        sector: { value: "sector", label: "Sector", child: "industries" },
        industry_group: { value: "industry_group", label: "Industry group", child: "industries" },
        industry: { value: "industry", label: "Industry", child: "basic industries" },
        basic_industry: { value: "basic_industry", label: "Basic industry", child: "" },
    },
    SEC: {
        sector: { value: "sector", label: "Sector", child: "industries" },
        industry_group: { value: "industry_group", label: "Industry group", child: "sub-industries" },
        sub_industry: { value: "sub_industry", label: "Sub-industry", child: "" },
    },
};

export default function Sectors() {
    const [market, setMarket] = useState<"NSE" | "SEC">("NSE");
    const [level, setLevel] = useState("sector");
    const [rows, setRows] = useState<SectorRow[] | null>(null);
    // Client-side filter over whatever the current market + level loaded.
    const [q, setQ] = useState("");

    const levels = Object.values(LEVELS[market]);
    const childWord = levels.find((l) => l.value === level)?.child || "";

    useEffect(() => {
        setRows(null);
        TaxonomyService.sectors(market, level)
            .then(setRows)
            .catch(() => setRows([]));
    }, [market, level]);

    const switchMarket = (m: "NSE" | "SEC") => {
        setMarket(m);
        setLevel("sector"); // levels differ per market — start at the top
    };

    const needle = q.trim().toLowerCase();
    const filtered = needle
        ? (rows || []).filter((s) =>
              `${s.name} ${s.code || ""} ${s.key || ""}`.toLowerCase().includes(needle)
          )
        : rows;

    return (
        <Box bg="var(--surface-canvas)" minH="100vh" fontFamily="var(--font-body)">
            {/* No max-width/centering/padding of its own — App's wrapper already
                carries the navbar's 1.5rem gutter, so this page lines up with it. */}
            <Box py={{ base: 4, md: 6 }}>
                <div>
                    <h1 className="font-app-body text-[30px] leading-none font-light tracking-tight text-console-ink">
                        Sectors &amp; Industries
                    </h1>
                    <p className="mt-2 font-app-body text-[13px] font-normal text-console-ink-2">
                        Every sector and industry, with its constituents — run analyses or build watchlists from them.
                    </p>
                </div>

                {/* Market toggle with flags, then the level pills below it —
                    same pill treatment as the market buttons — and the search
                    box filtering whatever the current selection loaded. */}
                <div className="mt-5 flex max-w-[560px] flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        {MARKETS.map((m) => (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => switchMarket(m.id)}
                                aria-pressed={market === m.id}
                                className={cn(
                                    "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-app-body text-[13px] transition-colors",
                                    market === m.id
                                        ? "bg-[var(--ink-primary)] text-[var(--surface-canvas)]"
                                        : "bg-[var(--surface-recessed)] text-console-ink-2 hover:text-console-ink",
                                )}
                            >
                                <FlagLogo source={m.id} size={14} />
                                {m.label}
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {levels.map((l) => (
                            <button
                                key={l.value}
                                type="button"
                                onClick={() => setLevel(l.value)}
                                aria-pressed={level === l.value}
                                data-testid={`level-${l.value}`}
                                className={cn(
                                    "rounded-full px-3.5 py-1.5 font-app-body text-[13px] transition-colors",
                                    level === l.value
                                        ? "bg-[var(--ink-primary)] text-[var(--surface-canvas)]"
                                        : "bg-[var(--surface-recessed)] text-console-ink-2 hover:text-console-ink",
                                )}
                            >
                                {l.label}
                            </button>
                        ))}
                    </div>
                    <div className="relative">
                        <Search
                            aria-hidden
                            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-console-ink-4"
                        />
                        <input
                            type="text"
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                            placeholder="Search groups…"
                            aria-label="Search groups"
                            className="h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)] pl-8 pr-3 font-app-body text-sm text-console-ink shadow-none outline-none placeholder:text-console-ink-4 focus-visible:ring-0"
                        />
                    </div>
                </div>

                {!rows && (
                    <Flex justify="center" align="center" gap={3} py={16} color="var(--ink-secondary)">
                        <Spinner size="sm" borderWidth="2px" />
                        <Text fontSize="13px">Loading groups…</Text>
                    </Flex>
                )}

                {rows && (
                    <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {(filtered || []).map((s) => (
                            <Link
                                key={s.key}
                                to={`/group/${encodeURIComponent(s.key)}`}
                                data-testid={`sector-card-${s.code}`}
                                className="group/card rounded-xl bg-[var(--surface-raised)] p-4 transition-colors hover:[background-color:var(--surface-raised-hover)]"
                                style={{ textDecoration: "none" }}
                            >
                                <div className="flex items-start gap-3">
                                    <GroupMark level={s.level} market={s.market} size={38} variant="compact" />
                                    <div className="min-w-0">
                                        <div className="truncate font-app-body text-[15px] font-normal text-console-ink">
                                            {s.name}
                                        </div>
                                        <div className="mt-1 font-app-body text-[12px] font-normal text-console-ink">
                                            {childWord && s.children > 0
                                                ? `${s.children} ${childWord} · ${s.count} stocks`
                                                : `${s.count} stocks`}
                                        </div>
                                    </div>
                                </div>
                            </Link>
                        ))}
                        {(filtered || []).length === 0 && (
                            <p className="col-span-full rounded-xl bg-[var(--surface-raised)] px-4 py-6 text-center font-app-body text-[13px] font-normal text-console-ink">
                                {needle ? "No groups match your search." : "No groups at this level for this market."}
                            </p>
                        )}
                    </div>
                )}
            </Box>
        </Box>
    );
}
