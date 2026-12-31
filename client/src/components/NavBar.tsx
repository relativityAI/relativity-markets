import { useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { ArrowUpRight, GlobeCheck, Menu, Search } from "lucide-react";
import { MoonIcon } from "@/components/icons/moon";
import { SunIcon } from "@/components/icons/sun";
import { SettingsIcon as SettingsAnimated } from "@/components/icons/settings";
import { useIconHover } from "@/components/icons/useIconHover";
import { useColorMode } from "@/compat/ui";
import EntitySearch, { type EntityPick } from "@/components/search/EntitySearch";
import MarketRegionToggle, { MARKET_REGIONS } from "@/components/MarketRegionToggle";
import ScrollEdge from "@/components/ScrollEdge";
import { FlagLogo } from "@/lib/sourceLogos";
import { FX_SOURCE_URL } from "@/lib/portfolio/fx";
import { useMarketRegion, type MarketRegion } from "@/lib/marketRegion";
import { AnalysisService, API_BASE, SettingsService, WorkflowService } from "@/db";
import { MCP_LOGOS } from "@/lib/mcp";
import { isOngoingStatus, ongoingLabel } from "@/lib/runStatus";
import { Popover, PopoverContent } from "@/components/ui/popover";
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
import { revealFrom } from "@/lib/viewTransition";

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
  tradingview: { ok: true, href: "https://www.tradingview.com/widgets", label: "TradingView" },
  fx: { ok: true, href: FX_SOURCE_URL, label: "Currency rates" },
  "nse-index-api": { ok: true, href: "https://api.dharun.dev/docs/indices", label: "NSE index constituents" },
  nse: { ok: true, href: "https://nsearchives.nseindia.com/", label: "NSE index CSVs" },
  niftyindices: { ok: true, href: "https://www.niftyindices.com/", label: "Nifty Indices CSVs" },
  "sp500-constituents": { ok: true, href: "https://github.com/datasets/s-and-p-500-companies", label: "S&P 500 constituents" },
  "us-index-constituents": { ok: true, href: "https://github.com/rasodu/IndexesConstituents", label: "US index constituents" },
};

// Logos are chrome, keyed by server name (shared with the Settings cards);
// unknown servers get an initial.
// Stable row order regardless of fetch/merge order: active search first,
// then the built-ins (market data, widgets, rates), then the reference
// datasets, then probed servers.
const CHIP_ORDER = [
  "yfinance",
  "tradingview",
  "fx",
  "nse-index-api",
  "nse",
  "niftyindices",
  "sp500-constituents",
  "us-index-constituents",
];
const chipRank = (id: string) => {
  const i = CHIP_ORDER.indexOf(id);
  return i === -1 ? 99 : i + 1;
};

