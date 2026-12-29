/**
 * Cloud feed schedules — one scheduled task per market. Run times live in
 * ONE place: services/config/opportunities-schedule.json. Edit it and
 * deploy (push to main) → both the run and its Healthchecks alert move
 * (deploy workflow syncs the check's cron too). holidays[] makes the task
 * exit early on exchange holidays without touching the schedule.
 *
 * Env bootstrap happens INSIDE run(), before any services code loads —
 * config.ts reads env at import time, and static imports would beat us to
 * it. The healthchecks ping fires on the holiday skip and NOT on failure —
 * a missing ping is the alert. (The feed run itself is gone; see run().)
 */
import { schedules } from "@trigger.dev/sdk";
import { join } from "node:path";
import scheduleJson from "../config/opportunities-schedule.json" with { type: "json" };

type MarketKey = "india" | "us";
interface MarketSchedule {
  enabled: boolean;
  cron: string;
  timezone: string;
  holidays: string[];
}
// Explicit shape — an empty holidays[] in JSON otherwise infers too narrow.
const schedule = scheduleJson as Record<MarketKey, MarketSchedule>;

function marketTask(key: MarketKey, id: string) {
  const s = schedule[key];
  return schedules.task({
    id,
    // Declarative cron — synced on every deploy. Disabled markets get no
    // cron at all (the task stays deployable for a manual dashboard run).
    ...(s.enabled
      ? { cron: { pattern: s.cron, timezone: s.timezone } }
      : {}),
    maxDuration: 3600,
    // No retries key: the SDK's schedule options don't take one — a failed
    // ping stays failed until the next cron tick.
    run: async () => {
      const today = new Date().toLocaleDateString("sv-SE", { timeZone: s.timezone });
      const ping = async () => {
        const url = process.env[`HEALTHCHECKS_PING_URL_${key.toUpperCase()}`];
        if (url) await fetch(url, { method: "POST" }).catch((e) => console.error(`[feed] ping failed: ${e?.message || e}`));
      };

      if (s.holidays.includes(today)) {
        console.log(`[feed] ${key}: ${today} is a holiday — skipping`);
        await ping();
        return;
      }

      // Repo layout inside the build dir (see trigger.config.ts additionalFiles).
      process.env.SERVICES_ROOT ??= join(process.cwd(), "services");

      // The feed engine (services/workflows/feed-run.ts) is gone — there is
      // nothing to run. Log loudly and skip the ping: a missing ping is the
      // alert, and this schedule is genuinely not producing output.
      console.error(`[feed] ${key}: feed implementation removed — nothing to run`);
    },
  });
}

export const marketFunnelIndia = marketTask("india", "market-funnel-india");
export const marketFunnelUs = marketTask("us", "market-funnel-us");
