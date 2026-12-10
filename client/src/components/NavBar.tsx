import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { TriangleAlert, ArrowUpRight } from "lucide-react";
import { MoonIcon } from "@/components/icons/moon";
import { SunIcon } from "@/components/icons/sun";
import { SettingsIcon as SettingsAnimated } from "@/components/icons/settings";
import { EarthIcon } from "@/components/icons/earth";
import { useIconHover } from "@/components/icons/useIconHover";
import { useColorMode } from "@/components/ui/color-mode";
import EntitySearch, { type EntityPick } from "@/components/search/EntitySearch";
import { AnalysisService, API_BASE, SettingsService } from "@/db";
import { MCP_LOGOS } from "@/lib/mcp";
import { isOngoingStatus, ongoingLabel } from "@/lib/runStatus";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

// "About data" popover — the MCP servers come from GET /health/sources,
// which the server derives from harness config (one probe per configured MCP
// server, cached a minute; key-gated sources are skipped there).
type SourceStatus = { ok?: boolean; href?: string; label?: string };

// The built-in tools run in-process (Tavily or free DuckDuckGo web search,
// yfinance market data) — there is no server to probe, so they carry a
// permanent status here and are merged with the fetched ones below.
const BUILTIN_SOURCES: Record<string, SourceStatus> = {
  tavily: { ok: true, href: "https://www.tavily.com", label: "Tavily" },
  duckduckgo: { ok: true, href: "https://duckduckgo.com", label: "DuckDuckGo" },
  yfinance: { ok: true, href: "https://pypi.org/project/yfinance/", label: "Yahoo Finance" },
};

// Logos are chrome, keyed by server name (shared with the Settings cards);
// unknown servers get an initial.
// Stable row order regardless of fetch/merge order.
const CHIP_ORDER = ["tavily", "duckduckgo", "yfinance"];
const chipRank = (id: string) => {
  const i = CHIP_ORDER.indexOf(id);
  return i === -1 ? 99 : i;
};

// One name per concept, used by nav, page h1s and the document title.
// "Home" is the root tab; NavLink needs `end` there or "/" would match
// every route and keep the tab lit everywhere.
const NAV_LINKS = [
  { to: "/", label: "Home" },
  { to: "/workspace", label: "Agents" },
  { to: "/runs", label: "Runs" },
  { to: "/explore", label: "Explore" },
  { to: "/watchlists", label: "Watchlists" },
] as const;

