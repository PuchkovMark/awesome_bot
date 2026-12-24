import { expect, test } from 'vitest';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { chatRequestMetricsStore } from '../src/storage/chat-request-metrics-store';
import { answer, chat, mention, until } from './helpers/application-response-fixture';
import { applicationSuite } from './helpers/application-suite';

const fixture = applicationSuite();
const help = 'Кто-нибудь, помогите разобраться с расписанием';
const free = 'На столе три настолки, всё никак не выберем первую';
const question = 'Во сколько встречаемся у фонтана?';
const fact = 'Встречаемся у фонтана в 18:30.';

async function activeFixture(options: Parameters<typeof fixture>[0] = {}) {
  const f = await fixture({ ...options, active: true });
  const defaultAssessment = f.assess.getMockImplementation()!;
  f.assess.mockImplementation(async (request) => {
    const data = JSON.parse(request.messages[0]!.text!);
    if (data.режим === 'имя') return defaultAssessment(request);
    return {
      ...answer,
      text: [help, free, question].includes(data.исходная.текст) ? 'ответить' : 'промолчать',
      usage: { input: 0, output: 0 },
    };
  });
  return f;
}
async function onlyJournal(f: Awaited<ReturnType<typeof fixture>>, text: string) {
  const id = f.submit(text);
  await f.journaled(id);
  expect(
    f.db
      .prepare(
        `SELECT 1 FROM group_reply_assessments a JOIN messages m ON m.id=a.message_id
    WHERE m.chat_id=? AND m.platform_message_id=?`,
      )
      .get(chat, String(id)),
  ).toBeUndefined();
}

test.each([help, free])(
  'приложение проводит инициативу %s через бюджет и публикует один ответ',
  async (text) => {
    const f = await activeFixture();
    try {
      const id = f.submit(text);
      const trace = await f.trace(id);
      expect(trace.payload.route).toEqual({
        kind: 'initiative',
        isGroupChat: true,
        mode: 'active',
        cause: 'group_reply_gate',
      });
      expect(trace.payload.publication.status).toBe('delivered');
      expect(f.sends).toHaveLength(1);
      expect(f.complete).toHaveBeenCalledOnce();
      expect(f.requests()).toBe(0);
      const spend = tokenBudgetStore(f.storage).read(f.scope, true, f.start);
      expect(spend.total.confirmed).toBe(2n);
      expect(spend.initiative?.confirmed).toBe(2n);
      expect(f.db.prepare('SELECT outcome FROM autonomous_quota_reservations').all()).toEqual([
        { outcome: 'delivered' },
      ]);
    } finally {
      await f.close();
    }
  },
);

test.each([
  'quiet',
  'pause',
  'disabled',
  'initiative_budget',
  'group_budget',
  'rate',
  'flood',
  'other_bot',
] as const)('известный запрет %s останавливает инициативу до модели', async (which) => {
  const f = await activeFixture({
    limit: which === 'rate' ? 1 : 6,
    threshold: which === 'flood' ? 1 : 5,
  });
  try {
    if (which === 'initiative_budget')
      tokenBudgetStore(f.storage).update(f.scope, true, { initiative: 0 }, f.start);
    if (which === 'group_budget')
      tokenBudgetStore(f.storage).update(f.scope, true, { total: 0 }, f.start);
    if (which === 'rate') f.seedSlots(1);
    if (which === 'quiet')
      await f.storage.authorization.transaction(f.scope, (tx) =>
        tx.writeQuietHours({ start: 900, end: 960 }),
      );
    if (which === 'disabled')
      await f.storage.authorization.transaction(f.scope, (tx) =>
        tx.writePause({
          autonomousDisabled: true,
          pausedUntil: null,
          nextParticipantPause: null,
        }),
      );
    if (which === 'pause') {
      f.submit('/помолчи');
      await until(() => expect(f.sends).toHaveLength(1));
    }
    if (which === 'flood') {
      const direct = f.submit(mention);
      await f.published(direct);
    }
    if (which === 'other_bot') await f.journaled(f.submit('Бот рядом', -1000));
    const before = f.sends.length;
    await onlyJournal(f, help);
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.sends).toHaveLength(before);
    expect(f.db.prepare('SELECT * FROM autonomous_quota_reservations').all()).toEqual([]);
    if (which === 'initiative_budget') {
      await f.published(f.submit(mention));
      expect(f.complete).toHaveBeenCalledOnce();
      expect(tokenBudgetStore(f.storage).read(f.scope, true, f.start).initiative?.confirmed).toBe(
        0n,
      );
    }
  } finally {
    await f.close();
  }
});

