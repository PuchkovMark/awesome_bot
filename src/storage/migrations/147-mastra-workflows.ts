export const mastraWorkflows = {
  version: 147,
  name: 'mastra-workflows',
  sql: `
ALTER TABLE chat_summaries ADD COLUMN workflow_access TEXT NOT NULL DEFAULT 'legacy'
 CHECK(workflow_access IN ('legacy','ordinary','recap'));
CREATE VIEW mastra_recap_workflows AS
 SELECT id,chat_id,generation,workflow_access AS access,recap_job_id AS job_id,
        starts_at,ends_at,timezone,level,source_count,last_id,fingerprint,recap_format AS version,
        claim,claimed_until,recap_pending,
        CASE WHEN text IS NOT NULL THEN 'saved'
             WHEN recap_pending>0 THEN 'pending'
             WHEN claim IS NOT NULL THEN 'claimed'
             WHEN recap_facts IS NOT NULL THEN 'incomplete'
             ELSE 'available' END AS step
 FROM chat_summaries;
CREATE INDEX mastra_recap_pending ON chat_summaries(chat_id,generation,workflow_access,claimed_until)
 WHERE text IS NULL AND (claim IS NOT NULL OR recap_pending>0);
`,
} as const;
