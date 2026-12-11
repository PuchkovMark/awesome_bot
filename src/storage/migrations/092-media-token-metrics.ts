export const mediaTokenMetrics = {
  version: 92, name:'media-token-metrics',sql:`
CREATE TABLE chat_token_collection (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_metrics_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT INTO chat_token_collection SELECT chat_id,generation,CAST(round(unixepoch('subsec')*1000) AS INTEGER) FROM chat_metrics_collection;
CREATE TRIGGER chat_token_collection_start AFTER INSERT ON chat_metrics_collection BEGIN
  INSERT INTO chat_token_collection VALUES(new.chat_id,new.generation,new.started_at);
END;
ALTER TABLE chat_metrics_attempts ADD COLUMN media_mask INTEGER NOT NULL DEFAULT 0 CHECK(media_mask BETWEEN 0 AND 3);
CREATE INDEX chat_metrics_media_tokens ON chat_metrics_attempts(chat_id,generation,admitted_at) WHERE media_mask<>0;
CREATE TABLE chat_generator_tokens (
  chat_id TEXT NOT NULL,generation INTEGER NOT NULL,job INTEGER NOT NULL,ordinal INTEGER NOT NULL,at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('answer','slide')), outcome TEXT NOT NULL DEFAULT 'unknown' CHECK(outcome IN ('unknown','ready','failed')),
  input_tokens INTEGER CHECK(input_tokens>=0), output_tokens INTEGER CHECK(output_tokens>=0),
  PRIMARY KEY(chat_id,generation,job,ordinal),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_token_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX chat_generator_window ON chat_generator_tokens(chat_id,generation,at);
CREATE INDEX chat_generator_expiry ON chat_generator_tokens(at);
` } as const;
