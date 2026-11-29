export const recapSourceExclusions = {
  version: 66,
  name: 'recap-source-exclusions',
  sql: `
CREATE TABLE recap_source_exclusions (
  message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
DROP VIEW recap_visible_messages;
CREATE VIEW recap_visible_messages AS
  WITH available AS (
    SELECT id,chat_id,purpose,timestamp,author_name,text FROM personal_visible_messages
    UNION ALL
    SELECT m.id,m.chat_id,m.purpose,m.timestamp,m.author_name,coalesce(r.edited_text,m.text)
    FROM recap_recovery_sources r JOIN recap_recovery_candidates m
      ON m.id=r.message_id AND m.chat_id=r.chat_id AND m.generation=r.generation
    WHERE r.outcome='confirmed'
  )
  SELECT * FROM available m WHERE NOT EXISTS (
    SELECT 1 FROM recap_source_exclusions x WHERE x.message_id=m.id
  );
CREATE TRIGGER recap_exclude_source AFTER INSERT ON recap_source_exclusions BEGIN
  DELETE FROM chat_summaries WHERE id IN (
    SELECT summary_id FROM chat_summary_sources WHERE message_id=NEW.message_id
  );
END;
`,
} as const;
