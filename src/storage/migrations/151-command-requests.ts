export const commandRequests = {
  version: 151, name: 'command-requests',
  sql: `
CREATE TABLE command_requests (
  source INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL REFERENCES chat_connections(generation) ON DELETE CASCADE,
  conversation INTEGER NOT NULL,
  action TEXT NOT NULL, argument TEXT,
  receipt TEXT, expires INTEGER,
  consumed INTEGER CHECK(consumed=1),
  UNIQUE(generation,receipt)
) STRICT;
CREATE INDEX command_requests_expiry ON command_requests(expires) WHERE consumed IS NULL;
CREATE TRIGGER command_request_departure AFTER UPDATE OF status ON chat_participants WHEN NEW.status<>'present' BEGIN
 DELETE FROM command_requests WHERE generation=(SELECT generation FROM chat_connections WHERE chat_id=NEW.chat_id)
 AND source IN (SELECT id FROM messages WHERE chat_id=NEW.chat_id AND user_id=NEW.user_id);
END;
CREATE TRIGGER command_request_hide AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM command_requests WHERE source=NEW.message_id;
END;
CREATE TRIGGER command_request_changed AFTER UPDATE OF text,user_id,role,reply_to_message_id ON messages
 WHEN OLD.text IS NOT NEW.text OR OLD.user_id IS NOT NEW.user_id OR OLD.role IS NOT NEW.role OR OLD.reply_to_message_id IS NOT NEW.reply_to_message_id BEGIN
 DELETE FROM command_requests WHERE source=NEW.id;
END;
CREATE TRIGGER command_request_detach AFTER DELETE ON private_context_messages BEGIN
 DELETE FROM command_requests WHERE source=OLD.message_id;
END;
`,
} as const;
