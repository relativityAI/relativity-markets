import { describe, expect, it, vi, beforeEach } from "vitest";

// cron.ts pulls in runs.ts → the whole harness; stub the heavy edges.
const h = vi.hoisted(() => ({
  jobs: [] as Record<string, any>[],
  runs: [] as Record<string, any>[],
  startAnalysisRun: vi.fn(),
}));

vi.mock("../../db/repo.js", () => ({
  insertCronJobRow: vi.fn((row: Record<string, any>) => {
    const r = {
      id: `job${h.jobs.length + 1}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      consecutive_errors: 0,
      ...row,
    };
    h.jobs.push(r);
    return r;
  }),
  listCronJobRows: vi.fn(() => h.jobs),
  getCronJobRow: vi.fn((id: string) => h.jobs.find((j) => j.id === id) ?? null),
  updateCronJobRow: vi.fn((id: string, patch: Record<string, any>) => {
    const j = h.jobs.find((x) => x.id === id);
    if (j) Object.assign(j, patch, { updated_at: new Date().toISOString() });
  }),
  deleteCronJobRow: vi.fn(),
  reserveCronJob: vi.fn((id: string, atMs: number) => {
    const j = h.jobs.find((x) => x.id === id);
    if (!j || j.running_at_ms != null) return false;
    j.running_at_ms = atMs;
    return true;
  }),
  listDueCronJobRows: vi.fn((now: number) =>
    h.jobs.filter((j) => j.enabled === 1 && j.next_run_at_ms != null && j.next_run_at_ms <= now && j.running_at_ms == null),
  ),
  minNextRunAtMs: vi.fn(() => {
    const dues = h.jobs.filter((j) => j.enabled === 1 && j.next_run_at_ms != null).map((j) => j.next_run_at_ms as number);
    return dues.length ? Math.min(...dues) : null;
  }),
  clearStaleCronReservations: vi.fn(),
  insertCronRunRow: vi.fn((row: Record<string, any>) => {
    h.runs.push({ id: `run${h.runs.length + 1}`, created_at: new Date().toISOString(), ...row });
  }),
  listCronRunRows: vi.fn((jobId: string) => h.runs.filter((r) => r.job_id === jobId)),
  pruneCronRunRows: vi.fn(),
}));

vi.mock("../../api/runs.js", () => ({ startAnalysisRun: h.startAnalysisRun }));
vi.mock("../../api/logger.js", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  BACKOFF_MS,
  MAX_CONCURRENT_RUNS,
  backoffFor,
  computeNextRunAtMs,
  createCronJob,
  occurrencesOfJob,
  parsePayloadBody,
  parseScheduleBody,
  runCronJobNow,
  startCronService,
  stopCronService,
  tick,
  toCronJob,
} from "../scheduler.js";

const flush = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  h.jobs.length = 0;
  h.runs.length = 0;
  h.startAnalysisRun.mockReset();
});

describe("computeNextRunAtMs", () => {
  it("one-shot: the timestamp when future, null once spent", () => {
    expect(computeNextRunAtMs({ kind: "at", atMs: 2_000 }, 1_000)).toBe(2_000);
    expect(computeNextRunAtMs({ kind: "at", atMs: 1_000 }, 1_000)).toBeNull();
  });

  it("every: exactly one interval later", () => {
    expect(computeNextRunAtMs({ kind: "every", intervalMs: 60_000 }, 1_000)).toBe(61_000);
  });

  it("cron: next wall-clock occurrence, honoring the timezone", () => {
    const utc = { kind: "cron", expression: "0 9 * * *", timezone: "UTC" } as const;
    expect(computeNextRunAtMs(utc, Date.parse("2026-11-29T10:00:00Z"))).toBe(Date.parse("2026-11-30T09:00:00Z"));
    const ist = { kind: "cron", expression: "0 9 * * *", timezone: "Asia/Kolkata" } as const;
    // 9:00 IST is 03:30 UTC — from 04:00 UTC the next fire is tomorrow's.
    expect(computeNextRunAtMs(ist, Date.parse("2026-11-29T04:00:00Z"))).toBe(Date.parse("2026-11-30T03:30:00Z"));
  });
});

describe("validation", () => {
  it("rejects bad schedules with a readable message", () => {
    expect(() => parseScheduleBody({ kind: "yearly" })).toThrow(/schedule/);
    expect(() => parseScheduleBody({ kind: "every", intervalMs: 10 })).toThrow();
    expect(() => parseScheduleBody({ kind: "cron", expression: "not a cron" })).toThrow(/invalid cron expression/);
    expect(() => parseScheduleBody({ kind: "cron", expression: "0 9 * * *", timezone: "Mars/Olympus" })).toThrow(/timezone/);
  });

  it("rejects payloads without the essentials", () => {
    expect(() => parsePayloadBody({ kind: "agentTurn", source: "NSE" })).toThrow(/symbol/);
    expect(() => parsePayloadBody({ kind: "command", command: "" })).toThrow();
    expect(parsePayloadBody({ kind: "command", command: "echo hi" })).toEqual({ kind: "command", command: "echo hi" });
  });
});

describe("backoff ladder", () => {
  it("walks 30s → 1m → 5m → 15m → 60m and caps", () => {
    expect([...BACKOFF_MS]).toEqual([30_000, 60_000, 300_000, 900_000, 3_600_000]);
    expect(backoffFor(0)).toBe(30_000);
    expect(backoffFor(4)).toBe(3_600_000);
    expect(backoffFor(50)).toBe(3_600_000);
  });
});

describe("occurrencesOfJob", () => {
  const base = { id: "j", user_id: "u", enabled: true, state: {}, created_at: "2026-11-20T00:00:00Z" } as any;

  it("one-shot appears only inside its window", () => {
    const at = Date.parse("2026-11-30T09:00:00Z");
    const job = { ...base, schedule: { kind: "at", atMs: at }, payload: { kind: "command", command: "x" } } as any;
    expect(occurrencesOfJob(job, at - 1, at + 1)).toEqual([at]);
    expect(occurrencesOfJob(job, at + 1, at + 2)).toEqual([]);
  });

  it("every: the full hourly pattern from creation", () => {
    const job = { ...base, schedule: { kind: "every", intervalMs: 3_600_000 }, payload: { kind: "command", command: "x" } } as any;
    const from = Date.parse("2026-11-29T00:00:00Z");
    const occs = occurrencesOfJob(job, from, from + 5 * 3_600_000);
    expect(occs).toHaveLength(6); // window is inclusive at both ends
    expect(occs[0]).toBe(Date.parse("2026-11-29T00:00:00Z")); // created 11-20, hourly → on the hour
  });

  it("cron: one occurrence per matching instant", () => {
    const job = { ...base, schedule: { kind: "cron", expression: "0 9 * * *", timezone: "UTC" }, payload: { kind: "command", command: "x" } } as any;
    const occs = occurrencesOfJob(job, Date.parse("2026-11-29T00:00:00Z"), Date.parse("2026-12-02T00:00:00Z"));
    expect(occs).toEqual([
      Date.parse("2026-11-29T09:00:00Z"),
      Date.parse("2026-11-30T09:00:00Z"),
      Date.parse("2026-12-01T09:00:00Z"),
    ]);
  });
});

describe("next-wake timer (OpenClaw's single host timer)", () => {
  it("sleeps until the job is due instead of polling, fires once, re-arms", async () => {
    h.startAnalysisRun.mockImplementation(async (o: any) => {
      queueMicrotask(() => o.onDone?.(null, "run-wake"));
      return "run-wake";
    });
    await createCronJob("u1", {
      schedule: { kind: "every", intervalMs: 60_000 },
      payload: { kind: "agentTurn", symbol: "NVDA", source: "SEC" },
    });
    h.jobs[0].next_run_at_ms = Date.now() + 60; // due in 60ms

    startCronService(); // arms ONE timer for the earliest due job
    await new Promise((r) => setTimeout(r, 25));
    expect(h.runs).toHaveLength(0); // still sleeping — no 1s tick busy-poll
    await new Promise((r) => setTimeout(r, 130));
    expect(h.runs).toHaveLength(1); // woke exactly when due
    expect(h.jobs[0].next_run_at_ms).toBeGreaterThanOrEqual(Date.now() + 59_000); // re-armed forward
    stopCronService();
  });
});

describe("engine (tick → dispatch → finalize)", () => {
  it("reserves a due job, records the failure and backs off 30s", async () => {
    h.startAnalysisRun.mockImplementation(async (o: any) => {
      queueMicrotask(() => o.onDone?.(new Error("boom"), "run-1"));
      return "run-1";
    });
    const job = await createCronJob("u1", {
      schedule: { kind: "every", intervalMs: 60_000 },
      payload: { kind: "agentTurn", symbol: "NVDA", source: "SEC" },
    });
    h.jobs[0].next_run_at_ms = Date.now() - 1_000; // due

    await tick();
    await flush();

    expect(h.jobs[0].running_at_ms).toBeNull(); // reservation released
    expect(h.jobs[0].consecutive_errors).toBe(1);
    expect(h.jobs[0].last_status).toBe("ERROR");
    expect(h.jobs[0].next_run_at_ms).toBeGreaterThanOrEqual(Date.now() + 29_000);
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({ job_id: job.id, trigger: "schedule", status: "ERROR", run_id: "run-1", error: "boom" });
  });

  it("a successful fire resets the streak and schedules forward", async () => {
    h.startAnalysisRun.mockImplementation(async (o: any) => {
      queueMicrotask(() => o.onDone?.(null, "run-2"));
      return "run-2";
    });
    await createCronJob("u1", {
      schedule: { kind: "every", intervalMs: 60_000 },
      payload: { kind: "agentTurn", symbol: "NVDA", source: "SEC" },
    });
    const due = Date.now() - 1_000;
    Object.assign(h.jobs[0], { next_run_at_ms: due, consecutive_errors: 3 });

    await tick();
    await flush();

    expect(h.jobs[0].consecutive_errors).toBe(0);
    expect(h.jobs[0].last_status).toBe("OK");
    // anchored on the fired due time: due + one interval, no drift
    expect(h.jobs[0].next_run_at_ms).toBe(due + 60_000);
  });

  it("a manual run is recorded but does not move the schedule", async () => {
    h.startAnalysisRun.mockImplementation(async (o: any) => {
      queueMicrotask(() => o.onDone?.(null, "run-3"));
      return "run-3";
    });
    const job = await createCronJob("u1", {
      schedule: { kind: "at", atMs: Date.now() + 60_000 },
      payload: { kind: "agentTurn", symbol: "NVDA", source: "SEC" },
    });
    const nextBefore = job.state.nextRunAtMs;

    const out = await runCronJobNow("u1", job.id);
    await flush();

    expect(out).toEqual({ ok: true });
    expect(h.runs[0]).toMatchObject({ trigger: "manual", status: "OK" });
    expect(h.jobs[0].next_run_at_ms).toBe(nextBefore); // schedule untouched
    expect(h.jobs[0].running_at_ms).toBeNull();
  });

  it("a spent one-shot disables itself after its run", async () => {
    h.startAnalysisRun.mockImplementation(async (o: any) => {
      queueMicrotask(() => o.onDone?.(null, "run-4"));
      return "run-4";
    });
    await createCronJob("u1", {
      schedule: { kind: "at", atMs: Date.now() + 60_000 },
      payload: { kind: "agentTurn", symbol: "NVDA", source: "SEC" },
    });
    h.jobs[0].next_run_at_ms = Date.now() - 1_000; // it has come due

    await tick();
    await flush();

    expect(h.jobs[0].next_run_at_ms).toBeNull();
    expect(h.jobs[0].last_status).toBe("OK");
    expect(h.jobs[0].enabled).toBe(1); // stays listed, just never due again
  });

  it("failure webhook: one ping crossing the threshold, one on recovery", async () => {
    const bodies: any[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return { ok: true };
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env.CRON_FAILURE_WEBHOOK = "http://hook.test/x";
    process.env.CRON_FAILURE_THRESHOLD = "3";
    try {
      h.startAnalysisRun.mockImplementation(async (o: any) => {
        queueMicrotask(() => o.onDone?.(new Error("boom"), "run-w"));
        return "run-w";
      });
      await createCronJob("u1", {
        schedule: { kind: "every", intervalMs: 60_000 },
        payload: { kind: "agentTurn", symbol: "NVDA", source: "SEC" },
      });

      // streak 0 → 1, 1 → 2: below threshold, silent.
      h.jobs[0].next_run_at_ms = Date.now() - 1;
      await tick();
      await flush();
      h.jobs[0].next_run_at_ms = Date.now() - 1;
      await tick();
      await flush();
      expect(fetchMock).not.toHaveBeenCalled();

      // streak 2 → 3: crosses threshold → "failing".
      h.jobs[0].next_run_at_ms = Date.now() - 1;
      await tick();
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(bodies[0]).toMatchObject({
        event: "failing",
        consecutive_errors: 3,
        job_id: h.jobs[0].id,
      });

      // success resets the streak → "recovered".
      h.startAnalysisRun.mockImplementation(async (o: any) => {
        queueMicrotask(() => o.onDone?.(null, "run-w2"));
        return "run-w2";
      });
      h.jobs[0].next_run_at_ms = Date.now() - 1;
      await tick();
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(bodies[1]).toMatchObject({
        event: "recovered",
        consecutive_errors: 0,
      });
    } finally {
      delete process.env.CRON_FAILURE_WEBHOOK;
      delete process.env.CRON_FAILURE_THRESHOLD;
      vi.unstubAllGlobals();
    }
  });

  // Keep the admission test last in this describe: it parks never-settling
  // runs in the module-level `active` set, so no later test can tick().
  it("admission: the concurrency cap stops dispatching", async () => {
    h.startAnalysisRun.mockImplementation(() => new Promise(() => {})); // runs never settle
    for (let i = 0; i < MAX_CONCURRENT_RUNS + 2; i++) {
      await createCronJob("u1", {
        schedule: { kind: "every", intervalMs: 60_000 },
        payload: { kind: "agentTurn", symbol: `S${i}`, source: "SEC" },
      });
      h.jobs[i].next_run_at_ms = Date.now() - 1;
    }

    await tick();
    await flush(); // dispatch lazy-loads runs.js before calling startAnalysisRun
    expect(h.startAnalysisRun).toHaveBeenCalledTimes(MAX_CONCURRENT_RUNS);
    expect(h.jobs.filter((j) => j.running_at_ms != null)).toHaveLength(MAX_CONCURRENT_RUNS);

    // Held jobs stay reserved — a second tick dispatches nothing more.
    await tick();
    await flush();
    expect(h.startAnalysisRun).toHaveBeenCalledTimes(MAX_CONCURRENT_RUNS);
  });
});

describe("toCronJob", () => {
  it("maps the persisted row onto the API shape", () => {
    const job = toCronJob({
      id: "j1",
      user_id: "u1",
      enabled: 1,
      schedule_kind: "cron",
      schedule_json: JSON.stringify({ kind: "cron", expression: "0 9 * * *", timezone: "UTC" }),
      payload_kind: "agentTurn",
      payload_json: JSON.stringify({ kind: "agentTurn", symbol: "NVDA", source: "SEC" }),
      next_run_at_ms: 100,
      running_at_ms: null,
      last_run_at_ms: 50,
      last_status: "OK",
      last_error: null,
      last_duration_ms: 5,
      last_run_id: "r1",
      consecutive_errors: 0,
      created_at: "c",
      updated_at: "u",
    });
    expect(job.enabled).toBe(true);
    expect(job.schedule).toEqual({ kind: "cron", expression: "0 9 * * *", timezone: "UTC" });
    expect(job.state).toEqual({
      nextRunAtMs: 100,
      runningAtMs: null,
      lastRunAtMs: 50,
      lastRunId: "r1",
      lastStatus: "OK",
      lastError: null,
      lastDurationMs: 5,
      consecutiveErrors: 0,
    });
  });
});
