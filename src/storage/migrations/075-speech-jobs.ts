export const speechJobs = {
  version: 75,
  name: 'speech-jobs',
  sql: `
ALTER TABLE queue_jobs ADD COLUMN voice_command INTEGER NOT NULL DEFAULT 0 CHECK(voice_command IN (0,1,2));
CREATE TABLE speech_jobs (
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 send_id INTEGER NOT NULL CHECK(send_id BETWEEN 1 AND 2147483647),
 selected_id INTEGER, source_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(source_ids)), text TEXT, attachment TEXT, attempted_at INTEGER, observed_through TEXT, receipt TEXT,
 confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1))
) STRICT;
CREATE INDEX speech_pending_sources ON speech_jobs(job_id) WHERE confirmed=0 AND (text IS NOT NULL OR attachment IS NOT NULL);
CREATE TABLE speech_usage (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, attempt_key TEXT NOT NULL, model TEXT NOT NULL,
 duration_ms INTEGER, audio_output_tokens INTEGER,
 PRIMARY KEY(chat_id,generation,attempt_key),
 FOREIGN KEY(chat_id,generation,attempt_key)
   REFERENCES token_budget_attempts(chat_id,generation,attempt_key) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER speech_job_source_removed AFTER DELETE ON messages
 WHEN EXISTS (SELECT 1 FROM speech_jobs WHERE confirmed=0 AND (text IS NOT NULL OR attachment IS NOT NULL))
 BEGIN
 UPDATE speech_jobs SET text=NULL,attachment=NULL
 WHERE confirmed=0 AND (text IS NOT NULL OR attachment IS NOT NULL) AND (selected_id=OLD.id OR OLD.id IN (SELECT value FROM json_each(source_ids)));
END;
CREATE TRIGGER speech_job_source_hidden AFTER INSERT ON personal_hidden_messages BEGIN
 UPDATE speech_jobs SET text=NULL,attachment=NULL WHERE confirmed=0 AND (text IS NOT NULL OR attachment IS NOT NULL) AND
 (selected_id=NEW.message_id OR NEW.message_id IN (SELECT value FROM json_each(source_ids)) OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id));
END;
CREATE TRIGGER speech_job_platform_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 UPDATE speech_jobs SET text=NULL,attachment=NULL WHERE confirmed=0 AND (text IS NOT NULL OR attachment IS NOT NULL) AND
 (selected_id=NEW.message_id OR NEW.message_id IN (SELECT value FROM json_each(source_ids)) OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id));
END;
CREATE TRIGGER speech_job_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 UPDATE speech_jobs SET text=NULL,attachment=NULL WHERE confirmed=0 AND (text IS NOT NULL OR attachment IS NOT NULL) AND
 (selected_id=NEW.message_id OR NEW.message_id IN (SELECT value FROM json_each(source_ids)) OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id));
END;
`,
} as const;
