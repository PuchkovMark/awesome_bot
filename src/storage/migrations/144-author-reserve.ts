export const authorReserve = {
  version: 144,
  name: 'author-reserve',
  sql: `
ALTER TABLE queue_jobs ADD COLUMN author_reserve INTEGER NOT NULL DEFAULT 0 CHECK(author_reserve IN (0,1));
ALTER TABLE queue_jobs ADD COLUMN author_probe INTEGER NOT NULL DEFAULT 0 CHECK(author_probe IN (0,1));
`,
} as const;
