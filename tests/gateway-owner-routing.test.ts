import { request } from 'node:http';
import { join } from 'node:path';
import { storageFixture } from './helpers/storage-fixture';
import { openGatewayStore } from '../src/gateway/storage';
import { openOwnerRouting } from '../src/gateway/routing';
import { test, expect } from 'vitest';
import { ownerFixture } from './helpers/owner-vk-fixture';
import { randomBytes } from 'node:crypto';
import { vkRecapVerifier } from '../src/channels/vk/recap-recovery';

test('получатель каждой из 24 комбинаций, вложения до решения и после ответа', async () => {
  const f = await ownerFixture();
  const names = { bot: 'Пенёк', codex: 'Кодекс', harness: 'OpenClaw' } as const;
  const order = ['harness', 'bot', 'codex'] as const;
  let direct = 0,
    replaced = 0,
    none = 0,
    downloaded = 0,
    offers = 0;
  try {
    for (let i = 0; i < 8; i++) {
      f.ready.harness = !!(i & 1);
      f.ready.bot = !!(i & 2);
      f.ready.codex = !!(i & 4);
      for (const name of order) {
        const selected = f.ready[name] ? name : order.find((n) => f.ready[n]);
        const n = f.sent.length,
          b = f.download.mock.calls.length,
          c = f.submit.mock.calls.length;
        const mark = randomBytes(10).toString('hex');
        const file = 1000 + i * 10 + order.indexOf(name);
        const { m, result } = await f.send(names[name] + ', ' + mark, undefined, file);
        let delivered = result;
        if (!f.ready[name]) {
          expect(f.store.next()).toBeUndefined();
          expect(f.sent.length - n).toBe(1);
          expect(f.sent.at(-1)!.text).not.toContain(mark);
          expect(f.download.mock.calls.length - b).toBe(0);
          expect(f.submit.mock.calls.length - c).toBe(0);
          expect(result).toBeUndefined();
          if (!selected) {
            none++;
            continue;
          }
          const offer = f.sent.at(-1)!;
          offers++;
          expect(f.store.owner.get(m.cmid)?.candidate).toBe(selected);
          delivered = (await f.send('Да', offer)).result;
          replaced++;
          expect((await f.send('Да', offer)).result).toBeUndefined();
        } else direct++;
        if (selected === 'bot') {
          expect(delivered?.text).toContain(mark);
          expect(delivered?.attachments[0]?.reference).toBe('73:' + file);
          expect(f.store.hidden(m.cmid)).toBe(false);
        } else {
          const record =
            selected === 'harness'
              ? await f.messages.input(f.store.next()!, f.store, f.guard)
              : f.submit.mock.calls.at(-1)![0];
          expect(record).toMatchObject({
            text: m.text,
            files: [{ data: Buffer.from('байты ' + file).toString('base64') }],
          });
          expect(f.store.hidden(m.cmid)).toBe(true);
          downloaded++;
          if (selected === 'harness') f.store.finish(m.cmid, f.epoch);
        }
        expect(f.submit.mock.calls.length - c).toBe(Number(selected === 'codex'));
        expect(f.download.mock.calls.length - b).toBe(Number(selected !== 'bot'));
      }
    }
    expect({ direct, replaced, none, offers, downloaded }).toEqual({
      direct: 12,
      replaced: 9,
      none: 3,
      offers: 9,
      downloaded: 14,
    });
  } finally {
    await f.close();
  }
});

async function linkedGateway() {
  const f = await ownerFixture();
  const files = storageFixture();
  const service = openGatewayStore(files.path, 314);
  const operatorSocket = join(files.directory, 'operator.sock');
  const stop = new AbortController();
  const gateway = await openOwnerRouting({
    db: service.db,
    community: 314,
    peer: 73,
    signal: stop.signal,
    botReady: () => true,
    api: f.api,
    operatorSocket,
  });
  const store = gateway.store;
  const { code } = store.issue();
  store.decide({ text: code, plain: true, peerId: 73, authorId: 73, cmid: 1 }, true);
  store.finish(1, store.link()!.epoch!);
  return {
    f,
    gateway,
    store,
    operatorSocket,
    async close() {
      await gateway.close();
      service.close();
      files.cleanup();
      await f.close();
    },
  };
}

test('Исходящие части Пенька подписаны шлюзом и восстанавливаются по номеру без повторной публикации', async () => {
  const { f, gateway, close } = await linkedGateway();
  try {
    const args = {
      peer_ids: '73',
      random_id: 317,
      message: 'Ответ с файлом',
      attachment: 'doc-314_123',
    };
    f.loseReceipt();
    await expect(gateway.botApi.request('messages.send', args, {})).rejects.toThrow();
    expect(f.sent).toHaveLength(1);
    const copy = f.sent[0]!;
    expect(copy.text).toBe('[Пенёк] Ответ с файлом');
    await gateway.botApi.request('messages.send', args, {});
    await gateway.botApi.request('messages.send', args, {});
    expect(f.sent).toHaveLength(1);
    expect((await gateway.route(f.incoming('Ещё', copy)))?.reply?.cmid).toBe(
      copy.conversation_message_id,
    );
    const params = { peer_id: 73, conversation_message_ids: String(copy.conversation_message_id) };
    expect(
      await gateway.botApi.request('messages.getByConversationMessageId', params, {}),
    ).toMatchObject({ items: [{ text: 'Ответ с файлом' }] });
    await expect(
      gateway.botApi.request('messages.send', { ...args, message: 'подмена' }, {}),
    ).rejects.toThrow();
  } finally {
    await close();
  }
});

