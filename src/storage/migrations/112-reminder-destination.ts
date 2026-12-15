// Согласие и уточнения так же необходимы для доставки, как исходная просьба.
function revoke(id: string) {
  const chat = `(SELECT chat_id FROM messages WHERE id=${id})`;
  const event = `(SELECT platform_message_id FROM messages WHERE id=${id})`;
  return `
 DELETE FROM reminder_destinations WHERE chat_id=${chat} AND
 (origin_event=${event} OR EXISTS(SELECT 1 FROM json_each(reminder_destinations.data,'$.replies')
 WHERE json_extract(value,'$.messageId')=${event}));
 DELETE FROM group_reminders WHERE chat_id=${chat} AND personal_reply IS NOT NULL AND
 (personal_reply=${event} OR EXISTS(SELECT 1 FROM json_each(group_reminders.reply_sources)
 WHERE json_extract(value,'$.messageId')=${event}));
`;
}

export const reminderDestination={
version:112,name:'reminder-destination',
sql:`
ALTER TABLE group_reminders ADD COLUMN personal_reply TEXT;
ALTER TABLE group_reminders ADD COLUMN request_digest TEXT;
ALTER TABLE group_reminders ADD COLUMN reply_sources TEXT
 CHECK(reply_sources IS NULL OR (json_valid(reply_sources) AND json_type(reply_sources)='array' AND json_array_length(reply_sources)>0));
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
CREATE TRIGGER reminder_destinations_hide AFTER INSERT ON personal_hidden_messages
BEGIN ${revoke('NEW.message_id')} END;
CREATE TRIGGER reminder_destinations_deleted BEFORE DELETE ON messages
BEGIN ${revoke('OLD.id')} END;
CREATE TRIGGER reminder_destinations_edited BEFORE UPDATE OF text,user_id,platform_message_id ON messages
WHEN OLD.text IS NOT NEW.text OR OLD.user_id IS NOT NEW.user_id OR OLD.platform_message_id IS NOT NEW.platform_message_id
BEGIN ${revoke('OLD.id')} END;
`,
} as const;
