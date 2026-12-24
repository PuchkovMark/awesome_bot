export const birthdaySources = {
  version: 152, name: 'birthday-sources',
  sql: `
CREATE TABLE birthday_choices (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL REFERENCES chat_connections(generation) ON DELETE CASCADE,
 user_id TEXT NOT NULL, day INTEGER CHECK(day BETWEEN 1 AND 31), month INTEGER CHECK(month BETWEEN 1 AND 12),
 hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)), skip INTEGER NOT NULL DEFAULT 0 CHECK(skip IN (0,1)),
 updated_at INTEGER NOT NULL, last_message INTEGER NOT NULL,
 PRIMARY KEY(chat_id,generation,user_id), CHECK((day IS NULL)=(month IS NULL))
) STRICT;
CREATE TRIGGER birthday_choices_forget AFTER DELETE ON chat_participants BEGIN
 DELETE FROM birthday_choices WHERE chat_id=OLD.chat_id AND user_id=OLD.user_id;
END;
`,
} as const;
