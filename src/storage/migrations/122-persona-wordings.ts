export const personaWordings = {
  version: 122,
  name: 'persona-wordings',
  sql: `
CREATE TABLE persona_wordings (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, delivery TEXT NOT NULL,
 expires_at INTEGER NOT NULL, wording TEXT,
 PRIMARY KEY(chat_id,generation,delivery),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX persona_wordings_expiry ON persona_wordings(expires_at);
ALTER TABLE disclosure_publications ADD COLUMN wording_failed_at INTEGER;
ALTER TABLE disclosure_publications ADD COLUMN wording_prefix TEXT;
ALTER TABLE speech_jobs ADD COLUMN wording_version TEXT;
`,
} as const;
