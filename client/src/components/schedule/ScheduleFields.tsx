import { useState } from "react";
import { ChevronDown, Clock } from "lucide-react";
import { scheduleLabel, type ScheduleSpec } from "@/db";
import { DateTimePicker, type DateTimeValue, toDateKey } from "@/pages/shared/DateTimePicker";
import { FIELD } from "@/lib/fields";
import { cn } from "@/lib/utils";

/**
 * The cadence picker, shared: the run form used to own it, now scheduling
 * lives on the workspace's Schedule drawer, so the fields are their own
 * piece — a preset chip bar (what an investor means, not how cron reads),
 * the one input that preset needs, and a plain-English preview in the
 * accent, the same way the dashboard wears its cadence.
 */

/** Presets in the order an investor thinks about them — each compiles down to
 *  the same ScheduleSpec the raw field would have written. */
export const SCHEDULE_FREQS = [
    { id: "trading", label: "Every trading day" },
    { id: "daily", label: "Daily" },
    { id: "weekly", label: "Weekly" },
    { id: "monthly", label: "Monthly" },
    { id: "once", label: "Once" },
    { id: "every", label: "Repeat every…" },
    { id: "cron", label: "Custom" },
] as const;

export type ScheduleFreq = (typeof SCHEDULE_FREQS)[number]["id"];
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

export type ScheduleDraft = {
    freq: ScheduleFreq;
    atTime: string;
    weekdays: number[];
    monthDay: number;
    cronExpr: string;
    everyN: number;
    everyUnit: "minutes" | "hours" | "days";
    at: DateTimeValue;
};

