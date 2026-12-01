export const messagePhotos = {
  version: 73,
  name: 'message-photos',
  sql: `
CREATE TABLE message_photos (
 message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 photo_references TEXT NOT NULL CHECK(json_valid(photo_references) AND json_type(photo_references)='array'),
 reply_has_photo INTEGER NOT NULL CHECK(reply_has_photo IN (0,1)),
 FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX message_photos_connection ON message_photos(chat_id,generation);
CREATE TRIGGER message_photos_personal_erasure AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_photos WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_photos_confirm_erasure AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_photos WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_photos_platform_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_photos WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_photos_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_photos WHERE message_id=NEW.message_id;
END;
`,
} as const;
