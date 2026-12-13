export const pendingWebPhotos = {
  version: 96,
  name: 'pending-web-photos',
  sql: `
ALTER TABLE image_generation_requests ADD COLUMN caption TEXT;
CREATE TABLE pending_web_photos(
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 sources TEXT NOT NULL CHECK(json_valid(sources))
) STRICT;
CREATE INDEX pending_web_photos_expiry ON pending_web_photos(expires_at);
CREATE TRIGGER pending_web_photos_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM pending_web_photos WHERE NEW.message_id IN (SELECT value FROM json_each(sources));
END;
CREATE TRIGGER pending_web_photos_hidden AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM pending_web_photos WHERE NEW.message_id IN (SELECT value FROM json_each(sources));
END;
CREATE TRIGGER pending_web_photos_delete AFTER DELETE ON messages WHEN EXISTS (SELECT 1 FROM pending_web_photos) BEGIN
 DELETE FROM pending_web_photos WHERE OLD.id IN (SELECT value FROM json_each(sources));
END;
CREATE TRIGGER pending_web_photos_source AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM pending_web_photos WHERE NEW.message_id IN (SELECT value FROM json_each(sources));
END;
CREATE TRIGGER pending_web_photos_source_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM pending_web_photos WHERE NEW.message_id IN (SELECT value FROM json_each(sources));
END;
`,
} as const;
