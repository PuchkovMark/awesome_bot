import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import type { VkPollTransport } from '../src/channels/vk/long-poll';
import { answer, fixture, peer } from './helpers/application-response-fixture';
import { pollMessage } from './helpers/vk-poll-pages';

const request =
  'Пенёк, напиши подробную памятку ведущему вечера настольных игр на 3000 символов. Последней строкой напиши «МАЯК-42».';

async function inFlight(destination = peer) {
  let events!: Parameters<VkPollTransport['run']>[0];
  const app = await fixture({
    transport: {
      async run(listener, signal) {
        events = listener;
        const cursor = listener.openCheckpoint!();
        await listener.onGap('startup');
        listener.onReady?.();
        cursor.recordGap('gateway-gap:0');
        listener.onResume?.('previous_position');
        await listener.onUpdates([]);
        if (!signal.aborted)
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
      },
    },
    model: 'deepseek-v4.1-flash',
    modelContextTokens: 1_000_000,
    maintainLease: true,
    delegation: 'trial',
  });
  const pending = Promise.withResolvers<typeof answer>();
  app.complete.mockImplementationOnce(() => pending.promise);
  app.assess.mockResolvedValueOnce({
    kind: 'complete',
    text: 'ответить',
    usage: { input: 10, output: 1 },
  });
  const id = app.submit(request, 41, undefined, destination);
  try {
    await vi.waitFor(() => expect(app.complete).toHaveBeenCalledOnce(), { timeout: 7000 });
    const signal = app.complete.mock.calls[0]![0].signal;
    app.at(64_200);
    await app.transportRetry();
    return {
      app,
      id,
      signal,
      pending,
      events,
      async resume() {
        expect(await events.beforeReplay!()).toBe(true);
        events.onResume?.('previous_position');
        await app.emptyPoll();
      },
      async close() {
        pending.resolve(answer);
        await app.close();
      },
    };
  } catch (err) {
    pending.resolve(answer);
    await app.close();
    throw err;
  }
}

test.each(['до ответа', 'после ответа', 'личка'] as const)(
  'прежняя позиция VK %s, одна попытка и одна доставка',
  async (scenario) => {
    const dest = scenario === 'личка' ? 41 : peer;
    const f = await inFlight(dest);
    try {
      if (scenario === 'до ответа') {
        await f.resume();
        f.app.at(133_352);
      }
      f.pending.resolve(answer);
      if (scenario !== 'до ответа') {
        await delay(750);
        expect(f.app.sends).toHaveLength(0);
        expect(f.signal?.aborted).toBe(false);
        await f.resume();
      }
      const { payload } = await f.app.trace(f.id, 7000, dest);
      expect(payload.publication.status).toBe('delivered');
      expect(f.app.complete).toHaveBeenCalledOnce();
      expect(f.app.sends).toHaveLength(1);
      expect(f.app.sends[0]?.text).toContain(answer.text);
      expect(payload.diagnostics?.modelMs).toBeGreaterThanOrEqual(
        scenario === 'до ответа' ? 133_352 : 64_200,
      );
      expect(payload.diagnostics?.attempts[0]?.durationMs).toBe(payload.diagnostics?.modelMs);
    } finally {
      await f.close();
    }
  },
  15000,
);

test.each([
  'утрата позиции',
  'отключение',
  'отказ VK',
  'удаление вопроса',
  'правка вопроса',
] as const)(
  'закрытая доставка после разрыва, %s',
  async (reason) => {
    const f = await inFlight();
    try {
      if (reason === 'утрата позиции') await f.app.loseObservation();
      if (reason === 'отключение')
        await f.app.storage.chats.update(f.app.scope, { responseMode: 'silent' });
      if (reason === 'отказ VK') f.app.setGroupAllowed(peer, false);
      if (reason === 'удаление вопроса' || reason === 'правка вопроса') {
        const update = {
          ...pollMessage(peer, f.id, ''),
          type: reason === 'правка вопроса' ? 'message_edit' : 'message_delete',
        };
        expect(await f.events.inspect!([update])).toBe(true);
      }
      await f.resume();
      f.pending.resolve(answer);
      // При отзыве источника след ответа удаляется, а при отказе VK чтение области закрыто.
      // Проверяем само задание, включая вариант без доступной записи ответа.
      await vi.waitFor(
        () =>
          expect(
            f.app.db
              .prepare(
                `
      SELECT q.state,q.outcome FROM queue_jobs q JOIN messages m ON q.message_id=m.id WHERE m.platform_message_id=?
    `,
              )
              .get(String(f.id)),
          ).toMatchObject({ state: 'terminal', outcome: 'interrupted' }),
        { timeout: 5000 },
      );
      expect(f.app.complete).toHaveBeenCalledOnce();
      expect(f.app.sends).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('повторный разрыв во время сверки, просроченное разрешение VK не открывает отправку', async () => {
  const f = await inFlight();
  const held = f.app.holdRequest((method) => method === 'messages.getConversationsById');
  try {
    await f.resume();
    await held.entered;
    await f.app.transportRetry();
    f.pending.resolve(answer);
    held.release();
    await delay(90);
    expect(f.app.sends).toHaveLength(0);
    await f.resume();
    expect((await f.app.trace(f.id, 7000)).payload.publication.status).toBe('delivered');
    expect(f.app.sends).toHaveLength(1);
    expect(f.app.complete).toHaveBeenCalledOnce();
  } finally {
    held.release();
    await f.close();
  }
}, 15000);

test('остановка во время ожидания связи не оставляет отправку на потом', async () => {
  const f = await inFlight();
  try {
    f.pending.resolve(answer);
    await f.app.stop();
    expect(f.app.sends).toHaveLength(0);
    expect(f.app.complete).toHaveBeenCalledOnce();
  } finally {
    await f.close();
  }
}, 15000);
