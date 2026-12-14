import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { startBackupOperator, callBackupOperator } from '../src/app/backup-operator';
import { runBackup } from '../src/app/database-backup';
import { openApplicationStorage, restoreReviewPending } from '../src/app/database-access';
import { storageFixture } from './helpers/storage-fixture';

test('решение об обслуживании принимает только локальный оператор', async () => {
  const path = '\0test.backup.' + randomUUID();
  let authorized = false;
  const run = vi.fn(async () => ({ ok: true, outcome: 'verified' }));
  const close = await startBackupOperator(run, { path, check: async () => authorized });
  try {
    expect((await callBackupOperator('restore', path)).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    authorized = true;
    expect((await callBackupOperator('schedule' as never, path)).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(await callBackupOperator('verify', path)).toEqual({ ok: true, outcome: 'verified' });
    expect(run).toHaveBeenCalledExactlyOnceWith('verify');
  } finally {
    await close();
  }
});

test.each(['complete', 'before_switch', 'after_switch'])(
  'после восстановления %s запись ждёт сверки оператором',
  async (phase) => {
    const f = storageFixture();
    const config = { databasePath: f.path, messageRetentionDays: 30 };
    try {
      const app = await openApplicationStorage(f.path);
      try {
        expect(await runBackup(config, 'create')).toMatchObject({ ok: true });
        expect(await runBackup(config, 'restore', { operator: true })).toEqual({
          ok: false,
          outcome: 'backup_busy',
        });
      } finally {
        await app.close();
      }
      const result = await runBackup(config, 'restore', {
        operator: true,
        checkpoint(at) {
          if (at === phase) throw Error('interrupted');
        },
      });
      expect(result).toMatchObject({ ok: phase === 'complete', reviewRequired: true });
      expect(restoreReviewPending(f.path)).toBe(true);
      await expect(openApplicationStorage(f.path)).rejects.toThrow('review_required');
      expect(await runBackup(config, 'create', { scheduled: true })).toEqual({
        ok: false,
        outcome: 'review_required',
      });
      expect(await runBackup(config, 'status', { operator: true })).toMatchObject({
        ok: true,
        reviewRequired: false,
      });
      expect(restoreReviewPending(f.path)).toBe(false);
      await (await openApplicationStorage(f.path)).close();
    } finally {
      f.cleanup();
    }
  },
);