export default function NavBar() {
  const { colorMode, toggleColorMode } = useColorMode();
  const navigate = useNavigate();
  const [sources, setSources] = useState<Record<string, SourceStatus>>({});

  // The navbar's icons are the animated kind — hovering the control plays
  // the glyph's motion (the globe rocks, the moon darkens, the gear turns).
  const aboutHover = useIconHover();
  const moonHover = useIconHover();
  const sunHover = useIconHover();
  const settingsHover = useIconHover();

  // Built-ins first (they never change), then whatever the probe returned.
  const allSources = useMemo<Record<string, SourceStatus>>(
    () => ({ ...BUILTIN_SOURCES, ...sources }),
    [sources],
  );

  const dataSources = useMemo<{ id: string; name: string; img?: string }[]>(
    () =>
      Object.entries(allSources)
        .sort(([a], [b]) => chipRank(a) - chipRank(b))
        .map(([id, s]) => ({ id, name: s.label ?? id, img: MCP_LOGOS[id] })),
    [allSources],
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

  // Setup nag: a missing LLM key (no model provider configured) shows as a
  // small amber dot on the settings icon; hovering names what's missing. A
  // failed check (logged out, API down) stays silent — same as the source
  // rows in the About-data popover. Tavily is deliberately not nagged: free
  // search runs on DuckDuckGo, so a Tavily key is optional.
  const [setupWarn, setSetupWarn] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    SettingsService.getSettings()
      .then(({ llm_keys }) => {
        const hasLlm = Object.entries(llm_keys || {}).some(([k, v]) => k !== "tavily" && v);
        if (alive) setSetupWarn(hasLlm ? null : "Setup incomplete — missing: LLM key");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Global search — the shared TradingView-style EntitySearch owns the query,
  // tabs, pills, recents and fetching. The navbar only opens/closes it and
  // navigates on pick. Ctrl/Cmd+K lives inside the component (hotkey).
  const [searchOpen, setSearchOpen] = useState(false);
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

  return (
    <nav className="p-3">
      {/* The bar itself — full width, floating on the canvas like the
          reference: its own raised surface, rounded, no divider line under
          it. A 1fr/auto/1fr grid keeps the search centred on the whole bar. */}
      {/* auto | 1fr | auto: the links keep their full width, the search
          absorbs whatever remains (centred in it) — labels never clip. */}
      <div className="card-shadow flex items-center gap-4 h-14 rounded-[10px] bg-[var(--surface-floating)] px-4 lg:grid lg:grid-cols-[auto_1fr_auto]">
        <div className="flex shrink-0 items-center gap-4">
          <Link
            to="/"
            className="shrink-0 select-none cursor-pointer text-[var(--ink-primary)]"
            style={{ fontFamily: "var(--font-display)", fontWeight: 400, fontSize: 21 }}
          >
            Relativity.
          </Link>

          {/* Nav links — text only; the active page carries the accent tab
              under the row. Scrollable, scrollbar hidden, on narrow screens. */}
          <div className="flex min-w-0 items-center self-stretch overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {NAV_LINKS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  cn(
                    "relative flex h-14 shrink-0 cursor-pointer items-center px-2.5 font-app-body text-[13.5px] transition-colors",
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

        {/* Global search — centred in the leftover space. Hidden below lg:
            the row's budget there goes to brand and links. */}
        <div className="hidden min-w-0 justify-center px-2 lg:flex lg:px-4">
          <div className="mx-auto w-full max-w-[384px]">
            <EntitySearch
              open={searchOpen}
              onOpenChange={setSearchOpen}
              onPick={navigateEntity}
              hotkey
            />
          </div>
        </div>

        {/* Controls: `ml-auto` keeps them pinned right if they ever land on
            a line of their own (narrow phone, big system font). */}
        <div className="ml-auto flex shrink-0 items-center gap-1 md:gap-2">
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
                className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 font-app-body text-[12.5px] text-[var(--ink-tertiary)] transition-colors hover:[background-color:var(--surface-raised-hover)] hover:text-[var(--ink-primary)]"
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
                  const st = allSources[s.id];
                  const down = st?.ok === false;
                  const href = st?.href;
                  const status =
                    st == null
                      ? { text: "Checking…", color: "var(--ink-tertiary)" }
                      : down
                        ? { text: "Not connected", color: "var(--signal-negative-text)" }
                        : { text: "Connected", color: "var(--signal-positive-text)" };
                  const row = (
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
                        <span
                          aria-hidden="true"
                          className="size-[6px] rounded-full"
                          style={{ background: status.color }}
                        />
                        {status.text}
                      </span>
                      {href && <ArrowUpRight size={12} aria-hidden="true" className="shrink-0 text-[var(--ink-tertiary)]" />}
                    </>
                  );
                  const rowCls =
                    "flex w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 transition-colors hover:[background-color:var(--surface-raised-hover)]";
                  return (
                    <li key={s.id}>
                      {href ? (
                        <a href={href} target="_blank" rel="noreferrer" className={rowCls} aria-label={`${s.name} — ${status.text}`}>
                          {row}
                        </a>
                      ) : (
                        <div className={rowCls} aria-label={`${s.name} — ${status.text}`}>
                          {row}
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
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-full border-0 bg-[var(--surface-raised-hover)] px-2.5 text-[12px] font-medium text-[var(--ink-primary)] transition-opacity hover:opacity-70"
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
            className="flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
          >
            {colorMode === "dark" ? (
              <MoonIcon ref={moonHover.ref} size={17} aria-hidden="true" />
            ) : (
              <SunIcon ref={sunHover.ref} size={17} aria-hidden="true" />
            )}
          </button>

          {/* Settings — one icon, one destination. The amber dot marks
              incomplete setup (missing LLM key). */}
          <button
            type="button"
            aria-label={setupWarn ? `Settings — ${setupWarn}` : "Settings"}
            title={setupWarn ? `Settings — ${setupWarn}` : "Settings"}
            onClick={() => navigate("/settings")}
            onMouseEnter={settingsHover.onMouseEnter}
            onMouseLeave={settingsHover.onMouseLeave}
            className="relative flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-primary)] transition-colors hover:[background-color:var(--surface-raised-hover)]"
          >
            <SettingsAnimated ref={settingsHover.ref} size={17} aria-hidden="true" />
            {setupWarn && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full"
                style={{ background: "var(--signal-warning)", boxShadow: "0 0 0 2px var(--surface-floating)" }}
              >
                <TriangleAlert size={9} strokeWidth={2.5} className="fill-[var(--surface-floating)] text-[var(--surface-floating)]" />
              </span>
            )}
          </button>
        </div>
      </div>
    </nav>
  );
}
