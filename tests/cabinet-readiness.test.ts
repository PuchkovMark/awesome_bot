import { once } from 'node:events';
import { mkdir, unlink, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test, expect, vi } from 'vitest';
import { cabinetBotClient } from '../backend/src/cabinet-bot';
import { startCabinetSocket, maintainCabinetSocket } from '../src/app/cabinet-bot';
import { webFixture } from './helpers/web-cabinet';
import { storageFixture } from './helpers/storage-fixture';
import { fixture, peer, mention } from './helpers/application-response-fixture';
test('HTTP отвечает без бота, готовность не читает список и не выдаёт роль', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'bus');
  const cabinet = cabinetBotClient(path);
  const log = vi.fn();
  const web = await webFixture({
    cabinet,
    logger: { event: log, componentError: log, debugError: log, debugText: log },
  });
  let close: (() => Promise<void>) | undefined;
  try {
    const ready = () =>
      fetch(web.base + '/readyz', { headers: { authorization: 'Bearer secret-session' } });
    expect((await fetch(web.base + '/healthz')).status).toBe(200);
    expect((await ready()).status).toBe(503);
    const call = vi.fn(async () => ({ ok: false, error: 'forbidden' }) as const);
    close = await startCabinetSocket(path, call);
    const res = await ready();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(call).not.toHaveBeenCalled();
    expect(await cabinet('vk:17', { operation: 'member_chats' })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(await cabinet.readiness()).toBe('ready');
    const logs = JSON.stringify(log.mock.calls);
    expect(logs).not.toMatch(/secret-session|vk:17|awesome-storage/u);
    expect(logs).toContain('unavailable');
  } finally {
    await close?.();
    await web.close();
    files.cleanup();
  }
});
test('старый бот подтверждается чтением, отказ и неизвестный формат не подтверждают связь', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'bus');
  let result: unknown = { ok: false, error: 'invalid_request' };
  let success = false;
  const server = createServer((req, res) => {
    if (result === null) return;
    res.end(
      JSON.stringify(
        req.method === 'POST' && success ? { ok: true, value: { chats: [], next: null } } : result,
      ),
    );
  });
  server.listen(path);
  await once(server, 'listening');
  try {
    const client = cabinetBotClient(path);
    expect(await client.readiness()).toBe('unknown');
    await client('vk:17', { operation: 'member_chats' });
    expect(await client.readiness()).toBe('unknown');
    success = true;
    expect(await client('vk:17', { operation: 'member_chats' })).toMatchObject({
      ok: true,
      value: { chats: [] },
    });
    expect(await client.readiness()).toBe('compatible');
    result = { ready: true, protocol: 1 };
    const control = {
      operation: 'local_change',
      chatId: 'vk:2000000001',
      generation: 1,
      requestId: 'a'.repeat(32),
      expected: 'b'.repeat(43),
      ticket: null,
      action: { kind: 'greeting', enabled: true },
    } as const;
    expect(await client('vk:73', control)).toEqual({ ok: false, error: 'not_sent' });
    result = { ready: true, protocol: 1, controls: 1 };
    for (const operation of ['owner_prepare', 'owner_change'] as const) {
      expect(await client('vk:73', { ...control, operation })).toEqual({
        ok: false,
        error: 'not_sent',
      });
    }
    expect(
      await client('vk:73', { operation: 'owner_controls', chatId: control.chatId, generation: 1 }),
    ).toEqual({ ok: false, error: 'unavailable' });
    result = { ready: true, protocol: 2 };
    expect(await client.readiness()).toBe('incompatible');
    result = null;
    const start = performance.now();
    expect(await client.readiness()).toBe('unavailable');
    expect(performance.now() - start).toBeLessThan(3000);
  } finally {
    server.close();
    server.closeAllConnections();
    files.cleanup();
  }
});

test('отличает отсутствующий каталог от отказа доступа и останавливает повтор', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'absent', 'cabinet.sock');
  const log = vi.fn();
  const close = await maintainCabinetSocket(
    path,
    async () => ({ ok: false, error: 'forbidden' }),
    { event: log, componentError: log, debugError: log, debugText: log },
    new AbortController().signal,
  );
  try {
    expect(log).toHaveBeenCalledWith(
      { event: 'cabinet_listener', state: 'directory_missing' },
      'warn',
    );
  } finally {
    await close();
    files.cleanup();
  }
});

test('возврат каталога и потеря сокета не останавливают приём VK', async () => {
  const files = storageFixture();
  const folder = join(files.directory, 'ipc');
  const path = join(folder, 'cabinet.sock');
  const cabinet = cabinetBotClient(path);
  vi.stubEnv('BOT_CABINET_SOCKET', path);
  const f = await fixture();
  try {
    const wait = async () =>
      vi.waitFor(async () => expect(await cabinet.readiness()).toBe('ready'), {
        timeout: 6000,
        interval: 50,
      });
    expect(await cabinet.readiness()).toBe('unavailable');
    await f.trace(f.submit(mention), 8000);
    await mkdir(folder);
    await wait();
    expect(await cabinet('vk:73', { operation: 'chats' })).toMatchObject({ ok: true });
    await unlink(path);
    await wait();
    await f.trace(f.submit(mention, 42), 8000);
    expect(
      f.sends.filter((s) => s.peer_id === peer && s.text === 'Синтетический ответ'),
    ).toHaveLength(2);
  } finally {
    vi.unstubAllEnvs();
    await f.close();
    files.cleanup();
  }
}, 30000);
test('не захватывает занятый путь, при остановке не удаляет заменивший его слушатель', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'ipc');
  const log = vi.fn();
  const stop = new AbortController();
  const client = cabinetBotClient(path);
  await writeFile(path, 'keep');
  const close = await maintainCabinetSocket(
    path,
    async () => ({ ok: false, error: 'forbidden' }),
    { event: log, componentError: log, debugError: log, debugText: log },
    stop.signal,
  );
  let other: (() => Promise<void>) | undefined;
  try {
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith({ event: 'cabinet_listener', state: 'occupied' }, 'warn'),
    );
    expect(await readFile(path, 'utf8')).toBe('keep');
    await unlink(path);
    await vi.waitFor(async () => expect(await client.readiness()).toBe('ready'), { timeout: 6000 });
    await unlink(path);
    other = await startCabinetSocket(path, async () => ({ ok: false, error: 'stale_request' }));
    await vi.waitFor(
      () => expect(log.mock.calls.filter((c) => c[0].state === 'occupied')).toHaveLength(2),
      { timeout: 6000 },
    );
    stop.abort();
    await close();
    expect(await client('vk:73', { operation: 'chats' })).toEqual({
      ok: false,
      error: 'stale_request',
    });
  } finally {
    await close();
    await other?.();
    files.cleanup();
  }
}, 20000);
