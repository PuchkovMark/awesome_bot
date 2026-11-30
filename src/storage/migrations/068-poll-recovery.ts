export const pollRecovery = {
  version: 68,
  name: 'poll-recovery',
  sql: `
ALTER TABLE connection_observations ADD COLUMN resumed_revision INTEGER;
CREATE TABLE poll_command_receipts (
  platform TEXT NOT NULL REFERENCES poll_checkpoints(platform) ON DELETE CASCADE,
  chat_id TEXT NOT NULL, message_id TEXT NOT NULL,
  PRIMARY KEY(platform,chat_id,message_id)
) STRICT;
DROP VIEW personal_visible_messages;
CREATE VIEW personal_visible_messages AS SELECT m.* FROM messages m
  WHERE m.id NOT IN (SELECT message_id FROM personal_hidden_messages)
    AND m.id NOT IN (SELECT answer_id FROM departed_profile_answers)
    AND NOT EXISTS (SELECT 1 FROM connection_source_boundaries b WHERE b.chat_id=m.chat_id AND m.id<=b.message_floor)
    AND NOT EXISTS (SELECT 1 FROM recap_recovery_sources r WHERE r.message_id=m.id AND r.outcome IN ('deleted','mismatch'));
CREATE TRIGGER recap_revoke_source AFTER INSERT ON recap_recovery_sources
WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=NEW.message_id);
END;
`,
} as const;
