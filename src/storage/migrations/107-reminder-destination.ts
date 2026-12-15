export const reminderDestination={
version:107,name:'reminder-destination',
sql:`
ALTER TABLE group_reminders ADD COLUMN personal_reply TEXT;
ALTER TABLE group_reminders ADD COLUMN request_digest TEXT;
CREATE TABLE reminder_destinations(
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL,author_id TEXT NOT NULL,
 origin_event TEXT NOT NULL,origin_at INTEGER NOT NULL,request_digest TEXT NOT NULL,
 prompt TEXT, data TEXT CHECK(data IS NULL OR json_valid(data)), expires_at INTEGER NOT NULL,
 PRIMARY KEY(chat_id,generation,origin_event), UNIQUE(chat_id,generation,prompt),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX reminder_destinations_expiry ON reminder_destinations(expires_at);
CREATE TRIGGER reminder_destinations_clear AFTER INSERT ON connection_source_boundaries BEGIN
 DELETE FROM reminder_destinations WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER reminder_destinations_reset AFTER UPDATE OF revision ON connection_source_boundaries BEGIN
 DELETE FROM reminder_destinations WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER reminder_destinations_hide AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM reminder_destinations WHERE (chat_id,origin_event) IN (SELECT chat_id,platform_message_id FROM messages WHERE id=NEW.message_id);
 DELETE FROM group_reminders WHERE (chat_id,personal_reply) IN (SELECT chat_id,platform_message_id FROM messages WHERE id=NEW.message_id);
END;
CREATE TRIGGER reminder_destinations_deleted BEFORE DELETE ON messages BEGIN
 DELETE FROM reminder_destinations WHERE chat_id=OLD.chat_id AND origin_event=OLD.platform_message_id;
 DELETE FROM group_reminders WHERE chat_id=OLD.chat_id AND personal_reply=OLD.platform_message_id;
END;
`,
} as const;
