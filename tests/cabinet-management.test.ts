import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ownerCommandsStore } from '../src/storage/owner-command-store';
import { fixture } from './helpers/application-response-fixture';
import { cabinetBotClient } from '../backend/src/cabinet-bot';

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
    const store = ownerCommandsStore(app.storage);
    store.claim('vk:73', { ...change, requestId: 'web-' + change.requestId });
    expect(
      await call('vk:73', { operation: 'command_status', ...target, requestId: change.requestId }),
    ).toMatchObject({ value: { state: 'interrupted' } });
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
    const set = {
      operation: 'set_budget',
      expected: null,
      ...target,
      field: 'total',
      value: 0,
      requestId: 'budget-zero',
    } as const;
    expect(await call('vk:73', set)).toMatchObject({ ok: true, value: { state: 'done' } });
    expect(await call('vk:73', { operation: 'budget', ...target })).toMatchObject({
      ok: true,
      value: { total: { limit: '0', remaining: '0' }, images: { limit: 30, remaining: 30 } },
    });
    expect(
      await call('vk:73', { ...set, expected: 0, value: null, requestId: 'budget-default' }),
    ).toMatchObject({ ok: true });
    expect(
      await call('vk:73', { ...set, expected: 0, value: 19, requestId: 'late' }),
    ).toMatchObject({ ok: false, error: 'stale_request' });
    const restored = await call('vk:73', { operation: 'budget', ...target });
    expect(restored).toMatchObject({ ok: true });
    if (!restored.ok || !('images' in restored.value)) throw Error('Нет бюджета');
    expect(Number(restored.value.total.limit)).toBeGreaterThan(0);
    expect(restored.value.total.limit).toBe(restored.value.total.defaultLimit);
    await call('vk:73', set);
    expect(await call('vk:73', { operation: 'budget', ...target })).toMatchObject({
      ok: true,
      value: { total: restored.value.total },
    });
    for (const enabled of [false, true]) {
      const requestId = 'on-' + enabled;
      store.claim('vk:73', {
        operation: 'set_chat_enabled',
        ...target,
        enabled,
        requestId: 'web-' + requestId,
      });
      expect(
        await call('vk:73', { operation: 'command_status', ...target, requestId }),
      ).toMatchObject({ value: { state: 'interrupted' } });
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

test('сброс из кабинета связан с сессией, ревизией и одним подтверждением', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-pause-'));
  const path = join(dir, 'cabinet.sock');
  vi.stubEnv('BOT_CABINET_SOCKET', path);
  const app = await fixture();
  const call = cabinetBotClient(path);
  const { lifecycleBackend } = await import('../src/storage/lifecycle-store');
  const life = lifecycleBackend(app.storage);
  const binding = 'a'.repeat(43);
  try {
    life.apply(
      life.begin(app.scope.chatId),
      { confidence: 'uncertain', bot: 'unknown' },
      'first_seen',
    );
    const { chatId, generation, revision } = life
      .pausedConnections('vk')
      .find((r) => r.chatId === app.scope.chatId)!;
    const request = { chatId, generation, revision, requestId: 'reset-1' };
    const prepared = await call('vk:73', { ...request, operation: 'prepare_reset' }, binding);
    expect(prepared).toMatchObject({ ok: true, value: { state: 'prepared' } });
    if (!prepared.ok || !('ticket' in prepared.value)) throw Error('Нет карточки');
    const selected = { ...request, ticket: prepared.value.ticket };
    expect(await call('vk:73', { ...selected, operation: 'confirm_reset' }, binding)).toMatchObject(
      { ok: false },
    );
    expect(
      await call('vk:73', { ...selected, operation: 'show_reset' }, 'b'.repeat(43)),
    ).toMatchObject({ ok: false });
    await call('vk:73', { ...selected, operation: 'show_reset' }, binding);
    expect(await call('vk:73', { ...selected, operation: 'confirm_reset' }, binding)).toMatchObject(
      { ok: true, value: { state: 'confirmed' } },
    );
    const next = life.current(chatId).generation;
    expect(next).toBeGreaterThan(generation);
    expect(await call('vk:73', { ...selected, operation: 'confirm_reset' }, binding)).toMatchObject(
      { ok: true, value: { state: 'confirmed' } },
    );
    expect(await call('vk:73', { ...selected, operation: 'reset_status' }, binding)).toMatchObject({
      ok: true,
      value: { state: 'confirmed' },
    });
    expect(life.current(chatId).generation).toBe(next);
    life.apply(life.begin(chatId), { confidence: 'uncertain', bot: 'unknown' }, 'first_seen');
    const paused = life.pausedConnections('vk').find((r) => r.chatId === chatId)!;
    const resume = {
      operation: 'continue_chat',
      chatId,
      generation: next,
      revision: paused.revision,
      requestId: 'again-1',
    } as const;
    const status = {
      operation: 'command_status',
      chatId,
      generation: next,
      requestId: resume.requestId,
    } as const;
    ownerCommandsStore(app.storage).claim('vk:73', {
      ...resume,
      requestId: 'web-' + resume.requestId,
    });
    expect(await call('vk:73', status)).toMatchObject({ value: { state: 'interrupted' } });
    expect(await call('vk:73', resume)).toMatchObject({ value: { state: 'done' } });
    expect(await call('vk:73', status)).toMatchObject({ value: { state: 'done' } });
    expect(life.current(chatId).generation).toBe(next);
  } finally {
    await app.close();
    vi.unstubAllEnvs();
    await rm(dir, { force: true, recursive: true });
  }
});
