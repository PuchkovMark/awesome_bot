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
