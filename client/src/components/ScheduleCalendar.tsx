import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import FullCalendar, { type DatesSetInfo, type EventClickInfo, type EventDisplayInfo } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import themePlugin from "@fullcalendar/react/themes/pulse";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/pulse/theme.css";
import "@fullcalendar/react/themes/pulse/palettes/blue.css";
import { AnalysisService, PluginService, type CronJobRow, type PluginSummary } from "@/db";
import { buildEvents, type EventProps, type Occurrence, type RunRow } from "@/lib/scheduleEvents";
import { useSkillIndex } from "@/lib/skillLinks";
import { badgeFill, badgeIcons, verdictInk } from "@/lib/analysisFormat";
import { TriangleAlert } from "lucide-react";
import { timeUntil } from "@/lib/relativeTime";
import { TickerLogo } from "@/lib/sourceLogos";
import PluginAvatar from "@/components/shared/PluginAvatar";
import { useColorMode } from "@/components/ui/color-mode";

/** The verdict glyph on a minimal entry: a bright-red triangle when the run
 *  failed, otherwise the badge's thumbs (double for outstanding / very poor)
 *  or the neutral face, in the badge colour. */
function VerdictIcon({ verdict }: { verdict: string }) {
    if (!verdict) return null;
    if (verdict.trim().toLowerCase() === "failed") {
        return <TriangleAlert size={13} style={{ color: "#EF4444" }} aria-hidden />;
    }
    const color = badgeFill(verdict);
    return (
        <span className="flex items-center justify-center" title={verdict}>
            {badgeIcons(verdict).map((Icon, i) => (
                <Icon key={i} size={13} style={{ color }} aria-hidden />
            ))}
        </span>
    );
}

/** One event block: the two big symbols (plugin avatar + stock logo), then
 *  the verdict with its colour dot — only once a verdict exists. The time
 *  lives on the calendar's own axis; the plugin name and clock time live in
 *  the tooltip. `minimal`: the large stock logo over its verdict glyph. */
function EventChip({ p, title, when, minimal }: { p: EventProps; title: string; when: string; minimal?: boolean }) {
    const ink = verdictInk(p.verdict);
    const bg = ink
        ? `color-mix(in srgb, ${ink} 18%, var(--surface-canvas))`
        : p.past
          ? "var(--surface-recessed)"
          : "var(--surface-raised)";
    const dot = ink || "var(--ink-tertiary)";
    const detail = `${title} · ${p.symbol} · ${p.schedule} (${p.tz}) · ${p.verdict || when}`;
    if (minimal) {
        return (
            <div title={`${p.symbol}${p.verdict ? ` · ${p.verdict}` : ""}`} className="flex w-full flex-col items-center justify-center gap-0.5 overflow-hidden px-0 py-0.5">
                {/* White plate: brand marks ship as black art, which vanishes
                    on the dark canvas — and the mono-dark inversion is off
                    here (see .rel-cal--mini img rule), so the plate stays.
                    Square + max-width: the plate is always a circle that fits
                    the (often 18px) event chip instead of getting sliced. */}
                <span className="inline-flex aspect-square w-full max-w-[26px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-white">
                    <TickerLogo symbol={p.symbol} size={26} />
                </span>
                <VerdictIcon verdict={p.verdict} />
            </div>
        );
    }
    return (
        <div
            title={detail}
            className="flex w-full flex-col items-start gap-1 overflow-hidden rounded-[6px] px-1.5 py-1"
            style={{ background: bg }}
        >
            <span className="flex items-center gap-1">
                <PluginAvatar plugin={p.plugin} size={20} />
                <span className="-ml-2 inline-flex rounded-full" style={{ boxShadow: `0 0 0 1.5px ${bg}` }}>
                    <TickerLogo symbol={p.symbol} size={20} />
                </span>
            </span>
            {p.verdict && (
                <span
                    className="flex items-center gap-1 font-app-body text-[10px] leading-tight font-light"
                    style={{ color: ink || "var(--ink-primary)" }}
                >
                    <span className="size-[5px] shrink-0 rounded-full" style={{ background: dot }} />
                    {p.verdict}
                </span>
            )}
        </div>
    );
}

/** The schedule calendar: Pulse/blue, week grid for the home rail, month
 *  grid for the new-run page. Fetches its own rules, runs and occurrences.
 *  `minimal` (home rail): blank time axis, events carry the stock logo only. */
