export const recapHistoryRecovery = {
  version: 65, name: 'recap-history-recovery',
  sql: `
CREATE TABLE recap_recovery_days (
  id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  timezone TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL CHECK(ends_at>starts_at),
  cursor INTEGER NOT NULL DEFAULT 0, pass INTEGER NOT NULL DEFAULT 1,
  done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)), retry_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(chat_id,generation,timezone,starts_at),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX recap_recovery_due ON recap_recovery_days(chat_id,generation,done,retry_at,id);
CREATE TABLE recap_recovery_sources (
  message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('confirmed','missing','mismatch','deleted')),
  edited_text TEXT, CHECK(edited_text IS NULL OR outcome='confirmed'),
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX recap_recovery_chat ON recap_recovery_sources(chat_id,generation);
CREATE VIEW recap_recovery_candidates AS
  SELECT m.*,b.generation FROM messages m JOIN connection_source_boundaries b ON b.chat_id=m.chat_id
  WHERE m.purpose='conversation' AND m.id<=b.message_floor
    AND NOT EXISTS (SELECT 1 FROM personal_hidden_messages h WHERE h.message_id=m.id)
    AND NOT EXISTS (SELECT 1 FROM departed_profile_answers a WHERE a.answer_id=m.id)
    AND NOT EXISTS (SELECT 1 FROM history_deleted_inputs d WHERE d.chat_id=m.chat_id AND d.generation=b.generation AND d.platform_message_id=m.platform_message_id)
    AND NOT EXISTS (SELECT 1 FROM personal_deletions d WHERE d.chat_id=m.chat_id AND d.generation=b.generation AND d.user_id=m.user_id AND d.confirmed_at>=m.timestamp);
CREATE VIEW recap_visible_messages AS
  SELECT id,chat_id,purpose,timestamp,author_name,text FROM personal_visible_messages
  UNION ALL
  SELECT m.id,m.chat_id,m.purpose,m.timestamp,m.author_name,coalesce(r.edited_text,m.text)
    FROM recap_recovery_sources r JOIN recap_recovery_candidates m ON m.id=r.message_id AND m.chat_id=r.chat_id AND m.generation=r.generation
    WHERE r.outcome='confirmed';
CREATE TRIGGER recap_source_insert AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='confirmed' BEGIN
  DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER recap_source_change AFTER UPDATE ON recap_recovery_sources
WHEN OLD.outcome<>NEW.outcome OR OLD.edited_text IS NOT NEW.edited_text BEGIN
  DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER recap_source_remove AFTER DELETE ON recap_recovery_sources WHEN OLD.outcome='confirmed' BEGIN
  DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=OLD.message_id);
END;
CREATE TRIGGER recap_source_journal_edit AFTER UPDATE OF text,user_id,author_name,role,purpose,timestamp,platform_message_id ON messages
WHEN OLD.text<>NEW.text OR OLD.user_id<>NEW.user_id OR OLD.author_name<>NEW.author_name OR OLD.role<>NEW.role OR OLD.purpose<>NEW.purpose OR OLD.timestamp<>NEW.timestamp OR OLD.platform_message_id<>NEW.platform_message_id BEGIN
  DELETE FROM recap_recovery_sources WHERE message_id=OLD.id AND outcome<>'deleted';
END;
CREATE TRIGGER recap_source_hide AFTER INSERT ON personal_hidden_messages BEGIN
  DELETE FROM recap_recovery_sources WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER recap_source_departed AFTER INSERT ON departed_profile_answers BEGIN
  DELETE FROM recap_recovery_sources WHERE message_id=NEW.answer_id;
END;
`,
} as const;
