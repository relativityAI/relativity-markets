import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { ArrowUpRight, Menu, Search } from "lucide-react";
import { MoonIcon } from "@/components/icons/moon";
import { SunIcon } from "@/components/icons/sun";
import { SettingsIcon as SettingsAnimated } from "@/components/icons/settings";
import { EarthIcon } from "@/components/icons/earth";
import { useIconHover } from "@/components/icons/useIconHover";
import { useColorMode } from "@/components/ui/color-mode";
import EntitySearch, { type EntityPick } from "@/components/search/EntitySearch";
import MarketRegionToggle, { MARKET_REGIONS } from "@/components/MarketRegionToggle";
import { FlagLogo } from "@/lib/sourceLogos";
import TvWidget, { EMBED } from "@/components/shared/TvWidget";
import { useMarketRegion, type MarketRegion } from "@/lib/marketRegion";
import { AnalysisService, API_BASE, SettingsService } from "@/db";
import { MCP_LOGOS } from "@/lib/mcp";
import { isOngoingStatus, ongoingLabel } from "@/lib/runStatus";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

// "About data" popover — the MCP servers come from GET /health/sources,
// which the server derives from harness config (one probe per configured MCP
// server, cached a minute; key-gated sources are skipped there).
type SourceStatus = { ok?: boolean; href?: string; label?: string };

// The built-in tools run in-process (Yahoo Finance market data) — there is
// no server to probe, so they carry a permanent status here and are merged
// with the fetched ones below. The active web-search provider is added at
// runtime from GET /web/providers, so this list never claims a provider is
// connected when none is configured.
const BUILTIN_SOURCES: Record<string, SourceStatus> = {
  yfinance: { ok: true, href: "https://pypi.org/project/yfinance/", label: "Yahoo Finance" },
};

// Logos are chrome, keyed by server name (shared with the Settings cards);
// unknown servers get an initial.
// Stable row order regardless of fetch/merge order: active search first,
// then the built-ins, then probed servers.
const CHIP_ORDER = ["yfinance"];
const chipRank = (id: string) => {
  const i = CHIP_ORDER.indexOf(id);
  return i === -1 ? 99 : i + 1;
};

// One name per concept, used by nav, page h1s and the document title.
// "Home" is the root tab; NavLink needs `end` there or "/" would match
// every route and keep the tab lit everywhere.
const NAV_LINKS = [
  { to: "/", label: "Home" },
  { to: "/workspace", label: "Agents" },
  { to: "/runs", label: "Runs" },
  { to: "/opportunities", label: "Opportunities" },
  { to: "/watchlists", label: "Watchlists" },
] as const;

// The tape's symbols for each market — the names the rest of the app
// already uses for them (home tiles, the TradingView widgets below).
const TAPE_SYMBOLS: Record<MarketRegion, { symbol: string; title: string }[]> = {
  us: [
    { symbol: "FOREXCOM:SPXUSD", title: "S&P 500" },
    { symbol: "FOREXCOM:NSXUSD", title: "Nasdaq 100" },
    { symbol: "FOREXCOM:DJI", title: "Dow 30" },
    { symbol: "NASDAQ:AAPL", title: "Apple" },
    { symbol: "NASDAQ:NVDA", title: "NVIDIA" },
    { symbol: "TVC:GOLD", title: "Gold" },
  ],
  in: [
    { symbol: "BSE:SENSEX", title: "Sensex" },
    { symbol: "NSE:NIFTY", title: "Nifty 50" },
    { symbol: "NSE:BANKNIFTY", title: "Bank Nifty" },
    { symbol: "NSE:RELIANCE", title: "Reliance" },
    { symbol: "NSE:TCS", title: "TCS" },
    { symbol: "TVC:GOLD", title: "Gold" },
  ],
};

