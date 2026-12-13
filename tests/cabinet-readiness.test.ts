import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test, expect, vi } from 'vitest';
import { cabinetBotClient } from '../src/web/cabinet-bot';
import { startCabinetSocket } from '../src/app/cabinet-bot';
import { webFixture } from './helpers/web-cabinet';
import { storageFixture } from './helpers/storage-fixture';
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
