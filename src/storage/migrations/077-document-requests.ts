export const documentRequests = {
  version: 77,
  name: 'document-requests',
  sql: `
CREATE TABLE document_requests (
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 source_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, attempts_json TEXT,
 result_text TEXT, filename TEXT, result_bytes BLOB, result_photo TEXT,
 send_id INTEGER NOT NULL UNIQUE,
 attachment TEXT, photo_attachment TEXT, attempted_at INTEGER, receipt TEXT,
 turn_after INTEGER NOT NULL DEFAULT 0,
 publication_retries INTEGER NOT NULL DEFAULT 0, processing_retries INTEGER NOT NULL DEFAULT 0,
 expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX document_requests_source ON document_requests(source_id);
CREATE TABLE document_request_notes (
 job_id INTEGER NOT NULL REFERENCES document_requests(job_id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, note TEXT NOT NULL,
 PRIMARY KEY(job_id,fingerprint)
) STRICT;
CREATE TRIGGER document_requests_revocation AFTER UPDATE OF state ON queue_jobs
 WHEN NEW.state='terminal' AND NEW.outcome<>'completed'
BEGIN DELETE FROM document_requests WHERE job_id=NEW.id; END;
CREATE TRIGGER document_requests_personal_erasure AFTER INSERT ON personal_hidden_messages
 WHEN NEW.disputed=0 BEGIN
 DELETE FROM document_requests WHERE source_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER document_requests_confirm_erasure AFTER UPDATE OF disputed ON personal_hidden_messages
 WHEN NEW.disputed=0 BEGIN
 DELETE FROM document_requests WHERE source_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER document_requests_platform_delete AFTER INSERT ON recap_recovery_sources
 WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM document_requests WHERE source_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER document_requests_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources
 WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM document_requests WHERE source_id=NEW.message_id
 OR job_id IN (SELECT id FROM queue_jobs WHERE message_id=NEW.message_id);
END;
`,
} as const;
