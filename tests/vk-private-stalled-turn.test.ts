import { request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { openPrivateBridge } from '../src/app/private-bridge';
import { vkPrivateMessages } from '../src/channels/vk/private-bridge';
import { createVkApi } from '../src/channels/vk/api';
import { openStorage } from '../src/storage/index';
import { privateBridgeStore } from '../src/storage/vk-private-bridge';
import { directRoute } from './helpers/owner-vk-fixture';
import { storageFixture } from './helpers/storage-fixture';

async function client(socketPath: string) {
  let stream: IncomingMessage | undefined;
  const id = await new Promise<string>((resolve, reject) => {
    const req = request({ socketPath, path: '/watch', agent: false }, (res) => {
      stream = res;
      res.on('error', () => {});
      res.once('data', (c) => resolve(c.toString().trim()));
    });
    req.on('error', reject);
    req.end();
  });
  return {
    close: () => stream?.destroy(),
    call(path: string, body?: unknown) {
      return new Promise<{
        status: number | undefined;
        item?: { cmid: number; remainingMs: number } | null;
        check?: boolean;
      }>((resolve, reject) => {
        const req = request(
          {
            socketPath,
            path,
            method: path === '/next' ? 'GET' : 'POST',
            agent: false,
            headers: { 'x-bridge': id },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => {
              chunks.push(c);
            });
            res.on('error', reject);
            res.on('end', () => {
              resolve({ status: res.statusCode, ...JSON.parse(Buffer.concat(chunks).toString()) });
            });
          },
        );
        req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
    },
  };
}

test.each(['next', 'run', 'reply', 'outage'] as const)(
  'при живом pulse остановилась фаза %s',
  async (phase) => {
    const files = storageFixture();
    const path = join(files.directory, 'private.sock');
    const storage = await openStorage(files.path);
    const stop = new AbortController();
    const store = privateBridgeStore(storage, 314, 73);
    const entered = Promise.withResolvers<void>();
    const pause = Promise.withResolvers<void>();
    const sends: string[] = [];
    let sendId = 0;
    let t = 0;
    const requestVk = vi.fn(async (method: string, params: Record<string, string | number>) => {
      if (method === 'messages.getByConversationMessageId') {
        if (phase === 'next' && params.conversation_message_ids === '2') {
          entered.resolve();
          await pause.promise;
        }
        return {
          items: [
            {
              from_id: 73,
              peer_id: 73,
              conversation_message_id: Number(params.conversation_message_ids),
              date: 1,
              text: 'закрытая заявка',
            },
          ],
        };
      }
      if (method === 'messages.getHistory')
        return {
          items: [
            { peer_id: 73, from_id: -314, out: 1, random_id: sendId, conversation_message_id: 98 },
          ],
        };
      if (method === 'messages.send') {
        sends.push(String(params.message));
        if (phase === 'reply' && params.message === '[OpenClaw] готово') {
          sendId = Number(params.random_id);
          entered.resolve();
          await pause.promise;
        }
        return [{ peer_id: 73, conversation_message_id: 98 }];
      }
      throw Error(method);
    });
    const bridge = await openPrivateBridge(
      path,
      store,
      vkPrivateMessages(createVkApi(314, requestVk), 314, 73),
      stop.signal,
      () => t,
    );
    const wire = await client(path);
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => start + t);
    const route = (cmid: number, text = 'закрытая заявка') => {
      directRoute(store, bridge.ready(), {
        cmid,
        authorId: 73,
        peerId: 73,
        text,
        timestamp: 1000,
        reply: undefined,
        attachments: [],
        isMentioned: false,
      });
      return store.owner.get(cmid)?.step;
    };
    try {
      route(1, store.issue().code);
      const epoch = store.link()!.epoch!;
      store.finish(1, epoch);
      expect(route(2)).toBe('harness');
      const reply = '/reply/' + epoch + '/2';
      const input = wire.call('/next');
      if (phase !== 'next') expect((await input).item?.cmid).toBe(2);
      if (phase === 'outage') {
        // После простоя дольше 600 с + 45 с на сверку старый ход не получает
        // нового окна, в том числе через повторный /pulse.
        clock.mockImplementation(() => start + 646000);
        expect((await wire.call('/pulse')).check).toBe(true);
        await wire.call('/pulse');
        expect(store.receipt(2)).toMatchObject({ state: 'unconfirmed' });
        expect(store.next()).toBeUndefined();
        expect(await wire.call(reply, { text: 'позднее', files: [] })).toEqual({
          status: 200,
          item: null,
        });
        expect(sends).toEqual([]);
        return;
      }
      const delivery =
        phase === 'reply' ? wire.call(reply, { text: 'готово', files: [] }) : undefined;
      if (phase !== 'run') await entered.promise;
      for (t = 3000; t < 599000; t += 3000) {
        expect((await wire.call('/pulse')).status).toBe(200);
        if (t === 300000) expect(route(3)).toBe('harness');
      }
      t = 599000;
      expect(bridge.ready()).toBe(true);
      t = 600100;
      expect((await wire.call('/pulse')).check).toBe(true);
      expect(bridge.ready()).toBe(false);
      expect(route(4)).toBe('offer');
      expect(route(2)).toBe('harness');
      await vi.waitFor(() => expect(store.receipt(2)).toMatchObject({ state: 'done' }));
      expect(store.next()?.cmid).toBe(3);
      expect((await wire.call(reply, { text: 'поздно', files: [] })).status).toBe(409);
      pause.resolve();
      await Promise.all([input, delivery]);
      expect(sends).toEqual([
        phase === 'reply'
          ? '[OpenClaw] готово'
          : expect.stringContaining(phase === 'next' ? 'начать' : 'подтвердить'),
      ]);
      expect((await wire.call('/next')).item?.remainingMs).toBeGreaterThan(299000);
      expect(bridge.ready()).toBe(false);
      await wire.call('/ready');
      expect(bridge.ready()).toBe(true);
      expect(route(4)).toBe('offer');
      expect(route(5)).toBe('harness');
      store.detach();
      route(6, store.issue().code);
      expect(store.link()?.epoch).not.toBe(epoch);
      expect((await wire.call('/reply/' + epoch + '/3', { text: 'чужой', files: [] })).status).toBe(
        409,
      );
      expect(sends).toHaveLength(1);
    } finally {
      clock.mockRestore();
      pause.resolve();
      wire.close();
      stop.abort();
      await storage.close();
      files.cleanup();
    }
  },
);

import { fixture, mention, peer, until } from './helpers/application-response-fixture';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';
import type { ServiceHandler } from '../src/contracts/bot-service';

test('при зависании лички соседняя страница проходит, контрольные слова отсутствуют в журнале, поиске и трассах', async () => {
  const feed = vkPollPages();
  const files = storageFixture();
  const path = join(files.directory, 'bridge.sock');
  let rpc: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    files,
    privateBridgeSocket: path,
    transport: feed.transport,
    bindService(fn) {
      rpc = fn;
      return () => {};
    },
  });
  const wire = await client(path);
  try {
    const link = await rpc({ operation: 'operator_link' });
    if (!link.ok) throw Error('pair');
    const code = (link.value as { code: string }).code;
    feed.add(pollMessage(73, 510, code, 73));
    const state = (cmid: number) =>
      app.db.prepare('SELECT state FROM vk_private_routes WHERE cmid=?').pluck().get(cmid);
    await until(() => expect(state(510)).toBe('pending'));
    await wire.call('/next');
    const epoch = app.db.prepare('SELECT epoch FROM vk_private_links').pluck().get();
    await wire.call('/reply/' + epoch + '/510', { text: 'ок', files: [] });
    feed.add(pollMessage(73, 511, 'маркерсевер', 73), pollMessage(73, 512, 'маркерполюс', 73));
    await until(() => expect(state(512)).toBe('pending'));
    expect((await wire.call('/next')).item?.cmid).toBe(511);
    feed.add(pollMessage(peer, 513, mention, 73));
    await until(() =>
      expect(app.sends.some((s) => s.peer_id === peer && s.text === 'Синтетический ответ')).toBe(
        true,
      ),
    );
    app.db
      .prepare("UPDATE vk_private_routes SET accepted_at=accepted_at-600001 WHERE state='pending'")
      .run();
    await wire.call('/pulse');
    await until(async () => {
      await wire.call('/pulse');
      expect(state(512)).toBe('done');
    });
    expect(app.sends.filter((s) => s.text.includes('подтвердить результат'))).toHaveLength(1);
    await until(() =>
      expect(app.sends.filter((s) => s.text.includes('Взять задачу?'))).toHaveLength(1),
    );
    expect(app.db.prepare('SELECT step FROM vk_owner_routes WHERE cmid=512').pluck().get()).toBe(
      'offer',
    );
    await wire.call('/reply/' + epoch + '/511', { text: 'маркерзапад', files: [] });
    expect(app.sends.some((s) => s.text.includes('маркер'))).toBe(false);
    for (const table of [
      'messages',
      'response_traces',
      'routing_diagnostics',
      'vk_private_routes',
      'vk_private_deliveries',
    ]) {
      const data = JSON.stringify(app.db.prepare('SELECT * FROM ' + table).all());
      expect(data).not.toContain('маркер');
      expect(data).not.toContain(code);
    }
    expect(
      app.db
        .prepare("SELECT count(*) FROM messages_fts WHERE messages_fts MATCH 'маркер*'")
        .pluck()
        .get(),
    ).toBe(0);
  } finally {
    wire.close();
    await app.close();
    files.cleanup();
  }
});
