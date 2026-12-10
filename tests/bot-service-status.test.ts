import { lstat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { startBotSupervisor } from '../src/app/bot-supervisor';
import { supervisorFixture } from './helpers/bot-service';

test('статус через закрытый сокет различает запуск, потерю VK и зависание процесса', async () => {
  const app = await supervisorFixture();
  try {
    const status = () => app.call({ operation: 'status' });
    const first = await status();
    expect(first).toMatchObject({
      ok: true,
      value: { state: 'starting', version: 'test-117', instance: expect.any(String) },
    });
    expect((await lstat(app.path)).mode & 0o777).toBe(0o660);
    for (const [mode, vk] of [
      ['ready', 'connected'],
      ['offline', 'disconnected'],
      ['ready', 'connected'],
    ] as const) {
      await app.mode(mode);
      expect(await status()).toMatchObject({
        ok: true,
        value: { state: 'running', vk, queue: { queued: 0, running: 0 } },
      });
    }
    app.children[0]!.kill('SIGSTOP');
    expect(await status()).toMatchObject({
      ok: true,
      value: { state: 'unresponsive', vk: 'unknown', queue: null },
    });
    app.children[0]!.kill('SIGCONT');
    expect(await app.call({ operation: 'unknown' })).toEqual({
      ok: false,
      error: 'invalid_request',
    });
    expect(await app.call({ operation: 'status', owner: 'vk:1' })).toEqual({
      ok: false,
      error: 'invalid_request',
    });
    expect(await app.call({ operation: 'status', padding: 'x'.repeat(7000) })).toEqual({
      ok: false,
      error: 'invalid_request',
    });
    await expect(
      startBotSupervisor({
        socketPath: app.path,
        spawnBot: () => {
          throw Error('unexpected fork');
        },
      }),
    ).rejects.toThrow('in_use');
    const occupied = join(app.dir, 'file');
    await writeFile(occupied, 'keep');
    await expect(
      startBotSupervisor({
        socketPath: occupied,
        spawnBot: () => {
          throw Error('unexpected fork');
        },
      }),
    ).rejects.toThrow('occupied');
    expect(await status()).toEqual({
      ...first,
      value: { ...(first.value as object), state: 'running', vk: 'connected' },
    });
    await app.supervisor.stop();
    await expect(status()).rejects.toThrow();
    await expect(lstat(app.path)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await app.close();
  }
});

test('смерть дочернего процесса завершает супервизор с ошибкой', async () => {
  const app = await supervisorFixture();
  try {
    app.children[0]!.kill('SIGKILL');
    expect(await app.supervisor.done).toBe(1);
  } finally {
    await app.close();
  }
});
