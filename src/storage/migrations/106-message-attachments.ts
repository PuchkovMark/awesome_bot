export const messageAttachments = {
  version: 106, name: 'message-attachments',
  sql: `
CREATE TABLE message_attachments (
  message_id INTEGER NOT NULL, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK(position>0),
  kind TEXT NOT NULL CHECK(kind IN ('doc','photo','video')),
  name TEXT, reference TEXT, PRIMARY KEY(message_id,position),
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX message_attachments_search ON message_attachments(chat_id,generation,kind,message_id);
CREATE TRIGGER attachment_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM message_attachments WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER attachment_hidden AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM message_attachments WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER attachment_deleted AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM message_attachments WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER attachment_updated AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM message_attachments WHERE message_id=NEW.message_id;
END;
`,
} as const;
