import { expect, test, vi } from 'vitest';
import { applicationSemanticHistory } from '../src/app/semantic-history';
import { semanticFixture } from './helpers/semantic-history';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import {
  standardFixture as fixture,
  answer,
  mention,
  until,
} from './helpers/application-response-fixture';
import type { EmbeddingKind } from '../src/embeddings/e5';
const encode = async (_kind: EmbeddingKind, texts: readonly string[]) =>
  texts.map((text) => {
    const v = new Float32Array(384);
    v[/северн|концерт/iu.test(text) ? 0 : 1] = 1;
    return v;
  });
test('фоновый обработчик простаивает, просыпается на пачку и переиспользует векторы', async () => {
  const f = await semanticFixture(),
    signal = new AbortController(),
    encoder = { encode: vi.fn(encode) };
  const service = applicationSemanticHistory(f.storage, encoder, 'test', signal.signal);
  for (let n = 0; n < 65; n++) await f.append('Старое ' + n);
  const work = service.run();
  const count = () =>
    lifecycleBackend(f.storage).transaction(f.scope, (db) =>
      db
        .prepare('SELECT count(*) FROM semantic_history_items WHERE vector IS NOT NULL')
        .pluck()
        .get(),
    );
  try {
    await until(() => expect(count()).toBe(65));
    for (let n = 0; n < 31; n++) await f.append('Новое ' + n);
    expect(count()).toBe(65);
    await f.append('Давайте у северного входа.');
    await until(() => expect(count()).toBe(97));
    const before = encoder.encode.mock.calls.length;
    const hits = await service.search(f.scope, {
      kind: 'search',
      limit: 5,
      cutoffId: 100,
      query: 'Где концерт?',
    });
    expect(hits.hits[0]?.message.text).toContain('северного');
    expect(hits.current()).toBe(true);
    expect(encoder.encode.mock.calls.slice(before)).toEqual([['query', ['Где концерт?']]]);
  } finally {
    signal.abort();
    await work;
    await f.storage.close();
  }
});
test.each([false, true])(
  'смысловой поиск через бота, изменение прямого ответа перед отправкой %s',
  async (change) => {
    const encoder = { encode: vi.fn(encode) },
      app = await fixture({ historyEncoder: encoder, modelContextTokens: 24000 });
    try {
      const append = (id: string, text: string, replyToMessageId?: string) =>
        app.storage.messages.append(app.scope, {
          chatId: app.scope.chatId,
          userId: 'vk:73',
          authorName: 'Саша',
          role: 'user',
          isGroupChat: true,
          timestamp: app.start - 1000,
          messageId: id,
          text,
          ...(replyToMessageId && { replyToMessageId }),
        });
      await append('place', 'Давайте у северного входа за полчаса до начала.');
      const reply = await append('yes', 'Договорились.', 'place');
      for (let i = 0; i < 32; i++) await append('neutral' + i, 'На столе новая настольная игра.');
      await until(() =>
        expect(
          app.db
            .prepare('SELECT count(*) FROM semantic_history_items WHERE vector IS NOT NULL')
            .pluck()
            .get(),
        ).toBeGreaterThan(0),
      );
      expect(app.complete).not.toHaveBeenCalled();
      app.complete
        .mockResolvedValueOnce({
          kind: 'tool_calls',
          text: null,
          usage: answer.usage,
          calls: [
            {
              name: 'history_search',
              id: 'lookup',
              arguments: JSON.stringify({ mode: 'hybrid', query: 'Где концерт?' }),
            },
          ],
        })
        .mockImplementationOnce(async (req) => {
          const rows = JSON.parse(req.messages.find((m) => m.role === 'tool')!.text).messages;
          expect(rows).toMatchObject([
            { text: expect.stringContaining('северного'), ref: 'm1' },
            { text: 'Договорились.', replyTo: 'm1' },
          ]);
          if (change) app.db.prepare('DELETE FROM messages WHERE id=?').run(reply.id);
          return { ...answer, text: 'Встречаемся у северного входа.' };
        });
      const trace = await app.trace(app.submit(mention));
      expect(trace.payload.publication.status === 'delivered').toBe(!change);
      expect(app.sends.some((row) => row.text === 'Встречаемся у северного входа.')).toBe(!change);
    } finally {
      await app.close();
    }
  },
);

test('обычный ответ доставляется, пока фоновая пачка ждёт локальную модель', async () => {
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const app = await fixture({
    historyEncoder: {
      async encode(kind, texts) {
        if (kind === 'passage') {
          started.resolve();
          await release.promise;
        }
        return encode(kind, texts);
      },
    },
  });
  try {
    for (let i = 0; i < 32; i++)
      await app.storage.messages.append(app.scope, {
        chatId: app.scope.chatId,
        userId: 'vk:73',
        role: 'user',
        authorName: 'Саша',
        text: 'Старая запись ' + i,
        messageId: 'seed' + i,
        timestamp: app.start - 2000,
      });
    await started.promise;
    expect(app.complete).not.toHaveBeenCalled();
    await app.published(app.submit(mention));
    expect(app.complete).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
    await app.close();
  }
}, 10000);
