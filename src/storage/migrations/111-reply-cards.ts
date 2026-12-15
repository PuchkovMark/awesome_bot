export const replyCards = {
  version: 111, name: 'reply-cards',
  sql: `
CREATE TABLE reply_cards(
  answer_id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  buttons INTEGER NOT NULL CHECK(buttons IN (0,1)), expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1)),
  digest TEXT NOT NULL,
  FOREIGN KEY(answer_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER card_selection_delete AFTER DELETE ON shown_selections WHEN EXISTS(SELECT 1 FROM reply_cards WHERE answer_id=OLD.answer_id) BEGIN
 DELETE FROM reply_cards WHERE answer_id=OLD.answer_id;
 DELETE FROM group_choices WHERE question=OLD.answer_id;
END;
CREATE INDEX reply_cards_scope ON reply_cards(chat_id,generation,expires_at);
CREATE TRIGGER expire_card_connection AFTER UPDATE OF state,pause_reason ON chat_connections
WHEN NEW.state<>'active' AND NEW.pause_reason IS NOT 'startup' BEGIN
 UPDATE reply_cards SET expires_at=0 WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER expire_card_pause AFTER UPDATE OF paused_until ON chat_controls
WHEN NEW.paused_until IS NOT NULL BEGIN
 UPDATE reply_cards SET expires_at=0 WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER expire_card_pause_initial AFTER INSERT ON chat_controls
WHEN NEW.paused_until IS NOT NULL BEGIN
 UPDATE reply_cards SET expires_at=0 WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
`,
} as const;
