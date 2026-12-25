/**
 * Local-first storage — a single SQLite file (node:sqlite, zero native deps).
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { config } from "../api/config.js";
import { log } from "../api/logger.js";

let db: DatabaseSync | null = null;

export function getSqlite(): DatabaseSync {
  if (db) return db;
  const file = resolve(config.sqlitePath);
  mkdirSync(dirname(file), { recursive: true });
  const handle = new DatabaseSync(file);
  // busy_timeout FIRST: every pragma and statement below then waits for a
  // concurrent cold-start instead of failing SQLITE_BUSY. Vitest forks open
  // this same file in parallel, and `journal_mode = WAL` needs a brief
  // exclusive lock — ordering these the other way made the first worker to
  // lose the race throw "database is locked".
  handle.exec("PRAGMA busy_timeout = 5000");
  handle.exec("PRAGMA journal_mode = WAL");
  handle.exec("PRAGMA foreign_keys = ON");
  try {
    migrateSqlite(handle);
  } catch (e) {
    // Never cache a half-initialized handle: `db` is assigned only after the
    // schema is in place, so a failed init is retried on the next call
    // instead of serving "no such table" forever.
    handle.close();
    throw e;
  }
  db = handle;
  log.info("[sqlite]", `opened ${file}`);
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS user_settings (
  user_id               TEXT PRIMARY KEY,
  voyager_key_encrypted TEXT,
  llm_keys_encrypted    TEXT NOT NULL DEFAULT '{}',
  key_version           INTEGER,
  defaults_deleted      INTEGER NOT NULL DEFAULT 0,
  deleted_preset_keys   TEXT NOT NULL DEFAULT '[]',
  prefs                 TEXT NOT NULL DEFAULT '{}',
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS user_activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  method     TEXT NOT NULL,
  path       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS user_activity_user_id_idx ON user_activity (user_id);
CREATE TABLE IF NOT EXISTS agents (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  name              TEXT NOT NULL,
  source            TEXT NOT NULL DEFAULT 'NSE',
  persona           TEXT DEFAULT '{}',
  configuration     TEXT DEFAULT '{}',
  asset_evaluation  TEXT DEFAULT '{"qualitative":[],"quantitative":[]}',
  macro_evaluation  TEXT DEFAULT '{"qualitative":[],"quantitative":[]}',
  md_config         TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_agents_user_id ON agents(user_id);
CREATE TABLE IF NOT EXISTS skills (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  skill_id    TEXT NOT NULL,
  markdown    TEXT NOT NULL,
  files       TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, skill_id)
);
CREATE INDEX IF NOT EXISTS skills_user_idx ON skills (user_id);
CREATE TABLE IF NOT EXISTS cron_jobs (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  enabled            INTEGER NOT NULL DEFAULT 1,
  schedule_kind      TEXT NOT NULL,
  schedule_json      TEXT NOT NULL,
  payload_kind       TEXT NOT NULL,
  payload_json       TEXT NOT NULL,
  next_run_at_ms     INTEGER,
  running_at_ms      INTEGER,
  last_run_at_ms     INTEGER,
  last_status        TEXT,
  last_error         TEXT,
  last_duration_ms   INTEGER,
  last_run_id        TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS cron_jobs_due_idx ON cron_jobs (enabled, next_run_at_ms);
CREATE INDEX IF NOT EXISTS cron_jobs_user_idx ON cron_jobs (user_id);
CREATE TABLE IF NOT EXISTS cron_runs (
  id             TEXT PRIMARY KEY,
  job_id         TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  trigger        TEXT NOT NULL,
  status         TEXT NOT NULL,
  started_at_ms  INTEGER NOT NULL,
  finished_at_ms INTEGER,
  duration_ms    INTEGER,
  error          TEXT,
  run_id         TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS cron_runs_job_idx ON cron_runs (job_id, started_at_ms DESC);
CREATE TABLE IF NOT EXISTS watchlists (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  items       TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS watchlists_user_idx ON watchlists (user_id);
CREATE TABLE IF NOT EXISTS portfolios (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  data        TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS portfolios_user_idx ON portfolios (user_id);
CREATE TABLE IF NOT EXISTS analysis_runs (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  status                TEXT DEFAULT 'PENDING',
  symbol                TEXT NOT NULL,
  share_name            TEXT NOT NULL,
  agent_name            TEXT NOT NULL,
  agent_id              TEXT,
  model                 TEXT,
  source                TEXT,
  run_mode              TEXT DEFAULT 'agent',
  skill_id              TEXT,
  skill_ids             TEXT,
  plugin_ids            TEXT,
  mcp_enabled           TEXT,
  yahoo_enabled         INTEGER,
  system_prompt         TEXT,
  inputs                TEXT,
  duration              REAL,
  -- The run's LLM token tally, denormalised off the trace's final usage
  -- event so the insights tab can sum a period without reading every trace.
  tokens_in             INTEGER NOT NULL DEFAULT 0,
  tokens_out            INTEGER NOT NULL DEFAULT 0,
  error                 TEXT,
  total_score           REAL,
  quantitative_score    REAL,
  qualitative_score     REAL,
  fit_low               REAL,
  fit_high              REAL,
  coverage              REAL,
  started_at            TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- The heavyweight blobs sit LAST: SQLite stores row columns in declared
  -- order, so a summary query that never names them (the runs list reads
  -- scores/tokens/verdict only) stops at the small head of the record —
  -- with these mid-row, every list query walked megabytes of overflow
  -- pages per row (~19 MB of workspace each) and the whole app crawled.
  report                TEXT,
  trace                 TEXT DEFAULT '[]',
  workspace             TEXT,
  skill_outputs         TEXT,
  market_snapshot       TEXT
);
CREATE INDEX IF NOT EXISTS idx_analysis_runs_user_id ON analysis_runs(user_id);
CREATE TABLE IF NOT EXISTS user_agents (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  card        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS user_agents_user_idx ON user_agents (user_id);
CREATE TABLE IF NOT EXISTS stock_pulls (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  symbol          TEXT NOT NULL,
  country         TEXT,
  source          TEXT NOT NULL,
  job_id          TEXT,
  status          TEXT DEFAULT 'pending',
  last_pulled_at  TEXT,
  data_available  INTEGER DEFAULT 0,
  records         INTEGER DEFAULT 0,
  error           TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_pulls_user_symbol ON stock_pulls(user_id, symbol, source);
CREATE TABLE IF NOT EXISTS api_usage (
  day         TEXT NOT NULL,
  provider    TEXT NOT NULL,
  key_ref     TEXT NOT NULL,
  model_id    TEXT NOT NULL,
  requests    INTEGER NOT NULL DEFAULT 0,
  tokens_in   INTEGER NOT NULL DEFAULT 0,
  tokens_out  INTEGER NOT NULL DEFAULT 0,
  failures    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider, key_ref, model_id)
);
CREATE TABLE IF NOT EXISTS builder_sessions (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id            TEXT NOT NULL,
  user_id               TEXT NOT NULL,
  turn_index            INTEGER,
  user_message          TEXT,
  agent_draft_snapshot  TEXT,
  annotations           TEXT,
  sources               TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS plugins (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  display_name   TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  origin         TEXT NOT NULL DEFAULT 'custom',
  verified       INTEGER NOT NULL DEFAULT 0,
  listed_date    TEXT,
  version        TEXT,
  version_date   TEXT,
  license        TEXT,
  safety         TEXT,
  sources        TEXT NOT NULL DEFAULT '[]',
  categories     TEXT NOT NULL DEFAULT '[]',
  developer_url  TEXT,
  install_source TEXT,
  country        TEXT,
  avatar         TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS watchlist_agents (
  watchlist_id TEXT NOT NULL,
  agent_id     TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (watchlist_id, agent_id)
);
CREATE INDEX IF NOT EXISTS watchlist_agents_user_idx ON watchlist_agents (user_id);
CREATE TABLE IF NOT EXISTS batch_runs (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  watchlist_id TEXT NOT NULL,
  agent_ids    TEXT NOT NULL DEFAULT '[]',
  total        INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'RUNNING',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS batch_runs_watchlist_idx ON batch_runs (watchlist_id, created_at DESC);
ALTER TABLE analysis_runs ADD COLUMN batch_id TEXT;
CREATE INDEX IF NOT EXISTS idx_analysis_runs_batch ON analysis_runs(batch_id);
CREATE TABLE IF NOT EXISTS chat_sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  portfolio_id TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS chat_sessions_portfolio_idx ON chat_sessions (user_id, portfolio_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS chat_messages (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  role       TEXT NOT NULL,
  text       TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'complete',
  error      TEXT,
  trace      TEXT NOT NULL DEFAULT '[]',
  model      TEXT,
  agent_id   TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS chat_messages_session_idx ON chat_messages (session_id, seq);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  workflow_slug TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'QUEUED',
  trigger       TEXT NOT NULL DEFAULT 'manual',
  context       TEXT NOT NULL DEFAULT '{}',
  total_steps   INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at    TEXT,
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_user ON workflow_runs(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS workflow_steps (
  id              TEXT PRIMARY KEY,
  workflow_run_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  node_id         TEXT NOT NULL,
  kind            TEXT NOT NULL,
  label           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'PENDING',
  config          TEXT NOT NULL DEFAULT '{}',
  entity          TEXT,
  analysis_run_id TEXT,
  output          TEXT,
  error           TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at      TEXT,
  finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_steps_run ON workflow_steps(workflow_run_id, seq);
CREATE TABLE IF NOT EXISTS opportunity_cards (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  kind            TEXT NOT NULL,
  workflow_run_id TEXT,
  analysis_run_id TEXT,
  title           TEXT NOT NULL,
  one_liner       TEXT NOT NULL DEFAULT '',
  payload         TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_opportunity_cards_user ON opportunity_cards(user_id, kind, created_at DESC);
ALTER TABLE analysis_runs ADD COLUMN workflow_run_id TEXT;
CREATE INDEX IF NOT EXISTS idx_analysis_runs_workflow ON analysis_runs(workflow_run_id);
`;

function ensureSchema(d: DatabaseSync): void {
  d.exec(SCHEMA);
  // First-run stamp — Settings shows it as the local user's start date.
  d.prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('first_run_at', ?)")
    .run(new Date().toISOString());
}

/**
 * Forward-only schema versioning for the local SQLite file.
 *
 * SCHEMA_VERSION is the schema shape this release ships. Fresh databases are
 * created by ensureSchema() at the current version and skip migrations.
 * Existing databases (docker volumes that survive an upgrade) carry
 * user_version from the release that created them; every MIGRATIONS entry
 * with a higher version runs once, transactionally, in order.
 *
 * When the schema changes: append a {version, sql} entry (never edit old
 * ones), bump SCHEMA_VERSION to match, and cover it in db/tests.
 */
