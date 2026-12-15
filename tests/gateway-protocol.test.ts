import { test, expect } from 'vitest';
import { createServer, connect, type Socket } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { storageFixture } from './helpers/storage-fixture';
import {
  gatewayPeer,
  gatewayVersion,
  type GatewayHandler,
} from '../src/channels/vk/gateway-protocol';
import { baseConfig } from '../src/config/index';

async function pair(handle: GatewayHandler) {
  const f = storageFixture();
  const server = createServer();
  server.listen(f.path);
  await once(server, 'listening');
  const connection = once(server, 'connection');
  const wire = connect(f.path);
  const [socket] = (await connection) as [Socket];
  const remote = gatewayPeer(socket, handle);
  return {
    wire,
    remote,
    close() {
      wire.destroy();
      remote.close();
      server.close();
      f.cleanup();
    },
  };
}
test.each([{ version: 2 }, { expires: 10 }, { timeoutMs: 60001 }])(
  'недействительный конверт %o закрывает только связь',
  async (invalid) => {
    let hits = 0;
    const p = await pair(() => ++hits);
    try {
      p.wire.write(
        JSON.stringify({
          kind: 'request',
          version: gatewayVersion,
          id: randomUUID(),
          operation: 'events',
          timeoutMs: 3000,
          expires: Date.now() + 3000,
          ...invalid,
        }) + '\n',
      );
      await p.remote.closed;
      expect(hits).toBe(0);
    } finally {
      p.close();
    }
  },
);
test('обрыв отменяет запрос с обеих сторон, крупный пакет не выдаётся', async () => {
  const aborted = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const p = await pair(async (_operation, _value, signal) => {
    entered.resolve();
    signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    await aborted.promise;
  });
  const client = gatewayPeer(p.wire, () => true);
  try {
    const check = expect(client.call('hang')).rejects.toThrow();
    await entered.promise;
    await expect(client.call('events', 'x'.repeat(34 * 1024 * 1024))).rejects.toThrow(
      'gateway_frame',
    );
    await check;
    await aborted.promise;
  } finally {
    client.close();
    p.close();
  }
});
test('токен не может совмещаться со шлюзом, относительные адреса отклоняются', () => {
  const env = {
    BOT_OWNER_ID: 'vk:73',
    OPENCODE_API_KEY: 'lab',
    LLM_MODEL: 'lab',
    VK_GATEWAY_SOCKET: '/run/test.sock',
  };
  expect(baseConfig(env).vk).toEqual({ token: '', gatewaySocket: env.VK_GATEWAY_SOCKET });
  expect(() => baseConfig({ ...env, VK_TOKEN: 'secret' })).toThrow();
  expect(() => baseConfig({ ...env, VK_GATEWAY_SOCKET: 'vk.sock' })).toThrow();
});

import { gatewayExtensions } from '../src/channels/vk/gateway-protocol';
test('реакции и стикеры требуют разрешённых вариантов, неизвестное имя не закрывает редактор', () => {
  expect(gatewayExtensions('edit,unknown,sticker,reaction:7=Спасибо,reaction:-1=Нет')).toEqual({
    actions: ['edit', 'reaction'],
    catalog: { reactionChoices: [{ id: 7, label: 'Спасибо' }], stickerChoices: [] },
  });
});
