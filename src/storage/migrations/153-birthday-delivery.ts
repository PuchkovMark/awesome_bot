export const birthdayDelivery = {
  version: 153, name: 'birthday-delivery',
  sql: `
CREATE TABLE birthday_schedules (
 chat_id TEXT NOT NULL, generation INTEGER PRIMARY KEY REFERENCES chat_connections(generation) ON DELETE CASCADE,
 enabled_at INTEGER, minute INTEGER NOT NULL DEFAULT 600 CHECK(minute BETWEEN 0 AND 1439),
 revision INTEGER NOT NULL, next_check INTEGER NOT NULL DEFAULT 0, last_message INTEGER NOT NULL,
 UNIQUE(chat_id,generation)
) STRICT;
CREATE INDEX birthdays_due ON birthday_schedules(next_check) WHERE enabled_at IS NOT NULL;
CREATE TRIGGER birthday_schedule_choice AFTER INSERT ON birthday_choices BEGIN
 UPDATE birthday_schedules SET next_check=0 WHERE generation=NEW.generation;
END;
CREATE TRIGGER birthday_schedule_changed AFTER UPDATE ON birthday_choices BEGIN
 UPDATE birthday_schedules SET next_check=0 WHERE generation=NEW.generation;
END;
CREATE TRIGGER birthday_schedule_timezone AFTER UPDATE OF timezone ON chats WHEN OLD.timezone IS NOT NEW.timezone BEGIN
 UPDATE birthday_schedules SET next_check=0,revision=revision+1 WHERE chat_id=NEW.chat_id;
END;
CREATE TABLE birthday_deliveries (
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL REFERENCES chat_connections(generation) ON DELETE CASCADE,
 user_id TEXT NOT NULL, year INTEGER NOT NULL, local_day INTEGER NOT NULL, send_id INTEGER NOT NULL,
 attempted_at INTEGER NOT NULL, receipt TEXT, state TEXT NOT NULL CHECK(state IN ('unknown','delivered')),
 PRIMARY KEY(chat_id,generation,year,user_id)
) STRICT;
CREATE INDEX birthday_part ON birthday_deliveries(generation,send_id);
CREATE TRIGGER birthday_deliveries_forget AFTER DELETE ON chat_participants BEGIN
 DELETE FROM birthday_deliveries WHERE chat_id=OLD.chat_id AND user_id=OLD.user_id;
END;
`,
} as const;
