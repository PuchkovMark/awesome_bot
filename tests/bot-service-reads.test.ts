import { expect, test } from 'vitest';
import { fixture, peer, chat, until } from './helpers/application-response-fixture';
import { supervisorFixture } from './helpers/bot-service';
import { parseServiceRequest, type ServiceHandler } from '../src/contracts/bot-service';
import { tokenBudgetStore, tokenBudgetWindowMs } from '../src/storage/token-budget-store';

test('сокет возвращает текущие группы и тот же расход, что личная команда владельца', async () => {
  let handle: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    bindService: (fn) => {
      handle = fn;
      return () => {};
    },
  });
  const socket = await supervisorFixture(1500);
  try {
    await socket.attach((r) => handle(r));
    const other = await app.connectGroup(peer + 1);
    app.db
      .prepare('UPDATE chats SET title=? WHERE chat_id IN (?,?)')
      .run('Тест', chat, other.chatId);
    const store = tokenBudgetStore(app.storage);
    for (const [key, time] of [
      ['expired', app.start - tokenBudgetWindowMs],
      ['recent', app.start - tokenBudgetWindowMs + 1],
    ] as const) {
      store.reserve(app.scope, true, { key, purpose: 'summary', input: 20, output: 15 }, time);
      store.reconcile(app.scope, key, { input: 18, output: null });
    }
    app.submit('/Показать расход', 73, undefined, 73);
    await until(() =>
      expect(
        app.sends.some(
          (s) => s.peer_id === 73 && s.text.includes('Сжатие истории — подтверждено 18'),
        ),
      ).toBe(true),
    );
    expect(app.sends.find((s) => s.text.startsWith('Расход за 24 часа'))?.text).toContain(
      new Date(app.start - tokenBudgetWindowMs).toISOString(),
    );
    app.db
      .prepare(
        "UPDATE chat_connections SET state='uncertain',pause_reason='observation_lost' WHERE chat_id=?",
      )
      .run(other.chatId);
    const counts = () =>
      ['messages', 'queue_jobs', 'token_budget_attempts'].map((table) =>
        app.db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
      );
    const before = counts();
    const list = await socket.call({ operation: 'list_chats', limit: 1 });
    expect(list).toMatchObject({
      ok: true,
      value: {
        chats: [{ chatId: chat, generation: app.scope.generation, title: 'Тест', state: 'active' }],
        next: chat,
      },
    });
    expect(await socket.call({ operation: 'list_chats', after: chat })).toMatchObject({
      ok: true,
      value: { chats: [{ chatId: other.chatId, title: 'Тест', state: 'uncertain' }], next: null },
    });
    const usage = { operation: 'chat_usage', chatId: chat, generation: app.scope.generation };
    expect(await socket.call(usage)).toMatchObject({
      ok: true,
      value: {
        from: new Date(app.start - tokenBudgetWindowMs).toISOString(),
        through: new Date(app.start).toISOString(),
        budgets: {
          summary: { confirmed: 18, incompleteAttempts: 1 },
          total: { confirmed: 0, reserved: 0 },
        },
      },
    });
    for (const fields of [{ generation: app.scope.generation + 100 }, { chatId: 'vk:73' }])
      expect(await socket.call({ ...usage, ...fields })).toEqual({
        ok: false,
        error: 'chat_not_found',
      });
    expect(await socket.call({ ...usage, ownerId: 'vk:42' })).toEqual({
      ok: false,
      error: 'invalid_request',
    });
    expect(counts()).toEqual(before);
  } finally {
    await socket.close();
    await app.close();
  }
});

test('сводка использует общий снимок, список пауз и объяснение проверяют цель', async () => {
  let call: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    bindService(fn) {
      call = fn;
      return () => {};
    },
  });
  try {
    const other = await app.connectGroup(peer + 1);
    expect(await call({ operation: 'paused_chats' })).toMatchObject({
      ok: true,
      value: { chats: [] },
    });
    expect(
      await call({ operation: 'explain_reply', chatId: chat, generation: app.scope.generation }),
    ).toMatchObject({ ok: true, value: { text: expect.stringContaining('нет доступной сводки') } });
    expect(
      await call({
        operation: 'explain_reply',
        chatId: chat,
        generation: app.scope.generation + 400,
      }),
    ).toMatchObject({ ok: false });
    const reply = await call({ operation: 'usage_overview', limit: 1 });
    expect(reply).toMatchObject({ ok: true, value: { next: expect.any(String) } });
    if (!reply.ok) throw Error('missing first page');
    const { next, from } = reply.value as { next: string; from: string };
    const store = tokenBudgetStore(app.storage);
    store.reserve(
      other,
      true,
      { key: 'later', purpose: 'summary', input: 12, output: 5 },
      app.start,
    );
    const second = await call({ operation: 'usage_overview', cursor: next, limit: 50 });
    expect(second).toMatchObject({
      ok: true,
      value: {
        from,
        chats: expect.arrayContaining([
          expect.objectContaining({
            chatId: other.chatId,
            summary: expect.objectContaining({ reserved: 0 }),
          }),
        ]),
      },
    });
    app.db
      .prepare(
        "UPDATE chat_connections SET state='uncertain',pause_reason='startup' WHERE chat_id=?",
      )
      .run(other.chatId);
    expect(await call({ operation: 'paused_chats' })).toMatchObject({
      ok: true,
      value: { chats: [{ chatId: other.chatId, reason: 'startup', revision: expect.any(Number) }] },
    });
  } finally {
    await app.close();
  }
});

test('парсер сокета сохраняет выбранную операцию чтения', () => {
  for (const request of [
    { operation: 'paused_chats' },
    { operation: 'explain_reply', chatId: chat, generation: 1 },
    { operation: 'usage_overview' },
  ])
    expect(parseServiceRequest(request)).toEqual(request);
});
