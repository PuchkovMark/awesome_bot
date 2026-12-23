export const documentQuotaExceptions = {
  version: 123,
  name: 'document-quota-exceptions',
  sql: `
CREATE TABLE document_quota_exceptions (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 PRIMARY KEY(chat_id,generation),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
`,
} as const;
