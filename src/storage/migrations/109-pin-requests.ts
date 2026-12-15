export const pinRequests = {
  version: 109, name: 'pin-requests',
  sql: `
CREATE TABLE pin_requests(
  prompt_id INTEGER PRIMARY KEY, question_id INTEGER NOT NULL UNIQUE,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  control_revision INTEGER NOT NULL, connection_revision INTEGER NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('pin','unpin')),
  target_id INTEGER NOT NULL, target_hash TEXT NOT NULL,
  previous_id INTEGER, previous_hash TEXT,
  buttons INTEGER NOT NULL CHECK(buttons IN (0,1)), expires_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','confirming','confirmed','declined','rejected','unknown')),
  actor TEXT, next_check INTEGER,
  FOREIGN KEY(prompt_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(question_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(target_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(previous_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE,
  CHECK((previous_id IS NULL)=(previous_hash IS NULL))
) STRICT;
CREATE INDEX pins_pending ON pin_requests(chat_id,generation,state,next_check);
CREATE TRIGGER pin_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM pin_requests WHERE NEW.message_id IN (question_id,prompt_id,target_id,previous_id);
END;
CREATE TRIGGER pin_hidden AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM pin_requests WHERE NEW.message_id IN (question_id,prompt_id,target_id,previous_id);
END;
CREATE TRIGGER pin_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM pin_requests WHERE NEW.message_id IN (question_id,prompt_id,target_id,previous_id);
END;
CREATE TRIGGER pin_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM pin_requests WHERE NEW.message_id IN (question_id,prompt_id,target_id,previous_id);
END;
CREATE TRIGGER pin_text_update AFTER UPDATE OF text ON messages WHEN NEW.text<>OLD.text BEGIN
  UPDATE pin_requests SET state='rejected' WHERE state='pending' AND NEW.id IN (question_id,prompt_id,target_id,previous_id);
END;
`,
} as const;
