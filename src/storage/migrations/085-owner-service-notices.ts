export const ownerServiceNotices = {
  version: 85, name: 'owner-service-notices',
  sql: `
ALTER TABLE disclosure_publications ADD COLUMN notice_created_at INTEGER;
UPDATE disclosure_publications SET notice_created_at=coalesce(attempted_at,delivered_at)
 WHERE kind='owner' AND NOT EXISTS (SELECT 1 FROM connection_source_boundaries b
 WHERE b.chat_id=disclosure_publications.chat_id AND b.generation=disclosure_publications.generation);
CREATE INDEX owner_service_notices_page ON disclosure_publications(notice_created_at DESC,id DESC)
 WHERE kind='owner';
`,
} as const;
