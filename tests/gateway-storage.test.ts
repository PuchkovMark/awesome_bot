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
