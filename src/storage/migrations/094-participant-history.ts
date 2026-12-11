export const participantHistory = {
  version: 94, name: 'participant-history',
  sql: `
CREATE TABLE participant_history_receipts (
  message_id INTEGER PRIMARY KEY,chat_id TEXT NOT NULL,generation INTEGER NOT NULL,boundary_revision INTEGER NOT NULL,
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES participant_activity_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX participant_history_chat ON participant_history_receipts(chat_id,generation,boundary_revision);
CREATE TRIGGER participant_history_identity AFTER UPDATE OF chat_id,platform_message_id,user_id,timestamp,purpose,role,sender_bot ON messages
WHEN OLD.chat_id IS NOT NEW.chat_id OR OLD.platform_message_id IS NOT NEW.platform_message_id OR OLD.user_id IS NOT NEW.user_id
  OR OLD.timestamp IS NOT NEW.timestamp OR OLD.purpose IS NOT NEW.purpose OR OLD.role IS NOT NEW.role OR OLD.sender_bot IS NOT NEW.sender_bot BEGIN
  DELETE FROM participant_history_receipts WHERE message_id=OLD.id;
END;
`,
} as const;
