export const tokenBreakdown = {
  version: 134,
  name: 'token-breakdown',
  sql: `
CREATE TABLE model_cost_details(
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, attempt_key TEXT NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose IN ('main','subagent','initiative','profile_update','gate_name','gate_initiative','summary','recap','fragment','day','rolling','mode','other')),
 job_id INTEGER, stage INTEGER, step INTEGER, branch INTEGER,
 sent_at INTEGER NOT NULL, ended_at INTEGER, reasoning INTEGER, retry INTEGER NOT NULL DEFAULT 0,
 history_estimate INTEGER, schema_estimate INTEGER, tool_estimate INTEGER,
 PRIMARY KEY(chat_id,generation,attempt_key),
 FOREIGN KEY(chat_id,generation,attempt_key) REFERENCES chat_metrics_attempts(chat_id,generation,attempt_key) ON DELETE CASCADE
) STRICT;
CREATE INDEX model_cost_job ON model_cost_details(chat_id,generation,job_id,stage);
CREATE INDEX model_cost_time ON model_cost_details(chat_id,generation,sent_at);
CREATE TABLE token_work_reports(
 job_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 received_at INTEGER NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, direct INTEGER NOT NULL DEFAULT 0,
 planned_at INTEGER, confirmed_at INTEGER, static INTEGER NOT NULL DEFAULT 0,
 paused_at INTEGER, pause_ms INTEGER NOT NULL DEFAULT 0, result TEXT,
 sending_at INTEGER, delivered_at INTEGER, sends INTEGER NOT NULL DEFAULT 0,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX token_work_period ON token_work_reports(chat_id,generation,received_at);
CREATE INDEX token_work_expiry ON token_work_reports(received_at);
CREATE TABLE token_work_intervals(
 job_id INTEGER NOT NULL REFERENCES token_work_reports(job_id) ON DELETE CASCADE,
 stage INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('stage','tool','assembly','upload','mode')),
 CHECK(end>=start)
) STRICT;
CREATE INDEX token_work_interval_job ON token_work_intervals(job_id,stage);
CREATE TABLE summary_wait(
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL,
 PRIMARY KEY(chat_id,generation),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
`,
} as const;