export default function ScheduleCalendar({ view, minimal }: { view: "week" | "month"; minimal?: boolean }) {
    const { colorMode } = useColorMode();
    const navigate = useNavigate();
    const [rules, setRules] = useState<CronJobRow[]>([]);
    const [plugins, setPlugins] = useState<PluginSummary[]>([]);
    const [runs, setRuns] = useState<RunRow[]>([]);
    const [occs, setOccs] = useState<Occurrence[]>([]);
    // "now" for the countdowns and the past/future split — set from an effect
    // (render must stay pure) and refreshed every 30s so labels stay honest.
    const [now, setNow] = useState(() => Date.now());

    // Countdowns go stale — refresh the labels every 30s.
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(t);
    }, []);

    // Jobs refetch on their own too: every create/delete/enable pokes this
    // event, so a calendar never sits on a stale schedule after a change.
    const loadRules = useCallback(() => {
        AnalysisService.listCronJobs()
            .then((r) => {
                if (Array.isArray(r)) setRules(r);
            })
            .catch(() => {});
    }, []);

    useEffect(() => {
        loadRules();
        window.addEventListener("cron-jobs-changed", loadRules);
        return () => window.removeEventListener("cron-jobs-changed", loadRules);
    }, [loadRules]);

    useEffect(() => {
        Promise.allSettled([
            PluginService.list(),
            AnalysisService.listAnalyses(),
        ]).then(([p, a]) => {
            if (p.status === "fulfilled" && Array.isArray(p.value)) setPlugins(p.value);
            if (a.status === "fulfilled" && Array.isArray(a.value)) setRuns(a.value);
        });
    }, []);

    // Occurrences for the visible range; a job's local date can sit a day off
    // the viewer's, so pad one day either side.
    const loadRange = (from: Date, to: Date) => {
        const fmt = (d: Date) =>
            `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        AnalysisService.listCronOccurrences(fmt(new Date(from.getTime() - 86_400_000)), fmt(to))
            .then(setOccs)
            .catch(() => setOccs([]));
    };

    const skillIdx = useSkillIndex();
    const events = buildEvents(rules, occs, runs, plugins, now, skillIdx);

    // Time axis (timeGrid): only draw the hours that actually hold a run,
    // padded either side — a full 24h axis would make the rail endless.
    const [slotMin, slotMax] = (() => {
        const hs = events.map((e) => new Date((e.extendedProps as EventProps).at).getHours());
        if (!hs.length) return ["08:00:00", "18:00:00"];
        const lo = Math.max(0, Math.min(...hs) - 2);
        const hi = Math.min(24, Math.max(...hs) + 3);
        return [`${String(lo).padStart(2, "0")}:00:00`, `${String(hi).padStart(2, "0")}:00:00`];
    })();

    const renderEvent = (arg: EventDisplayInfo) => (
        <EventChip
            p={arg.event.extendedProps as unknown as EventProps}
            title={arg.event.title}
            when={timeUntil((arg.event.extendedProps as unknown as EventProps).at)}
            minimal={minimal}
        />
    );

    return (
        <FullCalendar
            plugins={[themePlugin, dayGridPlugin, timeGridPlugin]}
            className={minimal ? "rel-cal rel-cal--mini" : "rel-cal"}
            initialView={view === "week" ? "timeGridWeek" : "dayGridMonth"}
            {...(minimal ? {
                slotHeaderFormat: () => "",
                // The rail draws no time gutter and as few rules as possible:
                // these hooks are the only stable handles v7 gives us.
                slotHeaderClass: () => "rel-cal-axis",
                allDayHeaderClass: () => "rel-cal-axis",
                slotLaneClass: () => "rel-cal-lane",
            } : {})}
            eventMinHeight={28}
            firstDay={1}
            fixedWeekCount={false}
            // The rail shows every entry — no "+N more" hiding runs.
            dayMaxEvents={minimal ? false : 2}
            height="auto"
            slotMinTime={slotMin}
            slotMaxTime={slotMax}
            slotDuration="01:00:00"
            defaultTimedEventDuration="02:00:00"
            // A 35px day column cannot split three runs side by side — the
            // first event takes the column, the rest collapse behind "+more".
            eventMaxStack={minimal ? 99 : 1}
            headerToolbar={{ left: "prev,next", center: "title", right: "today" }}
            colorScheme={colorMode === "dark" ? "dark" : "light"}
            events={events}
            datesSet={(arg: DatesSetInfo) => loadRange(arg.start, arg.end)}
            eventContent={renderEvent}
            eventClick={(arg: EventClickInfo) => {
                const runId = arg.event.extendedProps.runId as string | null;
                navigate(runId ? `/runs/${runId}` : "/new-run");
            }}
        />
    );
}
