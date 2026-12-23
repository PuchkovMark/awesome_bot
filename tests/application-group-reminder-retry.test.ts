import { expect, test, vi } from 'vitest';
import type { LlmClient, LlmResult } from '../src/llm/types';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { reminderStore } from '../src/storage/reminder-store';
import { answer } from './helpers/application-response-fixture';
import { peer, remindersFixture, until } from './helpers/application-reminders-fixture';

const origin = Date.UTC(2026, 11, 21, 12);
const due = origin + 20 * 60_000;
const end = due + 15 * 60_000;
const empty = { ...answer, text: '' };
const success = { ...answer, text: 'Пора собираться!\n{{data}}' };
const failure: LlmResult = { kind: 'error', code: 'server', message: 'Временная ошибка' };

async function assigned(author = 73) {
  const complete = vi.fn<LlmClient['complete']>().mockResolvedValue(success);
  const f = await remindersFixture(origin, { complete });
  const row = () => f.db.prepare('SELECT * FROM group_reminders').get() as Record<string, unknown>;
  const delivery = () => f.sends.filter((s) => s.text.startsWith('@all'));
  const calls = () =>
    f.db
      .prepare(
        "SELECT count(*) FROM token_budget_attempts WHERE attempt_key LIKE 'wording:%' AND admitted_at>=?",
      )
      .pluck()
      .get(due);
  try {
    f.privateAccess(author, false);
    f.massAllowed(true);
    if (author !== 73)
      f.db
        .prepare(
          "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by) VALUES(?,?,'explicit',?,?)",
        )
        .run(f.scope.chatId, 'vk:' + author, origin, 'vk:73');
    const event = f.send('[club314|Пенёк] /напомни всем через 20 минут про созвон', author, peer);
    await until(() => expect(f.sends.at(-1)?.text).toContain('Напомню всей беседе'));
    expect(f.sends.at(-1)?.text).not.toContain('@');
    expect(row()).toMatchObject({
      state: 'pending',
      due_at: due,
      author_id: 'vk:' + author,
      chat_id: f.scope.chatId,
      generation: f.scope.generation,
    });
    complete.mockClear();
    return { ...f, event, row, delivery, calls, wording: complete };
  } catch (error) {
    await f.close();
    throw error;
  }
}

test.each([
  [empty, end - 1],
  [failure, end],
  [{ kind: 'empty', finishReason: 'length', usage: answer.usage }, due + 60_000],
] as const)(
  'сбой до отправки %j, повтор после запуска в %i',
  async (first, retryAt) => {
    const f = await assigned(41);
    try {
      const saved = f.row();
      f.wording.mockResolvedValueOnce(first);
      f.at(due);
      await until(() =>
        expect(f.row()).toMatchObject({
          ...saved,
          wording_attempts: 1,
          wording_retry_at: due + 15_000,
        }),
      );
      expect(f.calls()).toBe(1);
      expect(f.delivery()).toEqual([]);
      expect(f.row()).toMatchObject({ attempted_at: null, receipt: null });
      f.repeat(f.event);
      await f.halt();
      f.at(retryAt);
      await f.launch();
      await f.resolve(f.scope.chatId);
      await until(() =>
        expect(f.row()).toMatchObject({ state: 'delivered', text: null, wording_attempts: 2 }),
      );
      expect(f.delivery()).toEqual([
        expect.objectContaining({
          peer_id: peer,
          text: '@all Напоминание.\nПора собираться!\nпро созвон',
        }),
      ]);
      expect(f.wording).toHaveBeenCalledTimes(2);
      expect(f.wording.mock.calls[1]![0].messages[0]?.text).toContain('Макс');
      expect(f.calls()).toBe(2);
    } finally {
      await f.close();
    }
  },
  20000,
);

test.each([
  'сбой',
  'после срока',
  'роль',
  'упоминание',
  'лимит публикаций',
  'квота',
  'выключен',
  'молчание',
  'отмена',
  'новое поколение',
])(
  'вторая попытка заблокирована или неуспешна — %s',
  async (reason) => {
    const f = await assigned(41);
    try {
      f.wording.mockResolvedValueOnce(empty).mockResolvedValueOnce(failure);
      f.at(due);
      await until(() => expect(f.row()).toMatchObject({ wording_retry_at: due + 15_000 }));
      const elapsed = reason === 'после срока' ? end + 1 : due + 60_000;
      if (reason === 'роль')
        f.db
          .prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
          .run(f.scope.chatId, 'vk:41');
      if (reason === 'упоминание') f.massAllowed(false);
      if (reason === 'квота')
        tokenBudgetStore(f.storage).update(f.scope, true, { total: 1 }, Date.now());
      if (reason === 'выключен')
        f.db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(f.scope.chatId);
      if (reason === 'молчание')
        f.db.prepare("UPDATE chats SET response_mode='silent' WHERE chat_id=?").run(f.scope.chatId);
      if (reason === 'лимит публикаций') {
        for (let i = 1; i <= 6; i++)
          f.db
            .prepare("INSERT INTO response_rate_publications VALUES(?,?,?,?,'delivered')")
            .run(f.scope.chatId, f.scope.generation, 'message-' + i, elapsed);
      }
      if (reason === 'отмена') {
        const store = reminderStore(f.storage).group;
        store.finish(store.next(elapsed)!, 'cancelled', Date.now(), 'pending');
      }
      if (reason === 'новое поколение') {
        await f.halt();
        await f.launch();
        const next = await f.resolve(f.scope.chatId, 'new');
        expect(next.generation).not.toBe(f.scope.generation);
        expect(f.row()).toBeUndefined();
      }
      f.at(elapsed);
      const state = ['роль', 'упоминание', 'выключен', 'молчание', 'отмена'].includes(reason)
        ? 'cancelled'
        : 'missed';
      if (reason !== 'новое поколение')
        await until(() =>
          expect(f.row()).toMatchObject({
            state,
            text: null,
            attempted_at: null,
            wording_retry_at: null,
          }),
        );
      if (reason === 'сбой') {
        await f.halt();
        await f.launch();
        await f.resolve(f.scope.chatId);
        f.at(end);
        expect(f.row()).toMatchObject({ wording_attempts: 2, state: 'missed' });
      }
      expect(f.wording).toHaveBeenCalledTimes(reason === 'сбой' ? 2 : 1);
      expect(f.calls()).toBe(reason === 'сбой' ? 2 : reason === 'новое поколение' ? 0 : 1);
      expect(f.delivery()).toEqual([]);
    } finally {
      await f.close();
    }
  },
  20000,
);

