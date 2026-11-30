import type Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function storageFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'awesome-storage-'));
  return {
    directory,
    path: join(directory, 'test.sqlite'),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export function removeRecapRequestSchema(db: Database.Database) {
  db.exec(`DROP TRIGGER discard_revoked_recap;
    DROP INDEX chat_summary_recap_claim;
    ALTER TABLE recap_clarifications DROP COLUMN timezone;
    ALTER TABLE chat_summaries DROP COLUMN recap_job_id;
    DROP TABLE recap_request_notes;
    DROP TABLE recap_request_parts;
    DROP TABLE recap_requests;
    DELETE FROM schema_migrations WHERE version=71;`);
}
