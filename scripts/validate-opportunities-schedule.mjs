#!/usr/bin/env node
/**
 * Validate services/config/opportunities-schedule.json — cron syntax, IANA
 * timezone, holiday dates, booleans. Runs in CI so a bad edit can't deploy
 * a schedule that silently never fires.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(fileURLToPath(import.meta.url));
const file = join(root, "..", "services", "config", "opportunities-schedule.json");

const errors = [];
let cfg;
try {
  cfg = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`✖ ${file}: ${e.message}`);
  process.exit(1);
}

for (const key of ["india", "us"]) {
  const m = cfg?.[key];
  if (!m) {
    errors.push(`missing "${key}" block`);
    continue;
  }
  if (typeof m.enabled !== "boolean") errors.push(`${key}.enabled must be true/false`);
  const cron = typeof m.cron === "string" ? m.cron.trim().split(/\s+/) : null;
  if (!cron || cron.length !== 5) errors.push(`${key}.cron must be 5 fields, got: ${JSON.stringify(m.cron)}`);
  else {
    const field = (v, min, max, label) => {
      if (v === "*") return;
      const n = Number(v);
      if (!/^\d+$/.test(v) || n < min || n > max) errors.push(`${key}.cron ${label} out of range (${min}-${max}): ${v}`);
    };
    field(cron[0], 0, 59, "minute");
    field(cron[1], 0, 23, "hour");
    field(cron[2], 1, 31, "day-of-month");
    field(cron[3], 1, 12, "month");
    if (!/^[\d*,/-]+$/.test(cron[4])) errors.push(`${key}.cron weekday invalid: ${cron[4]}`);
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: m.timezone });
  } catch {
    errors.push(`${key}.timezone is not an IANA name: ${m.timezone}`);
  }
  if (!Array.isArray(m.holidays)) errors.push(`${key}.holidays must be an array`);
  else
    for (const d of m.holidays)
      if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) errors.push(`${key}.holidays entry must be YYYY-MM-DD: ${d}`);
}

if (errors.length) {
  for (const e of errors) console.error(`✖ ${e}`);
  process.exit(1);
}
console.log("✓ opportunities-schedule.json is valid");
