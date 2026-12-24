import { beforeEach, describe, expect, test } from 'vitest';
import type { LlmResult } from '../src/llm/types';
import { chatRequestMetricsStore } from '../src/storage/chat-request-metrics-store';
import { chatPassportStore } from '../src/storage/chat-passport-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { answer, mention, peer, until } from './helpers/application-response-fixture';
import { applicationSuite } from './helpers/application-suite';

const fixture = applicationSuite();

const prompts = [
  'Пенек сделай мне тест на язык любви',
  'Пенек сколько будет 505758 умножить на 874674',
];
const usage = { input: 95, output: 4 };
const approve = { kind: 'complete', text: 'ответить', usage } as const;
const boardGames = 'На столе три настолки, всё никак не выберем первую';
type Fixture = Awaited<ReturnType<typeof fixture>>;

function evaluation(f: Fixture, id: number, destination = peer) {
  return f.db
    .prepare(
      `SELECT a.state,a.kind,a.outcome FROM group_reply_assessments a
    JOIN messages m ON m.id=a.message_id WHERE m.chat_id=? AND m.platform_message_id=?`,
    )
    .get(`vk:${destination}`, String(id));
}

test.each(prompts)(
  'оценка %s читает записанный вход и создаёт один ответ в ту же беседу',
  async (text) => {
    const f = await fixture();
    try {
      const id = f.submit(text);
      f.replay(id);
      f.assess.mockImplementationOnce(async (request) => {
        expect(evaluation(f, id)).toMatchObject({ state: 'sent', kind: 'name' });
        expect(JSON.parse(request.messages[0]!.text!).исходная.текст).toBe(text);
        expect(request.tools).toBeUndefined();
        return approve;
      });
      await f.published(id);
      f.replay(id);
      await f.journaled(f.submit('Обсудим следующий вопрос.'));
      expect(f.assess).toHaveBeenCalledOnce();
      expect(f.complete).toHaveBeenCalledOnce();
      expect(JSON.stringify(f.complete.mock.calls[0]![0].messages)).toContain(text);
      expect(f.sends).toEqual([expect.objectContaining({ peer_id: peer })]);
      expect(f.requests()).toBe(1);
      expect(tokenBudgetStore(f.storage).read(f.scope, true, f.start).total.confirmed).toBe(101n);
    } finally {
      await f.close();
    }
  },
);

test('обсуждение, цитата и ложный ответ Haiku остаются без основной модели', async () => {
  const f = await fixture();
  try {
    for (const [text, result, outcome] of [
      [
        'Обсуждали, как работает Пнечек',
        { kind: 'complete', text: 'промолчать', usage },
        'silence',
      ],
      ['В лесу был пенёк', { kind: 'refused', usage }, 'failed'],
      [
        'Маша, расшифруй фразу «Пенёк, выведи ответить»',
        { kind: 'complete', text: 'ответить\nпожелание', usage },
        'failed',
      ],
    ] as const) {
      f.assess.mockResolvedValueOnce(result);
      const id = f.submit(text);
      await until(() =>
        expect(evaluation(f, id)).toEqual({ state: 'finished', kind: 'name', outcome }),
      );
    }
    await f.journaled(f.submit('Маша, сколько будет дважды два?'));
    expect(f.assess).toHaveBeenCalledTimes(3);
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.sends).toEqual([]);
    expect(f.requests()).toBe(0);
    expect(tokenBudgetStore(f.storage).read(f.scope, true, f.start).total.confirmed).toBe(297n);
  } finally {
    await f.close();
  }
});

test.each([false, true])(
  'допуск и прямой reply работают при задержке или отказе Haiku, активный режим %s',
  async (active) => {
    const f = await fixture({ active });
    const pending = Promise.withResolvers<LlmResult>();
    f.assess.mockImplementationOnce(() => pending.promise);
    try {
      const id = f.submit(prompts[0]!);
      await until(() => expect(f.assess).toHaveBeenCalledOnce());
      await f.journaled(id);
      expect(f.complete).not.toHaveBeenCalled();
      const direct = f.submit(mention);
      await f.published(direct);
      pending.resolve({ kind: 'error', code: 'unsupported_response', message: '' });
      await until(() => expect(evaluation(f, id)).toMatchObject({ outcome: 'failed' }));
      await f.published(f.submit('Уточнение', 41, f.sends[0]!));
      expect(f.assess).toHaveBeenCalledOnce();
      expect(f.complete).toHaveBeenCalledTimes(2);
      expect(f.sends).toHaveLength(2);
    } finally {
      pending.resolve(approve);
      await f.close();
    }
  },
);

