export const participantRecheck = {
  version: 131,
  name: 'participant-recheck',
  sql: `
CREATE TABLE participant_history_rechecks (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, boundary_revision INTEGER NOT NULL,
  last_id INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0, finished INTEGER NOT NULL DEFAULT 0 CHECK(finished IN (0,1)),
  PRIMARY KEY(chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES participant_activity_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TABLE participant_history_missing (
  message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  boundary_revision INTEGER NOT NULL, reason TEXT NOT NULL CHECK(reason IN ('unavailable','excluded')),
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES participant_activity_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX participant_missing_scope ON participant_history_missing(chat_id,generation,boundary_revision);
CREATE TRIGGER participant_missing_added AFTER INSERT ON participant_history_missing BEGIN
  UPDATE cabinet_live_versions SET journal=journal+1 WHERE chat_id=NEW.chat_id;
END;
CREATE TRIGGER participant_missing_removed AFTER DELETE ON participant_history_missing BEGIN
  UPDATE cabinet_live_versions SET journal=journal+1 WHERE chat_id=OLD.chat_id;
END;
CREATE TRIGGER participant_recheck_source AFTER UPDATE OF chat_id,platform_message_id,user_id,timestamp,purpose,role,sender_bot ON messages
WHEN OLD.chat_id IS NOT NEW.chat_id OR OLD.platform_message_id IS NOT NEW.platform_message_id OR OLD.user_id IS NOT NEW.user_id
 OR OLD.timestamp IS NOT NEW.timestamp OR OLD.purpose IS NOT NEW.purpose OR OLD.role IS NOT NEW.role OR OLD.sender_bot IS NOT NEW.sender_bot BEGIN
  DELETE FROM participant_history_missing WHERE message_id=OLD.id;
  DELETE FROM participant_history_rechecks WHERE chat_id=OLD.chat_id;
END;
CREATE TRIGGER participant_recheck_exclusion AFTER INSERT ON recap_source_exclusions BEGIN
  DELETE FROM participant_history_receipts WHERE message_id=NEW.message_id;
  DELETE FROM participant_history_missing WHERE message_id=NEW.message_id;
  DELETE FROM participant_history_rechecks WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER participant_recheck_boundary AFTER UPDATE OF revision,message_floor ON connection_source_boundaries
WHEN OLD.revision<>NEW.revision OR OLD.message_floor<>NEW.message_floor BEGIN
  DELETE FROM participant_history_rechecks WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER participant_recheck_cleared AFTER UPDATE OF journal_cleared_at ON participant_activity_collection
WHEN OLD.journal_cleared_at IS NOT NEW.journal_cleared_at BEGIN
  DELETE FROM participant_history_rechecks WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
`,
} as const;
