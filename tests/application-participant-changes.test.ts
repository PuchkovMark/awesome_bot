import { test, expect } from 'vitest';
import { answer, fixture, chat, until } from './helpers/application-response-fixture';
import { participantRegistryStore } from '../src/storage/participant-registry';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { personalDataStore } from '../src/storage/personal-data-store';
import { operationList, operations } from '../src/contracts/reply-diagnostics';
const question = 'Пенек чекни за сутки из конфы никто не ушёл';
type App = Awaited<ReturnType<typeof fixture>>;
function seed(app: App, hours: number, departure: boolean) {
  const { db, scope, start } = app;
  db.prepare(
    'UPDATE participant_activity_collection SET started_at=? WHERE chat_id=? AND generation=?',
  ).run(start - hours * 3600000, chat, scope.generation);
  db.prepare('DELETE FROM participant_activity_gaps WHERE chat_id=? AND generation=?').run(
    chat,
    scope.generation,
  );
  if (departure)
    participantRegistryStore(app.storage).observe(
      scope,
      {
        kind: 'membership',
        chatId: chat,
        actorId: 'vk:51',
        subjectId: 'vk:51',
        timestamp: start - 3600000,
        change: 'left',
      },
      'departure',
    );
  // Фоновая сверка получает тот же полный состав. Иначе подмена без count
  // открывает разрыв наблюдения посреди запроса при медленном прогоне.
  const members = [41, 42, 43];
  app.setMembers(members);
  const roster = tokenBudgetStore(app.storage);
  expect(
    roster.finishObservation(
      scope,
      roster.beginObservation(scope, start),
      {
        complete: true,
        people: members.length,
        members: members.map((id) => ({ userId: `vk:${id}`, role: 'unknown' })),
      },
      start,
    ),
  ).toBe(true);
  app.name(51, 'Аня');
}
const calls = (name: string, args: object) => ({
  kind: 'tool_calls' as const,
  calls: [{ name, id: name, arguments: JSON.stringify(args) }],
  text: null,
  usage: answer.usage,
});
const script = (names = false, finish = true) =>
  calls('run_code', {
    code:
      'const x=await callTool("participant_changes",{subject:"changes",period:"last_24h"' +
      (names ? ',names:"departed"' : '') +
      '}); return x.total?.departed ?? null;',
    finish,
  });