export const SCHEMA_VERSION = 17;

// v2: scheduled-run frequencies (daily/weekly/biweekly/monthly) — frequency
// plus the first-run date the recurrence is anchored to. Existing rows keep
// firing daily via the defaults.
export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 2,
    sql: "ALTER TABLE schedules ADD COLUMN frequency TEXT NOT NULL DEFAULT 'daily';\nALTER TABLE schedules ADD COLUMN start_date TEXT;",
  },
  {
    version: 3,
    sql: "ALTER TABLE user_settings ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}';",
  },
  {
    version: 4,
    sql: `CREATE TABLE IF NOT EXISTS watchlists (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  items       TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS watchlists_user_idx ON watchlists (user_id);`,
  },
  // v10: portfolios — one JSON payload (trades/dividends/benchmarks/interviews/
  // navSeries) per row; holdings and every metric are computed, never stored.
  {
    version: 10,
    sql: `CREATE TABLE IF NOT EXISTS portfolios (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  data        TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS portfolios_user_idx ON portfolios (user_id);`,
  },
  // v5: schedules -> alert_rules (the feature is alerts: a rule watches a
  // symbol on a cadence, each fired run's verdict becomes an alert row).
  // Renamed in place so existing rows keep firing; enabled defaults to 1.
  {
    version: 5,
    // ponytail: the old schedules_user_idx index keeps its name on migrated
    // DBs (SQLite has no ALTER INDEX IF EXISTS; index names don't matter).
    sql: `ALTER TABLE schedules RENAME TO alert_rules;
ALTER TABLE alert_rules ADD COLUMN last_run_id TEXT;
ALTER TABLE alert_rules ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS alerts (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  rule_id     TEXT NOT NULL,
  run_id      TEXT,
  symbol      TEXT NOT NULL,
  share_name  TEXT NOT NULL,
  agent_name  TEXT,
  verdict     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  read_at     TEXT
);
CREATE INDEX IF NOT EXISTS alerts_user_idx ON alerts (user_id, created_at);`,
  },
  // v6: plugins replace the agents+skills concept. A plugin is a directory on
  // disk; this row holds the metadata the UI edits (sources, tags, version…).
  // Runs and alert rules gain the plugin reference (plugin_ids JSON) and runs
  // remember which MCP servers were enabled (mcp_enabled JSON).
  {
    version: 6,
    sql: `CREATE TABLE IF NOT EXISTS plugins (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  display_name   TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  origin         TEXT NOT NULL DEFAULT 'custom',
  verified       INTEGER NOT NULL DEFAULT 0,
  listed_date    TEXT,
  version        TEXT,
  version_date   TEXT,
  license        TEXT,
  safety         TEXT,
  sources        TEXT NOT NULL DEFAULT '[]',
  categories     TEXT NOT NULL DEFAULT '[]',
  developer_url  TEXT,
  install_source TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
ALTER TABLE analysis_runs ADD COLUMN plugin_ids TEXT;
ALTER TABLE analysis_runs ADD COLUMN mcp_enabled TEXT;
ALTER TABLE alert_rules ADD COLUMN plugin_ids TEXT;`,
  },
  // v7: plugin identity extras — `country` (optional ISO-2 code; empty = any)
  // and `avatar` (custom image URL; empty = the generated DiceBear mark).
  {
    version: 7,
    sql: "ALTER TABLE plugins ADD COLUMN country TEXT;\nALTER TABLE plugins ADD COLUMN avatar TEXT;",
  },
  // v8: the alert-rule ticker becomes a cron engine. Jobs persist their own
  // next-run state, reservation and failure streak (cron_jobs) and every fire
  // lands in history (cron_runs). The old rule/alert tables are dropped —
  // schedules do not carry over (start fresh, by design).
  {
    version: 8,
    sql: `DROP TABLE IF EXISTS alert_rules;
DROP TABLE IF EXISTS alerts;
CREATE TABLE IF NOT EXISTS cron_jobs (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  enabled            INTEGER NOT NULL DEFAULT 1,
  schedule_kind      TEXT NOT NULL,
  schedule_json      TEXT NOT NULL,
  payload_kind       TEXT NOT NULL,
  payload_json       TEXT NOT NULL,
  next_run_at_ms     INTEGER,
  running_at_ms      INTEGER,
  last_run_at_ms     INTEGER,
  last_status        TEXT,
  last_error         TEXT,
  last_duration_ms   INTEGER,
  last_run_id        TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS cron_jobs_due_idx ON cron_jobs (enabled, next_run_at_ms);
CREATE INDEX IF NOT EXISTS cron_jobs_user_idx ON cron_jobs (user_id);
CREATE TABLE IF NOT EXISTS cron_runs (
  id             TEXT PRIMARY KEY,
  job_id         TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  trigger        TEXT NOT NULL,
  status         TEXT NOT NULL,
  started_at_ms  INTEGER NOT NULL,
  finished_at_ms INTEGER,
  duration_ms    INTEGER,
  error          TEXT,
  run_id         TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS cron_runs_job_idx ON cron_runs (job_id, started_at_ms DESC);`,
  },
  // v9: the modular agent system — user-defined agent cards (user_agents,
  // whole card as JSON) and the run↔agent link (analysis_runs.agent_id;
  // "default" = the built-in card in harness/agents/).
  {
    version: 9,
    sql: `ALTER TABLE analysis_runs ADD COLUMN agent_id TEXT;
CREATE TABLE IF NOT EXISTS user_agents (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  card        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS user_agents_user_idx ON user_agents (user_id);`,
  },
  // v11: watchlist batch runs — a watchlist links global agent cards
  // (watchlist_agents); each batch (batch_runs) fans out stock × agent runs
  // tagged analysis_runs.batch_id, which progress aggregates read.
  {
    version: 11,
    sql: `CREATE TABLE IF NOT EXISTS watchlist_agents (
  watchlist_id TEXT NOT NULL,
  agent_id     TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (watchlist_id, agent_id)
);
CREATE INDEX IF NOT EXISTS watchlist_agents_user_idx ON watchlist_agents (user_id);
CREATE TABLE IF NOT EXISTS batch_runs (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  watchlist_id TEXT NOT NULL,
  agent_ids    TEXT NOT NULL DEFAULT '[]',
  total        INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'RUNNING',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS batch_runs_watchlist_idx ON batch_runs (watchlist_id, created_at DESC);
ALTER TABLE analysis_runs ADD COLUMN batch_id TEXT;
CREATE INDEX IF NOT EXISTS idx_analysis_runs_batch ON analysis_runs(batch_id);`,
  },
  // v12: the run's per-type inputs — the New Run form's fields for the agent
  // type it rode (rendered from AGENT_TYPES' specs). Stored so a retry/rerun
  // keeps them and the prompt can be rebuilt.
  {
    version: 12,
    sql: "ALTER TABLE analysis_runs ADD COLUMN inputs TEXT;",
  },
  // v13: portfolio chat, kept OUT of analysis_runs on purpose — a chat turn is
  // a conversation, not a research report. Sessions are per portfolio; a
  // message carries its own trace so a reopened thread shows the same steps
  // the run page did, without ever becoming a run.
  {
    version: 13,
    sql: `CREATE TABLE IF NOT EXISTS chat_sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  portfolio_id TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS chat_sessions_portfolio_idx ON chat_sessions (user_id, portfolio_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS chat_messages (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  role       TEXT NOT NULL,
  text       TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'complete',
  error      TEXT,
  trace      TEXT NOT NULL DEFAULT '[]',
  model      TEXT,
  agent_id   TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS chat_messages_session_idx ON chat_messages (session_id, seq);`,
  },
  // v14: per-run token tallies (input/output) copied off the trace's usage
  // event — the insights tab sums them per period without reading traces.
  {
    version: 14,
    sql: `ALTER TABLE analysis_runs ADD COLUMN tokens_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE analysis_runs ADD COLUMN tokens_out INTEGER NOT NULL DEFAULT 0;`,
  },
  // v16: the New Run form's yfinance toggle — 0 = the run started without the
  // yfinance toolbox, so a rerun/resume reproduces the same toolbox.
  { version: 16, sql: "ALTER TABLE analysis_runs ADD COLUMN yahoo_enabled INTEGER;" },
  // v17: workflows — a workflow run chains typed steps (input → agent-run →
  // card) over analysis_runs; each finished card lands in opportunity_cards.
  // The run↔workflow link rides analysis_runs.workflow_run_id (the batch_id
  // pattern), so the research table can jump from a run to its workflow.
  // Appended past v16, never slotted below it: every database that already
  // shipped sits at user_version 16 and would skip a v15 entry entirely.
  {
    version: 17,
    sql: `CREATE TABLE IF NOT EXISTS workflow_runs (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  workflow_slug TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'QUEUED',
  trigger       TEXT NOT NULL DEFAULT 'manual',
  context       TEXT NOT NULL DEFAULT '{}',
  total_steps   INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at    TEXT,
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_user ON workflow_runs(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS workflow_steps (
  id              TEXT PRIMARY KEY,
  workflow_run_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  node_id         TEXT NOT NULL,
  kind            TEXT NOT NULL,
  label           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'PENDING',
  config          TEXT NOT NULL DEFAULT '{}',
  entity          TEXT,
  analysis_run_id TEXT,
  output          TEXT,
  error           TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at      TEXT,
  finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_steps_run ON workflow_steps(workflow_run_id, seq);
CREATE TABLE IF NOT EXISTS opportunity_cards (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  kind            TEXT NOT NULL,
  workflow_run_id TEXT,
  analysis_run_id TEXT,
  title           TEXT NOT NULL,
  one_liner       TEXT NOT NULL DEFAULT '',
  payload         TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_opportunity_cards_user ON opportunity_cards(user_id, kind, created_at DESC);
ALTER TABLE analysis_runs ADD COLUMN workflow_run_id TEXT;
CREATE INDEX IF NOT EXISTS idx_analysis_runs_workflow ON analysis_runs(workflow_run_id);`,
  },
];

