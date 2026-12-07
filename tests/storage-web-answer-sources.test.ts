import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations';
import { recordWebSources } from '../src/storage/web-answer-sources';

test('миграция 079 добавляет связи, которые требуют записи подтверждённого ответа', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(
      db,
      migrations.filter((m) => m.version < 79),
    );
    migrate(
      db,
      migrations.filter((m) => m.version <= 79),
    );
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'web_%'")
      .pluck()
      .all();
    expect(tables).toContain('web_answer_sources');
    expect(tables).toContain('web_photo_publications');
    expect(
      db
        .prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1')
        .pluck()
        .get(),
    ).toBe(79);
    expect(() =>
      recordWebSources(db, { chatId: 'vk:1', generation: 1 }, 'absent', 1, [
        'https://test.example/',
      ]),
    ).not.toThrow();
    expect(db.prepare('SELECT count(*) FROM web_answer_sources').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});
