import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, expect, vi } from 'vitest';
import { cabinetBotClient } from '../backend/src/cabinet-bot';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { fixture } from './helpers/application-response-fixture';
import { storageFixture } from './helpers/storage-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';

test('проверка старого контракта, совместимое расширение и потеря ответа на запись', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'ipc');
  const read = { operation: 'chats' } as const;
  const change = {
    operation: 'set_chat_mode',
    chatId: 'vk:2000000011',
    generation: 1,
    mode: 'silent',
    requestId: 'once-1',
  } as const;
  let page: unknown = { ok: true, value: { chats: [] } };
  let version = 0;
  const changes: string[] = [];
  const server = createServer((req, res) => {
    if (req.method === 'GET') {
      res.end(
        JSON.stringify(
          version ? { ready: true, protocol: version } : { ok: false, error: 'invalid_request' },
        ),
      );
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (b) => {
      chunks.push(b);
    });
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.operation === 'set_chat_mode') {
        changes.push(body.requestId);
        res.destroy();
      } else if (body.operation === 'command_status') {
        res.end(
          JSON.stringify({
            ok: true,
            value: { state: changes.includes(body.requestId) ? 'done' : 'absent' },
          }),
        );
      } else res.end(JSON.stringify(page));
    });
  });
  server.listen(path);
  await once(server, 'listening');
  try {
    const client = cabinetBotClient(path);
    const owner = 'vk:73';
    expect(await client(owner, read)).toMatchObject({ ok: false, error: 'unavailable' });
    expect(await client(owner, change)).toMatchObject({ ok: false, error: 'not_sent' });
    page = { ok: true, value: { chats: [], next: null, day: 0, through: 1, additional: true } };
    expect(await client(owner, read)).toMatchObject({ ok: true, value: { chats: [] } });
    expect(await client.readiness()).toBe('compatible');
    expect(await client(owner, change)).toMatchObject({ ok: false, error: 'outcome_unknown' });
    const status = {
      operation: 'command_status',
      chatId: change.chatId,
      generation: change.generation,
      requestId: change.requestId,
    } as const;
    expect(await client(owner, status)).toMatchObject({ ok: true, value: { state: 'done' } });
    version = 7;
    expect(await client(owner, change)).toMatchObject({ ok: false, error: 'not_sent' });
    expect(changes).toEqual([change.requestId]);
    expect(cabinetQuery({ ...change, admin: true })).toBeUndefined();
    expect(cabinetQuery({ ...change, operation: 'other' })).toBeUndefined();
    page = { ok: false, error: 'внешнее сообщение' };
    expect(await client(owner, read)).toEqual({ ok: false, error: 'unavailable' });
  } finally {
    server.close();
    server.closeAllConnections();
    files.cleanup();
  }
});
test('совместимый сокет не даёт роли, запись проверяет текущее поколение', async () => {
  const files = storageFixture();
  const path = join(files.directory, 'ipc');
  vi.stubEnv('BOT_CABINET_SOCKET', path);
  const f = await fixture();
  try {
    const client = cabinetBotClient(path);
    const change = {
      operation: 'set_chat_mode',
      chatId: f.scope.chatId,
      generation: f.scope.generation,
      mode: 'silent',
      requestId: 'change-157',
    } as const;
    expect(await client.readiness()).toBe('ready');
    expect(await client('vk:41', change)).toMatchObject({ ok: false, error: 'forbidden' });
    const life = lifecycleBackend(f.storage);
    const next = life.ownerDecision(life.begin(f.scope.chatId), 'new');
    expect(next.generation).not.toBe(f.scope.generation);
    expect(await client('vk:73', change)).toMatchObject({ ok: false });
    expect((await f.storage.chats.get(next))?.responseMode).not.toBe('silent');
  } finally {
    vi.unstubAllEnvs();
    await f.close();
    files.cleanup();
  }
});