export function migrateSqlite(
  d: DatabaseSync,
  steps: { version: number; sql: string }[] = MIGRATIONS,
): void {
  // One writer at a time across processes: vitest forks (and the app next to
  // a script) can cold-start the same file together. BEGIN IMMEDIATE takes the
  // write lock before we read anything, so `tables.n` / `user_version` can't
  // go stale mid-flight and two workers can't interleave CREATE + ALTER.
  d.exec("BEGIN IMMEDIATE");
  try {
    const tables = d.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get() as { n: number };
    const userVersion = (d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

    // Fresh install: create the current schema and stamp it — no migrations.
    if (tables.n === 0) {
      ensureSchema(d);
      d.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    } else {
      for (const m of steps) {
        if (m.version <= userVersion) continue;
        try {
          d.exec(m.sql);
          d.exec(`PRAGMA user_version = ${m.version}`);
          log.info("[sqlite]", `applied migration v${m.version}`);
        } catch (e) {
          throw new Error(`sqlite migration v${m.version} failed; rolled back — ${(e as Error).message}`);
        }
      }

      // Legacy database from before versioning existed (tables, user_version 0):
      // stamp the baseline so future migrations trigger on the next upgrade.
      // ponytail: use the highest version actually applied, not the global
      // SCHEMA_VERSION — a caller passing a subset of steps shouldn't jump ahead.
      const maxStep = steps.reduce((m, s) => Math.max(m, s.version), 0);
      const stamped = (d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (stamped < maxStep) d.exec(`PRAGMA user_version = ${maxStep}`);
    }
    d.exec("COMMIT");
  } catch (e) {
    try {
      d.exec("ROLLBACK");
    } catch {
      // nothing left open — the failure beat BEGIN to the lock
    }
    throw e;
  }
}

/** Parse a JSON column that may be a JSON string, already-parsed, or null.
 *  A non-empty string that isn't valid JSON is returned as-is (json_extract
 *  gives bare strings unquoted, e.g. verdict "Fair"). */
export function fromJson<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback;
  if (typeof v !== "string") return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return v ? (v as T) : fallback;
  }
}

export function toJson(v: unknown): string {
  return v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
}