test('Личный мем сверяется через шлюз с подписью Пенька, соседние сообщения остаются скрыты', async () => {
  const { f, gateway, close } = await linkedGateway();
  try {
    const other = f.incoming('Кодекс, проверь проект');
    await gateway.route(other);
    const incoming = f.incoming('Пенёк, сделай мем про отпуск');
    const target = await gateway.route(incoming);
    expect(target?.text).toBe('сделай мем про отпуск');
    await gateway.botApi.request(
      'messages.send',
      {
        peer_ids: '73',
        random_id: 318,
        message: '',
        attachment: 'photo-314_9',
      },
      {},
    );
    const sent = f.sent.at(-1)!;
    expect(sent.text).toBe('[Пенёк]');
    sent.attachments = [{ type: 'photo', photo: { owner_id: -314, id: 9 } }];
    const verify = vkRecapVerifier(
      gateway.botApi,
      314,
      new AbortController().signal,
      async () => true,
      { owner: 73 },
    );
    const request = {
      id: 1,
      platformId: String(incoming.cmid),
      authorId: 'vk:73',
      role: 'user',
      timestamp: f.rows.get(incoming.cmid)!.date * 1000,
      text: target!.text,
    } as const;
    const photo = {
      id: 2,
      platformId: String(sent.conversation_message_id),
      authorId: 'vk:-314',
      role: 'assistant',
      timestamp: sent.date * 1000,
      text: 'Мем «Лето / Отпуск»',
      publishedPhoto: 'photo-314_9',
    } as const;
    expect(
      await verify(
        'vk:73',
        [request, photo, { ...request, id: 3, platformId: String(other.cmid) }],
        () => true,
      ),
    ).toEqual([
      { id: 1, outcome: 'confirmed', editedText: null },
      { id: 2, outcome: 'confirmed', editedText: null },
      { id: 3, outcome: 'missing' },
    ]);
    sent.attachments = [{ type: 'photo', photo: { owner_id: -314, id: 10 } }];
    expect(await verify('vk:73', [photo], () => true)).toEqual([{ id: 2, outcome: 'mismatch' }]);
  } finally {
    await close();
  }
});

test('В истории Пенька нет непринятых, отозванных и изменённых владельцем сообщений', async () => {
  const { f, gateway, store, close } = await linkedGateway();
  try {
    const hidden = f.incoming('Кодекс, секретный проект', undefined, 55);
    await gateway.route(hidden);
    expect(store.visible(hidden.cmid)).toBe(false);
    const unknown = f.incoming('Не разобрано', undefined, 56);
    const allowed = f.incoming('Пенёк, только для него', undefined, 57);
    const target = await gateway.route(allowed);
    expect(target?.ownerRouted).toBe(true);
    const params = {
      peer_id: 73,
      conversation_message_ids: [hidden.cmid, unknown.cmid, allowed.cmid].join(','),
    };
    const fetch = () => gateway.botApi.request('messages.getByConversationMessageId', params, {});
    expect(await fetch()).toMatchObject({ items: [{ conversation_message_id: allowed.cmid }] });
    f.rows.get(allowed.cmid)!.text = 'OpenClaw, другой секрет';
    expect(await fetch()).toEqual({ items: [] });
    gateway.operator.detach();
    expect(await fetch()).toEqual({ items: [] });
    expect(store.owner.pending()).toHaveLength(0);
  } finally {
    await close();
  }
});

test('У оператора привязки нет операций подтверждения команд и управления процессом', async () => {
  const { gateway, operatorSocket, close } = await linkedGateway();
  try {
    const call = (operation: string) =>
      new Promise<unknown>((resolve, reject) => {
        const req = request(
          { socketPath: operatorSocket, path: '/v1/call', method: 'POST' },
          (res) => {
            let body = '';
            res.on('data', (data) => {
              body += data;
            });
            res.on('end', () => resolve(JSON.parse(body)));
          },
        );
        req.on('error', reject);
        req.end(JSON.stringify({ operation }));
      });
    expect(await call('operator_link_status')).toEqual({
      ok: true,
      value: { linked: true, ready: false },
    });
    expect(await call('operator_next')).toMatchObject({ ok: false });
    expect(await call('restart')).toMatchObject({ ok: false });
    expect(await call('operator_link')).toMatchObject({ ok: false });
    expect(await call('operator_unlink')).toEqual({
      ok: true,
      value: { linked: false, ready: false },
    });
    expect(gateway.operator.status().linked).toBe(false);
  } finally {
    await close();
  }
});
