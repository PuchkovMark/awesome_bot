export const groupChoices = {
  version: 97, name: 'group-choices',
  sql: `
CREATE TABLE group_choices(
  question INTEGER PRIMARY KEY,
  original INTEGER NOT NULL,
  chat_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  confirmed_at INTEGER NOT NULL,
  consumed INTEGER UNIQUE,
  FOREIGN KEY(question,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(original,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX group_choices_open ON group_choices(chat_id,generation,confirmed_at) WHERE consumed IS NULL;
ALTER TABLE group_reply_assessments ADD COLUMN followup_question INTEGER;
CREATE UNIQUE INDEX group_reply_choice ON group_reply_assessments(followup_question) WHERE followup_question IS NOT NULL;
`,
} as const;
