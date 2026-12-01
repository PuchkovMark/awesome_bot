export const messageVoiceRecordings = {
  version: 74,
  name: 'message-voice-recordings',
  sql: `
CREATE TABLE message_voice_recordings (
 message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 reference TEXT, transcript_state TEXT NOT NULL CHECK(transcript_state IN ('ready','absent','pending','empty')),
 transcript_text TEXT, recognition TEXT,
 CHECK((transcript_state='ready')=(transcript_text IS NOT NULL)),
 FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX message_voice_connection ON message_voice_recordings(chat_id,generation);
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
`,
} as const;
