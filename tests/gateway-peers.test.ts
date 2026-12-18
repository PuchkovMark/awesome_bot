import { gatewayClient } from '../src/channels/vk/gateway-client';
import { test, expect } from 'vitest';
import { connect } from 'node:net';
import { gatewayPeer } from '../src/channels/vk/gateway-protocol';
import { pollMessage } from './helpers/vk-poll-pages';
import { gatewayStand, wait } from './helpers/gateway-stand';
const hello = { role: 'penek', community: 314, owner: 73, status: { ready: true, chats: [] } };
test('до проверки роли, владельца и сообщества нет доступа к VK, второй получатель не заменяет первого', async () => {
  const s = await gatewayStand();
  const client = gatewayPeer(connect(s.socket), () => true);
  try {
    await expect(client.call('operation', {})).rejects.toThrow();
    for (const values of [{ role: 'cabinet' }, { community: 42 }, { owner: 74 }])
      await expect(client.call('hello', { ...hello, ...values })).rejects.toThrow();
    await s.startBot();
    await expect(client.call('hello', hello)).rejects.toThrow();
    expect(s.sent).toEqual([]);
    s.feed.add(pollMessage(41, 2, 'работает'));
    await wait(() => s.seen.length === 1);
  } finally {
    client.close();
    await s.close();
  }
});
test('зависший получатель отсоединяется, поздняя выдача исключена', async () => {
  const s = await gatewayStand();
  const stalled = Promise.withResolvers<void>();
  const called: string[] = [];
  const client = gatewayPeer(connect(s.socket), async (op) => {
    called.push(op);
    await stalled.promise;
  });
  try {
    await client.call('hello', hello);
    await client.call('snapshot', hello.status);
    s.feed.add(pollMessage(41, 2, '/помощь'));
    await wait(() => s.sent.length === 1);
    expect(called).toEqual(['pulse']);
    expect(s.sent[0]?.params.message).toBe('Пенёк недоступен');
    await s.startBot();
    s.feed.add(pollMessage(41, 2, '/помощь'), pollMessage(41, 3, 'после'));
    await wait(() => s.seen.length > 0);
    expect(s.seen).toEqual(['после']);
  } finally {
    stalled.resolve();
    client.close();
    await s.close();
  }
});

test('новый сокет сохраняет номер разрыва и замечает потерю позиции при недоступном шлюзе', async () => {
  const s = await gatewayStand();
  const events: string[] = [];
  let cursor: string | null = null;
  const bot = gatewayClient({
    socket: s.socket,
    community: 314,
    owner: 73,
    snapshot: () => hello.status,
  });
  const stop = new AbortController();
  const run = bot.transport.run(
    {
      openCheckpoint: () => ({
        get position() {
          return cursor;
        },
        recordGap(value) {
          cursor = value ?? null;
        },
        acceptPage() {
          throw Error('Позицию подтверждает только шлюз');
        },
      }),
      async onGap(reason) {
        events.push(reason);
      },
      onResume(reason) {
        events.push(reason);
      },
      async onUpdates() {
        return true;
      },
    },
    stop.signal,
  );
  try {
    await wait(() => s.connected());
    const initial = cursor;
    await s.stopGateway();
    await wait(() => events.at(-1) === 'transport_error');
    await s.start();
    await wait(() => s.connected());
    expect(cursor).toBe(initial);
    expect(events).toEqual([
      'startup',
      'previous_position',
      'transport_error',
      'previous_position',
    ]);
    await s.stopGateway();
    await wait(() => events.at(-1) === 'transport_error');
    s.feed.add();
    s.feed.forgetBefore(1);
    await s.start();
    await wait(() => s.connected());
    expect(cursor).not.toBe(initial);
    expect(events.slice(-3)).toEqual(['transport_error', 'lost_position', 'previous_position']);
  } finally {
    stop.abort();
    await run;
    await s.close();
  }
}, 15000);
