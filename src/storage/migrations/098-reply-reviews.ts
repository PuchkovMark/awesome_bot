export const replyReviews = {
  version: 98, name: 'reply-reviews',
  sql: `
ALTER TABLE queue_jobs ADD COLUMN correction_source INTEGER;
ALTER TABLE queue_jobs ADD COLUMN correction_frontier INTEGER;
`,
} as const;
