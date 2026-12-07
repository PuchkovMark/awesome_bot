export const reminderListDisclosure = {
  version: 81, name: 'reminder-list-disclosure',
  sql: `
CREATE TABLE reminder_list_disclosures (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, version INTEGER NOT NULL,
 PRIMARY KEY(chat_id,generation),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
`,
} as const;