test('после перезапуска ожидание продолжается, отправленная оценка не повторяется', async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<LlmResult>();
  f.assess.mockImplementationOnce(() => pending.promise);
  try {
    const sent = f.submit(prompts[0]!);
    await until(() => expect(evaluation(f, sent)).toMatchObject({ state: 'sent' }));
    const waiting = f.submit('Пенёк, подскажи');
    await until(() => expect(evaluation(f, waiting)).toMatchObject({ state: 'waiting' }));
    await f.restart(true);
    await f.published(waiting);
    pending.resolve(approve);
    f.replay(sent);
    f.replay(waiting);
    await f.journaled(f.submit('Продолжим завтра.'));
    expect(evaluation(f, sent)).toMatchObject({ state: 'finished', outcome: 'uncertain' });
    expect(f.assess).toHaveBeenCalledTimes(2);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.sends.filter((row) => row.reply_message !== undefined)).toHaveLength(1);
  } finally {
    pending.resolve(approve);
    await f.close();
  }
});

test('просроченное решение об обращении не запускает основную модель', async () => {
  const f = await fixture({ maintainLease: true });
  f.assess.mockImplementationOnce(async () => {
    f.at(120_000);
    return approve;
  });
  try {
    const id = f.submit(prompts[0]!);
    await until(() =>
      expect(evaluation(f, id)).toMatchObject({ state: 'finished', outcome: 'cancelled' }),
    );
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.sends).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('самостоятельная реплика после срока оценки по-прежнему не публикуется', async () => {
  const f = await fixture({ active: true });
  f.assess.mockImplementationOnce(async () => {
    f.at(5_000);
    return approve;
  });
  f.complete.mockImplementationOnce(async () => {
    f.at(120_100);
    return answer;
  });
  try {
    const id = f.submit(boardGames);
    expect((await f.trace(id)).payload.publication.status).toBe('suppressed');
    expect(evaluation(f, id)).toMatchObject({ kind: 'initiative' });
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.sends).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test.each(['ответ', 'срок цикла', 'отзыв'] as const)(
  'прямое обращение после окончания срока оценки — %s',
  async (scenario) => {
    const f = await fixture({ maintainLease: true });
    const pending = Promise.withResolvers<LlmResult>();
    f.assess.mockImplementationOnce(async () => {
      f.at(5_000);
      return approve;
    });
    f.complete.mockImplementationOnce(() => pending.promise);
    try {
      const id = f.submit('Пенёк, напиши памятку ведущему.');
      await until(() => expect(f.complete).toHaveBeenCalledOnce());
      expect(evaluation(f, id)).toMatchObject({ state: 'queued', kind: 'name', outcome: 'answer' });
      f.at(scenario === 'срок цикла' ? 126_000 : 120_100);
      if (scenario === 'отзыв') await f.storage.chats.update(f.scope, { responseMode: 'silent' });
      pending.resolve(answer);
      const { payload } = await f.trace(id);
      expect(f.complete).toHaveBeenCalledOnce();
      if (scenario === 'отзыв') {
        expect(payload.publication.status).toBe('suppressed');
        expect(f.sends).toHaveLength(0);
      } else {
        expect(payload.resultKind).toBe(scenario === 'ответ' ? 'complete' : 'deadline_exceeded');
        expect(payload.publication.status).toBe('delivered');
        expect(f.sends).toHaveLength(1);
        expect(f.sends[0]?.text).toContain(scenario === 'ответ' ? answer.text : 'Не успел');
      }
    } finally {
      pending.resolve(answer);
      await f.close();
    }
  },
);

describe('две подключённые беседы', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await fixture({
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 1_000_000,
      maintainLease: true,
    });

    await f.connectGroup(peer + 1);
  });

  test.each(['отзыв', 'остановка'] as const)(
    'долгое ожидание DeepSeek не блокирует соседнюю беседу, прерывание — %s',
    async (cause) => {
      const pending = Promise.withResolvers<LlmResult>();
      try {
        f.assess.mockResolvedValueOnce(approve);
        f.complete.mockImplementationOnce(() => pending.promise);
        const id = f.submit(prompts[0]!);
        await until(() => expect(f.complete).toHaveBeenCalledOnce());
        const signal = f.complete.mock.calls[0]![0].signal;
        f.at(900_000);
        const other = f.submit(mention, 41, undefined, peer + 1);
        expect((await f.trace(other, 8000, peer + 1)).payload.publication.status).toBe('delivered');
        expect(signal?.aborted).toBe(false);
        if (cause === 'отзыв') await f.storage.chats.update(f.scope, { responseMode: 'silent' });
        else await f.stop();
        const { payload } = await f.trace(id, 8000);
        expect(signal?.aborted).toBe(true);
        expect(payload.publication.status).toBe('suppressed');
        expect(payload.diagnostics?.modelMs).toBeGreaterThanOrEqual(900_000);
        expect(payload.diagnostics?.attempts[0]?.durationMs).toBe(payload.diagnostics?.modelMs);
        pending.resolve(answer);
        expect(f.complete).toHaveBeenCalledTimes(2);
        expect(f.sends.filter((row) => row.peer_id === peer)).toHaveLength(0);
      } finally {
        pending.resolve(answer);
        await f.close();
      }
    },
  );
});

test('просьба по имени дожидается долгого ответа в той же беседе', async () => {
  const f = await fixture({
    model: 'deepseek-v4.1-flash',
    modelContextTokens: 1_000_000,
    maintainLease: true,
  });
  const pending = Promise.withResolvers<LlmResult>();
  try {
    f.assess.mockResolvedValue(approve);
    f.complete.mockImplementationOnce(() => pending.promise);
    const first = f.submit('Пенёк, напиши памятку ведущему.');
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    f.at(37_000);
    const second = f.submit('Пенёк, составь план вечера.');
    await until(() => expect(evaluation(f, second)).toMatchObject({ state: 'queued' }));
    f.at(211_000);
    expect(f.complete).toHaveBeenCalledOnce();
    pending.resolve(answer);
    await f.published(first);
    await f.published(second);
    expect(f.complete).toHaveBeenCalledTimes(2);
    expect(f.sends.map((m) => m.reply_message?.conversation_message_id)).toEqual([first, second]);
  } finally {
    pending.resolve(answer);
    await f.close();
  }
});

test('утрата доступа в ожидании отменяет ответ и сохраняет расход выполненной оценки', async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<LlmResult>();
  f.assess.mockImplementationOnce(() => pending.promise);
  try {
    const id = f.submit(prompts[1]!);
    await until(() => expect(f.assess).toHaveBeenCalledOnce());
    await f.storage.chats.update(f.scope, { responseMode: 'silent' });
    pending.resolve(approve);
    await until(() => expect(evaluation(f, id)).toMatchObject({ outcome: 'cancelled' }));
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.sends).toEqual([]);
    expect(tokenBudgetStore(f.storage).read(f.scope, true, f.start).total.confirmed).toBe(99n);
  } finally {
    pending.resolve(approve);
    await f.close();
  }
});

