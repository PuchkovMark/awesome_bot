export const groupReminders = {
  version: 80, name: 'group-reminders',
  sql: `
CREATE TABLE group_reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, author_id TEXT NOT NULL,
  origin_at INTEGER NOT NULL, origin_event TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('draft','pending','sending','delivered','unknown','cancelled','missed')),
  text TEXT, draft TEXT CHECK(draft IS NULL OR json_valid(draft)), expires_at INTEGER,
  due_at INTEGER, timezone TEXT, send_id INTEGER UNIQUE,
  attempted_at INTEGER, receipt TEXT, finished_at INTEGER,
  UNIQUE(chat_id,generation,origin_event),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX group_reminders_author ON group_reminders(author_id,state);
CREATE INDEX group_reminders_due ON group_reminders(state,due_at);
CREATE TABLE group_reminder_inputs (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, event TEXT NOT NULL,
 reminder_id INTEGER NOT NULL REFERENCES group_reminders(id) ON DELETE CASCADE,
 PRIMARY KEY(chat_id,generation,event)
) STRICT;
CREATE TRIGGER group_reminders_boundary AFTER INSERT ON connection_source_boundaries BEGIN
 DELETE FROM group_reminders WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER group_reminders_new_boundary AFTER UPDATE OF revision ON connection_source_boundaries BEGIN
 DELETE FROM group_reminders WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
`,
} as const;
