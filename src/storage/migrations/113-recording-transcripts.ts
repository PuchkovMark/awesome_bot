export const recordingTranscripts = {
  version: 113,
  name: 'recording-transcripts',
  sql: `
DROP TRIGGER message_voice_personal_erasure;
DROP TRIGGER message_voice_confirm_erasure;
DROP TRIGGER message_voice_platform_delete;
DROP TRIGGER message_voice_platform_update;
ALTER TABLE message_voice_recordings RENAME TO previous_voice_recordings;
CREATE TABLE message_voice_recordings (
  message_id INTEGER NOT NULL, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0 CHECK(position>=0),
  reference TEXT, transcript_state TEXT NOT NULL CHECK(transcript_state IN ('ready','absent','pending','empty','error')),
  transcript_text TEXT, recognition TEXT,
  state TEXT NOT NULL DEFAULT 'legacy' CHECK(state IN ('legacy','pending','confirmed','failed','cancelled')),
  caption TEXT, disclosure_version INTEGER, received_at INTEGER,
  decided INTEGER NOT NULL DEFAULT 1 CHECK(decided IN (0,1)),
  duration_ms INTEGER CHECK(duration_ms>0), cpu_ms INTEGER NOT NULL DEFAULT 0 CHECK(cpu_ms>=0),
  previous_request INTEGER NOT NULL DEFAULT 0 CHECK(previous_request IN (0,1)),
  PRIMARY KEY(message_id,position),
  CHECK((transcript_state='ready')=(transcript_text IS NOT NULL)),
  CHECK(state='legacy' OR (caption IS NOT NULL AND disclosure_version IS NOT NULL AND received_at IS NOT NULL)),
  CHECK(state='legacy' OR (state='confirmed')=(transcript_text IS NOT NULL OR recognition IS NOT NULL)),
  CHECK(state='legacy' OR transcript_text IS NULL OR recognition IS NULL),
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
-- Прежний архив доступен по прежним ссылкам, но никогда не становится заданием.
INSERT INTO message_voice_recordings(message_id,chat_id,generation,reference,transcript_state,transcript_text,recognition)
 SELECT message_id,chat_id,generation,reference,transcript_state,transcript_text,recognition
 FROM previous_voice_recordings;
DROP TABLE previous_voice_recordings;
CREATE INDEX message_voice_connection ON message_voice_recordings(chat_id,generation);
CREATE INDEX message_voice_pending ON message_voice_recordings(chat_id,generation,message_id) WHERE state='pending';
CREATE TRIGGER message_voice_personal_erasure AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_voice_confirm_erasure AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_voice_platform_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_voice_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
-- При отзыве самой записи удаляем и текстовую проекцию из журнала, FTS и очереди векторов.
-- Удаление родительской реплики уже очищает все дочерние строки по внешним ключам.
CREATE TRIGGER voice_projection_erasure AFTER DELETE ON message_voice_recordings
WHEN OLD.state='confirmed' AND OLD.caption IS NOT NULL AND EXISTS(SELECT 1 FROM messages WHERE id=OLD.message_id) BEGIN
 UPDATE messages SET text=OLD.caption WHERE id=OLD.message_id AND chat_id=OLD.chat_id AND text<>OLD.caption;
 DELETE FROM semantic_history_items WHERE message_id=OLD.message_id;
 DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=OLD.message_id);
END;
CREATE TRIGGER voice_pause AFTER UPDATE OF enabled ON chats WHEN NEW.enabled=0 BEGIN
 UPDATE message_voice_recordings SET state='cancelled',decided=1
 WHERE chat_id=NEW.chat_id AND state IN ('pending','failed');
END;
CREATE TRIGGER voice_hide AFTER INSERT ON personal_hidden_messages BEGIN
 UPDATE message_voice_recordings SET state='cancelled',decided=1
 WHERE message_id=NEW.message_id AND state IN ('pending','failed');
END;
`,
} as const;
