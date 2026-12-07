export const documentPrompts = {
  version: 84,
  name: 'document-prompts',
  sql: `
ALTER TABLE message_documents ADD COLUMN preferred_document TEXT;
CREATE TABLE document_prompts (
 prompt_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 request_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 source_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 consumed_by INTEGER REFERENCES messages(id) ON DELETE CASCADE,
 chat_id TEXT NOT NULL,
 generation INTEGER NOT NULL,
 choice TEXT NOT NULL CHECK(json_valid(choice)),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX document_prompts_scope ON document_prompts(chat_id,generation);
CREATE TRIGGER document_prompts_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM document_prompts WHERE NEW.message_id IN (prompt_id,request_id,source_id,consumed_by);
END;
CREATE TRIGGER document_prompts_confirm_hide AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM document_prompts WHERE NEW.message_id IN (prompt_id,request_id,source_id,consumed_by);
END;
CREATE TRIGGER document_prompts_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM document_prompts WHERE NEW.message_id IN (prompt_id,request_id,source_id,consumed_by);
END;
CREATE TRIGGER document_prompts_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM document_prompts WHERE NEW.message_id IN (prompt_id,request_id,source_id,consumed_by);
END;
`,
} as const;