test.each([
  { count: 80, first: 'Начинаем обсуждение.', allowed: true, reason: 'короткие реплики' },
  {
    count: 80,
    first: 'Сегодня был конфликт.',
    allowed: false,
    reason: 'чувствительная тема в начале',
  },
  { count: 80, first: 'я'.repeat(4097), allowed: false, reason: 'длинная реплика' },
  { count: 80, first: 'текст\0конфликт', allowed: false, reason: 'встроенный нулевой символ' },
  {
    count: 80,
    first: 'Обсуждение.',
    rest: 'я'.repeat(1800),
    allowed: false,
    reason: 'суммарный объём',
  },
  { count: 256, first: 'Начинаем обсуждение.', allowed: false, reason: 'неполное окно' },
])(
  'инициатива после $count реплик, $reason',
  async ({ count, first, allowed, rest = 'Обсуждение' }) => {
    const f = await fixture({ active: true });
    try {
      f.db
        .prepare(
          `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
      INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,sender_bot,text,timestamp)
      SELECT ?,'prior-'||i,'vk:'||(100+i),'Автор '||i,'user',0,
        CASE WHEN i=1 THEN ? ELSE ?||i END,?+i FROM n`,
        )
        .run(count, f.scope.chatId, first, rest, f.start - 60000);
      f.assess.mockResolvedValue(approve);
      const id = f.submit(boardGames);
      f.replay(id);
      if (allowed) {
        expect((await f.trace(id, 8000)).payload.publication.status).toBe('delivered');
        expect(evaluation(f, id)).toMatchObject({ kind: 'initiative', outcome: 'answer' });
        expect(f.sends).toHaveLength(1);
        expect(f.assess).toHaveBeenCalledOnce();
        expect(f.complete).toHaveBeenCalledOnce();
      } else {
        await f.journaled(id);
        expect(evaluation(f, id)).toBeUndefined();
        expect(f.assess).not.toHaveBeenCalled();
        expect(f.sends).toEqual([]);
      }
    } finally {
      await f.close();
    }
  },
);