// One name per concept, used by nav, page h1s and the document title.
// "Dashboard" is the root tab; NavLink needs `end` there or "/" would match
// every route and keep the tab lit everywhere.
const NAV_LINKS = [
  { to: "/", label: "Dashboard" },
  { to: "/workspace", label: "Agents" },
  { to: "/research", label: "Research" },
  { to: "/opportunities", label: "Opportunities" },
  { to: "/watchlists", label: "Watchlists" },
  { to: "/portfolios", label: "Portfolios" },
] as const;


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
  // the glyph's motion (the moon darkens, the gear turns).
  const moonHover = useIconHover();
  const sunHover = useIconHover();
  const settingsHover = useIconHover();

  // About data opens on hover, like the day/night tooltip: the button's own
  // gap to the panel would close it mid-travel, so the close is deferred
  // a beat and cancelled when the pointer reaches the panel.
  const [aboutOpen, setAboutOpen] = useState(false);
  const aboutCloseTimer = useRef<number | null>(null);
  const aboutEnter = () => {
    if (aboutCloseTimer.current != null) {
      window.clearTimeout(aboutCloseTimer.current);
      aboutCloseTimer.current = null;
    }
    setAboutOpen(true);
  };
  const aboutLeave = () => {
    aboutCloseTimer.current = window.setTimeout(() => setAboutOpen(false), 120);
  };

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
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const onSearchOpenChange = (open: boolean) => {
    setSearchOpen(open);
    if (!open) {
      setMobileSearch(false);
      // Focus went into the overlay; give it back to the trigger.
      searchTriggerRef.current?.focus();
    }
  };
  // While the search overlay owns the screen, everything behind it is inert:
  // the scrim blocks the pointer, inert blocks the keyboard.
  useEffect(() => {
    if (!mobileSearch) return;
    const restore: Array<[Element, string | null]> = [];
    const inert = (el: Element | null) => {
      if (!el) return;
      restore.push([el, el.getAttribute("inert")]);
      el.setAttribute("inert", "");
    };
    inert(document.getElementById("main-content"));
    document.querySelectorAll("footer").forEach(inert);
    const root = document.querySelector("[data-navbar-root]");
    const host = root?.querySelector("[data-search-host]");
    if (root && host) {
      root.querySelectorAll("*").forEach((el) => {
        if (el === host || host.contains(el) || el.contains(host)) return;
        inert(el);
      });
    }
    return () => {
      for (const [el, prev] of restore) {
        if (prev === null) el.removeAttribute("inert");
        else el.setAttribute("inert", prev);
      }
    };
  }, [mobileSearch]);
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
      navigate(`/research/${encodeURIComponent(pick.id)}`);
    }
  };

  // Ongoing badge: one list poll — fast (2.5s) while runs are live so the
  // badge clears promptly when one completes, 10s once idle. Paused while
  // the tab is hidden. The dashboard's inbox reads the same feed.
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
        // Both run families are "in flight": the analysis rows AND the
        // workflow runs the engine writes (they no longer spawn child
        // analysis rows, so counting only /analysis hid the badge for
        // every run started from the new-run form).
        const [rows, wfRows] = await Promise.all([
          AnalysisService.listAnalyses(),
          WorkflowService.runs().catch(() => [] as { status?: string }[]),
        ]);
        if (!alive || !Array.isArray(rows)) return;
        const list: {
          id?: string;
          analysis_id?: string;
          symbol?: string;
          created_at?: string;
          status?: string;
        }[] = rows;
        // One narrow shape for both lists — the union of the two array
        // types has no callable filter.
        const wfList: { status?: string }[] = Array.isArray(wfRows) ? wfRows : [];
        live = list.filter((r) => isOngoingStatus(r.status)).length + wfList.filter((r) => isOngoingStatus(r.status)).length;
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
        ? { text: "Checking…", color: "var(--ink-primary)" }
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
              className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] font-app-body text-micro text-[var(--ink-primary)]"
            >
              {s.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate font-app-body text-body-sm text-[var(--ink-primary)]">
            {s.name}
          </span>
          <span
            className="flex min-w-0 flex-wrap items-center gap-1.5 font-app-body text-caption"
            style={{ color: status.color }}
          >
            <span aria-hidden="true" className="size-[6px] rounded-full" style={{ background: status.color }} />
            {status.text}
          </span>
          {st?.href && <ArrowUpRight size={12} aria-hidden="true" className="shrink-0 text-[var(--ink-primary)]" />}
        </>
      ),
    };
  };

  return (
    <nav className="nav-light border-b border-[var(--hairline)] bg-[var(--surface-panel)]" data-navbar-root>
      {/* The bar itself — full width, flush to the top edge: a flat chrome
          band (the panel surface, one hairline rule under it), never a
          floating card, never capped — it runs edge to edge. The row keeps
          the page's 24px side inset so the brand still lands on the same
          reading edge as page content. A 1fr/auto/1fr grid keeps the search
          centred in the space it has.
          No `overflow-hidden` here: the search's result list is absolutely
          positioned INSIDE this bar, so clipping it would hide the dropdown
          entirely — nothing inside overflows the band. */}
      {/* auto | 1fr | auto: the links keep their full width, the search
          absorbs whatever remains (centred in it) — labels never clip. */}
      <div>
        {/* One line at every width, never two. Below lg the five links
            don’t fit beside the brand and the controls (~800px), and below
            sm the global touch rule (index.css) gives every button 44px, so
            the controls alone are ~330px — the links move into the menu,
            and below sm Settings, the theme switch and the data-source
            panel move in too. The brand is the only thing allowed to give
            ground: it truncates instead of overlapping the controls.
            lg is the grid: brand+links | search | controls. */}
        <div className="flex min-h-14 min-w-0 flex-nowrap items-center gap-x-2 px-6 sm:gap-x-4 lg:h-14 lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(auto,1fr)] lg:gap-x-0 lg:px-10">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <Link
              to="/"
              className="nav-brand min-w-0 truncate select-none cursor-pointer text-[18px] text-[var(--ink-primary)] sm:text-[21px]"
              style={{ fontFamily: "var(--font-display)", fontWeight: 400 }}
            >
              Relativity.
            </Link>

            {/* Below lg: the burger, right beside the title — the nav lives
                here rather than in a row it can’t fit on, and below sm the
                market switch and the data-source panel live here too. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={ongoingCount ? `Menu — ${ongoingLabel(ongoingCount)}` : "Menu"}
                  title="Menu"
                  className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] xl:hidden"
                >
                  <Menu size={18} strokeWidth={2} aria-hidden="true" />
                  {ongoingCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full bg-[var(--signal-live-text)] px-1 text-micro leading-4 text-white tabular-nums sm:hidden"
                    >
                      {ongoingCount}
                    </span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                sideOffset={8}
                className="nav-light min-w-[216px] rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-1.5 [&_[data-slot=dropdown-menu-item]]:cursor-pointer [&_[data-slot=dropdown-menu-item]]:rounded-[6px] [&_[data-slot=dropdown-menu-item]]:px-3 [&_[data-slot=dropdown-menu-item]]:py-2.5 [&_[data-slot=dropdown-menu-item]]:text-body [&_[data-slot=dropdown-menu-item]]:focus:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:focus:text-[var(--ink-primary)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:bg-[var(--surface-raised-hover)] [&_[data-slot=dropdown-menu-item]]:data-[highlighted]:text-[var(--ink-primary)]"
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
                            ? "text-[var(--accent-primary)]"
                            : "text-[var(--ink-primary)] hover:text-[var(--accent-primary)]",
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
                <DropdownMenuLabel className="text-caption tracking-wide text-[var(--ink-primary)]">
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

                {/* Below sm only: the controls the bar can’t hold once every
                    button is a 44px touch target. */}
                <DropdownMenuSeparator className="sm:hidden" />
                <DropdownMenuLabel className="sm:hidden text-caption tracking-wide text-[var(--ink-primary)]">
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
                <DropdownMenuItem
                  className="sm:hidden"
                  onSelect={(e) => {
                    const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect();
                    revealFrom(
                      r ? r.left + r.width / 2 : window.innerWidth / 2,
                      r ? r.top + r.height / 2 : window.innerHeight / 2,
                      toggleColorMode,
                    );
                  }}
                >
                  {colorMode === "dark" ? "Light mode" : "Dark mode"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Nav links — text only; the active page carries the accent tab
                under the row. From lg, where the grid gives them a column.
                Scrollable, scrollbar hidden, if the labels ever outgrow it. */}
            <ScrollEdge rootClassName="hidden min-w-0 self-stretch xl:block" className="flex min-w-0 items-center overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" label="navigation">
              {NAV_LINKS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  className={({ isActive }) =>
                    cn(
                      "relative flex h-10 shrink-0 cursor-pointer items-center px-2.5 font-app-body text-body-sm transition-colors sm:h-14",
                      isActive
                        ? "text-[var(--accent-primary)]"
                        : "text-[var(--ink-primary)] hover:text-[var(--accent-primary)]",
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
            </ScrollEdge>
          </div>

          {/* The centre: the global search. Below lg the field is out of
              the row too (the column collapses to nothing) — it then floats
              over the page from its icon; between lg and xl the field keeps
              the column to itself so it never shrinks past being usable. */}
          <div className="flex min-w-0 items-center justify-center gap-2.5 lg:px-4" data-search-host>
            <div
              aria-hidden="true"
              data-open={mobileSearch}
              className="search-scrim"
              onClick={() => onSearchOpenChange(false)}
            />
            <div className="search-shell" data-open={mobileSearch}>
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
              ref={searchTriggerRef}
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

            {/* About data — icon only, opening on hover (no click needed);
                the popover carries the sources (logo, name, live status)
                the old chip fan used to. Chrome matches the day/night toggle. */}
            <Popover open={aboutOpen} onOpenChange={setAboutOpen}>
              <button
                type="button"
                aria-label="About data — sources and status"
                aria-haspopup="dialog"
                aria-expanded={aboutOpen}
                title="About data"
                onMouseEnter={aboutEnter}
                onMouseLeave={aboutLeave}
                onFocus={aboutEnter}
                onBlur={aboutLeave}
                className="hidden size-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)] sm:flex"
              >
                <GlobeCheck size={17} aria-hidden="true" />
              </button>
              <PopoverContent
                align="end"
                sideOffset={8}
                onPointerEnter={aboutEnter}
                onPointerLeave={aboutLeave}
                className="nav-light w-80 rounded-[10px] border border-[var(--hairline)] bg-[var(--surface-floating)] p-4"
              >
                <p className="font-app-body text-body text-[var(--ink-primary)]">Data sources</p>
                <p className="mt-1 font-app-body text-body-sm text-[var(--ink-primary)]">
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

            {/* Ongoing runs — only while something is in flight. Click
                jumps to the runs list pre-filtered to just those runs. */}
            {ongoingCount > 0 && (
              <button
                type="button"
                onClick={() => navigate("/research?ongoing=1")}
                title={ongoingLabel(ongoingCount)}
                aria-label={`${ongoingLabel(ongoingCount)} — open research`}
                className="hidden h-7 shrink-0 cursor-pointer items-center gap-2 rounded-full border-0 bg-[var(--surface-raised-hover)] px-2.5 text-label text-[var(--ink-primary)] transition-opacity hover:opacity-70 sm:inline-flex"
              >
                <span
                  aria-hidden="true"
                  className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent text-[var(--signal-live-text)]"
                />
                <span className="hidden whitespace-nowrap lg:inline">{ongoingLabel(ongoingCount)}</span>
                <span aria-hidden="true" className="whitespace-nowrap tabular-nums lg:hidden">
                  {ongoingCount}
                </span>
              </button>
            )}

            <button
              aria-label="Toggle color mode"
              onClick={(e) => {
                // Pointer: the circle grows from the click. Keyboard: from
                // the button itself (a Space press reports 0,0).
                const kb = e.clientX === 0 && e.clientY === 0;
                const r = e.currentTarget.getBoundingClientRect();
                revealFrom(
                  kb ? r.left + r.width / 2 : e.clientX,
                  kb ? r.top + r.height / 2 : e.clientY,
                  toggleColorMode,
                );
              }}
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