const options = {
  systemPrompt: 'Ответь кратко.',
  groupReplyClient: {
    async complete() {
      return { ...answer, text: 'ответить' };
    },
  },
};
test.each([
  [24, true, 'complete', 'За сутки один выход.'],
  [24, false, 'complete', 'За сутки никто не уходил.'],
  [6, false, 'partial', 'Видны только последние шесть часов. За них уходов нет.'],
  [0, false, 'none', 'За сутки нет данных.'],
] as const)(
  'обычный участник, наблюдение %i ч., уход %s',
  async (hours, event, coverage, text) => {
    const app = await fixture(options);
    try {
      seed(app, hours, event);
      if (!hours)
        app.db
          .prepare('UPDATE participant_activity_collection SET started_at=? WHERE chat_id=?')
          .run(app.start + 1, chat);
      await app.journaled(app.submit('Я вчера вышел из беседы', 42));
      app.complete.mockResolvedValueOnce(script()).mockResolvedValueOnce({ ...answer, text });
      const id = app.submit(question, 43);
      const trace = await app.trace(id, 4000);
      const [first, final] = app.complete.mock.calls.map(([r]) => r);
      expect(first!.tools?.find((t) => t.name === 'run_code')?.description).toContain(
        'participant_changes',
      );
      expect(final!.system).toContain('Ты — Пенёк');
      const data = JSON.parse(final!.messages[0]!.text!);
      expect(data.current.text).toBe(question);
      const actual = data.evidence.find((x: { coverage?: string } | null) => x?.coverage);
      expect(actual.coverage).toBe(coverage);
      expect(actual.total?.departed ?? null).toBe(!hours ? null : Number(event));
      if (hours === 6)
        expect(actual.observed[0][0]).toBe(new Date(app.start - 6 * 3600000).toISOString());
      expect(trace.payload.tools.map((t) => t.name)).toContain('participant_changes');
      expect(trace.payload.publication.status).toBe('delivered');
      expect(app.sends.at(-1)).toMatchObject({
        text,
        reply_message: { conversation_message_id: id, from_id: 43 },
      });
    } finally {
      await app.close();
    }
  },
  10000,
);
test('схема из каталога, чтение при переполнении и отзыв после записи', async () => {
  const app = await fixture({ ...options, modelContextTokens: 32768 });
  try {
    seed(app, 24, true);
    app.complete
      .mockResolvedValueOnce(calls('find_tools', { query: 'participant_changes' }))
      .mockResolvedValueOnce(script(true, false))
      .mockResolvedValueOnce({ kind: 'error', code: 'context_length', message: 'synthetic' })
      .mockResolvedValueOnce({ ...answer, text: 'Аня вышла сама.' });
    const id = app.submit('Пенёк, кто вышел за сутки?', 43);
    const t = await app.trace(id, 5000);
    const inputs = app.complete.mock.calls.map(([r]) => r);
    expect(inputs[1]?.messages.at(-1)?.text).toContain('participant_changes');
    expect(inputs[2]?.messages.at(-1)?.text).toContain('Аня');
    expect(inputs[3]?.messages[0]?.text).toContain('Аня');
    expect(inputs[3]?.tools?.some((x) => x.name === 'run_code')).not.toBe(true);
    expect(t.payload.publication.status).toBe('delivered');
    expect(JSON.stringify(t.payload)).not.toContain('Аня');
    expect(app.sends.at(-1)?.text).toBe('Аня вышла сама.');
    expect(app.db.prepare('SELECT user_id FROM tool_answer_subjects').pluck().all()).toContain(
      'vk:51',
    );
    const stored = app.db
      .prepare("SELECT id FROM messages WHERE chat_id=? AND role='assistant' AND text=?")
      .pluck()
      .get(chat, 'Аня вышла сама.');
    expect(stored).toBeTypeOf('number');
    expect(
      app.db.prepare('SELECT id FROM personal_visible_messages WHERE id=?').get(stored),
    ).toBeUndefined();
    const privacy = personalDataStore(app.storage);
    const r = privacy.requestDeletion(app.scope, 'vk:51', 'event', app.start + 1);
    expect(privacy.confirmDeletion(app.scope, 'vk:51', r.code, app.start + 2)).toBe(true);
    expect(
      app.db.prepare('SELECT 1 FROM personal_hidden_messages WHERE message_id=?').get(stored),
    ).toBeDefined();
    expect(
      app.db.prepare("SELECT 1 FROM tool_answer_subjects WHERE user_id='vk:51'").get(),
    ).toBeUndefined();
    privacy.cleanup(app.start + 2);
    expect(
      (await app.storage.messages.list(app.scope, { limit: 20 })).some((m) =>
        m.text.includes('Аня вышла'),
      ),
    ).toBe(false);
  } finally {
    await app.close();
  }
}, 12000);
test.each(['текст', 'файл'] as const)(
  'удаление перед отправкой останавливает ответ с данными участника — %s',
  async (format) => {
    let uploaded = false;
    const app = await fixture({
      ...options,
      hold: true,
      documentFetch: async () => Response.error(),
      documentConverter: async () => ({ kind: 'unavailable' }),
      uploadDocument: async () => {
        uploaded = true;
        return 'doc-314_74';
      },
    });
    try {
      seed(app, 24, true);
      app.complete.mockResolvedValueOnce(script(true)).mockResolvedValueOnce({
        ...answer,
        text: 'Аня вышла сама. ' + 'подробности '.repeat(format === 'файл' ? 430 : 3),
      });
      app.submit('Пенёк, кто вышел за сутки?', 43);
      await until(() => expect(app.holds).toHaveLength(1));
      expect(uploaded).toBe(format === 'файл');
      const privacy = personalDataStore(app.storage);
      const r = privacy.requestDeletion(app.scope, 'vk:51', 'event', app.start + 1);
      expect(privacy.confirmDeletion(app.scope, 'vk:51', r.code, app.start + 2)).toBe(true);
      app.holds[0]!.release();
      await app.holds[0]!.finished;
      expect(app.sends).toHaveLength(0);
    } finally {
      await app.close();
    }
  },
  10000,
);
test('старые разряды диагностики не изменились', () => {
  expect(operationList(2 ** 29)).toEqual(['unknown']);
  expect(operations(['participant_changes'])).toBe(2 ** 30);
});
test('в личке нет схемы и подставленный вызов не открывает данные группы', async () => {
  const app = await fixture(options);
  try {
    seed(app, 24, true);
    app.complete
      .mockResolvedValueOnce(script(true))
      .mockResolvedValueOnce({ ...answer, text: 'В какой беседе?' });
    app.submit('Кто ушёл за сутки?', 41, undefined, 41);
    await until(() => expect(app.sends).toHaveLength(1));
    for (const [r] of app.complete.mock.calls) {
      expect(JSON.stringify(r.tools ?? [])).not.toContain('participant_changes');
      expect(JSON.stringify(r.messages)).not.toMatch(/Аня|departedPeople|untrustedNames/u);
    }
    expect(app.complete).toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 10000);
