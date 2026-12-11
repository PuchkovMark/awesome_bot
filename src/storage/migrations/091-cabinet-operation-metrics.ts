export const cabinetOperationMetrics = {
  version: 91, name: 'cabinet-operation-metrics',
  sql: `
CREATE TABLE chat_operation_collection (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, started_at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_metrics_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT INTO chat_operation_collection SELECT chat_id,generation,CAST(round(unixepoch('subsec')*1000) AS INTEGER) FROM chat_metrics_collection;
CREATE TRIGGER chat_operation_start AFTER INSERT ON chat_metrics_collection BEGIN
  INSERT INTO chat_operation_collection VALUES(new.chat_id,new.generation,new.started_at);
END;
CREATE TABLE chat_operation_buckets (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, grain TEXT NOT NULL CHECK(grain IN ('hour','day')),
  at INTEGER NOT NULL, operation TEXT NOT NULL, source TEXT NOT NULL, outcome TEXT NOT NULL,
  count INTEGER NOT NULL, duration_ms INTEGER NOT NULL, measured INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation,grain,at,operation,source,outcome),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_operation_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX chat_operation_expiry ON chat_operation_buckets(grain,at);
CREATE TABLE chat_media_assets (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, job_id INTEGER NOT NULL, asset TEXT NOT NULL,
  source TEXT NOT NULL, quantity INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation,job_id,asset),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_operation_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX chat_media_asset_expiry ON chat_media_assets(at);
`,
} as const;
