export const semanticHistory = {
 version:72, name:'semantic-history',
 sql:`
CREATE TABLE semantic_history_state (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, version TEXT NOT NULL, ceiling INTEGER NOT NULL,
 cursor INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat_id,generation),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TABLE semantic_history_items (
 ticket INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 fresh INTEGER NOT NULL, queued_at INTEGER NOT NULL, claim TEXT, deadline INTEGER NOT NULL DEFAULT 0,
 vector BLOB CHECK(vector IS NULL OR length(vector)=1536), UNIQUE(generation,message_id),
 FOREIGN KEY(chat_id,generation) REFERENCES semantic_history_state(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX messages_semantic_replies ON messages(chat_id,reply_to_message_id,timestamp DESC,id DESC) WHERE reply_to_message_id IS NOT NULL;
CREATE INDEX semantic_history_source ON semantic_history_items(message_id);
CREATE INDEX semantic_history_pending ON semantic_history_items(generation,fresh,queued_at) WHERE vector IS NULL;
CREATE TRIGGER semantic_history_insert AFTER INSERT ON messages WHEN NEW.purpose='conversation' BEGIN
 INSERT OR IGNORE INTO semantic_history_items(chat_id,generation,message_id,fresh,queued_at)
 SELECT chat_id,generation,NEW.id,1,CAST(unixepoch('subsec')*1000 AS INTEGER) FROM semantic_history_state WHERE chat_id=NEW.chat_id;
END;
CREATE TRIGGER semantic_history_edit AFTER UPDATE OF text,user_id,role,purpose,timestamp,reply_to_message_id ON messages
WHEN OLD.text IS NOT NEW.text OR OLD.user_id IS NOT NEW.user_id OR OLD.role IS NOT NEW.role OR OLD.purpose IS NOT NEW.purpose
 OR OLD.timestamp IS NOT NEW.timestamp OR OLD.reply_to_message_id IS NOT NEW.reply_to_message_id BEGIN
 DELETE FROM semantic_history_items WHERE generation IN (SELECT generation FROM semantic_history_state WHERE chat_id=NEW.chat_id) AND message_id=NEW.id;
 INSERT OR IGNORE INTO semantic_history_items(chat_id,generation,message_id,fresh,queued_at)
 SELECT chat_id,generation,NEW.id,1,CAST(unixepoch('subsec')*1000 AS INTEGER) FROM semantic_history_state WHERE chat_id=NEW.chat_id AND NEW.purpose='conversation';
END;
CREATE TRIGGER semantic_history_hide AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM semantic_history_items WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER semantic_history_depart AFTER INSERT ON departed_profile_answers BEGIN
 DELETE FROM semantic_history_items WHERE message_id=NEW.answer_id;
END;
`,
} as const;
