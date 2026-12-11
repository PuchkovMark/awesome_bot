export const cabinetRequestMetrics = {
  version: 88, name: 'cabinet-request-metrics',
  sql: `
CREATE TABLE chat_media_collection (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_metrics_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT INTO chat_media_collection
  SELECT chat_id,generation,CAST(round(unixepoch('subsec')*1000) AS INTEGER) FROM chat_metrics_collection;
CREATE TRIGGER chat_media_collection_start AFTER INSERT ON chat_metrics_collection BEGIN
  INSERT INTO chat_media_collection VALUES(new.chat_id,new.generation,new.started_at);
END;
CREATE TABLE chat_media_requests (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, message_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('image','web')), received_at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation,message_id,kind),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_media_collection(chat_id,generation) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX chat_media_request_expiry ON chat_media_requests(received_at);
ALTER TABLE chat_metrics_buckets ADD COLUMN image_requests INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_metrics_buckets ADD COLUMN web_requests INTEGER NOT NULL DEFAULT 0;
`,
} as const;