test.each(['ответ', 'источник', 'режим'] as const)(
  'изменение %s во время генерации сохраняет расход и отменяет публикацию',
  async (which) => {
    const f = await activeFixture();
    const result = Promise.withResolvers<typeof answer>();
    f.complete.mockImplementationOnce(() => result.promise);
    try {
      const source = f.submit(fact);
      await f.journaled(source);
      await until(() =>
        expect(
          f.db
            .prepare('SELECT state FROM group_reply_assessments ORDER BY message_id DESC LIMIT 1')
            .pluck()
            .get(),
        ).toBe('finished'),
      );
      f.at(1000);
      const id = f.submit(question);
      await f.journaled(id);
      await until(() => expect(f.complete).toHaveBeenCalledOnce());
      const request = f.complete.mock.calls[0]![0];
      expect(JSON.stringify(request.messages)).toContain(fact);
      if (which === 'ответ') await f.journaled(f.submit('В 18:30.'));
      if (which === 'источник')
        f.db
          .prepare('DELETE FROM messages WHERE chat_id=? AND platform_message_id=?')
          .run(chat, String(source));
      if (which === 'режим') {
        await f.storage.chats.update(f.scope, { responseMode: 'normal' });
        await f.storage.chats.update(f.scope, { responseMode: 'active' });
      }
      result.resolve(answer);
      const trace = await f.trace(id);
      expect(trace.payload.publication).toMatchObject({
        status: 'suppressed',
        reason:
          which === 'ответ'
            ? 'initiative_answered'
            : which === 'источник'
              ? 'initiative_source'
              : 'initiative_mode',
      });
      expect(f.sends).toEqual([]);
      expect(f.complete).toHaveBeenCalledOnce();
      expect(
        tokenBudgetStore(f.storage).read(f.scope, true, Date.now()).initiative?.confirmed,
      ).toBe(2n);
    } finally {
      result.resolve(answer);
      await f.close();
    }
  },
);

test('два повода за одно исходящее место вызывают модель один раз', async () => {
  const f = await activeFixture({ limit: 1 });
  try {
    const first = f.submit(help);
    expect((await f.trace(first)).payload.publication.status).toBe('delivered');
    await onlyJournal(f, free);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.sends).toHaveLength(1);
    expect(f.slots()).toBe(1);
  } finally {
    await f.close();
  }
});

test.each(['упоминание', 'имя', 'reply'] as const)(
  'прямой маршрут %s работает через минуту после инициативы',
  async (kind) => {
    const f = await activeFixture();
    try {
      expect((await f.trace(f.submit(help))).payload.publication.status).toBe('delivered');
      const bot = f.sends[0]!;
      f.at(60_000);
      const id =
        kind === 'reply'
          ? f.submit('И ещё вопрос', 45, bot)
          : f.submit(kind === 'имя' ? 'Пенёк, подскажи' : mention);
      const trace = await f.trace(id);
      expect(trace.payload.route?.kind).toBe(
        kind === 'имя' ? 'name' : kind === 'упоминание' ? 'mention' : 'reply',
      );
      expect(trace.payload.publication.status).toBe('delivered');
      expect(f.complete).toHaveBeenCalledTimes(2);
      const spend = tokenBudgetStore(f.storage).read(f.scope, true, Date.now());
      expect(spend.total.confirmed).toBe(4n);
      expect(spend.initiative?.confirmed).toBe(2n);
      expect(f.requests()).toBe(1);
    } finally {
      await f.close();
    }
  },
);

