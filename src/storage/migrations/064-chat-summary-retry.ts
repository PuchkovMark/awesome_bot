export const chatSummaryRetry = {
  version: 64,
  name: 'chat-summary-retry',
  sql: `
ALTER TABLE chat_summaries ADD COLUMN retry_after INTEGER NOT NULL DEFAULT 0 CHECK(retry_after>=0);
`,
} as const;
