import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { safeError, StorageError } from './errors';
import { migrations, type Migration } from './migrations/index';

interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
}
function checksum(migration: Migration): string {
  return createHash('sha256').update(migration.sql).digest('hex');
}

function appliedVersions(database: Database, available: readonly Migration[]): number[] {
  let applied: AppliedMigration[];
  try {
    applied = database
      .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
      .all() as AppliedMigration[];
  } catch {
    throw new StorageError('schema_incompatible');
  }
  // Ветка документов записывала свои миграции как 80–82 до объединения с напоминаниями.
  const documentHistory =
    available[79]?.name === 'group-reminders' && applied[79]?.name === 'document-request-files';
  if (documentHistory && applied.length > 82) throw new StorageError('schema_incompatible');
  return applied.map((recorded, index) => {
    const version = index + 1;
    const canonical = documentHistory && version >= 80 ? version + 2 : version;
    const expected = available[canonical - 1];
    if (
      !expected ||
      recorded.version !== version ||
      expected.version !== canonical ||
      recorded.name !== expected.name ||
      recorded.checksum !== checksum(expected)
    )
      throw new StorageError('schema_incompatible');
    return canonical;
  });
}

export function verifyMigrationHistory(
  database: Database,
  available: readonly Migration[],
): number {
  return appliedVersions(database, available).length;
}
/** Внутренний механизм; набор можно менять только во внутренних тестах. */
export function migrate(database: Database, available: readonly Migration[] = migrations): void {
  try {
    if (!available.every((migration, index) => migration.version === index + 1)) {
      throw new StorageError('schema_incompatible');
    }
    database
      .transaction(() => {
        const objects = database
          .prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
          .all() as { name: string }[];
        const hasMetadata = objects.some(({ name }) => name === 'schema_migrations');
        if (!hasMetadata && objects.length > 0) throw new StorageError('schema_incompatible');
        database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL
      ) STRICT;`);
        const versions = appliedVersions(database, available);
        // Переносим только проверенные номера, начиная со старшего, в этой же транзакции.
        for (let i = versions.length - 1; i >= 0 && versions[i] !== i + 1; i--) {
          database
            .prepare('UPDATE schema_migrations SET version=? WHERE version=?')
            .run(versions[i], i + 1);
        }
        const applied = new Set(versions);
        const record = database.prepare(
          'INSERT INTO schema_migrations(version, name, checksum) VALUES (?, ?, ?)',
        );
        for (const migration of available) {
          if (applied.has(migration.version)) continue;
          database.exec(migration.sql);
          record.run(migration.version, migration.name, checksum(migration));
        }
      })
      .immediate();
  } catch (error) {
    throw safeError(error, 'migration_failed');
  }
}
