import type { CabinetChats } from '../src/contracts/cabinet-bot';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { cabinetOperations, startCabinetSocket } from '../src/app/cabinet-bot';
import { isVkGroupChatId } from '../src/channels/vk/normalize';
import { createAuthorizationService } from '../src/core/authorization/service';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { markMediaRequest } from '../src/storage/chat-request-metrics-store';
import { cabinetBotClient } from '../backend/src/cabinet-bot';
import { issueSession, sessionCookie } from '../backend/src/session';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { webFixture } from './helpers/web-cabinet';

test('сайт и Mini Apps видят две паузы и одни счётчики через отдельный сокет', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cabinet-bot-'));
  const storage = await openStorage(':memory:');
  const ownerId = 'vk:17';
  const auth = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId, reasonMaxLength: 256, reasonRetentionDays: 30 },
  });
  const path = join(dir, 'cabinet.sock');
  const call = cabinetBotClient(path);
  const ops = cabinetOperations({ storage, ownerId, group: isVkGroupChatId, authorization: auth });
  let close = await startCabinetSocket(path, ops);
  const app = await webFixture({ cabinet: call });
  const read = (headers: Record<string, string>, body: object = { operation: 'chats' }) =>
    fetch(app.base + '/api/cabinet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: app.config.origin, ...headers },
      body: JSON.stringify(body),
    });
  try {
    expect(
      await call(
        'vk:14',
        { operation: 'owner_controls', chatId: 'vk:2000000008', generation: 1 },
        'x'.repeat(43),
      ),
    ).toEqual({ ok: false, error: 'forbidden' });
    const session = issueSession(ownerId, 'browser', Date.now());
    app.store.begin('state', 'binding', 'proof', Date.now() + 60_000);
    app.store.finishBrowser('state', 'binding', session.record);
    const browser = { cookie: sessionCookie + '=' + session.token };
    const token = issueSession(ownerId, 'mini', Date.now());
    app.store.finishMini('synthetic', Date.now() + 60_000, token.record);
    const mini = { authorization: 'Bearer ' + token.token };
    expect(await (await read(browser)).json()).toMatchObject({ chats: [], next: null });
    const life = lifecycleBackend(storage);
    const a = scopeFor(storage, 'vk:2000000001'),
      b = scopeFor(storage, 'vk:2000000002');
    scopeFor(storage, ownerId);
    await storage.chats.create(a, { responseMode: 'normal', enabled: true, createdAt: 0 });
    const now = Date.now();
    expect(
      await (
        await read(mini, { operation: 'diagnostics', chatId: a.chatId, generation: a.generation })
      ).json(),
    ).toEqual({ delivered: null, latest: null });
    expect(
      (
        await read(mini, {
          operation: 'diagnostics',
          chatId: a.chatId,
          generation: a.generation + 100,
        })
      ).status,
    ).toBe(409);

    const diagnostic = {
      operation: 'diagnostics',
      chatId: a.chatId,
      generation: a.generation,
    } as const;
    life.transaction(a, (db) =>
      db
        .prepare(
          "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,'vk:14','explicit',?)",
        )
        .run(a.chatId, now),
    );
    expect(await call('vk:14', { operation: 'member_chats' })).toMatchObject({
      ok: true,
      value: { chats: [{ chatId: a.chatId, role: 'admin' }] },
    });
    for (const actor of ['vk:14', 'vk:99'] as const)
      expect(await call(actor, diagnostic)).toEqual({ ok: false, error: 'forbidden' });
    const route = { kind: 'mention', mode: 'normal', isGroupChat: true } as const;
    const mark = (scope: typeof a, id: number, kind: 'image' | 'web') =>
      life.transaction(scope, (db) =>
        markMediaRequest(db, { scope, id, messageId: id, receivedAt: now, route }, kind, now),
      );
    mark(a, 1, 'image');
    mark(a, 2, 'image');
    mark(a, 2, 'web');
    mark(a, 2, 'web');
    mark(b, 3, 'web');
    for (const [scope, reason] of [
      [a, 'first_seen'],
      [b, 'observation_lost'],
    ] as const)
      life.apply(life.begin(scope.chatId), { confidence: 'uncertain', bot: 'unknown' }, reason);
    const blocked = await read(mini, diagnostic);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: 'stale_request' });
    const report = await read(browser, { ...diagnostic, operation: 'report', period: 'today' });
    expect(report.status).toBe(200);
    expect(await report.json()).toMatchObject({ total: { images: '2', web: '1' } });
    const left = (await (await read(browser)).json()) as CabinetChats,
      right = (await (await read(mini)).json()) as CabinetChats;
    expect(left.chats).toEqual(right.chats);
    expect(left.chats).toEqual([
      expect.objectContaining({ chatId: ownerId, kind: 'private', mode: null, images: 0, web: 0 }),
      expect.objectContaining({
        chatId: a.chatId,
        kind: 'group',
        reason: 'first_seen',
        images: 2,
        web: 1,
      }),
      expect.objectContaining({ chatId: b.chatId, reason: 'observation_lost', images: 0, web: 1 }),
    ]);
    expect(await call('vk:99', { operation: 'chats' })).toEqual({ ok: false, error: 'forbidden' });
    expect((await read({})).status).toBe(401);
    expect((await read(mini, { operation: 'restart' })).status).toBe(400);
    await close();
    expect((await read(browser)).status).toBe(503);
    close = await startCabinetSocket(path, ops);
    expect(((await (await read(browser)).json()) as CabinetChats).chats).toEqual(left.chats);
    const personal = life.current(ownerId);
    life.apply(
      life.begin(ownerId),
      { confidence: 'uncertain', bot: 'unknown' },
      'observation_lost',
    );
    expect(
      await call(ownerId, { ...diagnostic, chatId: ownerId, generation: personal.generation }),
    ).toEqual({ ok: false, error: 'stale_request' });
    life.ownerDecision(life.begin(a.chatId), 'continue');
    expect(await (await read(browser, diagnostic)).json()).toEqual({
      delivered: null,
      latest: null,
    });
    app.store.revoke(token.record.hash, 'mini');
    expect((await read(mini)).status).toBe(401);
  } finally {
    await close();
    await app.close();
    auth.dispose();
    await storage.close();
    await rm(dir, { recursive: true, force: true });
  }
});
