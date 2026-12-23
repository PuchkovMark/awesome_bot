export const groupReminderWording = {
  version: 128, name: 'group-reminder-wording',
  sql: `
ALTER TABLE group_reminders ADD COLUMN wording_attempts INTEGER NOT NULL DEFAULT 0
  CHECK(wording_attempts BETWEEN 0 AND 2);
ALTER TABLE group_reminders ADD COLUMN wording_retry_at INTEGER
  CHECK(wording_retry_at IS NULL OR wording_attempts=1);
`,
} as const;
