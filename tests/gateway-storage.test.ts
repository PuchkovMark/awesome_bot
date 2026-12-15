import Database from 'better-sqlite3';
import { gatewaySchemaV1 } from '../src/gateway/migrations';
import { test, expect } from 'vitest';
import { unlinkSync, symlinkSync } from 'node:fs';
import { openGatewayStore } from '../src/gateway/storage';
import { chatAccess } from '../src/gateway/availability';
import { storageFixture } from './helpers/storage-fixture';

test('одна служебная БД одного сообщества, без журнала Пенька и без двух приёмников', () => {
  const f = storageFixture();
  try {
    const store = openGatewayStore(f.path, 314);
    try {
      expect(() => openGatewayStore(f.path, 314)).toThrow();
      expect(
        store.db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name IN ('messages','queue_jobs','users','document_artifacts')",
          )
          .all(),
      ).toEqual([]);
      store.checkpoint.acceptPage('0000999999999999999999');
    } finally {
      store.close();
    }
    expect(() => openGatewayStore(f.path, 315)).toThrow('gateway_wrong_installation');
    const after = openGatewayStore(f.path, 314);
    try {
      expect(after.checkpoint.position).toBe('0000999999999999999999');
      const access = chatAccess(after.db);
      const peer = 2000000041;
      access.update([{ peer, generation: 2, allowed: true }]);
      expect(access.canNotify(peer)).toBe(true);
      after.checkpoint.recordGap('110');
      expect(access.canNotify(peer)).toBe(false);
      access.update([{ peer, generation: 1, allowed: true }]);
      expect(access.canNotify(peer)).toBe(false);
      expect(after.checkpoint.position).toBe('110');
    } finally {
      after.close();
    }
    unlinkSync(f.path);
    expect(() => openGatewayStore(f.path, 314)).toThrow('gateway_missing_database');
    symlinkSync(f.path + '.lock', f.path);
    expect(() => openGatewayStore(f.path, 314)).toThrow('gateway_unsafe_database');
  } finally {
    f.cleanup();
  }
});
test('версия 1 переходит целиком и сохраняет позицию, отказы и неизвестные отправки', () => {
  const f = storageFixture();
  try {
    const original = new Database(f.path);
    original.exec(gatewaySchemaV1);
    original.exec(`
      INSERT INTO gateway_stream(id,community,position) VALUES(1,314,'100');
      INSERT INTO gateway_receipts VALUES('vk:42/5','uncertain',41,12);
      CREATE TABLE gateway_choices(collision INTEGER);
    `);
    original.close();
    expect(() => openGatewayStore(f.path, 315)).toThrow('gateway_wrong_installation');
    expect(() => openGatewayStore(f.path, 314)).toThrow();
    const after = new Database(f.path);
    expect(after.pragma('user_version', { simple: true })).toBe(1);
    expect(
      after.prepare("SELECT 1 FROM sqlite_schema WHERE name='gateway_actions'").get(),
    ).toBeUndefined();
    after.exec('DROP TABLE gateway_choices');
    after.close();
    for (let pass = 0; pass < 2; pass++) {
      const store = openGatewayStore(f.path, 314);
      try {
        expect(store.db.pragma('user_version', { simple: true })).toBe(2);
        expect(store.checkpoint.position).toBe('100');
        expect(store.db.prepare('SELECT state,send_id FROM gateway_receipts').get()).toEqual({
          state: 'uncertain',
          send_id: 12,
        });
        expect(store.db.prepare('SELECT count(*) AS n FROM gateway_actions').get()).toEqual({
          n: 0,
        });
      } finally {
        store.close();
      }
    }
  } finally {
    f.cleanup();
  }
});
