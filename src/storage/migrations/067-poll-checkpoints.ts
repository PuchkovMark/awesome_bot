export const pollCheckpoints = {
  version: 67,
  name: 'poll-checkpoints',
  sql: `
CREATE TABLE poll_checkpoints (
  platform TEXT PRIMARY KEY, stream_id TEXT NOT NULL, position TEXT,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991)
) STRICT;
CREATE TABLE connection_poll_gaps (
  chat_id TEXT PRIMARY KEY, generation INTEGER NOT NULL,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
`,
} as const;
