export const memoryEvidence = {
  version: 148, name: 'memory-evidence',
  sql: `
CREATE TABLE memory_facts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, conversation INTEGER NOT NULL CHECK(conversation>=0),
 version INTEGER NOT NULL, previous INTEGER, current INTEGER NOT NULL DEFAULT 1 CHECK(current IN (0,1)),
 statement TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('confirmed','reported','uncertain','cancelled')),
 event_time TEXT, latest INTEGER NOT NULL, fingerprint TEXT NOT NULL,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE,
 UNIQUE(chat_id,generation,conversation,fingerprint)
) STRICT;
CREATE INDEX memory_scope ON memory_facts(chat_id,generation,conversation,current,latest DESC);
CREATE TABLE memory_sources (
 fact INTEGER NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,
 message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 revision TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('author','actor','participant','basis')),
 PRIMARY KEY(fact,message_id,role)
) STRICT;
CREATE INDEX memory_by_source ON memory_sources(message_id,fact);
CREATE TRIGGER memory_delete BEFORE DELETE ON messages BEGIN
 DELETE FROM memory_facts WHERE id IN (SELECT fact FROM memory_sources WHERE message_id=OLD.id);
END;
CREATE TRIGGER memory_edit AFTER UPDATE OF text,user_id,author_name,role,reply_to_message_id,timestamp,purpose ON messages
 WHEN OLD.text IS NOT NEW.text OR OLD.user_id IS NOT NEW.user_id OR OLD.author_name IS NOT NEW.author_name
 OR OLD.role IS NOT NEW.role OR OLD.reply_to_message_id IS NOT NEW.reply_to_message_id OR OLD.timestamp IS NOT NEW.timestamp
 OR OLD.purpose IS NOT NEW.purpose BEGIN
 DELETE FROM memory_facts WHERE id IN (SELECT fact FROM memory_sources WHERE message_id=NEW.id);
END;
CREATE TRIGGER memory_hide AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM memory_facts WHERE id IN (SELECT fact FROM memory_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER memory_exclude AFTER INSERT ON recap_source_exclusions BEGIN
 DELETE FROM memory_facts WHERE id IN (SELECT fact FROM memory_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER memory_recovery AFTER INSERT ON recap_recovery_sources BEGIN
 DELETE FROM memory_facts WHERE id IN (SELECT fact FROM memory_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER memory_detach AFTER DELETE ON private_context_messages BEGIN
 DELETE FROM memory_facts WHERE id IN (SELECT fact FROM memory_sources WHERE message_id=OLD.message_id);
END;
`,
} as const;
