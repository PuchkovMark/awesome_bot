export const delegationOperations = {
  version: 115,
  name: 'delegation-operations',
  sql: `
CREATE TABLE delegation_operations (
  job_id INTEGER NOT NULL REFERENCES queue_jobs(id) ON DELETE CASCADE,
  operation_key TEXT NOT NULL CHECK(length(operation_key)=64),
  provider TEXT NOT NULL CHECK(provider IN ('serper','tavily')),
  started_at INTEGER NOT NULL CHECK(started_at>=0),
  settled_at INTEGER,
  credits INTEGER CHECK(credits>=0),
  CHECK((settled_at IS NULL)=(credits IS NULL)),
  PRIMARY KEY(job_id,operation_key)
) STRICT;
`,
} as const;
