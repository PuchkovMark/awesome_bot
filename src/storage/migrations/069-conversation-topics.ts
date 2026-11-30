export const conversationTopics = {
  version: 69, name: 'conversation-topics',
  sql: `
CREATE TABLE conversation_topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1, closed INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL, last_input INTEGER NOT NULL,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX conversation_topics_scope ON conversation_topics(chat_id,generation,last_at DESC);
CREATE INDEX conversation_topics_expiry ON conversation_topics(last_at);
CREATE TABLE topic_messages (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  topic_id INTEGER NOT NULL REFERENCES conversation_topics(id) ON DELETE CASCADE,
  contribution INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX topic_messages_topic ON topic_messages(topic_id,message_id);
CREATE TABLE topic_facts (
  id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES conversation_topics(id) ON DELETE CASCADE,
  key TEXT NOT NULL, search_key TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(topic_id,key)
) STRICT;
CREATE TABLE topic_fact_sources (
  fact_id INTEGER NOT NULL REFERENCES topic_facts(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY(message_id,fact_id)
) STRICT;
CREATE INDEX topic_sources_fact ON topic_fact_sources(fact_id);
CREATE TABLE topic_inputs (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER topic_source_deleted BEFORE DELETE ON messages BEGIN
  DELETE FROM topic_facts WHERE id IN (SELECT fact_id FROM topic_fact_sources WHERE message_id=OLD.id);
END;
CREATE TRIGGER topic_source_changed AFTER UPDATE OF text,user_id,role,purpose,timestamp ON messages
WHEN OLD.text<>NEW.text OR OLD.user_id<>NEW.user_id OR OLD.role<>NEW.role OR OLD.purpose<>NEW.purpose OR OLD.timestamp<>NEW.timestamp BEGIN
  UPDATE conversation_topics SET revision=revision+1 WHERE id IN (
    SELECT topic_id FROM topic_messages WHERE message_id=OLD.id UNION
    SELECT f.topic_id FROM topic_fact_sources s JOIN topic_facts f ON f.id=s.fact_id WHERE s.message_id=OLD.id);
  DELETE FROM topic_facts WHERE id IN (SELECT fact_id FROM topic_fact_sources WHERE message_id=OLD.id);
  DELETE FROM topic_messages WHERE message_id=OLD.id;
END;
CREATE TRIGGER topic_source_hidden AFTER INSERT ON personal_hidden_messages BEGIN
  DELETE FROM topic_facts WHERE id IN (SELECT fact_id FROM topic_fact_sources WHERE message_id=NEW.message_id);
  DELETE FROM topic_messages WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER topic_source_departed AFTER INSERT ON departed_profile_answers BEGIN
  DELETE FROM topic_facts WHERE id IN (SELECT fact_id FROM topic_fact_sources WHERE message_id=NEW.answer_id);
END;
`,
} as const;
