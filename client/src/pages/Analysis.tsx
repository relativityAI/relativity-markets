import { Flex, Text, Spinner, Box } from "@/compat/ui";
import { useEffect, useState, useCallback, useMemo, useRef, type ReactNode, type CSSProperties } from "react";
import { MdCheck, MdClose } from "react-icons/md";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AnalysisService, API_BASE, PluginService, TaxonomyService, runPluginLabel, scheduleLabel, type CronJobRow, type GroupDetail, type PluginSummary, type ScheduleSpec, type SkillSummary } from "@/db";
import { SkillLinks, skillLabel, useSkillIndex } from "@/lib/skillLinks";
import { formatSeconds } from "@/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { type RunStep, runProgressPct } from "./shared/RunStatus";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import AgentActivity from "@/components/shared/AgentActivity";
import { motion, AnimatePresence } from "motion/react";
import { dur, ease } from "@/lib/motion";
import { TickerLogo } from "@/lib/sourceLogos";
import { MCP_LOGOS } from "@/lib/mcp";
import PluginAvatar from "@/components/shared/PluginAvatar";
import EntitySearch, { GroupMark, type EntityPick } from "@/components/search/EntitySearch";
import { ModelLogo, providerDisplayName } from "@/lib/modelLogos";
import { Play, CalendarDays, Check, Clock, ChevronDown, MoreHorizontal, Pause, Search, Terminal, Trash2, X, AlertTriangle, Asterisk, Zap, Info, SquareArrowOutUpRight } from "lucide-react";
import { toaster } from "@/compat/ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { badgeFill, badgeIcons, runVerdict, verdictInk } from "@/lib/analysisFormat";
import { timeUntil } from "@/lib/relativeTime";
import {
    MenuDropdown,
    DropdownItem,
    PrimaryButton,
    SecondaryButton,
    ResumingButton,
} from "./shared/AnalysisControls";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn, errorCopy } from "@/lib/utils";
import ConfirmDialog from "@/components/ConfirmDialog";
import { DateTimePicker, type DateTimeValue, toDateKey } from "./shared/DateTimePicker";

const MAX_POLL_RETRIES = 600;

type StatusType = "EMPTY" | "PENDING" | "COMPLETED" | "ERROR";

type RunMode = "once" | "scheduled";
/** Which spec shape the picker's preset builds. */
type ScheduleKind = "cron" | "every" | "at";
/** Presets in the order an investor thinks about them — each compiles down to
 *  the same ScheduleSpec the raw field would have written. */
const SCHEDULE_FREQS = [
    { id: "trading", label: "Every trading day" },
    { id: "daily", label: "Daily" },
    { id: "weekly", label: "Weekly" },
    { id: "monthly", label: "Monthly" },
    { id: "once", label: "Once" },
    { id: "every", label: "Repeat every…" },
    { id: "cron", label: "Custom" },
] as const;
type ScheduleFreq = (typeof SCHEDULE_FREQS)[number]["id"];
/** Draft validation: a stale/foreign preset id must not leave no chip selected. */
const FREQ_IDS: ReadonlySet<string> = new Set(SCHEDULE_FREQS.map((f) => f.id));
/** Week chips — cron's numbering (0 = Sunday). */
const WEEKDAY_CHIPS = [
    { i: 1, l: "Mon" },
    { i: 2, l: "Tue" },
    { i: 3, l: "Wed" },
    { i: 4, l: "Thu" },
    { i: 5, l: "Fri" },
    { i: 6, l: "Sat" },
    { i: 0, l: "Sun" },
];

/** The rows /api/analysis returns for a schedule's last-run verdict. */
interface ActiveRunRow {
    id: string;
    status?: string | null;
    symbol?: string;
    share_name?: string;
    plugin_ids?: string[] | null;
    agent_name?: string;
    verdict?: string | null;
    total_score?: number | null;
    started_at?: string | null;
    created_at?: string;
}

/** The card shell — no border: the floating surface alone separates it from
    the canvas. The run form and the Scheduled-runs totals card wear it. */
const CARD_CLS =
    "rounded-[8px] bg-[var(--surface-floating)]";

/** The header menu on a schedule card — same rounding the watchlist uses. */
const MENU_CLS = "rounded-[12px] [&_[data-slot=dropdown-menu-item]]:rounded-[8px]";

/** "Europe/Berlin" → "CET": the zone's short name as the browser reports it in
 *  this locale, so "Every Sunday at 9:00 AM" can carry its timezone. */
function tzLabel(tz: string): string {
    try {
        const part = new Intl.DateTimeFormat(undefined, { timeZone: tz, timeZoneName: "short" })
            .formatToParts(new Date())
            .find((p) => p.type === "timeZoneName");
        return part?.value || tz;
    } catch {
        return tz; // not a valid IANA zone — show it verbatim rather than hide it
    }
}

/** One schedule card: logo + name · ticker + state badge + ⋯ menu, the agent
 *  label, the cadence with its timezone, last/next run as relative times, then
 *  the two actions (pause/resume is the primary, delete lives in the menu).
 *  The title link stretches over the whole card, so a click anywhere opens the
 *  run history — buttons and menu sit above it (z-10) and stop at their own
 *  click. `busy` is this job's action in flight (disabled + aria-busy).
 *  Command jobs render the command itself instead of a symbol. */
