export const imageGeneration = {
  version: 78,
  name: 'image-generation',
  sql: `
CREATE TABLE image_generation_requests (
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 material_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 slots TEXT NOT NULL CHECK(json_valid(slots) AND json_type(slots)='array'),
 standalone INTEGER NOT NULL CHECK(standalone IN (0,1)),
 expires_at INTEGER NOT NULL,
 send_id INTEGER NOT NULL UNIQUE, attachment TEXT, vk_attempted_at INTEGER, receipt TEXT,
 publishing INTEGER NOT NULL DEFAULT 0, publication_retries INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX image_generation_requests_material ON image_generation_requests(material_id);
CREATE TABLE image_generation_attempts (
 id INTEGER PRIMARY KEY,
 job_id INTEGER REFERENCES image_generation_requests(job_id) ON DELETE SET NULL,
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, user_id TEXT NOT NULL,
 ordinal INTEGER NOT NULL, held_at INTEGER NOT NULL, attempted_at INTEGER,
 state TEXT NOT NULL CHECK(state IN ('reserved','attempted','ready','rejected')),
 photo TEXT, input_tokens INTEGER, output_tokens INTEGER,
 UNIQUE(job_id,ordinal),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX image_generation_budget ON image_generation_attempts(chat_id,generation,held_at);
CREATE INDEX image_generation_expiry ON image_generation_attempts(held_at);
CREATE TRIGGER image_generation_release BEFORE DELETE ON image_generation_requests BEGIN
 DELETE FROM image_generation_attempts WHERE job_id=OLD.job_id AND state IN ('reserved','rejected');
 UPDATE image_generation_attempts SET photo=NULL WHERE job_id=OLD.job_id;
END;
CREATE TRIGGER image_generation_revoke AFTER UPDATE OF state ON queue_jobs
 WHEN NEW.state='terminal' AND NEW.outcome<>'completed' BEGIN
 DELETE FROM image_generation_requests WHERE job_id=NEW.id;
END;
CREATE TRIGGER image_generation_hide AFTER INSERT ON personal_hidden_messages
 WHEN NEW.disputed=0 BEGIN
 DELETE FROM image_generation_requests WHERE material_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER image_generation_confirm_hide AFTER UPDATE OF disputed ON personal_hidden_messages
 WHEN NEW.disputed=0 BEGIN
 DELETE FROM image_generation_requests WHERE material_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER image_generation_platform_delete AFTER INSERT ON recap_recovery_sources
 WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM image_generation_requests WHERE material_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER image_generation_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources
 WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM image_generation_requests WHERE material_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
`,
} as const;
