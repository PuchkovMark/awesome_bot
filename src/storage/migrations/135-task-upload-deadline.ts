export const taskUploadDeadline = {
  version: 135,
  name: 'task-upload-deadline',
  sql: `
ALTER TABLE long_tasks ADD COLUMN upload_deadline INTEGER;
UPDATE long_tasks SET upload_deadline=expires_at
 WHERE state='ready' AND retry>0 AND paused_at IS NOT NULL;
`,
} as const;
