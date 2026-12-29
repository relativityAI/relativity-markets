#!/usr/bin/env node
/**
 * Sync each market's cron + timezone to its Healthchecks.io check — run by
 * the deploy workflow so ONE edit to opportunities-schedule.json + a push
 * moves both the next run and its dead-man's alert.
 *
 * Needs: HEALTHCHECKS_API_KEY (healthchecks.io → Settings → API keys).
 * Checks are found (or created) by name: feed-market-funnel-india / -us.
 * For a newly created check it prints the ping URL to paste into the
 * Trigger.dev environment as HEALTHCHECKS_PING_URL_INDIA / _US.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const API = "https://healthchecks.io/api/v1";
const root = dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(readFileSync(join(root, "..", "services", "config", "opportunities-schedule.json"), "utf8"));

const key = process.env.HEALTHCHECKS_API_KEY;
if (!key) {
  console.error("✖ HEALTHCHECKS_API_KEY is not set");
  process.exit(1);
}
const headers = { "X-API-KEY": key, "Content-Type": "application/json" };

const res = await fetch(`${API}/checks/`, { headers });
if (!res.ok) {
  console.error(`✖ list checks → ${res.status} ${await res.text()}`);
  process.exit(1);
}
const checks = await res.json();

const errors = [];
for (const market of ["india", "us"]) {
  const name = `feed-market-funnel-${market}`;
  const s = cfg[market];
  const body = { name, schedule: s.cron, tz: s.timezone, grace: 10800 }; // alert within 3h of a missed run
  const existing = checks.find((c) => c.name === name);
  const url = existing ? `${API}/checks/${existing.uuid}/` : `${API}/checks/`;
  const r = await fetch(url, { method: existing ? "PATCH" : "POST", headers, body: JSON.stringify(body) });
  if (!r.ok) {
    errors.push(`${market}: ${r.status} ${await r.text()}`);
    continue;
  }
  const out = await r.json();
  console.log(`✓ ${name}: ${s.cron} (${s.timezone})${existing ? "" : ` — NEW check, set Trigger env HEALTHCHECKS_PING_URL_${market.toUpperCase()}=${out.ping_url}`}`);
}

if (errors.length) {
  for (const e of errors) console.error(`✖ ${e}`);
  process.exit(1);
}