test('групповую попытку получает один исполнитель в нужном поколении, старая отмена не меняет итог', async () => {
  const f = await assigned();
  try {
    const neighbor = await f.readyGroup(peer + 1);
    const group = reminderStore(f.storage).group;
    const pending = group.next(due)!;
    expect(group.claimWording(neighbor, pending, due, 6)).toBeUndefined();
    const first = group.claimWording(f.scope, pending, due, 6)!;
    expect(group.claimWording(f.scope, pending, due, 6)).toBeUndefined();
    expect(group.next(due)).toBeUndefined();
    expect(group.retryWording(first, due)).toBe(true);
    expect(group.next(due + 14_999)).toBeUndefined();
    const retry = group.next(due + 15_000)!;
    const second = group.claimWording(f.scope, retry, due + 15_000, 6)!;
    expect(group.claimWording(f.scope, retry, due + 15_000, 6)).toBeUndefined();
    group.finish(first, 'cancelled', due + 15_001, 'pending');
    expect(group.start(f.scope, first, due + 15_001, 6)).toBe(false);
    expect(group.start(f.scope, second, due + 15_001, 6)).toBe(true);
    expect(group.retryWording(first, due + 15_001)).toBe(false);
    expect(group.retryWording(second, due + 15_001)).toBe(false);
    expect(f.row()).toMatchObject({ state: 'sending', wording_attempts: 2 });
  } finally {
    await f.close();
  }
}, 20000);

test('ожидание повтора занимает одно место автора до пропуска и не резервирует публикацию', async () => {
  const f = await assigned();
  try {
    const store = reminderStore(f.storage).group;
    f.wording.mockRejectedValueOnce(new Error('Обрыв связи')).mockResolvedValueOnce(failure);
    f.at(due);
    await until(() => expect(f.row()).toMatchObject({ wording_retry_at: due + 15_000 }));
    const create = (id: number) =>
      store.save(
        f.scope,
        'vk:73',
        'event-' + id,
        due,
        { text: 'другое', dueAt: end + 60_000, timezone: 'UTC', confirmation: () => ['OK'] },
        Date.now(),
        6,
      );
    for (let id = 1; id <= 9; id++) expect(create(id)?.kind).toBe('saved');
    expect(() => create(10)).toThrow('лимит');
    f.at(due + 15_000);
    await until(() => expect(f.row()).toMatchObject({ state: 'missed', text: null }));
    expect(create(10)?.kind).toBe('saved');
    expect(
      f.db
        .prepare(
          "SELECT count(*) FROM response_rate_publications WHERE publication_key LIKE 'group-reminder-%'",
        )
        .pluck()
        .get(),
    ).toBe(0);
    expect(f.wording).toHaveBeenCalledTimes(2);
    expect(f.calls()).toBe(2);
    expect(f.delivery()).toEqual([]);
  } finally {
    await f.close();
  }
}, 20000);

test.each(['квитанция', 'неизвестно', 'потеря ответа'])(
  'после отправки только сверка — %s',
  async (scenario) => {
    const f = await assigned();
    try {
      if (scenario === 'потеря ответа') f.lost('@all');
      else f.hide('@all');
      f.at(due);
      if (scenario === 'потеря ответа')
        await until(() => expect(f.row()).toMatchObject({ state: 'unknown' }));
      else
        await until(() =>
          expect(f.row()).toMatchObject({ state: 'sending', receipt: expect.any(String) }),
        );
      await f.halt();
      if (scenario === 'квитанция') f.reveal();
      f.at(due + 120_000);
      await f.launch();
      await f.resolve(f.scope.chatId);
      await until(() =>
        expect(f.row()).toMatchObject({
          state: scenario === 'квитанция' ? 'delivered' : 'unknown',
        }),
      );
      expect(f.delivery()).toHaveLength(1);
      expect(f.wording).toHaveBeenCalledOnce();
      expect(f.calls()).toBe(1);
    } finally {
      await f.close();
    }
  },
  20000,
);
