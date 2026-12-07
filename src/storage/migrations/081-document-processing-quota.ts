export const documentProcessingQuota = {
  version: 81,
  name: 'document-processing-quota',
  sql: `
CREATE TABLE document_processing_quota (
 job_id INTEGER PRIMARY KEY,
 chat_id TEXT NOT NULL,
 generation INTEGER NOT NULL,
 user_id TEXT NOT NULL,
 held_until INTEGER NOT NULL,
 started_at INTEGER,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX document_quota_scope ON document_processing_quota(chat_id,generation);
CREATE INDEX document_quota_expiry ON document_processing_quota(started_at,held_until);
CREATE TRIGGER document_quota_release AFTER DELETE ON document_requests BEGIN
 DELETE FROM document_processing_quota WHERE job_id=OLD.job_id AND started_at IS NULL;
END;
`,
} as const;
