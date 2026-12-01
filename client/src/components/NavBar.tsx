import { useEffect, useMemo, useState, type CSSProperties, type ComponentType } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { Moon, Sun, Check, TriangleAlert, Settings as SettingsIcon, House, Play, Factory, List, Bookmark, SquarePen } from "lucide-react";
import { useColorMode } from "@/components/ui/color-mode";
import EntitySearch, { type EntityPick } from "@/components/search/EntitySearch";
import { AnalysisService, API_BASE, SettingsService } from "@/db";
import { MCP_LOGOS } from "@/lib/mcp";
import { isOngoingStatus, ongoingLabel } from "@/lib/runStatus";
import { cn } from "@/lib/utils";

// Navbar data-source chips — the MCP servers come from GET /health/sources,
// which the server derives from harness config (one probe per configured MCP
// server, cached a minute; key-gated sources are skipped there).
type SourceStatus = { ok?: boolean; href?: string; label?: string };

// The two built-in tools run in-process (Tavily web search, yfinance market
// data) — there is no server to probe, so they carry a permanent status here
// and are merged with the fetched ones below.
const BUILTIN_SOURCES: Record<string, SourceStatus> = {
  tavily: { ok: true, href: "https://www.tavily.com", label: "Tavily" },
  yfinance: { ok: true, href: "https://pypi.org/project/yfinance/", label: "Yahoo Finance" },
};

// Logos shipped as solid black — invisible on the dark canvas until inverted.
// (Tavily's mark is multi-colour and needs no help; it does both themes.)
const BLACK_MARKS = new Set(["tradingview"]);

// Logos are chrome, keyed by server name (shared with the Settings cards);
// unknown servers get an initial.
// Stable chip order regardless of fetch/merge order.
const CHIP_ORDER = ["tavily", "yfinance", "tradingview"];
const chipRank = (id: string) => {
  const i = CHIP_ORDER.indexOf(id);
  return i === -1 ? 99 : i;
};

type StockRow = {
  ticker?: string;
  SYMBOL?: string;
  name?: string;
  NAME?: string;
  source?: string;
};

