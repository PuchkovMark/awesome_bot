import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openConnection } from '../src/storage/connection';
import { storageFixture } from './helpers/storage-fixture';

for (const memory of [true, false]) {
  test(`реальный драйвер и FTS5: memory=${memory}`, async () => {
    const fixture = storageFixture();
    const connection = await openConnection(memory ? ':memory:' : fixture.path);
    try {
      connection.run((db) => {
        db.exec(
          "CREATE VIRTUAL TABLE smoke USING fts5(text); INSERT INTO smoke(text) VALUES ('кот');",
        );
        expect(db.prepare('SELECT text FROM smoke WHERE smoke MATCH ?').get('кот')).toEqual({
          text: 'кот',
        });
      });
      if (!memory) expect(existsSync(fixture.path)).toBe(true);
      connection.close();
      connection.close();
      expect(() => connection.run(() => 1)).toThrow('closed');
    } finally {
      connection.close();
      fixture.cleanup();
    }
  });
}
test('ошибки открытия не раскрывают путь и не создают родительский каталог', async () => {
  const fixture = storageFixture();
  try {
    const path = join(fixture.directory, 'SECRET-PATH', 'db.sqlite');
    const error: unknown = await openConnection(path).catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'unavailable', message: 'Storage: unavailable' });
    expect(error).not.toHaveProperty('cause');
    expect(String(error)).not.toContain('SECRET-PATH');
    expect(existsSync(join(fixture.directory, 'SECRET-PATH'))).toBe(false);
  } finally {
    fixture.cleanup();
  }
});
test('ошибка инициализации закрывает соединение и скрывает SQL', async () => {
  let reference: import('better-sqlite3').Database | undefined;
  await expect(
    openConnection(':memory:', (db) => {
      reference = db;
      db.exec('SECRET SQL');
    }),
  ).rejects.toMatchObject({ code: 'unavailable' });
  expect(reference?.open).toBe(false);
});

test('граница SQLite различает внешнюю занятость, локальный конфликт, повреждение и ошибки диска', async () => {
  const { default: Driver } = await import('better-sqlite3');
  const db = await openConnection(':memory:');
  try {
    for (const [code, expected] of [
      ['SQLITE_BUSY', 'busy'],
      ['SQLITE_LOCKED', 'locked'],
      ['SQLITE_BUSY_SNAPSHOT', 'locked'],
      ['SQLITE_CORRUPT', 'corrupt'],
      ['SQLITE_NOTADB', 'corrupt'],
      ['SQLITE_IOERR_READ', 'io'],
    ] as const) {
      expect(() =>
        db.run(() => {
          throw new Driver.SqliteError('SECRET', code);
        }),
      ).toThrow(
        expect.objectContaining({
          code: 'operation_failed',
          failure: expected,
          message: 'Storage: operation_failed',
        }),
      );
    }
    expect(() =>
      db.run(() => {
        throw {
          get code() {
            throw Error('SECRET');
          },
        };
      }),
    ).toThrow(/^Storage: operation_failed$/);
    expect(() =>
      db.run((raw) => {
        raw.exec('BEGIN');
        throw new Driver.SqliteError('private', 'SQLITE_BUSY');
      }),
    ).toThrow(expect.objectContaining({ failure: 'locked' }));
  } finally {
    db.close();
  }
});