function ScheduleCard({
    job,
    plugins,
    runs,
    now,
    busy,
    onToggle,
    onRunNow,
    onDelete,
}: {
    job: CronJobRow;
    plugins: PluginSummary[];
    runs: ActiveRunRow[];
    now: number;
    busy: boolean;
    onToggle: () => void;
    onRunNow: () => void;
    onDelete: () => void;
}) {
    const payload = job.payload;
    const isAgent = payload.kind === "agentTurn";
    const name = isAgent ? payload.share_name || payload.symbol : payload.command;
    // The scheduled skill(s), not the plugin they ship under.
    const skillIdx = useSkillIndex();
    const skillIds = isAgent ? payload.skills ?? [] : [];
    const label = isAgent
        ? skillLabel(skillIds, skillIdx, runPluginLabel(payload.plugin_ids, plugins, null) || "Scheduled run")
        : "Command";
    const paused = !job.enabled;

    // Next / last fire come straight from the persisted scheduler state —
    // exact on the job's own clock, no timezone math here.
    const nextAt = job.state.nextRunAtMs;
    const lastAt = job.state.lastRunAtMs;
    const fired = Boolean(lastAt);
    const lastRun = job.state.lastRunId ? runs.find((r) => r.id === job.state.lastRunId) : undefined;
    const lastWord = lastRun
        ? runVerdict(lastRun)?.label ||
          ((lastRun.status || "").toUpperCase() === "ERROR" ? "Failed" : null)
        : job.state.lastStatus === "ERROR"
          ? "Failed"
          : null;

    // The engine's reservation is the honest "running" signal.
    const running = job.state.runningAtMs != null;
    const state = running
        ? { word: "Running", dot: "var(--signal-live)" }
        : paused
          ? { word: "Paused", dot: "var(--ink-tertiary)" }
          : { word: "Active", dot: "var(--signal-positive)" };
    const tz = job.schedule.kind === "cron" && job.schedule.timezone ? ` (${tzLabel(job.schedule.timezone)})` : "";

    return (
        <div
            data-state={state.word.toLowerCase()}
            className={cn(
                "group relative cursor-pointer rounded-xl border border-[color:var(--hairline)] p-4 transition-colors",
                "hover:bg-[color-mix(in_srgb,var(--ink-primary)_4%,transparent)]",
                "active:bg-[color-mix(in_srgb,var(--ink-primary)_7%,transparent)]",
                "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-console-accent/50",
                paused && "opacity-70",
            )}
        >
            <div className="flex items-start gap-2.5">
                {isAgent ? (
                    <TickerLogo symbol={payload.symbol} size={26} />
                ) : (
                    <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-[var(--surface-recessed)]">
                        <Terminal className="size-3.5 text-console-ink-2" aria-hidden />
                    </span>
                )}
                <div className="min-w-0 flex-1">
                    {isAgent ? (
                        <Link
                            to={`/analysis?q=${encodeURIComponent(payload.symbol)}`}
                            className="block truncate font-app-body text-[15px] leading-tight font-normal text-console-ink after:absolute after:inset-0 after:content-[''] hover:text-console-ink"
                        >
                            {name}
                            {payload.symbol && payload.symbol !== name && (
                                <span className="text-console-ink-3"> · {payload.symbol}</span>
                            )}
                        </Link>
                    ) : (
                        <span className="block truncate font-app-body text-[15px] leading-tight font-normal text-console-ink" title={name}>
                            {name}
                        </span>
                    )}
                </div>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Schedule actions for ${name}`}
                            className="relative z-10 text-console-ink-3 hover:text-console-ink"
                        >
                            <MoreHorizontal aria-hidden />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className={`min-w-[190px] ${MENU_CLS}`}>
                        <DropdownMenuItem
                            variant="destructive"
                            className="gap-2.5"
                            onSelect={(e) => { e.preventDefault(); onDelete(); }}
                        >
                            <Trash2 aria-hidden /> Delete schedule
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            {/* One labelled line per fact — the card reads top to bottom
                instead of badge soup. `max-content` label column keeps every
                value on the same left edge. */}
            <dl className="mt-3 grid grid-cols-[max-content_1fr] items-center gap-x-2.5 gap-y-2 font-app-body text-[12.5px] font-normal">
                <dt className="flex items-center gap-1.5 text-console-ink-3">
                    <Info className="size-3.5 shrink-0" aria-hidden /> Status
                </dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge
                        variant="secondary"
                        className={cn(
                            // Docs' own custom-colour recipes: sky = running,
                            // green = active, the stock secondary = paused.
                            running && "bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
                            !running && !paused && "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300",
                        )}
                    >
                        <span className="size-[6px] shrink-0 rounded-full" style={{ background: state.dot }} aria-hidden />
                        {state.word}
                    </Badge>
                </dd>

                <dt className="flex items-center gap-1.5 text-console-ink-3">
                    <CalendarDays className="size-3.5 shrink-0" aria-hidden /> Schedule
                </dt>
                <dd className="flex min-w-0 items-center gap-1.5">
                    <Badge className="max-w-full bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                        <span className="truncate">{scheduleLabel(job.schedule)}{tz}</span>
                    </Badge>
                </dd>

                <dt className="flex items-center gap-1.5 text-console-ink-3">
                    <Zap className="size-3.5 shrink-0" aria-hidden /> Skill
                </dt>
                <dd className="flex min-w-0 items-center gap-1.5">
                    <PluginAvatar plugin={isAgent ? payload.plugin_ids?.[0] || label : label} size={16} />
                    {/* z-10: the title link's stretched overlay covers the card. */}
                    <span className="relative z-10 min-w-0 truncate">
                        {isAgent && skillIds.length ? (
                            <SkillLinks ids={skillIds} fallback={label} className="hover:underline" />
                        ) : (
                            label
                        )}
                    </span>
                </dd>

                <dt className="flex items-center gap-1.5 text-console-ink-3">Latest verdict</dt>
                <dd className="flex min-w-0 items-center gap-1.5">
                    {lastWord ? (
                        <>
                            <span className="flex items-center" style={{ color: badgeFill(lastWord) }} aria-hidden>
                                {badgeIcons(lastWord).map((Glyph, i) => (
                                    <Glyph key={i} className="size-3.5 shrink-0" />
                                ))}
                            </span>
                            <span className="font-normal" style={{ color: verdictInk(lastWord) }}>
                                {lastWord}
                            </span>
                        </>
                    ) : (
                        <span className="text-console-ink-3">—</span>
                    )}
                </dd>

                <dt className="flex items-center gap-1.5 text-console-ink-3">Last run</dt>
                <dd className="flex min-w-0 items-center gap-1.5 text-console-ink-2">
                    {fired ? (lastAt ? timeUntil(lastAt, now) : "—") : "Never run"}
                </dd>

                <dt className="flex items-center gap-1.5 text-console-ink-3">Next run in</dt>
                <dd className="flex min-w-0 items-center gap-1.5 text-console-ink-2">
                    {!paused && nextAt ? timeUntil(nextAt, now) : "—"}
                </dd>
            </dl>

            {/* Dying-job check-engine light: a disabled or exhausted job must
                never be a silent non-outcome. */}
            {job.state.consecutiveErrors >= 2 && (
                <p
                    className="mt-2 flex items-center gap-1.5 font-app-body text-[12.5px] font-normal text-amber-600 dark:text-amber-400"
                    title={job.state.lastError ?? undefined}
                >
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">
                        {job.state.consecutiveErrors} consecutive failures — {job.state.lastError || "see run history"}
                    </span>
                </p>
            )}

            <div className="relative z-10 mt-3 flex items-center justify-end gap-1.5">
                <Button
                    type="button"
                    size="xs"
                    variant="default"
                    onClick={onToggle}
                    disabled={busy}
                    aria-busy={busy || undefined}
                >
                    {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
                    {paused ? "Resume" : "Pause"}
                </Button>
                <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-console-ink-2"
                    onClick={onRunNow}
                    disabled={busy || running}
                    aria-busy={busy || undefined}
                    title={running ? "This schedule is already running" : "Run it once, now"}
                >
                    {busy ? <Spinner size="sm" borderWidth="2px" /> : null}
                    {busy ? "Starting…" : "Run now"}
                </Button>
            </div>
        </div>
    );
}

/** Every field bar wears the entity search bar's chrome: a raised pill, flat
 *  (no drop shadow). `pl-8` leaves room for a leading icon, matching
 *  EntitySearch's icon slot. */
const FIELD_BAR =
    // `!` because Input's own dark:bg-input/30 would otherwise out-rank the
    // raised shade — the bars must read as the entity search bar's colour.
    // Dark lifts to the hover tone: on the floating card, raised == floating.
    "h-8 w-full min-w-0 rounded-full border-0 bg-[var(--surface-raised)]! dark:bg-[var(--surface-raised-hover)]! text-sm text-console-ink shadow-none outline-none placeholder:text-console-ink-4 focus-visible:ring-0";
const FIELD_INPUT = `${FIELD_BAR} px-3.5`;
const SELECT_CLS = `${FIELD_BAR} cursor-pointer appearance-none pl-3.5 pr-8 [option]:bg-[var(--surface-raised)] [option]:text-console-ink`;
/** Field label sitting above its control (label → filled box). */
/** One totals row in the Scheduled-runs card: big serif number + label. */
function StatLine({ label, value, color }: { label: string; value: number; color: string }) {
    return (
        <div className="flex items-baseline gap-2.5">
            <span className={`font-[family-name:var(--font-display)] text-[30px] leading-none font-normal tabular-nums ${color}`}>
                {value}
            </span>
            <span className="font-app-body text-[17px] font-normal text-[var(--ink-primary)]">{label}</span>
        </div>
    );
}

function FieldLabel({ children }: { children: ReactNode }) {
    return <div className="mb-1.5 font-app-body text-[12px] font-normal text-[var(--ink-tertiary)]">{children}</div>;
}

/** Form section: the My-agents heading (light title) over whitespace-separated
 *  rows — no rules, no fills. `collapsible` turns the heading into a disclosure. */
function FormSection({ title, children, collapsible = false }: { title?: string; children: ReactNode; collapsible?: boolean }) {
    const [open, setOpen] = useState(true);
    return (
        <Box pt={6}>
            {title && (
            <div className="px-4">
                {collapsible ? (
                    <h2 className="m-0">
                        <button
                            type="button"
                            onClick={() => setOpen((o) => !o)}
                            aria-expanded={open}
                            className="flex w-full cursor-pointer items-center gap-1.5 text-left font-app-body text-[20px] leading-none font-light tracking-tight text-console-ink"
                        >
                            <ChevronDown
                                className={cn("size-4 shrink-0 transition-transform", open ? "" : "-rotate-90")}
                                aria-hidden
                            />
                            {title}
                        </button>
                    </h2>
                ) : (
                    <h2 className="font-app-body text-[20px] leading-none font-light tracking-tight text-console-ink">
                        {title}
                    </h2>
                )}
            </div>
            )}
            {open && <Box mt={3}>{children}</Box>}
        </Box>
    );
}

/** One field block: label above, control(s) below — spacing does the rest. */
function FormRow({ label, children }: { label?: ReactNode; children: ReactNode }) {
    return (
        <Box px={4} py={1.5}>
            {label && <FieldLabel>{label}</FieldLabel>}
            <Flex direction="column" gap={2}>
                {children}
            </Flex>
        </Box>
    );
}

/** Skill picker: the full list is offered on open — like the model dropdown's
 *  default options — and typing just narrows it. Skills that don't serve the
 *  picked entity stay listed, greyed with a caution badge, instead of vanishing.
 *  With no entity yet the whole bar sits closed. */
function SkillPicker({
    skills,
    category,
    disabled,
    loading,
    error,
    onRetry,
    selected,
    onToggle,
}: {
    skills: { skill: SkillSummary; plugin: PluginSummary }[];
    /** "equity" | "industry" once an entity is picked, null before that. */
    category: "equity" | "industry" | null;
    disabled: boolean;
    loading: boolean;
    error: boolean;
    onRetry: () => void;
    selected: Set<string>;
    onToggle: (id: string) => void;
}) {
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    // Set when the pick-and-close refocuses the bar's input: that focus event
    // must not re-open the list the pick just closed (EntitySearch's trick).
    const skipOpenRef = useRef(false);
    // Only nag about a missing skill once the user has actually been here.
    const [touched, setTouched] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    // Click anywhere outside → the dropdown drops. Escape → drops too.
    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);
    const lower = query.trim().toLowerCase();
    // A skill serves the entity when it's untagged or tagged with its kind —
    // nothing is unavailable until an entity pins the category down.
    const servesEntity = ({ plugin }: { skill: SkillSummary; plugin: PluginSummary }) =>
        !category || !plugin.agent_category || plugin.agent_category === category;
    // The open list is the whole menu — typing only narrows it.
    const visible = lower
        ? skills.filter(({ skill, plugin }) =>
              `${skill.id} ${skill.name} ${skill.description} ${plugin.display_name}`.toLowerCase().includes(lower),
          )
        : skills;
    // No entity → the bar stays shut and forgets what was typed.
    useEffect(() => {
        if (!disabled) return;
        setOpen(false);
        setQuery("");
    }, [disabled]);

    if (error) {
        return (
            <div className="flex flex-col items-start gap-2">
                <p className="font-app-body text-[12px] text-[var(--signal-negative-text)]">Couldn&apos;t load plugins.</p>
                <button
                    type="button"
                    onClick={onRetry}
                    className="rounded-[6px] border border-[color:var(--hairline)] px-3 py-1 font-app-body text-[12px] text-console-ink hover:text-console-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-console-accent/40"
                >
                    Retry
                </button>
            </div>
        );
    }

    return (
        <div data-testid="skill-picker" ref={rootRef}>
            <div className="pb-2">
                <div className="relative">
                    <Search
                        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--ink-tertiary)]"
                        aria-hidden
                    />
                    {/* Token bar — select-and-add: the pill owns the surface,
                        picked skills sit inside it as chips, the input keeps
                        typing beside them and wraps to the next line. */}
                    <div
                        onClick={(e) => {
                            if (disabled) return;
                            // Chip ✕ clicks keep the list closed; anything else
                            // on the (already focused) bar re-opens it — a
                            // focused input fires no focus event on click.
                            if ((e.target as HTMLElement).closest("button")) return;
                            setOpen(true);
                        }}
                        className={cn(
                            "flex min-h-8 w-full flex-wrap items-center gap-1.5 rounded-full bg-[var(--surface-raised)] py-1 pr-2.5 pl-8 outline-none placeholder:text-console-ink-4 dark:bg-[var(--surface-raised-hover)]",
                            disabled && "cursor-not-allowed opacity-60",
                        )}
                    >
                        {[...selected].map((id) => {
                            const owner = skills.find((x) => x.skill.id === id);
                            return (
                                <span
                                    key={id}
                                    className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-recessed)] py-1 pr-1.5 pl-1"
                                >
                                    {owner && <PluginAvatar plugin={owner.plugin.id} size={18} />}
                                    <span className="truncate font-app-mono text-[11.5px] text-console-ink">{id}</span>
                                    <button
                                        type="button"
                                        aria-label={`Remove skill ${id}`}
                                        onClick={() => onToggle(id)}
                                        className="rounded-full p-0.5 text-console-ink-3 transition hover:text-console-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                    >
                                        <X className="size-3" aria-hidden />
                                    </button>
                                </span>
                            );
                        })}
                        <input
                            ref={inputRef}
                            value={query}
                            disabled={disabled}
                            onChange={(e) => {
                                setQuery(e.target.value);
                                setOpen(true);
                                setTouched(true);
                            }}
                            onFocus={() => {
                                if (disabled) return;
                                if (skipOpenRef.current) {
                                    skipOpenRef.current = false;
                                    return;
                                }
                                setOpen(true);
                                setTouched(true);
                            }}
                            placeholder={disabled ? "Pick an entity first…" : "Search skills…"}
                            aria-label="Search skills"
                            aria-expanded={open}
                            data-testid="skill-search-input"
                            className="h-6 min-w-[120px] flex-1 bg-transparent text-sm text-console-ink outline-none placeholder:text-console-ink-4"
                        />
                    </div>
                </div>
                {!lower && !open && !disabled && loading && (
                    <p className="mt-2 font-app-body text-[12px] font-light text-console-ink-3">
                        Loading skills…
                    </p>
                )}
                {!disabled && open && (
                    <div className="mt-2 max-h-[300px] overflow-y-auto overflow-x-hidden rounded-[12px] bg-[var(--surface-canvas)] py-3 shadow-[0_12px_36px_rgba(0,0,0,0.18)]">
                        {visible.length === 0 && (
                            <p className="px-2.5 py-2.5 font-app-body text-[13px] font-normal text-console-ink">
                                Nothing matches “{query}”.
                            </p>
                        )}
                        <div className="px-1.5">
                        {visible.map(({ skill, plugin }) => {
                            const on = selected.has(skill.id);
                            const ok = servesEntity({ skill, plugin });
                            return (
                                <label
                                    key={skill.id}
                                    className={cn(
                                        "flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 transition-colors",
                                        ok
                                            ? "cursor-pointer hover:bg-[var(--surface-recessed)]"
                                            : "cursor-not-allowed",
                                        on && ok && "bg-[color-mix(in_srgb,var(--signal-positive)_8%,transparent)]",
                                    )}
                                >
                                    <input
                                        type="checkbox"
                                        checked={on}
                                        disabled={!ok}
                                        onChange={() => {
                                            if (!ok) return;
                                            onToggle(skill.id);
                                            // Pick-and-close, like the entity select:
                                            // the query goes with the pick, the bar's
                                            // input takes focus back without re-opening.
                                            setQuery("");
                                            setOpen(false);
                                            skipOpenRef.current = true;
                                            inputRef.current?.focus();
                                        }}
                                        data-testid={`skill-check-${skill.id}`}
                                        aria-label={`Skill ${skill.id}`}
                                        className={cn(
                                            "size-4 shrink-0 appearance-none rounded-full border border-[color:var(--hairline)] bg-[var(--surface-recessed)] transition-colors checked:border-[var(--signal-positive)] checked:bg-[var(--signal-positive)]",
                                            !ok && "opacity-30",
                                        )}
                                    />
                                    <span
                                        className={cn(
                                            "min-w-0 flex-1 truncate font-app-mono text-[12.5px]",
                                            ok ? "text-console-ink" : "text-console-ink-4",
                                        )}
                                    >
                                        {skill.id}
                                    </span>
                                    {/* The owning plugin rides the right edge; skills the entity can't use
                                        swap it for the caution chip. */}
                                    {ok ? (
                                        <span className="flex max-w-[45%] shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface-recessed)] py-1 pl-1 pr-2.5">
                                            <PluginAvatar plugin={plugin.id} size={24} />
                                            <span className="truncate font-app-body text-[11px] text-console-ink">{plugin.display_name}</span>
                                        </span>
                                    ) : (
                                        <span
                                            data-testid={`skill-unavailable-${skill.id}`}
                                            className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--signal-warning)_20%,transparent)] px-2 py-0.5 font-app-body text-[10.5px] font-medium tracking-[0.04em] uppercase text-[color-mix(in_srgb,var(--signal-warning)_55%,black)] dark:text-[color-mix(in_srgb,var(--signal-warning)_85%,white)]"
                                        >
                                            Not available for this entity
                                        </span>
                                    )}
                                </label>
                            );
                        })}
                        </div>
                    </div>
                )}
                {/* The picks now live inside the bar as chips. */}
            </div>
            {!disabled && touched && !loading && selected.size === 0 && (
                <p role="alert" className="font-app-body text-[12px] text-[var(--signal-negative-text)]">
                    Pick at least one skill for this run.
                </p>
            )}
        </div>
    );
}

/** Selected toggle: the New-agent pill with a green tick marking the choice. */
function ModeButton({ selected, onClick, children, testId }: { selected: boolean; onClick: () => void; children: ReactNode; testId?: string }) {
    return (
        <Button
            size="sm"
            variant={selected ? "default" : "outline"}
            className="px-4 font-light"
            aria-pressed={selected}
            onClick={onClick}
            data-testid={testId}
        >
            {selected && <Check className="size-3.5 text-[var(--signal-positive)]" aria-hidden />}
            {children}
        </Button>
    );
}

/** Form action bar: status readout left, actions right — the run button lives here. */
function RunFooter({
    status,
    resuming,
    canRun,
    hint,
    scheduled,
    runCount = 1,
    onRun,
    onReset,
    elapsedTime,
    analysisDuration,
    correlationId,
}: {
    status: StatusType;
    resuming: boolean;
    canRun: boolean;
    hint: string;
    scheduled: boolean;
    /** >1 = separate runs — the K is rendered big so the user sees the scale. */
    runCount?: number;
    onRun: () => void;
    onReset: () => void;
    elapsedTime: number;
    analysisDuration: string;
    correlationId: string;
}) {
    const action: CSSProperties = {
        width: "auto",
        height: "40px",
        padding: "0 24px",
        borderRadius: "9999px",
        boxShadow: "none",
        fontWeight: 400,
    };
    // The run button: blue (the app's --primary), fully rounded, greyed while disabled.
    const runAction: CSSProperties = {
        ...action,
        background: canRun ? "var(--primary)" : "var(--surface-recessed)",
        color: canRun ? "var(--primary-foreground)" : "var(--ink-tertiary)",
    };
    const ghost: CSSProperties = { height: "36px", borderRadius: "9999px", fontWeight: 300, border: "none", background: "transparent" };

    return (
        <Flex align="center" justify="space-between" gap={3} flexWrap="wrap" px={4} py={3} mt={2} minH="60px">
            <Flex align="center" gap={2} minW={0} flex={1}>
                {status === "EMPTY" && scheduled && runCount > 1 && (
                    <Text fontSize="11px" fontWeight={300} color="var(--signal-caution)">
                        Every time the schedule fires, each skill starts its own run — {runCount} runs, every time.
                    </Text>
                )}
                {status === "PENDING" && (
                    <>
                        <Spinner size="sm" borderWidth="2px" color="var(--accent-primary)" />
                        <Text fontSize="13px" fontWeight={300} color="var(--ink-primary)">
                            {resuming ? "Resuming" : "Running"}
                        </Text>
                        {elapsedTime > 0 && (
                            <Text fontSize="12px" fontWeight={300} color="var(--ink-tertiary)" fontVariantNumeric="tabular-nums" ml="auto">
                                {formatSeconds(elapsedTime)}
                            </Text>
                        )}
                    </>
                )}
                {status === "COMPLETED" && (
                    <>
                        <MdCheck size={16} color="var(--signal-positive)" />
                        <Text fontSize="13px" fontWeight={300} color="var(--ink-primary)">Complete</Text>
                        {analysisDuration && (
                            <Text fontSize="12px" fontWeight={300} color="var(--ink-tertiary)" ml="auto">{analysisDuration}</Text>
                        )}
                    </>
                )}
                {status === "ERROR" && (
                    <>
                        <MdClose size={16} color="var(--signal-negative)" />
                        <Text fontSize="13px" fontWeight={300} color="var(--signal-negative)">Failed</Text>
                    </>
                )}
            </Flex>
            <Flex align="center" gap={2} flexShrink={0}>
                {status === "EMPTY" && !resuming && !canRun && hint && (
                    <Text fontSize="11px" fontWeight={300} color="var(--ink-tertiary)" whiteSpace="nowrap">
                        {hint}
                    </Text>
                )}
                {status === "EMPTY" &&
                    (resuming ? (
                        <ResumingButton style={action}>
                            <Flex align="center" gap={2}>
                                <Spinner size="sm" borderWidth="2px" />
                                <Text fontSize="13px" fontWeight={300}>Resuming analysis…</Text>
                            </Flex>
                        </ResumingButton>
                    ) : (
                        <PrimaryButton onClick={onRun} disabled={!canRun} style={runAction}>
                            {runCount > 1
                                ? scheduled
                                    ? <><CalendarDays size={16} /> Create <span className="text-[18px] font-semibold leading-none">{runCount}</span> schedules</>
                                    : <><Play size={16} /> Start <span className="text-[18px] font-semibold leading-none">{runCount}</span> runs</>
                                : scheduled
                                    ? <><CalendarDays size={16} /> Create schedule</>
                                    : <><Play size={16} /> Start run</>}
                        </PrimaryButton>
                    ))}
                {status === "PENDING" && (
                    <SecondaryButton onClick={onReset} style={ghost}>Run another</SecondaryButton>
                )}
                {status === "COMPLETED" && (
                    <>
                        {correlationId && (
                            <Link to={`/runs/${correlationId}`} style={{ textDecoration: "none" }}>
                                <PrimaryButton style={action}>View report</PrimaryButton>
                            </Link>
                        )}
                        <SecondaryButton onClick={onReset} style={ghost}>Run again</SecondaryButton>
                    </>
                )}
                {status === "ERROR" && (
                    <>
                        {correlationId && (
                            <Link to={`/runs/${correlationId}`} style={{ textDecoration: "none" }}>
                                <SecondaryButton style={ghost}>View report</SecondaryButton>
                            </Link>
                        )}
                        <SecondaryButton onClick={onReset} style={ghost}>Try again</SecondaryButton>
                    </>
                )}
            </Flex>
        </Flex>
    );
}

/* ── New-run draft ────────────────────────────────────────────────────────
   The form asks for a lot — entity, skills, MCP servers, model, schedule —
   and none of it should be re-entered after a refresh or a trip around the
   app. The draft is read once on mount and written back a beat after every
   change. Only a blank form touches it: /analysis/:id loads a run's own
   settings and neither reads nor overwrites the draft. */
const DRAFT_KEY = "relativity:new-run-draft";

type NewRunDraft = {
    config: { source: string; share: string; shareName: string };
    pickedStock: { symbol: string; exchange?: string } | null;
    pickedGroup: GroupDetail | null;
    model: string;
    // maxSteps/maxTokens deliberately NOT persisted — a stale budget from an
    // old session silently ran runs at 15 rounds while the user believed the
    // 50 default applied (the 06:33 runs). Budget knobs start at the shipped
    // defaults every time; change them per run if you care.
    skills: string[];
    /** null = never chosen (fall back to the Settings → MCP defaults);
     *  [] = the user turned every server off. */
    mcp: string[] | null;
    runMode: RunMode;
    sched: {
        freq: ScheduleFreq;
        atTime: string;
        weekdays: number[];
        monthDay: number;
        cronExpr: string;
        everyN: number;
        everyUnit: "minutes" | "hours" | "days";
        at: DateTimeValue;
    };
};

/** The saved draft — null for a loaded run, a first visit, or a payload we
 *  can't read (an older shape, private mode, corrupt JSON). */
function readDraft(id?: string): Partial<NewRunDraft> | null {
    if (id) return null;
    try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as Partial<NewRunDraft>) : null;
    } catch {
        return null;
    }
}

export default function Analysis() {
    const { id } = useParams();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    // Re-read when the route gains/loses an id (the same component serves
    // /new-run and /analysis/:id).
    const draft = useMemo(() => readDraft(id), [id]);

    const [correlationId, setCorrelationId] = useState<string>(id || "");
    const [status, setStatus] = useState<StatusType>("EMPTY");
    const [loading, setLoading] = useState(false);
    const [analysisDuration, setAnalysisDuration] = useState<string>("");
    const [elapsedTime, setElapsedTime] = useState(0);
    const [steps, setSteps] = useState<RunStep[]>([]);

    const [startedAt, setStartedAt] = useState<number | undefined>(undefined);

    useEffect(() => {
        if (status === "PENDING") {
            const start = startedAt ?? Date.now();
            const tick = () => setElapsedTime(Math.max(0, Math.floor((Date.now() - start) / 1000)));
            tick();
            const interval = setInterval(tick, 1000);
            return () => clearInterval(interval);
        }
    }, [status, startedAt]);

    // CLI parity: the run page passes the same flags as
    // `cli.ts --real --symbol --model --max-steps --max-tokens`.
    // Market is fixed to SEC (the CLI's --source default); the persona comes
    // from the server's seeded default agent — the CLI has no --agent either.
    const [config, setConfig] = useState(draft?.config ?? {
        source: "SEC",
        share: "",
        shareName: "",
    });

    // Entity picker dropdown state + the picked stock row's display metadata.
    const [pickerOpen, setPickerOpen] = useState(false);
    const [pickedStock, setPickedStock] = useState<{ symbol: string; exchange?: string } | null>(draft?.pickedStock ?? null);

    const [model, setModel] = useState(draft?.model ?? "");
    const [availableModels, setAvailableModels] = useState<string[]>([]);
    const [modelError, setModelError] = useState<string | null>(null);
    const [maxSteps, setMaxSteps] = useState("50");
    const [maxTokens, setMaxTokens] = useState("5000000");
    // Available plugins — the skill picker searches every plugin's skills.
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    // A failed fetch must not look like "no plugins yet".
    const [pluginsError, setPluginsError] = useState(false);
    // …and neither must the empty state, before the first fetch lands.
    const [pluginsLoading, setPluginsLoading] = useState(true);
    // Skills of every plugin, keyed by plugin id — fetched once the list lands.
    const [pluginSkills, setPluginSkills] = useState<Record<string, SkillSummary[]>>({});
    // The run's skills, picked directly — the owning plugins follow the skills.
    const [selectedSkills, setSelectedSkills] = useState<Set<string>>(() => new Set(draft?.skills ?? []));
    // Separate runs: one run (or schedule) per selected skill instead of one
    // combined run — K parallel runs, more token usage.
    const [separateRuns, setSeparateRuns] = useState(false);
    // The picked entity — a stock (config.share = ticker) or a group
    // (config.share = taxonomy key). `pickedGroup` drives the badge, the
    // icon line and the industry-category skill filter; category is inferred.
    const [pickedGroup, setPickedGroup] = useState<GroupDetail | null>(draft?.pickedGroup ?? null);
    // The picked entity picks the category — a stock is equity, a sector or
    // industry is industry. Nothing picked yet → no category: the badge stays
    // empty and every skill is on offer (disabled ones marked, not hidden).
    const category: "equity" | "industry" | null = pickedGroup
        ? "industry"
        : config.share
          ? "equity"
          : null;

    // skill id → owning plugin: the picker shows it, the run payload derives from it.
    const skillOwner = useMemo(() => {
        const map = new Map<string, PluginSummary>();
        for (const p of plugins) for (const s of pluginSkills[p.id] ?? []) map.set(s.id, p);
        return map;
    }, [plugins, pluginSkills]);
    const allSkills = useMemo(
        () => plugins.flatMap((p) => (pluginSkills[p.id] ?? []).map((skill) => ({ skill, plugin: p }))),
        [plugins, pluginSkills],
    );
    const pluginIds = useMemo(
        () => [...new Set([...selectedSkills].map((id) => skillOwner.get(id)?.id).filter((id): id is string => !!id))],
        [selectedSkills, skillOwner],
    );
    // Every skill stays listed; SkillPicker greys the ones the picked entity
    // can't run instead of filtering them out of the menu.
    // Default MCP allowlist = every configured server enabled. The toggles UI
    // moved to Settings; the list still seeds what a scheduled run may use.
    const [mcpEnabled, setMcpEnabled] = useState<string[]>(() => draft?.mcp ?? []);
    // True once the server list has landed — until then an empty mcpEnabled
    // means "not asked yet", not "nothing on", so the draft isn't written yet.
    const mcpLoaded = useRef(false);

    const loadPlugins = useCallback(() => {
        setPluginsError(false);
        setPluginsLoading(true);
        PluginService.list()
            .then((list) => setPlugins(list))
            .catch(() => {
                setPlugins([]);
                setPluginsError(true);
            })
            .finally(() => setPluginsLoading(false));
    }, []);

    useEffect(() => {
        loadPlugins();
        PluginService.mcpSources()
            .then(({ servers }) => {
                mcpLoaded.current = true;
                // Settings → MCP decides the default; the toggles still change it
                // per run. A restored draft keeps the pick it already had.
                setMcpEnabled((prev) => (draft?.mcp ? prev : servers.filter((m) => m.enabled).map((m) => m.name)));
            })
            .catch(() => {});
    }, [loadPlugins, draft]);

    // Load every plugin's skill list (cached per id; failures cached as empty
    // so a down API can't retry-loop the effect).
    useEffect(() => {
        for (const p of plugins) {
            if (pluginSkills[p.id]) continue;
            PluginService.read(p.id)
                .then((d) => setPluginSkills((prev) => ({ ...prev, [p.id]: d.skills ?? [] })))
                .catch(() => setPluginSkills((prev) => ({ ...prev, [p.id]: [] })));
        }
    }, [plugins, pluginSkills]);

    const toggleSkill = useCallback((id: string) => {
        setSelectedSkills((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);
    // ?plugin=id preselects — the directory card's “+” shortcut: every skill
    // of that plugin, once its list has landed.
    const presetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("plugin");
        if (!preset || presetApplied.current) return;
        const skills = pluginSkills[preset];
        if (!skills) return;
        presetApplied.current = true;
        setSelectedSkills((prev) => new Set([...prev, ...skills.map((s) => s.id)]));
    }, [searchParams, pluginSkills]);

    /** The picked entity — a stock (config.share = ticker) or a group
     *  (config.share = taxonomy key). `pickedGroup` drives the badge, the
     *  icon line and the industry-category skill filter. */
    const pickEntity = useCallback(
        (pick: EntityPick) => {
            if (pick.kind === "group") {
                // Group details (constituents, path) fetch for the display line;
                // the run payload needs key/name/market — market lands with the fetch.
                setPickedGroup({ key: pick.key, name: pick.name } as GroupDetail);
                TaxonomyService.group(pick.key)
                    .then((g) => {
                        setPickedGroup(g);
                        setConfig((prev) => ({ ...prev, share: g.key, shareName: g.name, source: g.market }));
                    })
                    .catch(() => {});
                setPickedStock(null);
                setConfig((prev) => ({ ...prev, share: pick.key, shareName: pick.name }));
                return;
            }
            // Rows from /entities/search always carry the source (NSE/SEC).
            setPickedGroup(null);
            setPickedStock({ symbol: pick.symbol, exchange: pick.exchange });
            setConfig((prev) => ({
                ...prev,
                source: pick.source,
                share: pick.symbol || "",
                shareName: pick.name || pick.symbol || "",
            }));
        },
        [],
    );

    // ?group=<key> preselects a group — the group page's "Run analysis" button.
    const groupPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("group");
        if (!preset || groupPresetApplied.current) return;
        groupPresetApplied.current = true;
        TaxonomyService.group(preset)
            .then((g) => {
                setPickedGroup(g);
                setConfig((prev) => ({ ...prev, share: g.key, shareName: g.name, source: g.market }));
            })
            .catch(() => {});
    }, [searchParams]);

    // ?symbol=X&source=Y preselects a stock — the stock page's "new run" and
    // "new scheduled run" shortcuts. The URL wins over a saved draft's entity.
    const stockPresetApplied = useRef(false);
    useEffect(() => {
        const preset = searchParams.get("symbol");
        if (!preset || stockPresetApplied.current) return;
        stockPresetApplied.current = true;
        setPickedStock({ symbol: preset });
        setConfig((prev) => ({
            ...prev,
            share: preset,
            shareName: preset,
            source: (searchParams.get("source") || prev.source || "SEC").toUpperCase(),
        }));
    }, [searchParams]);

    // Category changed (stock ↔ group): drop skills whose plugin serves the
    // other category so a stale selection can't ride along. Before an entity is
    // picked there's no category to prune against — nothing gets dropped.
    // Once every plugin's skill list has landed, ids the directory no longer
    // knows (a deleted plugin, an old draft) go too — they would ride along into
    // the payload with no owning plugin to derive plugin_ids from.
    const skillsReady = plugins.length > 0 && plugins.every((p) => pluginSkills[p.id] !== undefined);
    useEffect(() => {
        if (!category && !skillsReady) return;
        setSelectedSkills((prev) => {
            const next = new Set([...prev].filter((id) => {
                const owner = skillOwner.get(id);
                if (category && owner?.agent_category && owner.agent_category !== category) return false;
                if (skillsReady && !owner) return false;
                return true;
            }));
            return next.size === prev.size ? prev : next;
        });
    }, [category, skillOwner, skillsReady]);

    // /models is already filtered by the user's added API keys.
    useEffect(() => {
        AnalysisService.getAvailableModels()
            .then((data: unknown) => {
                const fromKeys = Array.isArray(data) ? (data as string[]) : [];
                setAvailableModels([...new Set(["opencode/deepseek-v4.1-flash", ...fromKeys])]);
            })
            .catch(() => setAvailableModels(["opencode/deepseek-v4.1-flash"]));
    }, []);

    const checkModel = useCallback(async (modelId: string) => {
        setModelError(null);
        try {
            const result = await AnalysisService.validateModel(modelId);
            if (!result.valid) {
                setModelError(result.error || "Model validation failed.");
                return false;
            }
            return true;
        } catch (e: any) {
            setModelError(e.response?.data?.error || e.message || "Model validation failed.");
            return false;
        }
    }, []);

    useEffect(() => {
        if (id) {
            fetchAnalysisData(id);
        }
        // fetchAnalysisData is a stable useCallback; effect key is the route id.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    const [starting, setStarting] = useState(false);
    const [runError, setRunError] = useState<string | null>(null);
    // The single failure path: message AND status together, so the alert
    // (gated on both) always renders for every failed run.
    const failRun = useCallback((message: string) => {
        setRunError(message);
        setStatus("ERROR");
    }, []);
    // "New alert" on the workspace opens ?mode=alert — alert mode preselected.
    // The URL is the only thing that preselects scheduled: a stale draft's
    // mode must not hijack every later "New run" (stock-page shortcut bug).
    const [runMode, setRunMode] = useState<RunMode>(() =>
        searchParams.get("mode") === "alert" ? "scheduled" : "once",
    );
    // Schedule picker: friendly presets → ScheduleSpec. "trading" (weekdays
    // at 09:00) is the default — the median investor intent — and "Custom"
    // keeps the raw cron field for anyone who wants it. Everything below
    // comes back from the draft when there is one.
    const savedSched = draft?.sched;
    const [freq, setFreq] = useState<ScheduleFreq>(() =>
        savedSched?.freq && FREQ_IDS.has(savedSched.freq) ? savedSched.freq : "trading",
    );
    const [atTime, setAtTime] = useState(savedSched?.atTime ?? "09:00");
    const [weekdays, setWeekdays] = useState<number[]>(() => {
        const d = savedSched?.weekdays;
        const valid = Array.isArray(d) ? d.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6) : [];
        return valid.length ? valid : [1, 2, 3, 4, 5];
    });
    const [monthDay, setMonthDay] = useState(() => Math.min(31, Math.max(1, Number(savedSched?.monthDay) || 1)));
    const [cronExpr, setCronExpr] = useState(savedSched?.cronExpr ?? "0 9 * * *");
    const [everyN, setEveryN] = useState(() => Math.max(1, Number(savedSched?.everyN) || 15));
    const [everyUnit, setEveryUnit] = useState<"minutes" | "hours" | "days">(() =>
        savedSched?.everyUnit === "hours" || savedSched?.everyUnit === "days" ? savedSched.everyUnit : "minutes",
    );
    // A "Once" date is only useful ahead of us: keep a saved future date,
    // otherwise today.
    const [scheduleAt, setScheduleAt] = useState<DateTimeValue>(() => {
        const today = toDateKey(new Date());
        const at = savedSched?.at;
        return { date: at?.date && at.date >= today ? at.date : today, time: at?.time ?? "09:00" };
    });
    /** Which spec shape the picked preset builds. */
    const scheduleKind: ScheduleKind = freq === "every" ? "every" : freq === "once" ? "at" : "cron";

    /** Keep the draft in step with the form. The payload is rebuilt into a ref
     *  on every render so one debounced write covers every field (a long
     *  dependency list would only invite a missed one), and a loaded run
     *  nulls the ref so it never overwrites the draft. */
    const draftRef = useRef<NewRunDraft | null>(null);
    draftRef.current = id
        ? null
        : {
              config,
              pickedStock,
              // constituents can be hundreds of rows and nothing here reads them.
              pickedGroup: pickedGroup ? { ...pickedGroup, constituents: [] } : null,
              model,
              skills: [...selectedSkills],
              // Until the server list lands an empty list means "not asked yet".
              mcp: mcpLoaded.current ? mcpEnabled : null,
              runMode,
              sched: { freq, atTime, weekdays, monthDay, cronExpr, everyN, everyUnit, at: scheduleAt },
          };
    useEffect(() => {
        const payload = draftRef.current;
        if (!payload) return;
        const t = setTimeout(() => {
            try {
                localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
            } catch {
                // Private mode or a full quota: the draft is a convenience,
                // never a reason for the form to fail.
            }
        }, 250);
        return () => clearTimeout(t);
    });

    /** The picker's current selection as the engine's schedule shape. Presets
     *  compile into the cron expression the raw field would have written. */
    const scheduleFromForm = (): ScheduleSpec => {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (freq === "every") {
            const unitMs = everyUnit === "minutes" ? 60_000 : everyUnit === "hours" ? 3_600_000 : 86_400_000;
            return { kind: "every", intervalMs: Math.max(1, Number(everyN) || 1) * unitMs };
        }
        if (freq === "once") {
            return { kind: "at", atMs: +new Date(`${scheduleAt.date}T${scheduleAt.time}`) };
        }
        if (freq === "cron") {
            return { kind: "cron", expression: cronExpr.trim() || "0 9 * * *", timezone: tz };
        }
        const [hh, mm] = atTime.split(":");
        const h = Math.min(23, Math.max(0, Number(hh) || 0));
        const m = Math.min(59, Math.max(0, Number(mm) || 0));
        const day = Math.min(31, Math.max(1, Number(monthDay) || 1));
        const days = [...weekdays].sort((a, b) => a - b).join(",") || "1";
        const expression =
            freq === "trading"
                ? `${m} ${h} * * 1-5`
                : freq === "daily"
                  ? `${m} ${h} * * *`
                  : freq === "weekly"
                    ? `${m} ${h} * * ${days}`
                    : `${m} ${h} ${day} * *`;
        return { kind: "cron", expression, timezone: tz };
    };

    // ── Scheduled Agents: the cron jobs (with CRUD) + what's running now ───
    const [jobs, setJobs] = useState<CronJobRow[]>([]);
    const [jobToDelete, setJobToDelete] = useState<CronJobRow | null>(null);
    const loadJobs = useCallback(() => {
        AnalysisService.listCronJobs().then((r) => { if (Array.isArray(r)) setJobs(r); }).catch(() => {});
    }, []);

    useEffect(() => {
        loadJobs();
        // Every create/delete/enable pokes this event — the list never goes stale.
        window.addEventListener("cron-jobs-changed", loadJobs);
        return () => window.removeEventListener("cron-jobs-changed", loadJobs);
    }, [loadJobs]);

    /** The job whose pause / run-now is in flight — its card shows the
     *  spinner and both of its buttons go disabled. */
    const [busyId, setBusyId] = useState<string | null>(null);

    const toggleJob = async (job: CronJobRow) => {
        setBusyId(job.id);
        try {
            await AnalysisService.setCronJobEnabled(job.id, !job.enabled);
        } catch {
            toaster.create({ title: "Couldn't update the schedule", type: "error" });
        } finally {
            setBusyId(null);
        }
    };

    /** Run Now: the manual trigger (cron.run) — dispatched through the engine
     *  so it lands in the job's history like a scheduled fire. */
    const runNow = async (job: CronJobRow) => {
        setBusyId(job.id);
        try {
            await AnalysisService.runCronJob(job.id);
            const name = job.payload.kind === "agentTurn" ? job.payload.share_name || job.payload.symbol : job.payload.command;
            toaster.create({ title: "Run started", description: name, type: "success" });
        } catch (error) {
            toaster.create({
                title: "Couldn't run it now",
                description:
                    (error as { response?: { data?: { error?: string } } })?.response?.data?.error ||
                    (error as Error)?.message,
                type: "error",
            });
        } finally {
            setBusyId(null);
        }
    };

    // Runs — every row (a schedule's last-run verdict needs them), polled fast
    // while something runs and lazily otherwise.
    const [runRows, setRunRows] = useState<ActiveRunRow[]>([]);
    useEffect(() => {
        let alive = true;
        let timer: ReturnType<typeof setTimeout>;
        const tick = async () => {
            try {
                const rows = await AnalysisService.listAnalyses();
                if (!alive) return;
                const all: ActiveRunRow[] = Array.isArray(rows) ? rows : [];
                setRunRows(all);
                const active = all.filter((r) => (r.status || "").toUpperCase() === "RUNNING");
                timer = setTimeout(tick, active.length ? 5000 : 30_000);
            } catch {
                if (alive) timer = setTimeout(tick, 15_000);
            }
        };
        void tick();
        return () => { alive = false; clearTimeout(timer); };
    }, []);

    // "now" for the relative labels: re-render every 30s so "in 5m" stays true.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(t);
    }, []);

    const runAnalysis = async () => {
        if (starting || status !== "EMPTY") return;
        if (!config.share || !pluginIds.length) return;

        setStarting(true);
        setRunError(null);
        try {
            const isValid = await checkModel(model.trim());
            if (!isValid) return;

            // Separate runs: K simultaneous runs, one per selected skill —
            // each loads only the plugins that own its skill. One failure
            // doesn't sink the rest; land on the ongoing list either way.
            if (separateRuns && selectedSkillIds.length > 1) {
                const results = await Promise.allSettled(
                    selectedSkillIds.map((skillId) => {
                        const owner = skillOwner.get(skillId);
                        return AnalysisService.runAnalysis({
                            share_name: config.shareName || config.share,
                            symbol: config.share,
                            model: model.trim(),
                            source: config.source,
                            plugin_ids: owner ? [owner.id] : pluginIds,
                            skills: [skillId],
                            mcp_enabled: mcpEnabled,
                            max_steps: maxSteps ? Number(maxSteps) : undefined,
                            max_tokens: maxTokens ? Number(maxTokens) : undefined,
                        });
                    }),
                );
                const started = results.filter((r) => r.status === "fulfilled" && r.value?.id).length;
                if (!started) {
                    failRun("None of the runs could be started. Check your selection and try again.");
                } else {
                    const failed = results.length - started;
                    if (failed)
                        toaster.create({
                            title: `${failed} of ${results.length} runs failed to start`,
                            type: "error",
                        });
                    navigate("/runs?ongoing=1");
                }
                return;
            }

            const result = await AnalysisService.runAnalysis({
                share_name: config.shareName || config.share,
                symbol: config.share,
                model: model.trim(),
                source: config.source,
                plugin_ids: pluginIds,
                skills: selectedSkillIds,
                mcp_enabled: mcpEnabled,
                max_steps: maxSteps ? Number(maxSteps) : undefined,
                max_tokens: maxTokens ? Number(maxTokens) : undefined,
            });

            if (result?.id) {
                navigate(`/runs/${result.id}`);
            } else {
                failRun(result?.errors?.join("; ") || "The run could not be started — no run id was returned.");
            }
        } catch (error: any) {
            console.error("Run analysis error:", error);
            failRun(errorCopy(error, "The run could not be started. Check your selection and try again."));
        } finally {
            setStarting(false);
        }
    };

    const createSchedule = async () => {
        if (starting || status !== "EMPTY" || !config.share || !pluginIds.length) return;

        setStarting(true);
        setRunError(null);
        try {
            const schedule = scheduleFromForm();

            // Separate runs: K schedules, one per selected skill — every
            // trigger fires K independent runs from now on.
            if (separateRuns && selectedSkillIds.length > 1) {
                const results = await Promise.allSettled(
                    selectedSkillIds.map((skillId) => {
                        const owner = skillOwner.get(skillId);
                        return AnalysisService.createCronJob({
                            schedule,
                            payload: {
                                kind: "agentTurn",
                                symbol: config.share,
                                share_name: config.shareName || config.share,
                                source: config.source,
                                plugin_ids: owner ? [owner.id] : pluginIds,
                                skills: [skillId],
                                model: model.trim() || undefined,
                                max_steps: maxSteps ? Number(maxSteps) : undefined,
                                max_tokens: maxTokens ? Number(maxTokens) : undefined,
                                mcp_enabled: mcpEnabled,
                            },
                        });
                    }),
                );
                const created = results.filter((r) => r.status === "fulfilled").length;
                if (!created) {
                    const reason = results.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
                    toaster.create({
                        title: "Couldn't set the schedules",
                        description: errorCopy(reason, "The schedules could not be created."),
                        type: "error",
                    });
                } else {
                    toaster.create({
                        title:
                            created === results.length
                                ? "Schedules created"
                                : `${created} of ${results.length} schedules created`,
                        description: `${config.shareName || config.share} · ${scheduleLabel(schedule)} · every trigger starts one run per skill`,
                        type: "success",
                    });
                    // Clear the skills so the button disables — a second click
                    // can't silently create duplicate schedules.
                    setSelectedSkills(new Set());
                }
                return;
            }

            await AnalysisService.createCronJob({
                schedule,
                payload: {
                    kind: "agentTurn",
                    symbol: config.share,
                    share_name: config.shareName || config.share,
                    source: config.source,
                    plugin_ids: pluginIds,
                    skills: selectedSkillIds,
                    model: model.trim() || undefined,
                    max_steps: maxSteps ? Number(maxSteps) : undefined,
                    max_tokens: maxTokens ? Number(maxTokens) : undefined,
                    mcp_enabled: mcpEnabled,
                },
            });
            toaster.create({
                title: "Schedule created",
                description: `${config.shareName || config.share} · ${scheduleLabel(schedule)}`,
                type: "success",
            });
            // Clear the skills so the button disables — a second click
            // can't silently create a duplicate schedule.
            setSelectedSkills(new Set());
        } catch (error) {
            console.error("Schedule error:", error);
            toaster.create({
                title: "Couldn't set the schedule",
                description: errorCopy(error, "The schedule could not be created."),
                type: "error",
            });
        } finally {
            setStarting(false);
        }
    };

    const fetchAnalysisData = useCallback(async (analysisId: string) => {
        try {
            setLoading(true);
            const data = await AnalysisService.readAnalysis(analysisId);
            if (data) {
                const exchangeSrc = !data.exchange ? "SEC"
                    : data.exchange.toUpperCase().includes("NSE") ? "NSE" : "SEC";
                setConfig(prev => ({
                    ...prev,
                    share: data.symbol || data.share || prev.share,
                    shareName: data.share_name || prev.shareName,
                    source: exchangeSrc,
                }));

                setCorrelationId(analysisId);

                if (Array.isArray(data.steps)) setSteps(data.steps);
                const runStart = data.started_at || data.created_at;
                if (runStart) setStartedAt(+new Date(runStart));

                const s = (data.status || "").toLowerCase();
                if (s === "complete" || s === "completed" || s === "error" || s === "failed" || s === "success" || s === "budget_exhausted") {
                    const isComplete = s === "complete" || s === "completed" || s === "success";
                    if (isComplete) setStatus("COMPLETED");
                    else failRun(data.error || `The run ended with status “${data.status}”.`);
                    if (data.duration != null) {
                        const d = data.duration;
                        setAnalysisDuration(d >= 60 ? `${Math.floor(d / 60)}m ${Math.floor(d % 60)}s` : `${d.toFixed(1)}s`);
                    }
                } else {
                    setStatus("PENDING");
                }

                if (data.model) setModel(data.model);
            }
        } catch (error: any) {
            const code = error?.response?.status;
            failRun(code
                ? `Couldn't load the run — the server responded ${code}.`
                : "Couldn't load the run — the server could not be reached.");
        } finally {
            setLoading(false);
        }
    }, []);

    const pollRetriesRef = useRef(0);
    useEffect(() => {
        if (status === "PENDING" && correlationId) {
            pollRetriesRef.current = 0;
            const interval = setInterval(async () => {
                try {
                    const data = await AnalysisService.readAnalysis(correlationId);
                    if (data) {
                        if (Array.isArray(data.steps)) setSteps(data.steps);
                        const s = (data.status || "").toLowerCase();
                        if (s === "complete" || s === "completed" || s === "error" || s === "failed" || s === "success" || s === "budget_exhausted") {
                            const isComplete = s === "complete" || s === "completed" || s === "success";
                            if (isComplete) setStatus("COMPLETED");
                            else failRun(data.error || `The run ended with status “${data.status}”.`);
                            if (data.duration != null) {
                                const d = data.duration;
                                setAnalysisDuration(d >= 60 ? `${Math.floor(d / 60)}m ${Math.floor(d % 60)}s` : `${d.toFixed(1)}s`);
                            }
                            clearInterval(interval);
                            if (isComplete) navigate(`/runs/${correlationId}`);
                            return;
                        }
                    }
                } catch {
                    // One failed status poll just retries in 2s; the 20-minute
                    // ceiling below is the path that reports failure loudly.
                }
                pollRetriesRef.current += 1;
                if (pollRetriesRef.current >= MAX_POLL_RETRIES) {
                    clearInterval(interval);
                    failRun("Status checks timed out after 20 minutes — the run may still be going. Reload the page to check on it.");
                }
            }, 2000);
            return () => {
                clearInterval(interval);
                pollRetriesRef.current = 0;
            };
        }
    }, [status, correlationId, navigate]);

    const isConfigComplete = config.share !== "" && !!model.trim();
    const selectedSkillIds = [...selectedSkills];
    const skillsLoading = plugins.some((p) => pluginSkills[p.id] === undefined);
    const canRunAnalysis =
        isConfigComplete &&
        selectedSkillIds.length > 0 &&
        !skillsLoading &&
        (runMode === "once" ||
            (scheduleKind === "at"
                ? !!scheduleAt.date && !!scheduleAt.time
                : scheduleKind === "every"
                  ? Number(everyN) >= 1
                  : freq !== "cron" || cronExpr.trim().length > 0));
    // One line naming what's still missing while the run button is disabled.
    const runHint = canRunAnalysis
        ? ""
        : !config.share
            ? "Pick a company, sector or industry first"
            : !model.trim()
                ? "Choose a model"
                : skillsLoading
                    ? "Loading skills…"
                    : "Choose at least one skill";

    return (
        <Box
            bg="var(--surface-canvas)"
            minH="100vh"
            fontFamily="var(--font-body)"
        >
            {starting && (
                <Box
                    position="fixed"
                    inset="0"
                    zIndex={50}
                    bg="var(--surface-canvas)"
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    opacity={0.92}
                >
                    <Flex direction="column" align="center" gap={3}>
                        <Spinner size="lg" borderWidth="2px" color="var(--accent-primary)" />
                        <Text fontSize="13px" fontFamily="var(--font-body)" color="var(--ink-secondary)">
                            {runMode === "scheduled" ? "Creating schedule…" : "Running analysis…"}
                        </Text>
                    </Flex>
                </Box>
            )}
            <Box py={{ base: 4, md: 6 }}>
                {/* Two columns: this month's schedule on the left, the form on
                    the right at 70%. `order` swaps them only at lg — stacked
                    (below lg) the form still comes first in reading order. */}
                <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
                <div className="order-2 min-w-0 flex-1 lg:w-[70%] lg:flex-none lg:shrink-0">
                <AnimatePresence initial={false}>
                    {status === "ERROR" && runError && (
                        <Box
                            as={motion.div}
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: dur.base, ease }}
                            overflow="hidden"
                            mb={4}
                        >
                            <Alert variant="destructive">
                                <AlertTitle>Run error</AlertTitle>
                                <AlertDescription>{runError}</AlertDescription>
                            </Alert>
                        </Box>
                    )}
                </AnimatePresence>

                {/* One flat form in the home card's shell: quiet sections,
                    action bar — spacing only, no rules. */}
                <Box className={CARD_CLS}>

                    {/* First section sits flush with the card's top edge: it has
                        no heading, so it needs none of FormSection's top pad. */}
                    <>
                        <FormRow label="Mode">
                            {/* Two option cards, not chips: Scheduled carries the
                                recommendation — recurring runs are the point. */}
                            <div className="grid gap-2 sm:grid-cols-2">
                                {([
                                    { id: "once", title: "Single run", icon: Play, accent: "var(--signal-live)", recommended: false },
                                    { id: "scheduled", title: "Scheduled run", icon: Clock, accent: "var(--signal-caution)", recommended: true },
                                ] as const).map((m) => {
                                    const Icon = m.icon;
                                    const selected = runMode === m.id;
                                    return (
                                        <button
                                            key={m.id}
                                            type="button"
                                            aria-pressed={selected}
                                            onClick={() => setRunMode(m.id)}
                                            data-testid={m.id === "scheduled" ? "mode-alert" : undefined}
                                            className={cn(
                                                "cursor-pointer rounded-[8px] border px-3 py-2.5 text-left transition-colors",
                                                !selected && "hover:[background-color:var(--surface-raised-hover)]",
                                            )}
                                            style={{
                                                borderColor: selected ? m.accent : "var(--hairline)",
                                                backgroundColor: selected
                                                    ? `color-mix(in srgb, ${m.accent} 12%, transparent)`
                                                    : undefined,
                                            }}
                                        >
                                            <span className="flex items-center gap-2">
                                                <Icon size={15} style={{ color: selected ? m.accent : "var(--ink-primary)" }} aria-hidden />
                                                <span className="text-[14px] font-normal text-[var(--ink-primary)]">{m.title}</span>
                                                {m.recommended && (
                                                    <span
                                                        className="rounded-full px-1.5 py-0.5 text-[10px] font-normal"
                                                        style={{
                                                            color: "var(--signal-caution-text)",
                                                            background: "color-mix(in srgb, var(--signal-caution) 16%, transparent)",
                                                        }}
                                                    >
                                                        Recommended
                                                    </span>
                                                )}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </FormRow>
                        {runMode === "scheduled" && (
                            <FormRow label="Schedule">
                                {/* Presets first — what an investor means, not
                                    how cron reads. Every preset stores the same
                                    cron the raw field would have written. */}
                                <div className="flex flex-wrap gap-1.5">
                                    {SCHEDULE_FREQS.map((f) => (
                                        <ModeButton
                                            key={f.id}
                                            selected={freq === f.id}
                                            onClick={() => setFreq(f.id)}
                                            testId={f.id === "cron" ? "run-schedule-kind" : undefined}
                                        >
                                            {f.label}
                                        </ModeButton>
                                    ))}
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                    {(freq === "trading" || freq === "daily" || freq === "weekly" || freq === "monthly") && (
                                        <>
                                            <div className="w-32 shrink-0">
                                                <input
                                                    type="time"
                                                    value={atTime}
                                                    onChange={(e) => setAtTime(e.target.value)}
                                                    aria-label="Time of day"
                                                    data-testid="run-schedule-time"
                                                    className={FIELD_INPUT}
                                                />
                                            </div>
                                            {freq === "weekly" && (
                                                <div className="flex flex-wrap gap-1">
                                                    {WEEKDAY_CHIPS.map((d) => (
                                                        <button
                                                            key={d.i}
                                                            type="button"
                                                            aria-pressed={weekdays.includes(d.i)}
                                                            onClick={() =>
                                                                setWeekdays((prev) =>
                                                                    prev.includes(d.i)
                                                                        ? prev.length > 1
                                                                            ? prev.filter((w) => w !== d.i)
                                                                            : prev
                                                                        : [...prev, d.i],
                                                                )
                                                            }
                                                            className={cn(
                                                                "cursor-pointer rounded-[6px] border px-2 py-1 font-app-body text-[12px] font-normal transition-colors",
                                                                weekdays.includes(d.i)
                                                                    ? "border-[var(--hairline)] bg-[var(--surface-raised)] text-[var(--ink-primary)]"
                                                                    : "border-transparent text-[var(--ink-primary)] hover:[background-color:var(--surface-raised-hover)]",
                                                            )}
                                                        >
                                                            {d.l}
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                            {freq === "monthly" && (
                                                <div className="w-20 shrink-0">
                                                    <input
                                                        type="number"
                                                        min={1}
                                                        max={31}
                                                        value={monthDay}
                                                        onChange={(e) => setMonthDay(Number(e.target.value))}
                                                        aria-label="Day of month"
                                                        data-testid="run-month-day"
                                                        className={FIELD_INPUT}
                                                    />
                                                </div>
                                            )}
                                        </>
                                    )}
                                    {freq === "once" && <DateTimePicker value={scheduleAt} onChange={setScheduleAt} />}
                                    {freq === "every" && (
                                        <div className="flex gap-2">
                                            <div className="w-24 shrink-0">
                                                <input
                                                    type="number"
                                                    min={1}
                                                    value={everyN}
                                                    onChange={(e) => setEveryN(Number(e.target.value))}
                                                    aria-label="Interval amount"
                                                    data-testid="run-every-n"
                                                    className={FIELD_INPUT}
                                                />
                                            </div>
                                            <div className="relative w-36 shrink-0">
                                                <select
                                                    value={everyUnit}
                                                    onChange={(e) => setEveryUnit(e.target.value as "minutes" | "hours" | "days")}
                                                    aria-label="Interval unit"
                                                    data-testid="run-every-unit"
                                                    className={SELECT_CLS}
                                                >
                                                    <option value="minutes">minutes</option>
                                                    <option value="hours">hours</option>
                                                    <option value="days">days</option>
                                                </select>
                                                <ChevronDown
                                                    className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-[var(--ink-tertiary)]"
                                                    aria-hidden
                                                />
                                            </div>
                                        </div>
                                    )}
                                    {freq === "cron" && (
                                        <input
                                            value={cronExpr}
                                            onChange={(e) => setCronExpr(e.target.value)}
                                            placeholder="0 9 * * * — min hour day month weekday"
                                            aria-label="Cron expression"
                                            data-testid="run-cron-expression"
                                            className={FIELD_INPUT}
                                        />
                                    )}
                                </div>

                                {/* Plain-English preview — the same label the
                                    footer and the calendar already show. */}
                                <div className="font-app-body text-[12px] font-normal text-[var(--ink-primary)]">
                                    {scheduleLabel(scheduleFromForm())}
                                </div>
                            </FormRow>
                        )}
                    </>

                    <FormSection>
                        {/* Category is inferred from the picked entity — no select.
                            A stock runs equity, a sector or industry runs
                            industry; before any pick the badge has nothing to
                            say. */}
                        <FormRow>
                            <div>
                                <div className="mb-1.5 flex items-center justify-between">
                                    <FieldLabel>
                                        <span className="flex items-center gap-0.5">
                                            Entity
                                            <Asterisk size={12} strokeWidth={2.5} className="text-[var(--signal-negative)]" aria-label="Required" />
                                        </span>
                                    </FieldLabel>
                                </div>
                                {/* Picker + picked entity: the selection lives
                                    inside the bar (select vibe) — clicking it
                                    re-opens the picker to change. */}
                                <>
                                    <EntitySearch
                                        open={pickerOpen}
                                        onOpenChange={setPickerOpen}
                                        onPick={pickEntity}
                                        placeholder={config.share ? "Change company, sector or industry…" : "Search company, sector, industry…"}
                                        showTabs={false}
                                        picked={
                                            config.share ? (
                                                <span className="flex min-w-0 items-center gap-2">
                                                    {pickedGroup ? (
                                                        <GroupMark level={pickedGroup.level} market={pickedGroup.market} size={16} variant="compact" />
                                                    ) : (
                                                        <TickerLogo symbol={pickedStock?.symbol || config.share} size={16} />
                                                    )}
                                                    <span className="truncate font-[family-name:var(--font-body)] text-[14px] font-normal text-[var(--ink-primary)]">
                                                        {config.shareName || config.share}
                                                    </span>
                                                </span>
                                            ) : undefined
                                        }
                                    />
                                </>
                            </div>
                        </FormRow>
                    </FormSection>

                    <FormSection>
                        {/* Skills — one searchable list across every plugin; the
                            owning plugin rides along on the right of each row. */}
                        <FormRow
                            label={
                                // The live pick count rides next to the label;
                                // separate-runs sits on the right end of the line.
                                <span className="flex w-full items-center justify-between gap-2">
                                    <span className="flex items-center gap-2">
                                        Skills
                                        <span
                                            aria-label={`${selectedSkills.size} skills selected`}
                                            className="inline-flex size-[18px] items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--gh-blue)_14%,transparent)] font-app-body text-[10px] font-light text-[var(--gh-blue)]"
                                        >
                                            {selectedSkills.size}
                                        </span>
                                    </span>
                                    {selectedSkills.size > 0 && (
                                        <label className="flex cursor-pointer select-none items-center gap-2">
                                            <input
                                                type="checkbox"
                                                className="size-3.5 accent-[var(--gh-blue)]"
                                                checked={separateRuns}
                                                onChange={(e) => setSeparateRuns(e.target.checked)}
                                                data-testid="separate-runs"
                                            />
                                            <span className="font-app-body text-[13px] font-normal text-console-ink">Separate runs</span>
                                            {/* Hover/focus describe — preventDefault keeps the
                                                info icon from toggling the checkbox. Right-anchored
                                                popup so it can't spill past the card edge. */}
                                            <span className="group/info relative inline-flex" onClick={(e) => e.preventDefault()}>
                                                <Info
                                                    className="size-3.5 cursor-help text-console-ink-3"
                                                    aria-label="About separate runs"
                                                    aria-describedby="separate-runs-desc"
                                                    tabIndex={0}
                                                />
                                                <span
                                                    id="separate-runs-desc"
                                                    role="tooltip"
                                                    className="pointer-events-none invisible absolute right-0 top-full z-40 mt-1.5 w-56 rounded-[4px] border border-[var(--hairline)] bg-[var(--surface-canvas)] px-2 py-1 font-app-body text-xs font-normal text-[var(--ink-primary)] opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.12)] transition-all duration-150 group-hover/info:visible group-hover/info:opacity-100 group-focus-within/info:visible group-focus-within/info:opacity-100"
                                                >
                                                    Selecting this will start a separate run for each skill you've selected.
                                                </span>
                                            </span>
                                        </label>
                                    )}
                                </span>
                            }
                        >
                            <SkillPicker
                                skills={allSkills}
                                category={category}
                                disabled={!config.share}
                                loading={pluginsLoading || skillsLoading}
                                error={pluginsError}
                                onRetry={loadPlugins}
                                selected={selectedSkills}
                                onToggle={toggleSkill}
                            />
                            {separateRuns && (
                                <p className="ml-auto flex w-fit items-center gap-1.5 font-app-body text-[12px] font-normal text-[var(--signal-caution)]">
                                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                                    This will cause more token usage than usual.
                                </p>
                            )}
                        </FormRow>
                    </FormSection>

                    <FormSection>
                        <FormRow
                            label={
                                <span className="flex items-center gap-2">
                                    Model
                                    <Link
                                        to="/settings"
                                        data-testid="add-models-link"
                                        className="inline-flex items-center gap-1 font-app-body text-[11px] font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                    >
                                        Add models
                                        <SquareArrowOutUpRight className="size-3" aria-hidden />
                                    </Link>
                                </span>
                            }
                        >
                            <div className="flex items-center gap-3">
                            <div className="min-w-0 flex-1" data-testid="run-model">
                                <MenuDropdown
                                    value={model}
                                    placeholder="Select model…"
                                    logo={model ? <ModelLogo model={model} size={16} /> : undefined}
                                >
                                    {(close) => availableModels.map((m) => (
                                        <DropdownItem
                                            key={m}
                                            label={m}
                                            sub={providerDisplayName(m)}
                                            logo={<ModelLogo model={m} size={16} />}
                                            selected={m === model}
                                            onClick={() => {
                                                setModel(m);
                                                setModelError(null);
                                                close();
                                            }}
                                        />
                                    ))}
                                </MenuDropdown>
                            </div>
                            </div>
                            {modelError && (
                                <Text fontSize="11px" fontWeight={400} fontFamily="var(--font-body)" color="var(--signal-negative)">
                                    {modelError}
                                </Text>
                            )}
                        </FormRow>

                        <FormRow>
                            {/* The two limits are peers — one line, two boxes.
                                Text inputs with numeric keypad: number inputs
                                can't render the US-thousand separators. Digits
                                only in state; commas are display sugar.
                                "Steps" means model rounds (one turn of the LLM,
                                which may fire several tool calls) — labeled
                                honestly because the engine enforces rounds. */}
                            <div className="grid gap-3 sm:grid-cols-2">
                                <div>
                                    <FieldLabel>Max model rounds</FieldLabel>
                                    <Input
                                        type="text"
                                        inputMode="numeric"
                                        value={maxSteps ? Number(maxSteps).toLocaleString("en-US") : ""}
                                        onChange={(e) => setMaxSteps(e.target.value.replace(/\D/g, ""))}
                                        placeholder="50"
                                        aria-label="Max steps"
                                        data-testid="run-max-steps"
                                        className={FIELD_INPUT}
                                    />
                                    <Text fontSize="11px" color="var(--ink-tertiary)" mt={1}>
                                        One round = one model turn (it may call several tools). The last ~3 are reserved for writing.
                                    </Text>
                                </div>
                                <div>
                                    <FieldLabel>Max tokens</FieldLabel>
                                    <Input
                                        type="text"
                                        inputMode="numeric"
                                        value={maxTokens ? Number(maxTokens).toLocaleString("en-US") : ""}
                                        onChange={(e) => setMaxTokens(e.target.value.replace(/\D/g, ""))}
                                        placeholder="5,000,000"
                                        aria-label="Max tokens"
                                        data-testid="run-max-tokens"
                                        className={FIELD_INPUT}
                                    />
                                    <Text fontSize="11px" color="var(--ink-tertiary)" mt={1}>
                                        Input + output. When spent, the run switches to writing the report.
                                    </Text>
                                </div>
                            </div>
                        </FormRow>
                    </FormSection>

                    {/* Built-in web search: free lanes are DuckDuckGo (search)
                        + Jina Reader (page reading); a Tavily key in Settings
                        upgrades both. The MCP toggles live in Settings now.
                        Header is two-sided: title + the Settings shortcut on
                        the left, the search lanes + Add Tavily on the right. */}
                    <FormSection>
                        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-4">
                            <div>
                                <h2 className="m-0 font-app-body text-[20px] leading-none font-light tracking-tight text-console-ink">
                                    Agent tools
                                </h2>
                                <Link
                                    to="/settings"
                                    data-testid="add-tools-link"
                                    className="mt-2 inline-flex items-center gap-1 font-app-body text-[11px] font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                >
                                    Add tools
                                    <SquareArrowOutUpRight className="size-3" aria-hidden />
                                </Link>
                            </div>
                            <div className="flex flex-col items-start sm:items-end">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <Info className="size-3.5 shrink-0 text-console-ink-3" aria-hidden />
                                    <span className="font-app-body text-[12px] font-normal text-console-ink-3">default web search uses</span>
                                    <img
                                        src={MCP_LOGOS.duckduckgo}
                                        alt="DuckDuckGo"
                                        title="DuckDuckGo"
                                        className="h-6 w-auto shrink-0 object-contain"
                                    />
                                    <span className="font-app-body text-[12px] font-normal text-console-ink-3">&amp;</span>
                                    <img
                                        src={MCP_LOGOS.jina}
                                        alt="Jina AI"
                                        title="Jina AI"
                                        className="h-6 w-auto shrink-0 object-contain"
                                    />
                                </div>
                                <Link
                                    to="/settings"
                                    className="mt-1 inline-flex items-center gap-1 font-app-body text-[11px] font-normal text-[var(--gh-blue)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-console-accent/40"
                                >
                                    Add Tavily
                                    <SquareArrowOutUpRight className="size-3" aria-hidden />
                                </Link>
                            </div>
                        </div>
                    </FormSection>

                    <RunFooter
                        status={status}
                        resuming={!!id && status === "EMPTY"}
                        canRun={canRunAnalysis && !starting}
                        hint={runHint}
                        scheduled={runMode === "scheduled"}
                        runCount={separateRuns && selectedSkillIds.length > 1 ? selectedSkillIds.length : 1}
                        onRun={runMode === "scheduled" ? createSchedule : runAnalysis}
                        onReset={() => {
                            navigate("/new-run");
                            setStatus("EMPTY");
                            setRunError(null);
                            setSteps([]);
                        }}
                        elapsedTime={elapsedTime}
                        analysisDuration={analysisDuration}
                        correlationId={correlationId}
                    />
                </Box>

                <AnimatePresence mode="wait" initial={false}>
                    {status === "PENDING" && correlationId && (
                        <Box
                            key="progress"
                            as={motion.div}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: dur.base, ease }}
                            overflow="hidden"
                            mt={5}
                        >
                            <Flex justify="space-between" align="center" mb={4}>
                                <Flex align="center" gap={2.5}>
                                    <Spinner size="sm" borderWidth="2px" color="var(--accent-primary)" />
                                    <Text fontSize="13px" fontFamily="var(--font-body)" fontWeight={400} color="var(--ink-secondary)" role="status" aria-live="polite">
                                        Analysis in progress.
                                    </Text>
                                </Flex>
                                {elapsedTime > 0 && (
                                    <Text
                                        fontSize="12px"
                                        fontFamily="var(--font-body)"
                                        color="var(--ink-tertiary)"
                                        fontVariantNumeric="tabular-nums"
                                        whiteSpace="nowrap"
                                    >
                                        {formatSeconds(elapsedTime)}
                                    </Text>
                                )}
                            </Flex>
                            <Box maxW="400px" mb={5}>
                                <Progress value={runProgressPct(steps)}>
                                    <ProgressLabel>Progress</ProgressLabel>
                                    <ProgressValue />
                                </Progress>
                            </Box>
                            <AgentActivity
                                title={`Analyzing ${config.shareName || config.share}`}
                                subtitle={`${model} · gathering data, searching, scoring`}
                                streamUrl={`/analysis/${correlationId}/stream`}
                                steps={steps}
                                startedAt={startedAt}
                                active
                            />
                        </Box>
                    )}
                </AnimatePresence>

                {loading && (
                    <Flex justify="center" align="center" gap={3} py={16} color="var(--ink-secondary)">
                        <Spinner size="sm" borderWidth="2px" />
                        <Text fontSize="13px" fontFamily="var(--font-body)">Loading analysis data…</Text>
                    </Flex>
                )}
                </div>

                {/* ── Scheduled Agents: running + scheduled cards — CRUD for
                    schedules lives here now (the workspace's old rail). ── */}
                <aside className="order-1 w-full lg:w-auto lg:flex-1">
                    {/* Totals card — the counts answer "is anything running?"
                        before the list does. */}
                    <div className={`${CARD_CLS} px-4 py-3`}>
                        <div className="text-[15px] font-normal text-[var(--ink-primary)]">Scheduled runs</div>
                        <div className="mt-3 flex flex-col gap-2.5">
                            <StatLine label="Total" value={jobs.length} color="text-[var(--primary)]" />
                            <StatLine label="Enabled" value={jobs.filter((j) => j.enabled).length} color="text-green-600 dark:text-green-400" />
                            <StatLine label="Disabled" value={jobs.filter((j) => !j.enabled).length} color="text-amber-600 dark:text-amber-400" />
                        </div>
                    </div>

                    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
                        {jobs.map((s) => (
                            <ScheduleCard
                                key={s.id}
                                job={s}
                                plugins={plugins}
                                runs={runRows}
                                now={now}
                                busy={busyId === s.id}
                                onToggle={() => void toggleJob(s)}
                                onRunNow={() => void runNow(s)}
                                onDelete={() => setJobToDelete(s)}
                            />
                        ))}

                        {jobs.length === 0 && (
                            <p className="col-span-full rounded-xl border border-dashed border-[color:var(--hairline)] px-4 py-6 text-center font-app-body text-[13px] font-light text-console-ink-3">
                                Nothing scheduled yet — set the mode to Scheduled and create one from the form.
                            </p>
                        )}
                    </div>

                    <ConfirmDialog
                        open={!!jobToDelete}
                        title="Delete schedule?"
                        message={`The ${scheduleLabel(jobToDelete?.schedule ?? { kind: "every", intervalMs: 86_400_000 }).toLowerCase()} check for ${
                            jobToDelete?.payload.kind === "agentTurn"
                                ? jobToDelete.payload.share_name || jobToDelete.payload.symbol
                                : jobToDelete?.payload.command || ""
                        } will stop. This can't be undone.`}
                        confirmLabel="Delete"
                        onCancel={() => setJobToDelete(null)}
                        onConfirm={() => {
                            const target = jobToDelete;
                            setJobToDelete(null);
                            if (!target) return;
                            AnalysisService.deleteCronJob(target.id)
                                .catch(() => toaster.create({ title: "Couldn't delete the schedule", type: "error" }));
                        }}
                    />
                </aside>
                </div>
            </Box>
        </Box>
    );
}
