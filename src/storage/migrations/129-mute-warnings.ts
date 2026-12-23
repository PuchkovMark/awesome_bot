export const muteWarnings = {
  version: 129,
  name: 'mute-warnings',
  sql: `
CREATE TABLE mute_warnings(
  message_id INTEGER PRIMARY KEY,
  revision TEXT NOT NULL REFERENCES chat_restrictions(revision) ON DELETE CASCADE,
  FOREIGN KEY(message_id) REFERENCES message_references(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX mute_warnings_revision ON mute_warnings(revision);
`,
} as const;