/** The cadence fields' state — presets compile into the engine's spec. */
export function useScheduleDraft(initial?: Partial<ScheduleDraft>) {
    const saved = initial;
    const [freq, setFreq] = useState<ScheduleFreq>(
        saved?.freq && FREQ_IDS.has(saved.freq) ? saved.freq : "trading",
    );
    const [atTime, setAtTime] = useState(saved?.atTime ?? "09:00");
    const [weekdays, setWeekdays] = useState<number[]>(() => {
        const d = saved?.weekdays;
        const valid = Array.isArray(d) ? d.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6) : [];
        return valid.length ? valid : [1, 2, 3, 4, 5];
    });
    const [monthDay, setMonthDay] = useState(() =>
        Math.min(31, Math.max(1, Number(saved?.monthDay) || 1)),
    );
    const [cronExpr, setCronExpr] = useState(saved?.cronExpr ?? "0 9 * * *");
    const [everyN, setEveryN] = useState(() => Math.max(1, Number(saved?.everyN) || 15));
    const [everyUnit, setEveryUnit] = useState<"minutes" | "hours" | "days">(() =>
        saved?.everyUnit === "hours" || saved?.everyUnit === "days" ? saved.everyUnit : "minutes",
    );
    // A "Once" date is only useful ahead of us: keep a saved future date,
    // otherwise today.
    const [at, setAt] = useState<DateTimeValue>(() => {
        const today = toDateKey(new Date());
        const v = saved?.at;
        return { date: v?.date && v.date >= today ? v.date : today, time: v?.time ?? "09:00" };
    });

    /** The picked preset compiles into the engine's schedule shape. */
    const spec = (): ScheduleSpec => {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (freq === "every") {
            const unitMs = everyUnit === "minutes" ? 60_000 : everyUnit === "hours" ? 3_600_000 : 86_400_000;
            return { kind: "every", intervalMs: Math.max(1, Number(everyN) || 1) * unitMs };
        }
        if (freq === "once") {
            return { kind: "at", atMs: +new Date(`${at.date}T${at.time}`) };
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

    return {
        freq, setFreq,
        atTime, setAtTime,
        weekdays, setWeekdays,
        monthDay, setMonthDay,
        cronExpr, setCronExpr,
        everyN, setEveryN,
        everyUnit, setEveryUnit,
        at, setAt,
        spec,
        /** Same label the schedule cards and the calendar already show. */
        label: () => scheduleLabel(spec()),
    };
}

/** Read an existing spec back into the draft, so editing a schedule never
 *  resets its cadence to the defaults. Unrecognized shapes fall back to the
 *  raw cron field with the expression intact. Shared by every dialog that
 *  opens a stored job. */
export function draftFromSpec(spec: ScheduleSpec): Partial<ScheduleDraft> {
    if (spec.kind === "every") {
        // Largest unit first: a day is divisible by the hour and the minute,
        // so checking minutes first filed every interval under minutes.
        const units: [number, ScheduleDraft["everyUnit"]][] = [
            [86_400_000, "days"],
            [3_600_000, "hours"],
            [60_000, "minutes"],
        ];
        for (const [unitMs, id] of units) {
            if (spec.intervalMs % unitMs === 0) return { freq: "every", everyN: spec.intervalMs / unitMs, everyUnit: id };
        }
        return { freq: "every", everyN: Math.max(1, Math.round(spec.intervalMs / 60_000)), everyUnit: "minutes" };
    }
    if (spec.kind === "at") {
        const d = new Date(spec.atMs);
        const pad = (n: number) => String(n).padStart(2, "0");
        return { freq: "once", at: { date: toDateKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` } };
    }
    const parts = spec.expression.trim().split(/\s+/);
    if (parts.length !== 5) return { freq: "cron", cronExpr: spec.expression };
    const [min, hour, dom, , dow] = parts;
    if (!/^\d+$/.test(min) || !/^\d+$/.test(hour)) return { freq: "cron", cronExpr: spec.expression };
    const atTime = `${String(Number(hour)).padStart(2, "0")}:${String(Number(min)).padStart(2, "0")}`;
    if (dom === "*" && dow === "*") return { freq: "daily", atTime };
    if (dom === "*" && dow === "1-5") return { freq: "trading", atTime };
    if (dom === "*" && /^\d+(,\d+)*$/.test(dow)) {
        return { freq: "weekly", atTime, weekdays: dow.split(",").map(Number) };
    }
    if (/^\d+$/.test(dom) && dow === "*") return { freq: "monthly", atTime, monthDay: Number(dom) };
    return { freq: "cron", cronExpr: spec.expression };
}

export type ScheduleControls = ReturnType<typeof useScheduleDraft>;

/** Every field bar: the dialog's own surface behind --field-line, an
 *  ordinary 8px corner — no fill of its own, so a field never reads as a
 *  different material than the popup it sits in. Height matches the entity
 *  bar and the dropdowns in the same row. */
const FIELD_BAR = `${FIELD} h-7 min-w-0 font-app-body`;
const FIELD_INPUT = `${FIELD_BAR} w-full`;
const SELECT_CLS = `${FIELD_BAR} w-full cursor-pointer appearance-none pr-8 [option]:bg-[var(--surface-raised)] [option]:text-[var(--ink-primary)]`;
/** Field label sitting above its control — sentence case, like the rest of
 *  the app's form copy. */
const LEGEND = "font-app-body text-caption font-medium text-[var(--ink-tertiary)]";

/** One preset chip: a button bar of two states — the picked cadence wears
 *  the accent, the rest sit quiet on a hairline outline. */
function CadenceChip({
    selected,
    onClick,
    children,
    testid,
}: {
    selected: boolean;
    onClick: () => void;
    children: React.ReactNode;
    testid?: string;
}) {
    return (
        <button
            type="button"
            aria-pressed={selected}
            onClick={onClick}
            data-testid={testid}
            className={cn(
                "cursor-pointer rounded-[8px] border px-2.5 py-1 font-app-body text-label leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
                selected
                    ? "border-[color-mix(in_srgb,var(--accent-primary)_45%,transparent)] bg-[color-mix(in_srgb,var(--accent-primary)_12%,transparent)] text-[var(--accent-primary)]"
                    : "border-[var(--hairline)] bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
            )}
        >
            {children}
        </button>
    );
}

/** The cadence controls: preset bar → the input that preset needs → the
 *  plain-English preview, wearing the accent. */
export function ScheduleFields({ s }: { s: ScheduleControls }) {
    return (
        <div className="flex flex-col gap-2.5">
            <span className={LEGEND}>Cadence</span>
            <div className="flex flex-wrap gap-1.5">
                {SCHEDULE_FREQS.map((f) => (
                    <CadenceChip
                        key={f.id}
                        selected={s.freq === f.id}
                        onClick={() => s.setFreq(f.id)}
                        testid={f.id === "cron" ? "schedule-kind" : undefined}
                    >
                        {f.label}
                    </CadenceChip>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
                {(s.freq === "trading" || s.freq === "daily" || s.freq === "weekly" || s.freq === "monthly") && (
                    <>
                        <div className="w-32 shrink-0">
                            <input
                                type="time"
                                value={s.atTime}
                                onChange={(e) => s.setAtTime(e.target.value)}
                                aria-label="Time of day"
                                data-testid="schedule-time"
                                className={FIELD_INPUT}
                            />
                        </div>
                        {s.freq === "weekly" && (
                            <div className="flex flex-wrap gap-1">
                                {WEEKDAY_CHIPS.map((d) => (
                                    <CadenceChip
                                        key={d.i}
                                        selected={s.weekdays.includes(d.i)}
                                        onClick={() =>
                                            s.setWeekdays((prev) =>
                                                prev.includes(d.i)
                                                    ? prev.length > 1
                                                        ? prev.filter((w) => w !== d.i)
                                                        : prev
                                                    : [...prev, d.i],
                                            )
                                        }
                                    >
                                        {d.l}
                                    </CadenceChip>
                                ))}
                            </div>
                        )}
                        {s.freq === "monthly" && (
                            <div className="w-20 shrink-0">
                                <input
                                    type="number"
                                    min={1}
                                    max={31}
                                    value={s.monthDay}
                                    onChange={(e) => s.setMonthDay(Number(e.target.value))}
                                    aria-label="Day of month"
                                    data-testid="schedule-month-day"
                                    className={FIELD_INPUT}
                                />
                            </div>
                        )}
                    </>
                )}
                {s.freq === "once" && <DateTimePicker value={s.at} onChange={s.setAt} />}
                {s.freq === "every" && (
                    <div className="flex gap-2">
                        <div className="w-24 shrink-0">
                            <input
                                type="number"
                                min={1}
                                value={s.everyN}
                                onChange={(e) => s.setEveryN(Number(e.target.value))}
                                aria-label="Interval amount"
                                data-testid="schedule-every-n"
                                className={FIELD_INPUT}
                            />
                        </div>
                        <div className="relative w-36 shrink-0">
                            <select
                                value={s.everyUnit}
                                onChange={(e) => s.setEveryUnit(e.target.value as "minutes" | "hours" | "days")}
                                aria-label="Interval unit"
                                data-testid="schedule-every-unit"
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
                {s.freq === "cron" && (
                    <input
                        value={s.cronExpr}
                        onChange={(e) => s.setCronExpr(e.target.value)}
                        placeholder="0 9 * * * — min hour day month weekday"
                        aria-label="Cron expression"
                        data-testid="schedule-cron-expression"
                        className={`${FIELD_INPUT} min-w-[260px] flex-1`}
                    />
                )}
            </div>

            {/* Plain-English preview — the cadence is the live part, so it
                wears the accent, exactly like the dashboard's rows. */}
            <p className="flex items-center gap-1.5 font-app-body text-label text-[var(--accent-primary)]">
                <Clock size={13} aria-hidden />
                <span data-testid="schedule-preview">{s.label()}</span>
            </p>
        </div>
    );
}
