export const messageDocuments = {
  version: 76,
  name: 'message-documents',
  sql: `
CREATE TABLE message_documents (
 message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 document_references TEXT NOT NULL CHECK(json_valid(document_references) AND json_type(document_references)='array'),
 reply_has_document INTEGER NOT NULL CHECK(reply_has_document IN (0,1)),
 FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX message_documents_connection ON message_documents(chat_id,generation);
CREATE TRIGGER message_documents_personal_erasure AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_documents WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_documents_confirm_erasure AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_documents WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_documents_platform_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_documents WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_documents_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_documents WHERE message_id=NEW.message_id;
END;
`,
} as const;