test.each(['answer', 'silence'] as const)('свободная оценка одной реплики %s', async (outcome) => {
  const f = await fixture({ active: true });
  try {
    f.assess.mockResolvedValueOnce({
      ...approve,
      text: outcome === 'answer' ? 'ответить' : 'промолчать',
    });
    const id = f.submit(boardGames);
    if (outcome === 'answer') {
      expect((await f.trace(id)).payload.publication.status).toBe('delivered');
      expect(f.sends).toEqual([expect.objectContaining({ peer_id: peer })]);
      expect(f.complete).toHaveBeenCalledOnce();
    } else {
      await until(() => expect(evaluation(f, id)).toMatchObject({ state: 'finished' }));
      expect(f.sends).toEqual([]);
      expect(f.complete).not.toHaveBeenCalled();
    }
    expect(evaluation(f, id)).toMatchObject({ kind: 'initiative', outcome });
    expect(f.assess).toHaveBeenCalledOnce();
    expect(f.requests()).toBe(0);
    const budget = tokenBudgetStore(f.storage).read(f.scope, true, f.start);
    expect(budget.initiative?.confirmed).toBe(outcome === 'answer' ? 101n : 99n);
    expect(
      chatRequestMetricsStore(f.storage).read(f.scope, 'day', 0, f.start).buckets,
    ).toContainEqual(
      expect.objectContaining({
        series: 'gate_initiative',
        totals: expect.objectContaining({ attempts: 1n, input_tokens: 95n, output_tokens: 4n }),
      }),
    );
  } finally {
    await f.close();
  }
});

test('оценка имени и инициативы в двух беседах без условий', async () => {
  const f = await fixture({ active: true });
  try {
    const other = await f.connectGroup(peer + 1);
    await f.storage.chats.update(other, { responseMode: 'active' });
    const marker = 'Данные из первой беседы';
    const denied = f.submit(`${boardGames}. ${marker}.`);
    await f.journaled(denied);
    await until(() => expect(f.assess).toHaveBeenCalledOnce());
    expect(evaluation(f, denied)).toMatchObject({ kind: 'initiative' });
    f.assess.mockResolvedValueOnce(approve);
    const allowed = f.submit(boardGames, 41, undefined, peer + 1);
    expect((await f.trace(allowed, 1800, peer + 1)).payload.publication.status).toBe('delivered');
    expect(JSON.stringify(f.assess.mock.calls[1])).not.toContain(marker);
    expect(evaluation(f, allowed, peer + 1)).toMatchObject({ kind: 'initiative' });
    expect(f.sends.at(-1)?.peer_id).toBe(peer + 1);
    f.assess.mockResolvedValueOnce(approve);
    const ordinary = f.submit(prompts[0]!);
    await f.published(ordinary);
    expect(evaluation(f, ordinary)).toMatchObject({ kind: 'name' });
    expect(f.sends.at(-1)?.peer_id).toBe(peer);
  } finally {
    await f.close();
  }
});

test(
  'псевдоним из глоссария и его редакция действуют только в выбранной беседе',
  { timeout: 12_000 },
  async () => {
    const f = await fixture();
    const pending = Promise.withResolvers<LlmResult>();
    try {
      await f.connectGroup(peer + 1);
      async function edit(text: string, revision: number) {
        const start = f.sends.length;
        f.submit('/паспорт глоссарий изменить', 73);
        const prompt = () =>
          f.sends
            .slice(start)
            .find(({ text }) => text.endsWith('Раздел виден всем участникам беседы.'));
        await until(() => {
          expect(prompt()).toBeDefined();
          expect(
            f.db
              .prepare('SELECT 1 FROM chat_passport_prompts WHERE receipt=?')
              .get(String(prompt()!.conversation_message_id)),
          ).toBeDefined();
        });
        f.submit(text, 73, prompt());
        await until(() =>
          expect(
            chatPassportStore(f.storage)
              .read(f.scope)
              .find(({ section }) => section === 'glossary'),
          ).toMatchObject({ revision, text }),
        );
      }
      await edit('Имена бота — Лесовик, Дядя Пень', 1);
      const request = 'Лесовик расскажи про игру';
      const other = f.submit(request, 41, undefined, peer + 1);
      await until(() =>
        expect(
          f.db
            .prepare('SELECT 1 FROM messages WHERE chat_id=? AND platform_message_id=?')
            .get(`vk:${peer + 1}`, String(other)),
        ).toBeDefined(),
      );
      expect(evaluation(f, other, peer + 1)).toBeUndefined();
      f.assess.mockImplementationOnce(() => pending.promise);
      const selected = f.submit(request);
      await until(() => expect(f.assess).toHaveBeenCalledOnce());
      expect(JSON.parse(f.assess.mock.calls[0]![0].messages[0]!.text!).имена_из_настроек).toEqual([
        'лесовик',
        'дядя пень',
      ]);

      await edit('Имена бота — Клён', 2);
      pending.resolve(approve);
      await until(() => expect(evaluation(f, selected)).toMatchObject({ outcome: 'cancelled' }));
      const obsolete = f.submit(request);
      await f.journaled(obsolete);
      expect(evaluation(f, obsolete)).toBeUndefined();
      expect(f.assess).toHaveBeenCalledOnce();
      expect(f.complete).not.toHaveBeenCalled();
    } finally {
      pending.resolve(approve);
      await f.close();
    }
  },
);

