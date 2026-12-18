export const taskChoice = {
  version: 118,
  name: 'task-choice',
  sql: `
ALTER TABLE long_tasks ADD COLUMN managed INTEGER NOT NULL DEFAULT 0 CHECK(managed IN(0,1));
ALTER TABLE long_tasks ADD COLUMN stage_started INTEGER;
ALTER TABLE long_task_sources ADD COLUMN amendment INTEGER NOT NULL DEFAULT 0 CHECK(amendment IN(0,1));
CREATE TABLE task_choices(
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 decision TEXT NOT NULL CHECK(json_valid(decision)),
 started_at INTEGER NOT NULL, decided_at INTEGER NOT NULL
) STRICT;
CREATE TABLE long_task_edits(
 reply_job INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 job_id INTEGER NOT NULL REFERENCES long_tasks(job_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX long_edits_by_task ON long_task_edits(job_id);
CREATE TRIGGER task_choice_done AFTER UPDATE OF state ON queue_jobs WHEN NEW.state='terminal' BEGIN
 DELETE FROM task_choices WHERE job_id=NEW.id;
 DELETE FROM long_task_edits WHERE reply_job=NEW.id;
END;
`,
} as const;
