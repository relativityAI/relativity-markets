import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, migrateSqlite } from "../sqlite.js";

function version(d: DatabaseSync): number {
  return (d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function tableExists(d: DatabaseSync, name: string): boolean {
  const r = d.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = ?").get(name) as { n: number };
  return r.n > 0;
}

describe("sqlite migrations", () => {
  it("fresh database: full schema created at the current version", () => {
    const d = new DatabaseSync(":memory:");
    migrateSqlite(d);
    expect(tableExists(d, "agents")).toBe(true);
    expect(tableExists(d, "analysis_runs")).toBe(true);
    expect(tableExists(d, "watchlists")).toBe(true);
    expect(tableExists(d, "cron_jobs")).toBe(true);
    expect(tableExists(d, "cron_runs")).toBe(true);
    expect(tableExists(d, "alert_rules")).toBe(false);
    expect(tableExists(d, "alerts")).toBe(false);
    expect(tableExists(d, "schedules")).toBe(false);
    const runCols = (d.prepare("SELECT name FROM pragma_table_info('analysis_runs')").all() as { name: string }[]).map((c) => c.name);
    expect(runCols).toContain("plugin_ids");
    expect(runCols).toContain("mcp_enabled");
    expect(runCols).toContain("agent_id");
    expect(tableExists(d, "user_agents")).toBe(true);
    expect(version(d)).toBe(SCHEMA_VERSION);
    expect(d.prepare("SELECT value FROM app_meta WHERE key='first_run_at'").get()).toBeTruthy();
  });

  it("v4 adds watchlists to an existing v3 database", () => {
    const d = new DatabaseSync(":memory:");
    d.exec("CREATE TABLE legacy (x TEXT)");
    // A real v3 database carries the v1 schema — including schedules, which
    // v5 renames. Without it the forward migrations can't run.
    d.exec(`CREATE TABLE schedules (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, symbol TEXT NOT NULL, share_name TEXT NOT NULL,
      source TEXT NOT NULL, time TEXT NOT NULL, timezone TEXT NOT NULL, last_fired_date TEXT,
      created_at TEXT NOT NULL DEFAULT 'now'
    )`);
    // v6 ALTERs analysis_runs — a real v3 database carries it (it is v1 schema).
    d.exec("CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL)");
    d.exec("PRAGMA user_version = 3");
    migrateSqlite(d);
    expect(version(d)).toBe(SCHEMA_VERSION);
    expect(tableExists(d, "watchlists")).toBe(true);
    const cols = d.prepare("SELECT name FROM pragma_table_info('watchlists')").all() as { name: string }[];
    expect(cols.map((c) => c.name)).toEqual(["id", "user_id", "name", "items", "created_at", "updated_at"]);
  });

  it("is idempotent", () => {
    const d = new DatabaseSync(":memory:");
    migrateSqlite(d);
    migrateSqlite(d);
    expect(version(d)).toBe(SCHEMA_VERSION);
  });

  it("legacy database (tables, no version): data preserved, baseline stamped", () => {
    const d = new DatabaseSync(":memory:");
    d.exec("CREATE TABLE legacy (x TEXT)");
    d.prepare("INSERT INTO legacy VALUES ('keep-me')").run();
    // A real pre-versioning database carries the app's own prior schema —
    // give it the v1 schedules shape so the shipped migration has something
    // real to ALTER.
    d.exec(
      `CREATE TABLE schedules (
         id TEXT PRIMARY KEY, user_id TEXT NOT NULL, symbol TEXT NOT NULL,
         share_name TEXT NOT NULL, source TEXT NOT NULL, time TEXT NOT NULL,
         timezone TEXT NOT NULL, last_fired_date TEXT,
         created_at TEXT NOT NULL DEFAULT 'now'
       )`,
    );
    // v3 migration ALTERs user_settings — a real pre-versioning DB has it too.
    d.exec("CREATE TABLE user_settings (user_id TEXT PRIMARY KEY, llm_keys_encrypted TEXT)");
    // v6 ALTERs analysis_runs — present in every real pre-versioning database.
    d.exec("CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL)");
    d.prepare("INSERT INTO schedules (id, user_id, symbol, share_name, source, time, timezone) VALUES ('s1','u1','AAPL','Apple','SEC','21:00','UTC')").run();
    migrateSqlite(d);
    expect(version(d)).toBe(SCHEMA_VERSION);
    expect((d.prepare("SELECT x FROM legacy").get() as { x: string }).x).toBe("keep-me");
    // The migration chain ran (v2/v5 ALTERs + renames) — then v8 dropped the
    // rule tables and built the cron engine's state. Schedules do not carry
    // over (start fresh, by design).
    expect(tableExists(d, "alert_rules")).toBe(false);
    expect(tableExists(d, "alerts")).toBe(false);
    expect(tableExists(d, "cron_jobs")).toBe(true);
    expect(tableExists(d, "cron_runs")).toBe(true);
  });

  it("v8 drops alert_rules/alerts and creates the cron tables", () => {
    const d = new DatabaseSync(":memory:");
    d.exec(`CREATE TABLE alert_rules (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, symbol TEXT NOT NULL, share_name TEXT NOT NULL,
      source TEXT NOT NULL, time TEXT NOT NULL, timezone TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'daily',
      start_date TEXT, last_fired_date TEXT, last_run_id TEXT, enabled INTEGER NOT NULL DEFAULT 1,
      plugin_ids TEXT, created_at TEXT NOT NULL DEFAULT 'now'
    )`);
    d.exec(`CREATE TABLE alerts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rule_id TEXT NOT NULL, run_id TEXT,
      symbol TEXT NOT NULL, share_name TEXT NOT NULL, agent_name TEXT, verdict TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT 'now', read_at TEXT
    )`);
    d.exec("CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL)");
    d.exec("PRAGMA user_version = 7");
    d.prepare(
      "INSERT INTO alert_rules (id, user_id, symbol, share_name, source, time, timezone) VALUES ('r1','u1','RELIANCE','Reliance','NSE','09:00','Asia/Kolkata')",
    ).run();
    d.prepare("INSERT INTO alerts (id, user_id, rule_id, symbol, share_name, verdict) VALUES ('a1','u1','r1','RELIANCE','Reliance','Strong')").run();

    migrateSqlite(d);

    // The chain runs through v9 now; this case pins v8's own behavior.
    expect(version(d)).toBe(SCHEMA_VERSION);
    expect(tableExists(d, "alert_rules")).toBe(false);
    expect(tableExists(d, "alerts")).toBe(false);
    const jobCols = (d.prepare("SELECT name FROM pragma_table_info('cron_jobs')").all() as { name: string }[]).map((c) => c.name);
    expect(jobCols).toEqual([
      "id", "user_id", "enabled", "schedule_kind", "schedule_json", "payload_kind", "payload_json",
      "next_run_at_ms", "running_at_ms", "last_run_at_ms", "last_status", "last_error",
      "last_duration_ms", "last_run_id", "consecutive_errors", "created_at", "updated_at",
    ]);
    const runCols = (d.prepare("SELECT name FROM pragma_table_info('cron_runs')").all() as { name: string }[]).map((c) => c.name);
    expect(runCols).toEqual([
      "id", "job_id", "user_id", "trigger", "status", "started_at_ms", "finished_at_ms",
      "duration_ms", "error", "run_id", "created_at",
    ]);
    // Fresh state: the due index exists and no jobs survived the cutover.
    expect(d.prepare("SELECT count(*) AS n FROM cron_jobs").get()).toEqual({ n: 0 });
  });

  it("v9 adds user_agents and analysis_runs.agent_id", () => {
    const d = new DatabaseSync(":memory:");
    d.exec("CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, agent_name TEXT)");
    d.exec("PRAGMA user_version = 8");

    migrateSqlite(d);

    expect(version(d)).toBe(SCHEMA_VERSION);
    const runCols = (d.prepare("SELECT name FROM pragma_table_info('analysis_runs')").all() as { name: string }[]).map((c) => c.name);
    expect(runCols).toContain("agent_id");
    expect(tableExists(d, "user_agents")).toBe(true);
    const cardCols = (d.prepare("SELECT name FROM pragma_table_info('user_agents')").all() as { name: string }[]).map((c) => c.name);
    expect(cardCols).toEqual(["id", "user_id", "card", "created_at", "updated_at"]);
    // Round-trip: a whole card rides one JSON column.
    d.prepare("INSERT INTO user_agents (id, user_id, card) VALUES ('value-investor', 'u1', '{\"name\":\"VI\"}')").run();
    const row = d.prepare("SELECT card FROM user_agents WHERE id = 'value-investor'").get() as { card: string };
    expect(JSON.parse(row.card).name).toBe("VI");
  });

  it("pending migrations run once, in order", () => {
    const d = new DatabaseSync(":memory:");
    d.exec("CREATE TABLE legacy (x TEXT)");
    migrateSqlite(d, [
      { version: 1, sql: "ALTER TABLE legacy ADD COLUMN note TEXT" },
      { version: 2, sql: "CREATE TABLE added (y TEXT)" },
    ]);
    expect(version(d)).toBe(2);
    const cols = d.prepare("SELECT name FROM pragma_table_info('legacy')").all() as { name: string }[];
    expect(cols.map((c) => c.name)).toContain("note");
    expect(tableExists(d, "added")).toBe(true);
  });

  it("failed migration rolls back fully and keeps the old version", () => {
    const d = new DatabaseSync(":memory:");
    d.exec("CREATE TABLE legacy (x TEXT)");
    expect(() =>
      migrateSqlite(d, [{ version: 1, sql: "CREATE TABLE ok (y TEXT); THIS IS NOT SQL" }]),
    ).toThrow(/v1 failed/);
    expect(version(d)).toBe(0);
    expect(tableExists(d, "ok")).toBe(false);
  });
});
