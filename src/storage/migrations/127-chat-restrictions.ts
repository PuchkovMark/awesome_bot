export const chatRestrictions={
 version:127,name:'chat-restrictions',sql:`
CREATE TABLE chat_restrictions(
 revision TEXT PRIMARY KEY,chat_id TEXT NOT NULL,generation INTEGER NOT NULL,user_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('ban','mute')),started_at INTEGER NOT NULL,expires_at INTEGER,
 last_warning INTEGER,joined_at INTEGER,outcome TEXT NOT NULL,
 UNIQUE(chat_id,generation,user_id,kind),
 CHECK(expires_at IS NULL OR expires_at>started_at),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX restriction_expiry ON chat_restrictions(expires_at);
CREATE TABLE restriction_attempts(
 revision TEXT NOT NULL REFERENCES chat_restrictions(revision) ON DELETE CASCADE,
 stamp TEXT NOT NULL,PRIMARY KEY(revision,stamp)
) STRICT;
CREATE TABLE moderation_confirmations(
 request_id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,generation INTEGER NOT NULL,joined_at INTEGER NOT NULL,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER control_limit_outcome AFTER UPDATE OF outcome ON chat_restrictions WHEN NEW.outcome<>OLD.outcome BEGIN
 UPDATE cabinet_control_versions SET activity=activity+1 WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER control_limit_insert AFTER INSERT ON chat_restrictions BEGIN
 UPDATE cabinet_control_versions SET revision=revision+1 WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER control_limit_delete AFTER DELETE ON chat_restrictions BEGIN
 UPDATE cabinet_control_versions SET revision=revision+1 WHERE chat_id=OLD.chat_id AND generation=OLD.generation;
END;
`,
} as const;
