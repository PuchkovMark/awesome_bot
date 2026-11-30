export const recapRequests = {
  version: 71, name: 'recap-requests',
  sql: `
ALTER TABLE recap_clarifications ADD COLUMN timezone TEXT;
ALTER TABLE chat_summaries ADD COLUMN recap_job_id INTEGER REFERENCES queue_jobs(id) ON DELETE SET NULL;
CREATE INDEX chat_summary_recap_claim ON chat_summaries(recap_job_id) WHERE recap_job_id IS NOT NULL;
CREATE TABLE recap_requests (
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 root_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL CHECK(ends_at>starts_at),
 timezone TEXT NOT NULL, attempts_json TEXT, publication_retries INTEGER NOT NULL DEFAULT 0, turn_after INTEGER NOT NULL DEFAULT 0,
 publishing INTEGER NOT NULL DEFAULT 0 CHECK(publishing IN (0,1))
) STRICT;
CREATE TABLE recap_request_notes (
 job_id INTEGER NOT NULL REFERENCES recap_requests(job_id) ON DELETE CASCADE,
 summary_id INTEGER NOT NULL REFERENCES chat_summaries(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, note TEXT NOT NULL,
 PRIMARY KEY(job_id,summary_id,fingerprint)
) STRICT;
CREATE TABLE recap_request_parts (
 job_id INTEGER NOT NULL REFERENCES recap_requests(job_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, fingerprint TEXT NOT NULL, send_id INTEGER NOT NULL UNIQUE,
 attempted_at INTEGER, receipt TEXT, confirmed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(job_id,ordinal)
) STRICT;
CREATE TRIGGER discard_revoked_recap AFTER UPDATE OF state ON queue_jobs
WHEN NEW.state='terminal' AND NEW.outcome<>'completed'
BEGIN DELETE FROM recap_requests WHERE job_id=NEW.id; END;
`,
} as const;
