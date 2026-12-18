export const recapCheckpoints = {
  version: 117, name: 'recap-checkpoints',
  sql: `
ALTER TABLE chat_summaries ADD COLUMN recap_format INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_summaries ADD COLUMN recap_model TEXT;
ALTER TABLE chat_summaries ADD COLUMN recap_facts TEXT CHECK(recap_facts IS NULL OR json_valid(recap_facts));
ALTER TABLE chat_summaries ADD COLUMN recap_pending INTEGER NOT NULL DEFAULT 0 CHECK(recap_pending>=0);
CREATE INDEX recap_period_parts ON chat_summaries(chat_id,generation,timezone,starts_at,ends_at,source_count)
 WHERE text IS NOT NULL;
CREATE TRIGGER invalidate_recap_edit AFTER UPDATE OF text,user_id,author_name,role,purpose,timestamp,platform_message_id,reply_to_message_id ON messages
WHEN OLD.text IS NOT NEW.text OR OLD.user_id IS NOT NEW.user_id OR OLD.author_name IS NOT NEW.author_name
 OR OLD.role IS NOT NEW.role OR OLD.purpose IS NOT NEW.purpose OR OLD.timestamp IS NOT NEW.timestamp
 OR OLD.platform_message_id IS NOT NEW.platform_message_id OR OLD.reply_to_message_id IS NOT NEW.reply_to_message_id
BEGIN
 DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=OLD.id);
END;
CREATE TABLE recap_continuations(
 summary_id INTEGER PRIMARY KEY REFERENCES chat_summaries(id) ON DELETE CASCADE,
 consumed INTEGER NOT NULL CHECK(consumed>0),
 draft TEXT NOT NULL CHECK(json_valid(draft))
) STRICT;
CREATE TRIGGER finish_recap_continuation AFTER UPDATE OF text ON chat_summaries
WHEN NEW.text IS NOT NULL BEGIN
 DELETE FROM recap_continuations WHERE summary_id=NEW.id;
END;
CREATE TABLE recap_usage(
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, day INTEGER NOT NULL, model TEXT NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose IN ('summary','direct')),
 phase TEXT NOT NULL CHECK(phase IN ('period','prepare','recap','merge','update','recovery','cached')),
 method TEXT NOT NULL CHECK(method IN ('bytes','local','none')),
 calls INTEGER NOT NULL DEFAULT 0, cache_hits INTEGER NOT NULL DEFAULT 0, retries INTEGER NOT NULL DEFAULT 0,
 estimate INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
 output_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
 wait_ms INTEGER NOT NULL DEFAULT 0, elapsed_ms INTEGER NOT NULL DEFAULT 0,
 incomplete INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(chat_id,generation,day,model,purpose,phase,method),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX recap_usage_expiry ON recap_usage(day);
`,
} as const;