/** The ticker tape — the market's indices and majors running left (the
 *  marquee), re-quoted when the region switch moves. It sits in the bar's
 *  centre column at the search's width, from xl up: below that the two
 *  would squeeze each other (the field is the one that has to stay
 *  usable), so the tape steps aside and the search keeps the column.
 *  6px of air above and below, its own well and a shadow, so it floats
 *  instead of sitting flush — and the bar keeps its own height: the well
 *  is the search field's h-9 and fully round, so the two read as one
 *  pill-shaped row, and it wears `card-shadow` — the very class on the
 *  search field — so both floating controls in the bar lift off the card
 *  with the same elevation instead of one sitting flat.
 *  The embed is a fixed 60px row whose tape sits at 1–45px with its ink
 *  (logo + quotes) at 9–35, so a centred 36px well would show iframe
 *  y 12–48 — every quote hugging the top edge. `top-[7.5px]` drops the
 *  embed by the 7.5px that puts that ink back on the well's centre line
 *  (measured against the live widget: logo 4.5px above, 5.5px below).
 *  The embed paints its OWN background from `colorTheme`, so the tape
 *  reads correctly in light and dark without us guessing its colours;
 *  `transparent` only keeps our well showing through while it loads.
 *  `regular` holds the row at this height — `adaptive` would go compact
 *  (84px) at this width. */
/** Exported for the home page, where the tape now sits above the market
 *  overview instead of the bar. `className` only swaps the layout classes —
 *  the well and the embed stay exactly as they are. */
export function TickerTape({ className = "hidden xl:flex max-w-[384px]" }: { className?: string }) {
  const [region] = useMarketRegion();
  const config = {
    symbols: TAPE_SYMBOLS[region].map(({ symbol, title }) => ({ symbol, proName: symbol, title })),
    showSymbolLogo: true,
    displayMode: "regular",
  };
  return (
    <div className={`card-shadow my-1.5 h-9 w-full shrink items-center overflow-hidden rounded-full bg-[var(--surface-recessed)] ${className}`}>
      <TvWidget src={EMBED("ticker-tape")} config={config} transparent className="relative top-[7.5px] h-[60px] w-full" />
    </div>
  );
}

