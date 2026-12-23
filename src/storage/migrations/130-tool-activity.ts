export const toolActivity = {
  version: 130,
  name: 'tool-activity',
  sql: `
CREATE TABLE tool_activity_start(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  started_at INTEGER NOT NULL
) STRICT;
INSERT INTO tool_activity_start VALUES(1,CAST(unixepoch('subsec')*1000 AS INTEGER));
CREATE TABLE tool_activity(
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES response_traces(job_id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL CHECK(actor IN ('main','code','helper','media')),
  operation TEXT NOT NULL CHECK(length(operation) BETWEEN 1 AND 64 AND operation NOT GLOB '*[^a-zA-Z0-9_.-]*'),
  outcome TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX tool_activity_job ON tool_activity(job_id,at);
CREATE INDEX tool_activity_time ON tool_activity(at);
CREATE UNIQUE INDEX tool_delivery ON tool_activity(job_id,operation,source)
 WHERE actor='media' AND operation IN ('delivered_document','delivered_photo','delivered_slide');
`,
} as const;