export default function NavBar() {
  const { colorMode, toggleColorMode } = useColorMode();
  const navigate = useNavigate();
  const [sources, setSources] = useState<Record<string, SourceStatus>>({});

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
  // chips above. Tavily is deliberately not nagged: free search runs on
  // DuckDuckGo, so a Tavily key is optional.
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

  // Level-1 "ongoing" badge: one list poll (10s cadence, paused while the
  // tab is hidden). The homepage's latest-runs card reads the same feed.
  const [ongoingCount, setOngoingCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.hidden) return;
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
        setOngoingCount(list.filter((r) => isOngoingStatus(r.status)).length);
      } catch {
        // Transient — the next tick retries.
      }
    };
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <nav className="bg-[var(--surface-canvas)]">
      <div className="max-w-[1200px] mx-auto">
        {/* Level 1 — mast (wraps: search drops to its own row below md).
            lg+: a 1fr / auto / 1fr grid, so the search sits dead centre of the
            navbar instead of centred in whatever space the two uneven side
            groups (wide mast, narrow controls) leave over. Below lg the sides
            are too unequal to share space without crowding, so it stays flex. */}
        <div className="px-6 flex flex-wrap items-center justify-between pt-6 pb-2 lg:grid lg:grid-cols-[1fr_auto_1fr] lg:items-center">
        <div className="flex items-center gap-5">
          <Link
            to="/"
            className="text-[var(--ink-primary)] select-none cursor-pointer"
            style={{ fontFamily: "var(--font-display)", fontWeight: 400, fontSize: 26 }}
          >
            Relativity.
          </Link>
          <div className="flex items-center gap-3">
            <span className="hidden md:inline text-sm text-[var(--ink-tertiary)] font-light">Data sources</span>
            {/* Generous hit box (pad + negative margin keeps layout put): the fan-out moves chips
                right, so hover must survive the chase. delay-150 on exit = grace before collapse.
                Hidden below sm: four logos plus their hover padding don't fit beside the brand on
                a phone (they'd push the account controls onto their own line), and their labels
                are hover-only anyway — no hover on touch. */}
            {/* role=group, not list/listitem: the chips are now real controls
                (a link when there is one, a button when there isn't), and
                listitem role would strip that semantics. */}
            <div
              className="group hidden items-center -mx-3 px-3 -my-2 py-2 pr-12 -mr-4 sm:flex"
              role="group"
              aria-label="Data sources"
            >
              {dataSources.map((s, i) => {
                const st = allSources[s.id];
                const down = st?.ok === false;
                const href = st?.href;
                const label = `${s.name} — ${st == null ? "checking" : down ? "not connected" : "connected"}`;
                const chipCls = cn(
                  // Global `:focus-visible` (index.css) supplies the ring —
                  // after:-inset-2 = 44px hit box (WCAG 2.5.8 / 44px touch).
                  "group/src relative block h-7 w-7 shrink-0 rounded-full bg-[color-mix(in_srgb,var(--ink-primary)_12%,var(--surface-canvas))] p-[5px] shadow-[0_0_0_2px_var(--surface-canvas)] transition-transform duration-300 ease-in-out delay-150 group-hover:delay-0 will-change-transform group-hover:[transform:translateX(calc(var(--i)*12px))] after:absolute after:-inset-2 after:rounded-full after:content-['']",
                  i > 0 && "-ml-2",
                  href ? "cursor-pointer" : "cursor-default",
                );
                const inner = (
                  <>
                    {s.img ? (
                      <img
                        src={s.img}
                        alt=""
                        aria-hidden="true"
                        className={cn(
                          "h-full w-full object-contain",
                          down && "grayscale opacity-40",
                          // Solid-black marks (TradingView) — invert on dark so they stay visible.
                          BLACK_MARKS.has(s.id) && colorMode === "dark" && "invert",
                        )}
                      />
                    ) : (
                      // No logo for this server name — an honest initial beats a broken img.
                      <span
                        aria-hidden="true"
                        className="flex h-full w-full items-center justify-center font-[family-name:var(--font-body)] text-[10px] font-medium text-[var(--ink-secondary)]"
                      >
                        {s.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    {/* Reveal on hover, keyboard focus and press (touch never
                        fires :hover on iOS, so the tap has to work too). */}
                    <span className="pointer-events-none invisible absolute left-1/2 top-full z-40 mt-1.5 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--hairline)] bg-[var(--surface-canvas)] px-2 py-1 font-[family-name:var(--font-body)] text-xs text-[var(--ink-primary)] opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.12)] transition-all duration-150 group-hover/src:delay-300 group-hover/src:visible group-hover/src:opacity-100 group-focus-within/src:visible group-focus-within/src:opacity-100 group-focus-within/src:delay-0 group-active/src:visible group-active/src:opacity-100">
                      {s.name}
                      {st?.ok === true && <Check size={12} style={{ color: "#7A9E7E" }} />}
                      {down && <TriangleAlert size={12} style={{ color: "#C49A6C" }} />}
                    </span>
                  </>
                );
                const shared = {
                  "aria-label": label,
                  style: { "--i": i } as CSSProperties,
                  className: chipCls,
                };
                return href ? (
                  <a key={s.id} href={href} target="_blank" rel="noreferrer" {...shared}>
                    {inner}
                  </a>
                ) : (
                  <button key={s.id} type="button" {...shared}>
                    {inner}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Global search — TradingView-style entity search (stocks, groups,
            plugins, runs); centered between the mast and the account controls
            on md+, own row on phones. */}
        <div className="relative order-3 flex basis-full items-center justify-center pb-3 md:order-none md:basis-auto md:flex-1 md:pb-0">
          <div className="w-72 md:w-96">
            <EntitySearch
              open={searchOpen}
              onOpenChange={setSearchOpen}
              onPick={navigateEntity}
              hotkey
            />
          </div>
        </div>

        {/* Controls: `ml-auto` keeps them pinned right if they ever land on a
            line of their own (narrow phone, big system font) — with
            justify-between a lone item falls back to the left edge. */}
        <div className="order-2 ml-auto flex items-center gap-5 md:order-none lg:justify-self-end">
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
                className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent text-[#E8A33D]"
              />
              <span className="whitespace-nowrap">{ongoingLabel(ongoingCount)}</span>
            </button>
          )}

          <button
            aria-label="Toggle color mode"
            onClick={toggleColorMode}
            className="text-[var(--ink-primary)] hover:opacity-60 transition-opacity cursor-pointer"
          >
            {colorMode === "dark" ? <Moon size={18} /> : <Sun size={18} />}
          </button>

          {/* Settings — the account menu went away with the avatar; one icon, one destination.
              The amber dot marks incomplete setup (missing LLM key). */}
          <button
            type="button"
            aria-label={setupWarn ? `Settings — ${setupWarn}` : "Settings"}
            title={setupWarn ? `Settings — ${setupWarn}` : "Settings"}
            onClick={() => navigate("/settings")}
            className="relative cursor-pointer text-[var(--ink-primary)] transition-opacity hover:opacity-60"
          >
            <SettingsIcon size={18} />
            {setupWarn && (
              <span
                aria-hidden="true"
                className="absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full"
                style={{ background: "var(--signal-warning)", boxShadow: "0 0 0 2px var(--surface-canvas)" }}
              >
                <TriangleAlert size={9} strokeWidth={2.5} className="fill-[var(--surface-canvas)] text-[var(--surface-canvas)]" />
              </span>
            )}
          </button>

        </div>
      </div>

      {/* Line between levels */}
      <div className="px-6"><div className="h-px bg-[var(--ink-primary)]" /></div>

      {/* Level 2 — nav links (horizontally scrollable, scrollbar hidden) */}
      <div className="overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="px-6 flex items-center gap-6 h-9 font-[family-name:var(--font-body)] font-normal min-w-max">
          <NavLink
            to="/"
            end
            className={({ isActive }) =>
              cn(
                "flex items-center gap-2 text-sm transition-colors cursor-pointer shrink-0",
                isActive ? "font-medium" : "hover:opacity-70",
                "text-[var(--ink-primary)]",
              )
            }
          >
            <House size={14} style={{ color: "#C49A6C" }} aria-hidden="true" />
            Home
          </NavLink>
          <div className="h-4 w-px bg-[var(--hairline)]" />
          <div className="flex items-center gap-6">
            {(
              [
                // One name per concept, used by nav, h1, tab title and footer.
                { to: "/my-workspace", label: "Workspace", end: true, icon: SquarePen, color: "#7A8B9E" },
                { to: "/new-run", label: "New Run", end: false, icon: Play, color: "#7A9E7E" },
                { to: "/runs", label: "Runs", end: false, icon: List, color: "#C49A6C" },
                { to: "/sectors", label: "Sectors", end: false, icon: Factory, color: "#9E7AC4" },
                { to: "/watchlists", label: "Watchlist", end: false, icon: Bookmark, color: "#3B82F6" },
              ] as { to: string; label: string; end?: boolean; icon: ComponentType<{ size?: number; style?: CSSProperties }>; color: string }[]
            ).map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    "flex items-center gap-2 text-sm transition-colors cursor-pointer shrink-0 text-[var(--ink-primary)]",
                    isActive ? "font-medium" : "hover:opacity-70",
                  )
                }
              >
                <item.icon size={14} style={{ color: item.color }} aria-hidden="true" />
                {item.label}
              </NavLink>
            ))}
          </div>

        </div>
      </div>

      {/* Ultra thin light grey line below level 2 */}
      <div className="px-6"><div className="h-px bg-[var(--hairline)]" /></div>

      {/* No hamburger menu: level 2 is the full nav and never hides — a
          second copy of the same links below md was pure duplication. */}
      </div>
    </nav>
  );
}
