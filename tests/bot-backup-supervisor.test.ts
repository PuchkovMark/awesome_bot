import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { superviseBackups, type SupervisorBackup } from '../src/app/backup-supervisor';
import { startBotSupervisor } from '../src/app/bot-supervisor';
import type { RunBackupWorker } from '../src/app/backup-worker';
import { socketCall } from './helpers/bot-service';
import { storageFixture } from './helpers/storage-fixture';

function settings(worker: RunBackupWorker) {
  let time = Date.UTC(2026, 11, 14, 3);
  let operator!: Parameters<NonNullable<SupervisorBackup['listen']>>[0];
  const options: SupervisorBackup = {
    worker,
    enabled: true,
    pendingReview: () => false,
    now: () => time,
    listen: async (call) => {
      operator = call;
      return async () => {};
    },
  };
  return {
    options,
    advance: (ms: number) => {
      time += ms;
    },
    call: (request: Parameters<typeof operator>[0]) => operator(request),
  };
}

test('повтор запуска и недоступная база не создают параллельных исполнителей', async () => {
  const gate = Promise.withResolvers<void>();
  const worker = vi.fn<RunBackupWorker>(async () => {
    await gate.promise;
    return { ok: false, outcome: 'database_missing' };
  });
  const f = settings(worker);
  const manager = await superviseBackups(f.options, { stopped: () => true, control: vi.fn() });
  try {
    const first = manager.poll();
    expect(manager.poll()).toBeUndefined();
    expect((await f.call('create')).outcome).toBe('backup_busy');
    gate.resolve();
    await first;
    f.advance(59_999);
    expect(manager.poll()).toBeUndefined();
    f.advance(1);
    await manager.poll();
    expect(worker).toHaveBeenCalledTimes(2);
  } finally {
    gate.resolve();
    await manager.close();
  }
});

test('прерванный исполнитель и зависание не останавливают расписание', async () => {
  const worker = vi
    .fn<RunBackupWorker>(async (_action, signal) => {
      await once(signal, 'abort');
      return { ok: false, outcome: 'cancelled' };
    })
    .mockRejectedValueOnce(Error('worker crashed'));
  const f = settings(worker);
  const manager = await superviseBackups(
    { ...f.options, timeoutMs: 30 },
    { stopped: () => true, control: vi.fn() },
  );
  expect(await manager.poll()).toMatchObject({ outcome: 'backup_unavailable' });
  f.advance(300_000);
  expect(await manager.poll()).toMatchObject({ outcome: 'backup_timeout' });
  f.advance(300_000);
  const active = manager.poll();
  await manager.close();
  expect(await active).toMatchObject({ ok: false });
  expect(manager.poll()).toBeUndefined();
  expect(worker).toHaveBeenCalledTimes(3);
});

test('долгая копия не меняет получателя, остановка процесса оставляет расписание и блокировку восстановления', async () => {
  const disk = storageFixture();
  const socketPath = join(disk.directory, 'service.sock');
  const copy = Promise.withResolvers<void>();
  const restore = Promise.withResolvers<void>();
  const worker = vi.fn<RunBackupWorker>(async (action) => {
    if (action === 'schedule') await copy.promise;
    if (action === 'restore') await restore.promise;
    return { ok: true, outcome: action };
  });
  const f = settings(worker);
  const booted = Promise.withResolvers<void>();
  const app = await startBotSupervisor({
    socketPath,
    backup: { ...f.options, pollMs: 10 },
    spawnBot() {
      const child = fork(new URL('./fixtures/service-child.mjs', import.meta.url), ['start'], {
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      child.once('message', () => booted.resolve());
      return child;
    },
  });
  const state = async () => {
    const result = await socketCall(socketPath, { operation: 'status' });
    return result.value as { instance: string | null; state: string };
  };
  try {
    await booted.promise;
    const initial = await state();
    expect(initial.state).toBe('running');
    expect(worker).toHaveBeenCalledOnce();
    expect(await state()).toEqual(initial);
    expect((await socketCall(socketPath, { operation: 'restore' })).ok).toBe(false);
    copy.resolve();
    await vi.waitFor(async () => expect((await f.call('status')).ok).toBe(true));
    expect((await f.call('restore')).outcome).toBe('backup_busy');
    expect((await f.call('stop')).ok).toBe(true);
    expect((await state()).state).toBe('stopped');
    f.advance(300_000);
    await vi.waitFor(() =>
      expect(worker.mock.calls.filter(([action]) => action === 'schedule')).toHaveLength(2),
    );
    const pending = f.call('restore');
    expect((await f.call('start')).ok).toBe(false);
    restore.resolve();
    expect((await pending).ok).toBe(true);
    expect((await f.call('start')).outcome).toBe('review_required');
    expect((await f.call('status')).ok).toBe(true);
    expect((await f.call('start')).ok).toBe(true);
    expect((await state()).instance).not.toBe(initial.instance);
  } finally {
    copy.resolve();
    restore.resolve();
    await app.stop();
    disk.cleanup();
  }
}, 15_000);
