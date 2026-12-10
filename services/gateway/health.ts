/**
 * Process resource usage for /health — Node built-ins only, zero deps.
 * Exposed on the REST health check (the UI and Docker's HEALTHCHECK already
 * poll it); pushed to WS subscribers later, when something subscribes.
 */

import { monitorEventLoopDelay } from "node:perf_hooks";
import { laneSize } from "./lanes.js";

const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();

let lastCpu = process.cpuUsage();
let lastAt = Date.now();

const mb = (bytes: number): number => Math.round(bytes / 1048576);
const ms = (nanos: number): number => Math.round((nanos / 1e6) * 10) / 10;

/** Snapshot since the previous call (cpu delta + event-loop window resets on
 *  read). cpu_pct is wall-clock-relative and may exceed 100 on multi-core. */
export function resourceUsage() {
  const now = Date.now();
  const cpu = process.cpuUsage();
  const wallUs = (now - lastAt) * 1000;
  const usedUs = cpu.user - lastCpu.user + (cpu.system - lastCpu.system);
  lastCpu = cpu;
  lastAt = now;

  const mem = process.memoryUsage();
  const maxRss = process.resourceUsage().maxRSS; // KB on Linux, bytes on macOS
  const maxRssMb = process.platform === "darwin" ? Math.round(maxRss / 1048576) : Math.round(maxRss / 1024);
  const out = {
    uptime_s: Math.round(process.uptime()),
    cpu_pct: wallUs > 0 ? Math.round((usedUs / wallUs) * 1000) / 10 : 0,
    memory: { rss_mb: mb(mem.rss), heap_used_mb: mb(mem.heapUsed), heap_total_mb: mb(mem.heapTotal) },
    max_rss_mb: maxRssMb,
    event_loop_ms: { mean: ms(loopDelay.mean), p99: ms(loopDelay.percentile(99)) },
    lanes: { main: laneSize("main"), cron: laneSize("cron") },
  };
  loopDelay.reset(); // window = since the last read, bounded memory
  return out;
}
