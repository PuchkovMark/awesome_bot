import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { fixture } from './helpers/application-response-fixture';
import { cabinetBotClient } from '../src/web/cabinet-bot';

test('настройки из кабинета и бота совпадают, повтор старого действия не перезаписывает новое', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-control-'));
  const path = join(dir, 'cabinet.sock');
  vi.stubEnv('BOT_CABINET_SOCKET', path);
  const app = await fixture();
  const call = cabinetBotClient(path);
  const target = { chatId: app.scope.chatId, generation: app.scope.generation };
  try {
    const change = {
      operation: 'set_chat_mode',
      ...target,
      mode: 'silent',
      requestId: 'mode-1',
    } as const;
    expect(await call('vk:73', change)).toMatchObject({ ok: true, value: { state: 'done' } });
    expect((await app.storage.chats.get(app.scope))?.responseMode).toBe('silent');
    expect(
      await call('vk:73', { operation: 'command_status', ...target, requestId: 'mode-1' }),
    ).toMatchObject({ ok: true, value: { state: 'done' } });
    await app.storage.chats.update(app.scope, { responseMode: 'active' });
    await call('vk:73', change);
    expect(await call('vk:73', { operation: 'settings', ...target })).toMatchObject({
      value: { mode: 'active' },
    });
    expect(await call('vk:74', { ...change, requestId: 'denied' })).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    expect(
      await call('vk:73', { ...change, generation: target.generation + 100, requestId: 'stale' }),
    ).toMatchObject({ ok: false, error: 'stale_request' });
    for (const enabled of [false, true]) {
      expect(
        await call('vk:73', {
          operation: 'set_chat_enabled',
          ...target,
          enabled,
          requestId: 'on-' + enabled,
        }),
      ).toMatchObject({ ok: true });
      expect((await app.storage.chats.get(app.scope))?.responseMode).toBe('active');
      expect((await app.storage.chats.get(app.scope))?.enabled).toBe(enabled);
    }
  } finally {
    await app.close();
    vi.unstubAllEnvs();
    await rm(dir, { force: true, recursive: true });
  }
  expect(
    await call('vk:73', {
      operation: 'set_chat_enabled',
      ...target,
      enabled: true,
      requestId: 'offline',
    }),
  ).toEqual({ ok: false, error: 'not_sent' });
});
