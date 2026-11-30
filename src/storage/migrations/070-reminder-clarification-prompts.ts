export const reminderClarificationPrompts = {
  version: 70, name: 'reminder-clarification-prompts',
  sql: `
CREATE TABLE personal_reminder_prompts (
  reminder_id INTEGER PRIMARY KEY REFERENCES personal_reminders(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  message_id TEXT
) STRICT;
`,
} as const;
