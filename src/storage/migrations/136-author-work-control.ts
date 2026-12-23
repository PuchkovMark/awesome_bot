export const authorWorkControl = {
  version: 136,
  name: 'author-work-control',
  sql: `
ALTER TABLE queue_jobs ADD COLUMN author_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE long_tasks ADD COLUMN release_parts TEXT CHECK(release_parts IS NULL OR json_valid(release_parts));
CREATE TABLE author_work_pauses(
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 until_at INTEGER NOT NULL,
 reminded INTEGER NOT NULL DEFAULT 0 CHECK(reminded IN(0,1)),
 finishing INTEGER NOT NULL DEFAULT 0 CHECK(finishing IN(0,1))
) STRICT;
CREATE INDEX author_pause_expiry ON author_work_pauses(until_at);
CREATE TABLE author_work_links(
 message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 job_id INTEGER NOT NULL REFERENCES queue_jobs(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX author_links_task ON author_work_links(job_id);
CREATE TABLE author_work_checks(
 reply_job INTEGER NOT NULL REFERENCES queue_jobs(id) ON DELETE CASCADE,
 job_id INTEGER NOT NULL REFERENCES queue_jobs(id) ON DELETE CASCADE,
 PRIMARY KEY(reply_job,job_id), CHECK(reply_job>job_id)
) STRICT;
CREATE INDEX author_checks_task ON author_work_checks(job_id);
CREATE TRIGGER author_work_done AFTER UPDATE OF state ON queue_jobs WHEN NEW.state='terminal' BEGIN
 DELETE FROM author_work_checks WHERE reply_job=NEW.id;
 DELETE FROM author_work_pauses WHERE job_id=NEW.id;
 -- Для уже готового ответа сверка актуальности продолжается вплоть до публикации.
 DELETE FROM author_work_links WHERE job_id=NEW.id AND NEW.outcome IS NOT 'completed';
END;
CREATE TRIGGER author_work_drop AFTER DELETE ON long_tasks BEGIN
 DELETE FROM author_work_pauses WHERE job_id=OLD.job_id;
 DELETE FROM author_work_links WHERE job_id=OLD.job_id;
END;
`,
} as const;