test.each([true, false])(
  'реакция на подтверждённую инициативу сокращает интервал, адресат совпадает=%s',
  async (react) => {
    const f = await activeFixture();
    try {
      f.complete.mockResolvedValueOnce({ ...answer, text: '🙂'.repeat(1000) });
      expect((await f.trace(f.submit(help))).payload.publication.status).toBe('delivered');
      expect(f.sends).toHaveLength(1);
      const initiative = f.sends[0]!;
      f.at(60_000);
      const direct = await f.trace(f.submit('Пенёк, подскажи'));
      expect(direct.payload.publication.status).toBe('delivered');
      f.at(5 * 60_000);
      const reply = await f.trace(f.submit('Спасибо', 45, react ? initiative : f.sends[1]!));
      expect(reply.payload.route?.kind).toBe('reply');
      const reaction = f.db
        .prepare('SELECT reacted_at AS at FROM autonomous_quota_reservations ORDER BY id LIMIT 1')
        .get();
      expect(reaction).toEqual({ at: react ? f.start + 5 * 60_000 : null });
      f.at(20 * 60_000 - 1);
      await onlyJournal(f, help);
      f.at(20 * 60_000);
      if (react)
        expect((await f.trace(f.submit(free))).payload.publication.status).toBe('delivered');
      else await onlyJournal(f, free);
      expect(f.complete).toHaveBeenCalledTimes(react ? 4 : 3);
    } finally {
      await f.close();
    }
  },
);

test.each(['delivered', 'unknown'] as const)(
  'без реакции от %s применяется точный порог 30 минут',
  async (outcome) => {
    const f = await activeFixture();
    try {
      if (outcome === 'unknown')
        f.failSend((text) => (text === answer.text ? 'unknown' : undefined));
      expect((await f.trace(f.submit(help))).payload.publication.status).toBe(outcome);
      const reservation = f.db.prepare('SELECT outcome FROM autonomous_quota_reservations').get();
      expect(reservation).toEqual({ outcome });
      const metrics = chatRequestMetricsStore(f.storage).read(
        f.scope,
        'day',
        0,
        Date.now(),
      ).buckets;
      expect(metrics.find(({ series }) => series === 'initiative_main')?.totals).toMatchObject({
        delivered: outcome === 'delivered' ? 1n : 0n,
        unknown_delivery: outcome === 'unknown' ? 1n : 0n,
        input_tokens: 1n,
        output_tokens: 1n,
      });
      f.failSend(undefined);
      f.at(30 * 60_000 - 1);
      await onlyJournal(f, free);
      expect(f.complete).toHaveBeenCalledOnce();
      f.at(30 * 60_000);
      expect((await f.trace(f.submit(free))).payload.publication.status).toBe('delivered');
      expect(f.complete).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  },
);

test('ответ на границе байтов занимает одно исходящее место и учитывается как одна инициатива', async () => {
  const f = await activeFixture();
  try {
    const long = { ...answer, text: '🙂'.repeat(1000) };
    f.complete.mockResolvedValueOnce(long);
    const trace = await f.trace(f.submit(help));
    expect(trace.payload.publication.status).toBe('delivered');
    expect(f.sends[0]?.text).toBe(long.text);
    expect(f.sends).toHaveLength(1);
    expect(f.slots()).toBe(1);
    expect(f.db.prepare('SELECT outcome FROM autonomous_quota_reservations').all()).toEqual([
      { outcome: 'delivered' },
    ]);
    expect(f.db.prepare('SELECT 1 FROM autonomous_reply_parts').all()).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('слишком длинная инициатива не обходит запрет обработки документов и не даёт обрывок ответа', async () => {
  const f = await activeFixture();
  try {
    f.complete.mockResolvedValueOnce({ ...answer, text: '🙂'.repeat(1001) });
    const trace = await f.trace(f.submit(help));
    expect(trace.payload.publication.status).toBe('suppressed');
    expect(f.sends).toEqual([]);
    expect(f.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(0);
    expect(f.db.prepare('SELECT count(*) FROM autonomous_reply_parts').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
});

test('сбой самостоятельного вступления не расходует отправку и период уведомлений', async () => {
  const app = await activeFixture();
  try {
    app.complete.mockResolvedValueOnce({ kind: 'refused', usage: answer.usage });
    const { payload } = await app.trace(app.submit(help), 5000);
    expect(payload.route?.kind).toBe('initiative');
    expect(payload.publication).toMatchObject({ status: 'suppressed', reaction: 'silence' });
    expect(app.complete).toHaveBeenCalledOnce();
    expect(app.sends).toHaveLength(0);
    expect(app.notices()).toBe(0);
    expect(app.slots()).toBe(0);
    await app.published(app.submit(mention));
    expect(app.sends.map((s) => s.text)).toEqual([answer.text]);
  } finally {
    await app.close();
  }
}, 10000);