export default function NavBar() {
  const { colorMode, toggleColorMode } = useColorMode();
  const navigate = useNavigate();
  // The market switch lives in the bar from lg up and in the menu below it,
  // so the bar and the menu both read this one choice.
  const [region, setRegion] = useMarketRegion();
  const [sources, setSources] = useState<Record<string, SourceStatus>>({});
  /** The provider that will actually serve web_search (pin, or auto-detect's
   *  first ready candidate) — shown in About data only when one exists. */
  const [searchSource, setSearchSource] = useState<Record<string, SourceStatus>>({});

  // The navbar's icons are the animated kind — hovering the control plays
  // the glyph's motion (the globe rocks, the moon darkens, the gear turns).
  const aboutHover = useIconHover();
  const moonHover = useIconHover();
  const sunHover = useIconHover();
  const settingsHover = useIconHover();

  // Built-ins first (they never change), then whatever the probe returned.
  const allSources = useMemo<Record<string, SourceStatus>>(
    () => ({ ...BUILTIN_SOURCES, ...searchSource, ...sources }),
    [searchSource, sources],
  );

  const dataSources = useMemo<{ id: string; name: string; img?: string }[]>(
    () =>
      Object.entries(allSources)
        .sort(([a], [b]) => (searchSource[a] ? 0 : chipRank(a)) - (searchSource[b] ? 0 : chipRank(b)))
        .map(([id, s]) => ({ id, name: s.label ?? id, img: MCP_LOGOS[id] })),
    [allSources, searchSource],
  );

  useEffect(() => {
    let alive = true;
    fetch(`${API_BASE}/health/sources`)
      .then((r) => r.json())
      .then((d) => {
        if (alive && d?.sources) setSources(d.sources);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // The provider that would actually serve web_search — shown as a source row
  // in About data when one exists. A failed check stays silent, same as the
  // probed MCP rows.
  useEffect(() => {
    let alive = true;
    SettingsService.getWebProviders()
      .then((web) => {
        if (!alive || !web?.ready) return;
        const id = web.provider || web.autoDetect[0];
        const meta = web.providers?.find((p) => p.id === id);
        if (id) setSearchSource({ [id]: { ok: true, href: meta?.signupUrl, label: meta?.label ?? id } });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Global search — the shared TradingView-style EntitySearch owns the query,
  // tabs, pills, recents and fetching. The navbar only opens/closes it and
  // navigates on pick. Ctrl/Cmd+K lives inside the component (hotkey).
  // One instance, moved by CSS: in the bar's centre on desktop, floating
  // over the page (opened from an icon) below lg.
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSearch, setMobileSearch] = useState(false);
  const onSearchOpenChange = (open: boolean) => {
    setSearchOpen(open);
    if (!open) setMobileSearch(false);
  };
  // Widening past lg puts the field back in the bar — drop the overlay so
  // the two never both claim the screen.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const clear = () => setMobileSearch(false);
    mq.addEventListener("change", clear);
    return () => mq.removeEventListener("change", clear);
  }, []);
  const navigateEntity = (pick: EntityPick) => {
    if (pick.kind === "stock") {
      navigate(`/stock/${encodeURIComponent(pick.symbol)}?source=${pick.source}`);
    } else if (pick.kind === "group") {
      navigate(`/group/${encodeURIComponent(pick.key)}`);
    } else if (pick.kind === "plugin") {
      navigate(`/plugins/${encodeURIComponent(pick.id)}`);
    } else {
      navigate(`/runs/${encodeURIComponent(pick.id)}`);
    }
  };

  // Ongoing badge: one list poll — fast (2.5s) while runs are live so the
  // badge clears promptly when one completes, 10s once idle. Paused while
  // the tab is hidden. The homepage's inbox reads the same feed.
  const [ongoingCount, setOngoingCount] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let live = 0; // last known ongoing count — picks the next tick's cadence
    const schedule = () => {
      timer = window.setTimeout(() => void load(), live > 0 ? 2500 : 10_000);
    };
    const load = async () => {
      if (document.hidden) {
        schedule();
        return;
      }
      try {
        const rows = await AnalysisService.listAnalyses();
        if (!alive || !Array.isArray(rows)) return;
        const list: {
          id?: string;
          analysis_id?: string;
          symbol?: string;
          created_at?: string;
          status?: string;
        }[] = rows;
        live = list.filter((r) => isOngoingStatus(r.status)).length;
        setOngoingCount(live);
      } catch {
        // Transient — the next tick retries.
      } finally {
        if (alive) schedule();
      }
    };
    void load();
    return () => {
      alive = false;
      if (timer != null) window.clearTimeout(timer);
    };
  }, []);

  /** One source's row — logo (or initial), name, live status dot, doc
   *  link. Shared by the bar's About-data popover (sm and up) and the
   *  menu's Data-sources section (below sm, where the popover's trigger
   *  no longer fits in the bar). */
  const sourceRow = (s: { id: string; name: string; img?: string }) => {
    const st = allSources[s.id];
    const status =
      st == null
        ? { text: "Checking…", color: "var(--ink-tertiary)" }
        : st.ok === false
          ? { text: "Not connected", color: "var(--signal-negative-text)" }
          : { text: "Connected", color: "var(--signal-positive-text)" };
    return {
      href: st?.href,
      status,
      node: (
        <>
          {s.img ? (
            <img src={s.img} alt="" aria-hidden="true" className="size-5 shrink-0 object-contain" />
          ) : (
            <span
              aria-hidden="true"
              className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] font-app-body text-[10px] font-medium text-[var(--ink-secondary)]"
            >
              {s.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate font-app-body text-[13px] font-normal text-[var(--ink-primary)]">
            {s.name}
          </span>
          <span
            className="flex shrink-0 items-center gap-1.5 font-app-body text-[11.5px] font-normal"
            style={{ color: status.color }}
          >
            <span aria-hidden="true" className="size-[6px] rounded-full" style={{ background: status.color }} />
            {status.text}
          </span>
          {st?.href && <ArrowUpRight size={12} aria-hidden="true" className="shrink-0 text-[var(--ink-tertiary)]" />}
        </>
      ),
    };
  };

  return (
    <nav className="p-3">
      {/* The bar itself — full width, floating on the canvas like the
          reference: its own raised surface, rounded, no divider line under
          it. A 1fr/auto/1fr grid keeps the search centred on the whole bar.
          No `overflow-hidden` here: the search's result list is absolutely
          positioned INSIDE this card, so clipping it to the rounded corners
          hid the dropdown entirely — the corners are painted by the card's
          own background, nothing inside overflows them. */}
      {/* auto | 1fr | auto: the links keep their full width, the search
          absorbs whatever remains (centred in it) — labels never clip. */}
      <div className="card-shadow rounded-[10px] bg-[var(--surface-floating)]">
        {/* One line at every width, never two. Below lg the five links
            don't fit beside the brand and the controls (~800px), and below
            sm the global touch rule (index.css) gives every button 44px, so
            the controls alone are ~330px — the links move into the menu,
            and below sm Settings, the theme switch and the data-source
            panel move in too. The brand is the only thing allowed to give
            ground: it truncates instead of overlapping the controls.
            lg is the grid: brand+links | search | controls. */}
        <div className="flex min-h-14 min-w-0 flex-nowrap items-center gap-x-2 px-2.5 sm:gap-x-4 sm:px-4 lg:h-14 lg:grid lg:grid-cols-[auto_1fr_auto] lg:gap-x-0">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <Link
              to="/"
              className="min-w-0 truncate select-none cursor-pointer text-[18px] text-[var(--ink-primary)] sm:text-[21px]"
              style={{ fontFamily: "var(--font-display)", fontWeight: 400 }}
            >
              Relativity.
            </Link>

            {/* Below lg: the burger, right beside the title — the nav lives
                here rather than in a row it can't fit on, and below sm the
                market switch and the data-source panel live here too. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={ongoingCount ? `Menu — ${ongoingLabel(ongoingCount)}` : "Menu"}
                  title="Menu"
                  className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] lg:hidden"
                >
                  <Menu size={18} strokeWidth={2} aria-hidden="true" />
                  {ongoingCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full bg-[var(--signal-live)] px-1 text-[10px] leading-4 font-medium text-white tabular-nums sm:hidden"
                    >
                      {ongoingCount}
                    </span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                sideOffset={8}
                className="min-w-[216px] rounded-[10px] bg-[var(--surface-floating)] p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.18)] [&_[data-slot=dropdown-menu-item]]:cursor-pointer [&_[data-slot=dropdown-menu-item]]:rounded-[6px] [&_[data-slot=dropdown-menu-item]]:px-3 [&_[data-slot=dropdown-menu-item]]:py-2.5 [&_[data-slot=dropdown-menu-item]]:text-[14px] [&_[data-slot=dropdown-menu-item]]:focus:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:focus:text-[var(--ink-primary)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:text-[var(--ink-primary)]"
              >
                {NAV_LINKS.map((item) => (
                  <DropdownMenuItem key={item.to} asChild>
                    <NavLink
                      to={item.to}
                      end={item.to === "/"}
                      className={({ isActive }) =>
                        cn(
                          "block w-full font-app-body no-underline transition-colors",
                          isActive
                            ? "font-medium text-[var(--accent-primary)]"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                        )
                      }
                    >
                      {item.label}
                    </NavLink>
                  </DropdownMenuItem>
                ))}

                {/* The market switch — out of the bar below lg (the burger
                    owns that row), so it reads as a labelled choice here. */}
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[11.5px] font-medium tracking-wide text-[var(--ink-tertiary)] uppercase">
                  Market
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={region}
                  onValueChange={(v) => setRegion(v as MarketRegion)}
                >
                  {(Object.keys(MARKET_REGIONS) as MarketRegion[]).map((r) => (
                    <DropdownMenuRadioItem key={r} value={r} className="gap-2.5 py-2 pl-8">
                      <FlagLogo source={MARKET_REGIONS[r].flag} size={16} title={MARKET_REGIONS[r].hint} />
                      {MARKET_REGIONS[r].hint}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>

                {/* Below sm only: the controls the bar can't hold once every
                    button is a 44px touch target. */}
                <DropdownMenuSeparator className="sm:hidden" />
                <DropdownMenuLabel className="sm:hidden text-[11.5px] font-medium tracking-wide text-[var(--ink-tertiary)] uppercase">
                  Data sources
                </DropdownMenuLabel>
                {dataSources.map((s) => {
                  const { href, status, node } = sourceRow(s);
                  const cls = "w-full items-center gap-2.5 px-2.5 py-2 sm:hidden";
                  return href ? (
                    <DropdownMenuItem key={s.id} asChild className={cls}>
                      <a href={href} target="_blank" rel="noreferrer" aria-label={`${s.name} — ${status.text}`}>
                        {node}
                      </a>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem key={s.id} disabled className={cn(cls, "flex opacity-100")}>
                      {node}
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator className="sm:hidden" />
                <DropdownMenuItem className="sm:hidden" onSelect={() => navigate("/settings")}>
                  Settings
                </DropdownMenuItem>
                <DropdownMenuItem className="sm:hidden" onSelect={toggleColorMode}>
                  {colorMode === "dark" ? "Light mode" : "Dark mode"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Nav links — text only; the active page carries the accent tab
                under the row. From lg, where the grid gives them a column.
                Scrollable, scrollbar hidden, if the labels ever outgrow it. */}
            <div className="hidden min-w-0 items-center self-stretch overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:flex">
              {NAV_LINKS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  className={({ isActive }) =>
                    cn(
                      "relative flex h-10 shrink-0 cursor-pointer items-center px-2.5 font-app-body text-[13.5px] transition-colors sm:h-14",
                      isActive ? "font-medium text-[var(--ink-primary)]" : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {item.label}
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-2.5 bottom-0 h-[2px] rounded-full bg-[var(--accent-primary)]"
                        />
                      )}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>

          {/* The centre: the global search. Below lg the field is out of
              the row too (the column collapses to nothing) — it then floats
              over the page from its icon; between lg and xl the field keeps
              the column to itself so it never shrinks past being usable. */}
          <div className="flex min-w-0 items-center justify-center gap-2.5 lg:px-4">
            {mobileSearch && (
              <div
                aria-hidden="true"
                className="fixed inset-0 z-40 bg-[color-mix(in_srgb,black_45%,transparent)]"
                onClick={() => onSearchOpenChange(false)}
              />
            )}
            <div
              className={
                mobileSearch
                  ? "fixed inset-x-3 top-3 z-50 mx-auto w-auto max-w-[560px] rounded-[12px] bg-[var(--surface-floating)] p-1.5 shadow-[0_12px_36px_rgba(0,0,0,0.18)]"
                  : "hidden w-full max-w-[384px] lg:block"
              }
            >
              <EntitySearch
                open={searchOpen}
                onOpenChange={onSearchOpenChange}
                onPick={navigateEntity}
                hotkey
                autoFocus={mobileSearch}
              />
            </div>
          </div>

          {/* Controls: `ml-auto` keeps them pinned right if they ever land on
              a line of their own (narrow phone, big system font). */}
          <div className="ml-auto flex shrink-0 items-center gap-1 md:gap-2">
            {/* The market — one switch for the whole app (the tape beside
                the search quotes it). In the bar from lg up, beside the
                inline links; below that it reads as a labelled choice in the
                menu next to the title, so the burger's row only has to hold
                the search. */}
            <span className="hidden lg:block">
              <MarketRegionToggle />
            </span>

            {/* Search, below lg — the field's own trigger, where there is
                no room for it in the bar. */}
            <button
              type="button"
              aria-label="Search"
              title="Search"
              onClick={() => {
                setMobileSearch(true);
                setSearchOpen(true);
              }}
              className={`flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] lg:hidden ${
                mobileSearch ? "hidden" : ""
              }`}
            >
              <Search size={16} strokeWidth={2} aria-hidden="true" />
            </button>

            {/* About data — one quiet control; the popover carries the
                sources (logo, name, live status) the old chip fan used to. */}
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="About data — sources and status"
                  title="About data"
                  onMouseEnter={aboutHover.onMouseEnter}
                  onMouseLeave={aboutHover.onMouseLeave}
                  className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 font-app-body text-[12.5px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)] sm:flex"
                >
                  <EarthIcon ref={aboutHover.ref} size={14} className="shrink-0" aria-hidden="true" />
                  <span className="hidden md:inline">About data</span>
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                sideOffset={8}
                className="w-80 rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-4 shadow-[0_12px_32px_rgba(0,0,0,0.18)]"
              >
                <p className="font-app-body text-[14px] font-normal text-[var(--ink-primary)]">Data sources</p>
                <p className="mt-1 font-app-body text-[12px] font-normal text-[var(--ink-tertiary)]">
                  Where Relativity's agents get their data.
                </p>
                <ul className="mt-3 flex flex-col gap-0.5" role="group" aria-label="Data sources">
                  {dataSources.map((s) => {
                    const { href, status, node } = sourceRow(s);
                    const rowCls =
                      "flex w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 transition-colors hover:[background-color:var(--surface-raised-hover)]";
                    return (
                      <li key={s.id}>
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer" className={rowCls} aria-label={`${s.name} — ${status.text}`}>
                            {node}
                          </a>
                        ) : (
                          <div className={rowCls} aria-label={`${s.name} — ${status.text}`}>
                            {node}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </PopoverContent>
            </Popover>

            {/* Ongoing analyses — only while something is in flight. Click
                jumps to the runs list pre-filtered to just those runs. */}
            {ongoingCount > 0 && (
              <button
                type="button"
                onClick={() => navigate("/runs?ongoing=1")}
                title={ongoingLabel(ongoingCount)}
                aria-label={`${ongoingLabel(ongoingCount)} — open runs`}
                className="hidden h-7 shrink-0 cursor-pointer items-center gap-2 rounded-full border-0 bg-[var(--surface-raised-hover)] px-2.5 text-[12px] font-medium text-[var(--ink-primary)] transition-opacity hover:opacity-70 sm:inline-flex"
              >
                <span
                  aria-hidden="true"
                  className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent text-[var(--signal-live)]"
                />
                <span className="hidden whitespace-nowrap lg:inline">{ongoingLabel(ongoingCount)}</span>
                <span aria-hidden="true" className="whitespace-nowrap tabular-nums lg:hidden">
                  {ongoingCount}
                </span>
              </button>
            )}

            <button
              aria-label="Toggle color mode"
              onClick={toggleColorMode}
              onMouseEnter={colorMode === "dark" ? moonHover.onMouseEnter : sunHover.onMouseEnter}
              onMouseLeave={colorMode === "dark" ? moonHover.onMouseLeave : sunHover.onMouseLeave}
              className="hidden size-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] sm:flex"
            >
              {colorMode === "dark" ? (
                <MoonIcon ref={moonHover.ref} size={17} aria-hidden="true" />
              ) : (
                <SunIcon ref={sunHover.ref} size={17} aria-hidden="true" />
              )}
            </button>

            {/* Settings — one icon, one destination. */}
            <button
              type="button"
              aria-label="Settings"
              title="Settings"
              onClick={() => navigate("/settings")}
              onMouseEnter={settingsHover.onMouseEnter}
              onMouseLeave={settingsHover.onMouseLeave}
              className="hidden size-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] sm:flex"
            >
              <SettingsAnimated ref={settingsHover.ref} size={17} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </nav>
  );
}