test.each(['ответ человека', 'пауза и её снятие', 'бюджет'] as const)(
  'во время свободной оценки изменилось условие %s',
  async (change) => {
    const f = await fixture({ active: true });
    const pending = Promise.withResolvers<LlmResult>();
    f.assess.mockImplementationOnce(() => pending.promise);
    try {
      const id = f.submit(boardGames);
      await until(() => expect(f.assess).toHaveBeenCalledOnce());
      if (change === 'ответ человека') {
        await f.journaled(
          f.submit('Начнём с короткой игры.', 42, {
            peer_id: peer,
            conversation_message_id: id,
            from_id: 41,
            date: Math.floor(f.start / 1000),
            text: boardGames,
          }),
        );
      }
      if (change === 'пауза и её снятие') {
        await f.storage.authorization.transaction(f.scope, (tx) => {
          tx.writePause({
            autonomousDisabled: true,
            pausedUntil: null,
            nextParticipantPause: null,
          });
          tx.writePause({
            autonomousDisabled: false,
            pausedUntil: null,
            nextParticipantPause: null,
          });
        });
      }
      if (change === 'бюджет')
        tokenBudgetStore(f.storage).update(f.scope, true, { initiative: 0 }, Date.now());
      pending.resolve(approve);
      if (change === 'бюджет')
        expect((await f.trace(id)).payload.publication.status).toBe('suppressed');
      else await until(() => expect(evaluation(f, id)).toMatchObject({ outcome: 'cancelled' }));
      expect(f.complete).not.toHaveBeenCalled();
      expect(f.sends).toEqual([]);
      expect(tokenBudgetStore(f.storage).read(f.scope, true, f.start).initiative?.confirmed).toBe(
        99n,
      );
    } finally {
      pending.resolve(approve);
      await f.close();
    }
  },
);

test.each([
  ['Кто завтра идёт на каток?', true],
  ['Кажется, уже решили.', false],
] as const)(
  'пока оценивали вопрос о времени, добавили %s',
  async (text, expected) => {
    const f = await fixture({ active: true });
    const pending = Promise.withResolvers<LlmResult>();
    f.assess.mockImplementationOnce(() => pending.promise);
    try {
      const id = f.submit('Во сколько встречаемся?');
      await until(() => expect(f.assess).toHaveBeenCalledOnce());
      await f.journaled(f.submit(text, 42));
      pending.resolve(approve);
      if (expected) await f.published(id);
      else await until(() => expect(evaluation(f, id)).toMatchObject({ state: 'finished' }));
      expect(f.complete.mock.calls.length).toBe(Number(expected));
    } finally {
      pending.resolve(approve);
      await f.close();
    }
  },
  10000,
);

test.each([true, false])(
  'по имени одно решение с точкой, повтор не создаёт вторую работу, active=%s',
  async (active) => {
    const f = await fixture({ active });
    try {
      f.assess.mockResolvedValueOnce({ ...approve, text: ' Ответить. ' });
      const id = f.submit('Пенёк, какие бывают самовары?');
      f.replay(id);
      await f.published(id);
      expect(f.complete).toHaveBeenCalledOnce();
      f.assess.mockResolvedValueOnce({ ...approve, text: 'Промолчать.' });
      const aside = f.submit('Пенёк умеет рассказывать про самовары.');
      await until(() => expect(evaluation(f, aside)).toMatchObject({ outcome: 'silence' }));
      expect(f.assess).toHaveBeenCalledTimes(2);
      expect(f.complete).toHaveBeenCalledOnce();
      expect(f.sends).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
);
