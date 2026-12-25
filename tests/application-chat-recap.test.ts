import { createAttemptSummary } from '../src/core/agent-loop/summary';
import { applicationSummaries } from '../src/app/chat-summaries';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { expect, test, vi } from 'vitest';
import type { LlmClient } from '../src/llm/types';
import { fixture } from './helpers/recap-choice';
import { isRecapRequest } from './helpers/scripted-recap';
import { until, chat, peer, answer } from './helpers/application-response-fixture';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';
import { recoveryStatus } from '../src/storage/recap-recovery-store';
import { documentRequestStore } from '../src/storage/document-request-store';
const question = '[club314|Пенёк] Что было вчера?';
const recapAt = Date.UTC(2026, 10, 25, 12);
const yesterdayFrom = Date.UTC(2026, 10, 23, 21);
const yesterdayTo = Date.UTC(2026, 10, 24, 21);

// В этих сценариях основная модель выбирает свой вопрос. Сжатие проверяется отдельным клиентом.
async function clarificationFixture(options: Parameters<typeof fixture>[0] = {}) {
  const main = vi.fn<LlmClient['complete']>(async (request) => {
    const tool = request.tools?.find((schema) => schema.name === 'clarify_recap');
    const input = request.messages.at(-1);
    const text = input?.role === 'user' ? JSON.parse(input.text ?? '{}').current?.text : '';
    if (
      !tool ||
      !(isRecapRequest(text ?? '') || request.system.includes('Сначала определи намерение автора'))
    )
      return answer;
    let question = 'За какой период тебе собрать события?';
    if (tool.description.includes('"direction":"после"'))
      question = 'После какого времени искать сообщения?';
    else if (tool.description.includes('"direction"'))
      question = 'До какого времени вчера взять сообщения?';
    else if (tool.description.includes('"first"')) question = 'В каком месяце были эти события?';
    else if (tool.description.includes('"from"')) question = 'По какую дату включать события?';
    return {
      kind: 'tool_calls',
      text: null,
      calls: [{ id: 'ask', name: tool.name, arguments: JSON.stringify({ question }) }],
      usage: answer.usage,
    };
  });
  const complete = vi.fn<LlmClient['complete']>(async () => answer);
  const f = await fixture({
    ...options,
    modelClients: { client: { complete: main }, auxiliaryClient: { complete } },
  });
  return { ...f, main, complete };
}

async function seedYesterday(f: Awaited<ReturnType<typeof fixture>>) {
  await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
  for (const [messageId, timestamp] of [
    ['before-yesterday', yesterdayFrom - 1],
    ['yesterday-first', yesterdayFrom],
    ['yesterday-last', yesterdayTo - 1],
    ['after-yesterday', yesterdayTo],
  ] as const)
    await f.storage.messages.append(f.scope, {
      chatId: chat,
      messageId,
      userId: 'vk:42',
      role: 'user',
      authorName: 'Ира',
      text: `Запись ${messageId}.`,
      timestamp,
    });
}

test.each([
  'Нужна команда пенек перескажи бесполезный треп из беседы',
  'Давайте добавим команду пересказа за два часа',
])(
  'предложение команды приходит модели целиком и получает один обычный ответ — %s',
  async (idea) => {
    const f = await clarificationFixture();
    try {
      const first = f.submit('[club314|Пенёк] У меня есть идея.');
      await f.published(first);
      const bot = f.sends.find((row) => row.reply_message?.conversation_message_id === first)!;
      expect(f.main.mock.calls[0]?.[0].tools?.map((t) => t.name)).toContain('chat_recap');
      f.main.mockClear();
      const text = 'Для такой команды можно выбирать короткую выжимку из разговора.';
      f.main.mockResolvedValue({ ...answer, text });
      const id = f.submit(idea, 41, bot);
      await f.published(id);
      expect(f.main).toHaveBeenCalledOnce();
      const request = f.main.mock.calls[0]![0];
      expect(request.system).toContain('proposal for a command');
      expect(
        request.messages.some(
          (message) => message.text && JSON.parse(message.text).current?.text === idea,
        ),
      ).toBe(true);
      expect(request.tools?.map((tool) => tool.name)).toContain('chat_recap');
      expect(
        f.sends
          .filter((row) => row.reply_message?.conversation_message_id === id)
          .map((row) => row.text),
      ).toEqual([text]);
      expect(f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get()).toBe(0);
      expect(f.complete).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  },
);

test('основная модель выбирает последние два часа, харнес пересказывает только источники внутри интервала', async () => {
  const to = Date.UTC(2026, 10, 30, 15, 34, 38),
    from = to - 120 * 60_000;
  const f = await clarificationFixture({ startAt: to, summaryIntervalMs: 999999999 });
  try {
    const result = await seedClockHistory(f, [
      ['Старая запись', from - 1],
      ['В начале решили встретиться', from],
      ['В середине назначили место', from + 60_000],
      ['Поздняя запись', to],
    ]);
    const hello = f.submit('[club314|Пенёк] Ты тут?');
    await f.published(hello);
    const parent = f.sends.find((row) => row.reply_message?.conversation_message_id === hello)!;
    f.sends.length = 0;
    f.main.mockClear();
    f.main.mockResolvedValue({
      kind: 'tool_calls',
      calls: [{ id: 'period', name: 'chat_recap', arguments: '{"minutes":120}' }],
      text: null,
      usage: { input: 15, output: 9 },
    });
    const id = f.submit('так о чем тут говорили за последние 2 часа', 41, parent);
    await result(id, 'В начале решили встретиться, В середине назначили место');
    const trace = await f.trace(id);
    expect(f.main).toHaveBeenCalledOnce();
    expect(f.complete).toHaveBeenCalledOnce();
    expect(trace.payload.summary).toMatchObject({
      steps: 2,
      attempts: 2,
      attemptsPerStep: [1, 1],
      usage: { input: { knownTokens: 16 }, output: { knownTokens: 10 } },
    });
    expect(
      f.db.prepare("SELECT starts_at,ends_at FROM chat_summaries WHERE level='day'").raw().get(),
    ).toEqual([from, to]);
    const raw = JSON.stringify(f.complete.mock.calls[0]![0].messages);
    expect(raw).not.toMatch(/Старая запись|Поздняя запись/u);
    expect(f.sends.map((row) => row.text)).toEqual([
      'В начале решили встретиться, В середине назначили место',
    ]);
    const second = f.submit('Пенёк, что было за последние 2 часа?');
    await result(second, 'В начале решили встретиться, В середине назначили место');
    expect(f.main).toHaveBeenCalledTimes(2);
    expect(f.complete).toHaveBeenCalledOnce();
  } finally {
    await f.close();
  }
});

test.each(['empty', 'incomplete'] as const)(
  'пересказ после %s на пределе выхода повторяет тот же фрагмент и учитывает обе попытки',
  async (kind) => {
    const f = await fixture({ startAt: recapAt });
    try {
      await seedYesterday(f);
      f.complete.mockImplementationOnce(async (request) => {
        const usage = { input: 100, output: request.maxOutputTokens };
        return kind === 'incomplete'
          ? { kind, text: 'Оборванный пересказ', usage }
          : { kind, usage };
      });
      f.complete.mockResolvedValue({ ...answer, text: 'Встречаемся в зале Б.' });
      const id = f.submit(question);
      const trace = await f.trace(id);
      expect(trace.payload.resultKind).toBe('complete');
      expect(trace.payload.summary).toMatchObject({
        steps: 2,
        attempts: 3,
        attemptsPerStep: [1, 2],
      });
      expect(
        f.db
          .prepare(
            "SELECT steps,attempts FROM chat_metrics_buckets WHERE series='main' AND grain='day'",
          )
          .raw()
          .get(),
      ).toEqual([2, 3]);
      const [first, retry] = f.complete.mock.calls.map(([request]) => request);
      expect(first!.maxOutputTokens).toBe(512);
      expect(retry!.maxOutputTokens).toBeGreaterThan(first!.maxOutputTokens);
      expect(retry!.messages).toEqual(first!.messages);
      expect(f.requests()).toBe(1);
      expect(
        f.db
          .prepare(
            "SELECT output_reserve,output_tokens FROM token_budget_attempts WHERE purpose='direct' ORDER BY rowid",
          )
          .raw()
          .all(),
      ).toEqual([
        [f.choice.mock.calls[0]![0].maxOutputTokens, 1],
        [first!.maxOutputTokens, first!.maxOutputTokens],
        [retry!.maxOutputTokens, 1],
      ]);
      expect(f.sends.map((row) => row.text)).toEqual(['Встречаемся в зале Б.']);
      expect(f.db.prepare("SELECT text FROM chat_summaries WHERE level='day'").pluck().get()).toBe(
        'Встречаемся в зале Б.',
      );
    } finally {
      await f.close();
    }
  },
);

test.each([false, true])(
  'пустой ответ модели завершает пересказ с ограниченным числом попыток, выход исчерпан %s',
  async (exhausted) => {
    const f = await fixture({ startAt: recapAt });
    try {
      await seedYesterday(f);
      f.complete.mockImplementation(async (request) => ({
        kind: 'empty',
        usage: { input: 100, output: exhausted ? request.maxOutputTokens : 0 },
      }));
      const trace = await f.trace(f.submit(question));
      expect(trace.payload.resultKind).toBe('error');
      expect(f.complete.mock.calls.map(([request]) => request.maxOutputTokens)).toEqual(
        exhausted ? [512, 2048] : [512],
      );
      expect(f.db.prepare('SELECT count(text) FROM chat_summaries').pluck().get()).toBe(0);
    } finally {
      await f.close();
    }
  },
);

test('одна сводка без предварительной отправки, повторный вопрос использует готовый день', async () => {
  const f = await fixture({ startAt: recapAt, summaryIntervalMs: 999999999 });
  try {
    const budget = tokenBudgetStore(f.storage);
    const summary = {
      key: 'previous-summary',
      purpose: 'summary',
      input: 1_500_000,
      output: 0,
    } as const;
    expect(budget.reserve(f.scope, true, summary, f.start)).toBe(true);
    expect(budget.reconcile(f.scope, summary.key, { input: 1_500_000, output: 0 })).toBe(true);
    await seedYesterday(f);
    f.complete.mockImplementation(async () => {
      expect(f.sends.some((row) => row.text === 'собираю, минутку')).toBe(false);
      return { ...answer, text: 'Встречаемся у дуба.' };
    });
    for (const text of ['«Пенёк, что было вчера?»', 'Он спросил: Пенёк, что было вчера?'])
      await f.journaled(f.submit(text));
    await f.journaled(f.submit('Пенёк, что было вчера?', 41, undefined, undefined, true));
    expect(f.sends.filter((row) => row.text === 'собираю, минутку')).toEqual([]);
    const first = f.submit('Пенёк, что было вчера?');
    await until(() =>
      expect(
        f.sends.some(
          (row) =>
            row.text === 'Встречаемся у дуба.' &&
            row.reply_message?.conversation_message_id === first,
        ),
      ).toBe(true),
    );
    const count = f.complete.mock.calls.length;
    expect(count).toBe(1);
    expect(
      f.db.prepare("SELECT purpose FROM messages WHERE text='собираю, минутку'").pluck().get(),
    ).toBeUndefined();
    for (const text of [question, 'Пенёк, дай сводку за вчера. В чате это назвали «репетицией».']) {
      const assessments = f.assess.mock.calls.length;
      const next = f.submit(text);
      await until(() =>
        expect(
          f.sends.some(
            (row) =>
              row.text === 'Встречаемся у дуба.' &&
              row.reply_message?.conversation_message_id === next,
          ),
        ).toBe(true),
      );
      if (text === question) expect(f.assess).toHaveBeenCalledTimes(assessments);
    }
    expect(f.complete.mock.calls).toHaveLength(count);
    expect(budget.read(f.scope, true, f.start)).toMatchObject({
      total: { confirmed: 8n, reserved: 0n },
      summary: { confirmed: 1_500_000n, reserved: 0n, remaining: 0 },
    });
    expect(
      f.db
        .prepare(
          `SELECT purpose FROM token_budget_attempts WHERE chat_id=? AND generation=?
          AND purpose IN ('summary','direct') ORDER BY rowid`,
        )
        .pluck()
        .all(chat, f.scope.generation),
    ).toEqual(['summary', 'direct', 'direct', 'direct', 'direct']);
    expect(f.choice).toHaveBeenCalledTimes(3);
    expect(f.sends.filter((row) => row.text === 'собираю, минутку')).toHaveLength(0);
    expect(
      f.db
        .prepare(
          `SELECT m.platform_message_id FROM chat_summaries s
        JOIN chat_summary_sources cs ON cs.summary_id=s.id JOIN messages m ON m.id=cs.message_id
        WHERE s.chat_id=? AND s.level='day' AND s.starts_at=? AND s.ends_at=? ORDER BY m.id`,
        )
        .pluck()
        .all(chat, yesterdayFrom, yesterdayTo),
    ).toEqual(['yesterday-first', 'yesterday-last']);
  } finally {
    await f.close();
  }
});

test.each([
  ['name', false],
  ['name', true],
  ['mention', false],
  ['mention', true],
  ['reply', true],
] as const)('объяснение цитаты проходит через %s при готовой сводке %s', async (route, ready) => {
  const ordinaryReply = 'Так спрашивают о событиях прошлого дня.';
  const recapReply = 'Вчера обсуждали встречу.';
  const main = vi.fn<LlmClient['complete']>(async () => ({ ...answer, text: ordinaryReply }));
  const auxiliary = vi.fn<LlmClient['complete']>(async () => ({ ...answer, text: recapReply }));
  const f = await fixture({
    startAt: recapAt,
    summaryIntervalMs: 999999999,
    modelClients: { client: { complete: main }, auxiliaryClient: { complete: auxiliary } },
  });
  try {
    await seedYesterday(f);
    let summaryReply: (typeof f.sends)[number] | undefined;
    if (ready) {
      const id = f.submit('Пенёк, что было вчера?');
      await f.trace(id);
      summaryReply = f.sends.find(
        (row) => row.text === recapReply && row.reply_message?.conversation_message_id === id,
      );
      expect(summaryReply).toBeDefined();
      expect(auxiliary).toHaveBeenCalled();
    }
    expect(main).not.toHaveBeenCalled();
    const summaries = () =>
      f.db.prepare('SELECT * FROM chat_summaries WHERE chat_id=? ORDER BY id').all(chat);
    const summaryRows = summaries();
    if (ready) expect(summaryRows).toContainEqual(expect.objectContaining({ level: 'day' }));
    else expect(summaryRows).toEqual([]);
    const auxiliaryCalls = auxiliary.mock.calls.length;
    const sentBefore = f.sends.length;
    const prefixes = { name: 'Пенёк, ', mention: '[club314|Пенёк] ', reply: '' };
    const explanation = 'объясни фразу «что было вчера?»';
    const text = route === 'name' ? prefixes.name + explanation : explanation;
    const id = f.submit(
      prefixes[route] + explanation,
      41,
      route === 'reply' ? summaryReply : undefined,
    );
    const trace = await f.trace(id);
    expect(trace.payload).toMatchObject({
      route: { kind: route },
      publication: { status: 'delivered' },
    });
    expect(f.sends.slice(sentBefore)).toEqual([
      expect.objectContaining({
        peer_id: peer,
        text: ordinaryReply,
        reply_message: expect.objectContaining({ peer_id: peer, conversation_message_id: id }),
      }),
    ]);
    expect(
      (await f.storage.messages.list(f.scope, { limit: 30 })).find(
        (row) => row.messageId === String(id),
      ),
    ).toMatchObject({ role: 'user', text });
    expect(main).toHaveBeenCalledOnce();
    const request = main.mock.calls[0]![0];
    expect(JSON.parse(request.messages.at(-1)!.text!).current.text).toBe(text);
    expect(auxiliary).toHaveBeenCalledTimes(auxiliaryCalls);
    expect(summaries()).toEqual(summaryRows);
  } finally {
    await f.close();
  }
});

async function appendSource(
  f: Awaited<ReturnType<typeof fixture>>,
  name: string,
  minutes: number,
  messageId = name,
) {
  return f.storage.messages.append(f.scope, {
    chatId: chat,
    messageId,
    userId: 'vk:41',
    role: 'user',
    authorName: 'Ира',
    text: name,
    timestamp: f.start - 86400000 + minutes * 60000,
  });
}

test('последняя поправка времени передаётся вместе с исходным решением, в итог попадает подтверждённое время', async () => {
  const f = await fixture({ startAt: recapAt, summaryIntervalMs: 999999999 });
  try {
    await appendSource(f, 'Встречаемся в 18:00.', 0);
    await appendSource(f, 'Поправка, договорились на 20:00.', 1);
    const final = 'Ира подтвердила встречу в 20:00.';
    f.complete.mockResolvedValue({ ...answer, text: final });
    await f.trace(f.submit(question), 14000);
    const [request] = f.complete.mock.calls[0]!;
    expect(request.system).toContain('последнюю явную поправку даты и времени');
    expect(request.messages[0]?.text).toContain('18:00');
    expect(request.messages[0]?.text).toContain('20:00');
    expect(f.sends.at(-1)?.text).toBe(final);
  } finally {
    await f.close();
  }
}, 30000);

test('при обрыве объединения готовые заметки всех порций доходят до участника и повторно выдаются из БД', async () => {
  const f = await fixture({
    startAt: recapAt,
    summaryIntervalMs: 999999999,
    transport: vkPollPages().transport,
  });
  try {
    await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
    await appendSource(f, 'Пятница. ' + 'детали '.repeat(470), 0);
    await appendSource(f, 'Суббота. ' + 'детали '.repeat(470), 1);
    const notes = ['Ира предложила пятницу.', 'Встречу перенесли на субботу.'];
    const merges: number[] = [];
    let raw = 0;
    f.complete.mockImplementation(async (request) => {
      const data = JSON.parse(request.messages[0]!.text!) as { notes?: string[] };
      if (data.notes) {
        merges.push(request.maxOutputTokens);
        return {
          kind: 'incomplete',
          text: 'Оборванное объединение.',
          usage: { input: 40, output: request.maxOutputTokens },
        };
      }
      return { ...answer, text: notes[raw++]! };
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await f.restart();
      const id = f.submit(question);
      const trace = await f.trace(id);
      expect(trace.payload.resultKind).toBe('complete');
      expect(
        f.sends.some(
          (row) =>
            row.reply_message?.conversation_message_id === id && row.text === notes.join('\n'),
        ),
      ).toBe(true);
    }
    expect(raw).toBe(2);
    expect(merges).toEqual([512, 2048]);
  } finally {
    await f.close();
  }
});

async function seedClockHistory(
  f: Awaited<ReturnType<typeof fixture>>,
  history: readonly (readonly [string, number])[] = [
    ['Накануне', Date.UTC(2026, 10, 23, 20, 59)],
    ['Утреннее решение', Date.UTC(2026, 10, 24, 6)],
    ['Ровно в шесть', Date.UTC(2026, 10, 24, 15)],
    ['Перед восьмью', Date.UTC(2026, 10, 24, 16, 59)],
    ['Вечернее решение', Date.UTC(2026, 10, 24, 17)],
    ['Следующий день', Date.UTC(2026, 10, 24, 21)],
  ],
) {
  await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
  for (const [label, timestamp] of history)
    await f.storage.messages.append(f.scope, {
      chatId: chat,
      userId: 'vk:42',
      role: 'user',
      authorName: 'Ира',
      messageId: label,
      text: label,
      timestamp,
    });
  f.complete.mockImplementation(async (request) => ({
    ...answer,
    text:
      history
        .filter(([label]) => request.messages[0]?.text?.includes(label))
        .map(([label]) => label)
        .join(', ') || answer.text,
  }));
  return (id: number, expected: string) =>
    until(() =>
      expect(
        f.sends.find(
          (row) => row.reply_message?.conversation_message_id === id && row.text === expected,
        ),
      ).toBeDefined(),
    );
}

test.each([false, true])(
  'пересказ за часть вчерашнего дня учитывает обе границы, готовая дневная сводка %s',
  async (ready) => {
    const f = await fixture({
      startAt: Date.UTC(2026, 10, 25, 20, 59, 59),
      limit: 40,
      summaryIntervalMs: 999999999,
    });
    try {
      const result = await seedClockHistory(f);
      if (ready)
        await result(
          f.submit(question),
          'Утреннее решение, Ровно в шесть, Перед восьмью, Вечернее решение',
        );
      for (const hours of ['18:00–20:00', 'с 18:00 до 20:00']) {
        await result(
          f.submit('Пенёк, что обсуждали вчера ' + hours + '?'),
          'Ровно в шесть, Перед восьмью',
        );
        const sources = f.db
          .prepare(
            `SELECT m.platform_message_id FROM chat_summaries s
        JOIN chat_summary_sources cs ON cs.summary_id=s.id JOIN messages m ON m.id=cs.message_id
        WHERE s.chat_id=? AND s.level='day' AND s.starts_at=? AND s.ends_at=? ORDER BY m.id`,
          )
          .pluck()
          .all(chat, Date.UTC(2026, 10, 24, 15), Date.UTC(2026, 10, 24, 17));
        expect(sources).toEqual(['Ровно в шесть', 'Перед восьмью']);
      }
      await result(
        f.submit('Пенёк, что обсуждали вчера после 18:00?'),
        'Перед восьмью, Вечернее решение',
      );
      await result(f.submit('Пенёк, что обсуждали вчера до 18:00?'), 'Утреннее решение');
    } finally {
      await f.close();
    }
  },
);
test.each([false, true])(
  'пересказ до полудня исключает 12:00, готовая дневная сводка %s',
  async (ready) => {
    const f = await clarificationFixture({
      startAt: recapAt,
      limit: 40,
      summaryIntervalMs: 999999999,
    });
    const noon = Date.UTC(2026, 10, 24, 9);
    try {
      const result = await seedClockHistory(f, [
        ['Утреннее решение', Date.UTC(2026, 10, 24, 6)],
        ['Сообщение перед полуднем', noon - 60_000],
        ['Сообщение ровно в полдень', noon],
        ['Вечернее решение', Date.UTC(2026, 10, 24, 16)],
      ]);
      if (ready)
        await result(
          f.submit(question),
          'Утреннее решение, Сообщение перед полуднем, Сообщение ровно в полдень, Вечернее решение',
        );
      const expected = 'Утреннее решение, Сообщение перед полуднем';
      await result(f.submit('Пенёк, что обсуждали вчера до полудня?'), expected);
      expect(
        f.db
          .prepare(
            `SELECT m.platform_message_id FROM chat_summaries s
        JOIN chat_summary_sources cs ON cs.summary_id=s.id JOIN messages m ON m.id=cs.message_id
        WHERE s.chat_id=? AND s.level='day' AND s.starts_at=? AND s.ends_at=? ORDER BY m.id`,
          )
          .pluck()
          .all(chat, yesterdayFrom, noon),
      ).toEqual(['Утреннее решение', 'Сообщение перед полуднем']);
      if (ready) {
        const request = f.submit('Пенёк, что обсуждали вчера до обеда?');
        const prompt = () =>
          f.sends.find(
            (row) =>
              row.reply_message?.conversation_message_id === request &&
              row.text.startsWith('До какого времени вчера'),
          );
        await until(() =>
          expect(f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get()).toBe(1),
        );
        expect(prompt()).toBeDefined();
        await result(f.submit('12:00', 41, prompt()!), expected);
        await until(() =>
          expect(f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get()).toBe(0),
        );
      }
    } finally {
      await f.close();
    }
  },
);

test('точный интервал сохраняет один полезный результат', async () => {
  const f = await fixture();
  try {
    await appendSource(f, 'За пределами', -1);
    await appendSource(f, 'Нужное решение', 0);
    await appendSource(f, 'Верхняя граница', 1);
    f.complete.mockImplementation(async (request) => {
      expect(request.messages[0]!.text).toContain('Нужное решение');
      expect(request.messages[0]!.text).not.toMatch(/За пределами|Верхняя граница/u);
      return { ...answer, text: 'Нужное решение' };
    });
    const id = f.submit('[club314|Пенёк] Дай сводку с 2026-11-22T12:00Z по 2026-11-22T12:01Z');
    await until(() =>
      expect(
        f.sends.some(
          (row) =>
            row.text === 'Нужное решение' && row.reply_message?.conversation_message_id === id,
        ),
      ).toBe(true),
    );
    expect(f.sends.filter((row) => row.text === 'собираю, минутку')).toHaveLength(0);
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('удаление источника во время генерации удерживает текст пересказа', async () => {
  const f = await fixture();
  try {
    const source = await appendSource(f, 'Личное сообщение', 0);
    f.complete.mockImplementation(async () => {
      expect(f.sends.some((row) => row.text === 'собираю, минутку')).toBe(false);
      f.db.prepare('DELETE FROM messages WHERE id=?').run(source.id);
      return { ...answer, text: 'Закрытый текст' };
    });
    const id = f.submit(question);
    await until(async () =>
      expect((await f.trace(id)).payload.publication.status).not.toBe('pending_checks'),
    );
    expect(f.sends.filter((row) => row.text === 'Закрытый текст')).toHaveLength(0);
    expect(f.db.prepare('SELECT count(*) FROM chat_summaries').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
});

test('исчерпанная квота обращения останавливает пересказ до промежуточного reply', async () => {
  const f = await fixture({ userRequests: 1 });
  try {
    await appendSource(f, 'Решение для пересказа', 0);
    await f.published(f.submit('[club314|Пенёк] Ответь на вопрос.'));
    const recap = f.submit(question);
    expect((await f.trace(recap)).payload.resultKind).toBe('quota_exhausted');
    expect(f.sends.some(({ text }) => text === 'собираю, минутку')).toBe(false);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.requests()).toBe(1);
  } finally {
    await f.close();
  }
});

test('при нехватке токенов пересказ сообщает о частичном покрытии, а пустой день обходится без сжатия', async () => {
  const f = await fixture({ summaryFragmentSize: 1 });
  try {
    const empty = f.submit(question);
    await until(() =>
      expect(
        f.sends.some(
          (row) =>
            row.reply_message?.conversation_message_id === empty &&
            row.text.includes('нет доступных'),
        ),
      ).toBe(true),
    );
    expect(f.complete).not.toHaveBeenCalled();
    await appendSource(f, 'Первое решение', 0);
    await appendSource(f, 'Второе решение', 1);
    // Выбор пересказа также оплачивается. Ограничиваем остаток к моменту первого сжатия.
    f.choice.mockImplementationOnce(async () => {
      tokenBudgetStore(f.storage).update(f.scope, true, { total: 2304 }, f.start);
      return {
        kind: 'tool_calls',
        text: null,
        calls: [{ id: 'calendar', name: 'chat_recap', arguments: '{}' }],
        usage: answer.usage,
      };
    });
    f.complete.mockResolvedValue({
      ...answer,
      text: 'Первое решение',
      usage: { input: 1200, output: 300 },
    });
    const id = f.submit(question);
    await until(() =>
      expect(
        f.sends.some(
          (row) =>
            row.reply_message?.conversation_message_id === id &&
            row.text.includes('часть переписки') &&
            row.text.includes('Первое решение'),
        ),
      ).toBe(true),
    );
    expect(f.complete).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

test('пересказ готовится без промежуточной отправки и служебной записи', async () => {
  const f = await fixture();
  try {
    await appendSource(f, 'Подтверждённое решение', 0);
    const source = await f.storage.messages.append(f.scope, {
      chatId: chat,
      userId: 'vk:41',
      authorName: 'Ира',
      text: question,
      role: 'user',
      messageId: 'synthetic-question',
      timestamp: f.start,
    });
    const job = f.db
      .prepare(
        "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner) VALUES(?,?,?,?,?,'running','fixture')",
      )
      .run(chat, f.scope.generation, source.id, f.start, f.start + 60_000);
    const signal = new AbortController().signal;
    const service = applicationSummaries({
      storage: f.storage,
      model: 'synthetic',
      client: {
        async complete() {
          return { ...answer, text: 'Подтверждённое решение' };
        },
      },
      sessionSecret: 'synthetic',
      intervalMs: 300000,
      fragmentSize: 250,
      modelContext: 16000,
      inputBudget: 8000,
      signal,
      platform: 'vk',
      group: () => true,
      backgroundReady: () => true,
    });
    const selection = await service.answer({
      scope: f.scope,
      messageId: source.id,
      signal,
      route: { kind: 'mention', isGroupChat: true, mode: 'normal' },
      isCurrent: () => true,
      jobId: Number(job.lastInsertRowid),
      recordTrace() {},
      admitModelAttempt: () => true,
    });
    if (!selection || !('choice' in selection) || !selection.choice.requestedPeriod)
      throw Error('Нет периода для пересказа');
    const result = await selection.finish(
      { kind: 'period', period: selection.choice.requestedPeriod },
      createAttemptSummary().snapshot(0),
      'synthetic',
      () => true,
    );
    expect(result && 'result' in result && result.result).toMatchObject({
      kind: 'complete',
      text: 'Подтверждённое решение',
    });
    expect(f.db.prepare('SELECT count(*) FROM chat_summary_notices').pluck().get()).toBe(0);
    expect(f.sends).toEqual([]);
  } finally {
    await f.close();
  }
});

test(
  'период из прямого ответа даёт те же источники, что и период в полной просьбе',
  { timeout: 30_000 },
  async () => {
    const f = await clarificationFixture({
      startAt: Date.UTC(2026, 10, 25, 12),
      limit: 40,
      summaryIntervalMs: 999999999,
    });
    try {
      await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
      for (const [name, time] of [
        ['РАНО', Date.UTC(2026, 10, 19, 20, 59, 59)],
        ['НАЧАЛО', Date.UTC(2026, 10, 19, 21)],
        ['КОНЕЦ', Date.UTC(2026, 10, 22, 20, 59, 59)],
        ['ПОЗДНО', Date.UTC(2026, 10, 22, 21)],
      ] as const)
        await f.storage.messages.append(f.scope, {
          chatId: chat,
          userId: 'vk:42',
          role: 'user',
          authorName: 'Ира',
          messageId: name,
          text: name,
          timestamp: time,
        });
      f.complete.mockResolvedValue({ ...answer, text: 'Итог выбранных дней.' });
      const replyTo = (id: number) =>
        f.sends.find(
          (row) =>
            row.reply_message?.conversation_message_id === id && row.text !== 'собираю, минутку',
        );
      const initial = f.submit('Пенёк, сделай сводку');
      await until(() => expect(replyTo(initial)?.text).toContain('За какой период'));
      const prompt = replyTo(initial)!;
      const pending = () => f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get();
      await until(() => expect(pending()).toBe(1));
      await f.restart(true);
      await f.storage.chats.update(f.scope, { timezone: 'Asia/Tokyo' });
      const follow = f.submit('с двадцатого по двадцать второе ноября', 41, prompt);
      await until(() => expect(replyTo(follow)?.text).toContain('Итог выбранных дней.'));
      await until(() => expect(pending()).toBe(0));
      const calls = f.complete.mock.calls.length;
      const requests = JSON.stringify(f.complete.mock.calls);
      expect(requests).toContain('НАЧАЛО');
      expect(requests).toContain('КОНЕЦ');
      expect(requests).not.toMatch(/РАНО|ПОЗДНО/u);
      await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
      f.replay(follow);
      for (const form of [
        '20–22 ноября',
        'с 20-го по двадцать второе ноября',
        '20.11.2026–22.11.2026',
        '2026-11-20 — 2026-11-22',
      ]) {
        const id = f.submit('Пенёк, что было ' + form + '?');
        await until(() => expect(replyTo(id)?.text).toContain('Итог выбранных дней.'));
        const again = f.submit('Пенёк, сделай сводку');
        await until(() => expect(pending()).toBe(1));
        const short = f.submit(form, 41, replyTo(again)!);
        await until(() => expect(replyTo(short)?.text).toContain('Итог выбранных дней.'));
        await until(() => expect(pending()).toBe(0));
      }
      expect(f.complete.mock.calls).toHaveLength(calls);
    } finally {
      await f.close();
    }
  },
);

test('уточнение периода требует доступной просьбы, ответ на новое уточнение продолжает сводку', async () => {
  const f = await clarificationFixture();
  try {
    await appendSource(f, 'Вчера договорились о встрече.', 0);
    f.complete.mockResolvedValue({ ...answer, text: 'Договорились о встрече.' });
    const initial = f.submit('Пенёк, сделай сводку');
    f.hideVkMessage(initial);
    const prompt = () => f.sends.find((row) => row.text.includes('За какой период'));
    expect((await f.trace(initial)).payload.publication).toMatchObject({
      status: 'suppressed',
      reason: 'no_reply',
    });
    expect(prompt()).toBeUndefined();
    expect(f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get()).toBe(0);
    f.at(5000);
    const available = f.submit('Пенёк, сделай сводку');
    await until(() => expect(prompt()).toBeDefined());
    expect(prompt()!.reply_message?.conversation_message_id).toBe(available);
    await until(() =>
      expect(f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get()).toBe(1),
    );
    f.at(10000);
    const follow = f.submit('вчера', 41, prompt()!);
    await until(() =>
      expect(
        f.sends.find(
          (row) =>
            row.reply_message?.conversation_message_id === follow &&
            row.text === 'Договорились о встрече.',
        ),
      ).toBeDefined(),
    );
  } finally {
    await f.close();
  }
});

test.each([
  [
    'после обеда',
    'После какого времени',
    '18:00',
    'после 18:00',
    'Перед восьмью, Вечернее решение',
  ],
  ['18:00–', 'До какого времени', '20:00', '18:00–20:00', 'Ровно в шесть, Перед восьмью'],
])(
  'ответ для «вчера %s» после полуночи и перезапуска использует исходный пояс',
  async (incomplete, hint, time, full, expected) => {
    const f = await clarificationFixture({
      startAt: Date.UTC(2026, 10, 25, 20, 59, 59),
      limit: 40,
      summaryIntervalMs: 999999999,
    });
    try {
      const result = await seedClockHistory(f);
      const count = () => f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get();
      const request = f.submit('Пенёк, что обсуждали вчера ' + incomplete + '?');
      await until(() => expect(count()).toBe(1));
      const prompt = f.sends.find((row) => row.reply_message?.conversation_message_id === request)!;
      expect(prompt.text).toContain(hint);
      if (incomplete === '18:00–')
        expect(f.db.prepare('SELECT known_from FROM recap_clarifications').pluck().get()).toBe(
          Date.UTC(2026, 10, 24, 15),
        );
      expect(f.complete).not.toHaveBeenCalled();
      await f.published(f.submit(time, 42, prompt));
      expect(count()).toBe(1);
      await result(f.submit('Пенёк, что обсуждали вчера ' + full + '?'), expected);
      await appendSource(f, 'Сообщение записали после просьбы о пересказе', -240);
      await f.restart(true);
      f.at(2000);
      await f.storage.chats.update(f.scope, { timezone: 'UTC' });
      const calls = f.complete.mock.calls.length;
      const reply = f.submit(time, 41, prompt);
      await result(reply, expected);
      await until(() => expect(count()).toBe(0));
      f.replay(reply);
      await f.journaled(f.submit('спасибо'));
      expect(f.complete.mock.calls).toHaveLength(calls);
      expect(
        f.sends.filter((row) => row.reply_message?.conversation_message_id === reply),
      ).toHaveLength(1);
      const next = f.submit('Пенёк, что обсуждали вчера до обеда?');
      await until(() => expect(count()).toBe(1));
      const before = f.sends.find((row) => row.reply_message?.conversation_message_id === next)!;
      expect(before.text).toContain('До какого времени');
      await result(f.submit('24.11.2026 с 05:59 до 06:01', 41, before), 'Утреннее решение');
      await until(() => expect(count()).toBe(0));
    } finally {
      await f.close();
    }
  },
);

test('уточнение привязано к сообщению и автору, недостающую границу можно прислать отдельно', async () => {
  const f = await clarificationFixture();
  try {
    const count = () => f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get();
    const reply = (id: number) =>
      f.sends.find((row) => row.reply_message?.conversation_message_id === id);
    const a = f.submit('Пенёк, что было с 20 ноября?');
    const b = f.submit('Пенёк, сделай сводку', 42);
    await until(() => expect(count()).toBe(2));
    const request = f.main.mock.calls
      .map(([input]) => input)
      .find((input) =>
        input.messages.some((message) => message.text?.includes('Пенёк, что было с 20 ноября?')),
      );
    expect(request?.tools?.find((tool) => tool.name === 'clarify_recap')?.description).toContain(
      new Date(
        Number(
          f.db
            .prepare('SELECT known_from FROM recap_clarifications WHERE known_from IS NOT NULL')
            .pluck()
            .get(),
        ),
      ).toISOString(),
    );
    expect(reply(a)?.text).toContain('По какую дату');
    expect(reply(b)?.text).toContain('За какой период');
    const other = f.submit('вчера', 42, reply(a)!);
    await f.published(other);
    expect(count()).toBe(2);
    const first = f.submit('по 22 ноября', 41, reply(a)!);
    await f.published(first);
    await until(() => expect(count()).toBe(1));
    const second = f.submit('вчера', 42, reply(b)!);
    await f.published(second);
    await until(() => expect(count()).toBe(0));
  } finally {
    await f.close();
  }
});

test('после полуночи «вчера» относится ко дню ответа, а граница истории остаётся у исходной просьбы', async () => {
  const f = await clarificationFixture({ startAt: Date.UTC(2026, 10, 24, 20, 59, 59) });
  try {
    const neighbor = await f.connectGroup(peer + 1);
    await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
    const source = (text: string, timestamp: number) =>
      f.storage.messages.append(f.scope, {
        chatId: chat,
        userId: 'vk:42',
        role: 'user',
        authorName: 'Ира',
        messageId: text,
        text,
        timestamp,
      });
    await source('Сообщение за двадцать третье', f.start - 86400000);
    await source('Решение от двадцать четвёртого', f.start - 30_000);
    f.complete.mockResolvedValue({ ...answer, text: 'Вчера приняли решение.' });
    const request = f.submit('Пенёк, сделай сводку');
    const pending = () => f.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get();
    await until(() => expect(pending()).toBe(1));
    const prompt = f.sends.find((row) => row.reply_message?.conversation_message_id === request)!;
    await source('Запись после первоначальной просьбы', f.start);
    await f.journaled(f.submit('вчера'));
    const outside = f.submit('вчера', 41, prompt, peer + 1);
    await until(async () =>
      expect(
        (await f.storage.messages.list(neighbor, { limit: 10 })).some(
          (m) => m.messageId === String(outside),
        ),
      ).toBe(true),
    );
    expect(pending()).toBe(1);
    await f.restart(true, [peer + 1]);
    f.at(2000);
    const reply = f.submit('вчера', 41, prompt);
    await until(() =>
      expect(
        f.sends.some(
          (row) =>
            row.reply_message?.conversation_message_id === reply &&
            row.text === 'Вчера приняли решение.',
        ),
      ).toBe(true),
    );
    expect(pending()).toBe(0);
    const calls = JSON.stringify(f.complete.mock.calls);
    expect(calls).toContain('Решение от двадцать четвёртого');
    expect(calls).not.toMatch(/Сообщение за двадцать третье|Запись после первоначальной просьбы/u);
  } finally {
    await f.close();
  }
});

test('месяц уточняется после перезапуска, неизвестная доставка и удалённая просьба не открывают продолжение', async () => {
  const app = await clarificationFixture();
  try {
    const prompts = () => app.db.prepare('SELECT count(*) FROM recap_clarifications').pluck().get();
    const reply = (id: number) =>
      app.sends.find((row) => row.reply_message?.conversation_message_id === id);
    app.failSend((text) => (text.includes('В каком месяце') ? 'unknownAfterDelivery' : undefined));
    const failed = app.submit('Пенёк, что было с 20 по 22?');
    await app.published(failed);
    app.failSend(undefined);
    const valid = app.submit('Пенёк, что было с 20 по 22?');
    await until(() => {
      expect(reply(valid)?.text).toContain('В каком месяце');
      expect(prompts()).toBe(1);
    });
    await app.restart(true);
    const answer = app.submit('в ноябре', 41, reply(valid)!);
    await app.published(answer);
    await until(() => expect(prompts()).toBe(0));
    const remove = app.submit('Пенёк, сделай сводку');
    await until(() => expect(prompts()).toBe(1));
    app.db
      .prepare('DELETE FROM messages WHERE chat_id=? AND platform_message_id=?')
      .run(chat, String(remove));
    expect(prompts()).toBe(0);
  } finally {
    await app.close();
  }
});

test.each(['удаление', 'бюджет'] as const)(
  'между обрывом и повтором снова проверяется %s',
  async (reason) => {
    const f = await fixture();
    try {
      const source = await appendSource(f, 'Личное обещание', 0);
      if (reason === 'бюджет')
        f.choice.mockImplementationOnce(async () => {
          tokenBudgetStore(f.storage).update(f.scope, true, { total: 2002 }, f.start);
          return {
            kind: 'tool_calls',
            text: null,
            calls: [{ id: 'calendar', name: 'chat_recap', arguments: '{}' }],
            usage: answer.usage,
          };
        });
      f.complete.mockImplementation(async (request) => {
        if (reason === 'удаление') f.db.prepare('DELETE FROM messages WHERE id=?').run(source.id);
        return {
          kind: 'incomplete',
          text: 'Оборванный текст',
          usage: { input: 200, output: request.maxOutputTokens },
        };
      });
      const id = f.submit(question);
      if (reason === 'удаление') {
        expect((await f.trace(id)).payload.resultKind).toBe('interrupted');
        expect(
          f.sends.every(
            (row) =>
              !row.text.includes('Личное обещание') && !row.text.includes('Оборванный текст'),
          ),
        ).toBe(true);
      } else expect((await f.trace(id)).payload.resultKind).toBe('token_budget_exhausted');
      expect(f.complete).toHaveBeenCalledOnce();
      expect(f.requests()).toBe(1);
      expect(
        f.db
          .prepare("SELECT count(*) FROM token_budget_attempts WHERE purpose='direct'")
          .pluck()
          .get(),
      ).toBe(2);
      expect(f.db.prepare('SELECT count(text) FROM chat_summaries').pluck().get()).toBe(0);
    } finally {
      await f.close();
    }
  },
);

test('прямой запрос дожидается готового фрагмента, уже захваченного фоном', async () => {
  const f = await fixture({ summaryIntervalMs: 40, summaryFragmentSize: 1 });
  const gate = Promise.withResolvers<void>();
  try {
    f.complete.mockImplementation(async () => {
      await gate.promise;
      return { ...answer, text: 'Ира принесёт ключ.' };
    });
    await appendSource(f, 'Обещание Иры', 0);
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    const id = f.submit(question);
    await f.journaled(id);
    expect(f.sends).toHaveLength(0);
    gate.resolve();
    expect((await f.trace(id)).payload.resultKind).toBe('complete');
    expect(f.sends.map((row) => row.text)).toEqual(['Ира принесёт ключ.']);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(
      f.db.prepare("SELECT count(text) FROM chat_summaries WHERE level='day'").pluck().get(),
    ).toBe(1);
  } finally {
    gate.resolve();
    await f.close();
  }
});

test('адресованный пересказ читает подтверждённую часть старого дня, повтор выдаёт готовый итог', async () => {
  const feed = vkPollPages();
  let archiveReads = 0;
  const f = await fixture({
    startAt: recapAt,
    summaryIntervalMs: 999999999,
    transport: feed.transport,
    async beforeVkRequest(method, params) {
      if (
        method === 'messages.getByConversationMessageId' &&
        String(params.conversation_message_ids)
          .split(',')
          .some((id) => ['128', '129'].includes(id))
      )
        archiveReads++;
    },
  });
  try {
    await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
    const first = await appendSource(f, 'Обсуждали концерт в пятницу', 0, '128');
    const missed = await appendSource(f, 'Недоступное предложение', 1, '129');
    f.db
      .prepare(
        'INSERT INTO connection_source_boundaries VALUES (?,?,0,?,0,0,0) ON CONFLICT(chat_id) DO UPDATE SET message_floor=excluded.message_floor',
      )
      .run(chat, f.scope.generation, missed.id);
    f.db
      .prepare(
        "INSERT INTO recap_recovery_days(chat_id,generation,timezone,starts_at,ends_at,done) VALUES (?,?,'Europe/Moscow',?,?,1)",
      )
      .run(chat, f.scope.generation, yesterdayFrom, yesterdayTo);
    f.db
      .prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'confirmed',NULL)")
      .run(first.id, chat, f.scope.generation);
    f.db
      .prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'missing',NULL)")
      .run(missed.id, chat, f.scope.generation);
    f.complete.mockResolvedValue({ ...answer, text: 'Концерт состоится в пятницу.' });
    const expected = 'Пересказ по доступной части переписки. Концерт состоится в пятницу.';
    const snapshot = () => ({
      status: recoveryStatus(f.db, chat, f.scope.generation, {
        date: '2026-11-24',
        timezone: 'Europe/Moscow',
        from: yesterdayFrom,
        to: yesterdayTo,
      }),
      entries: f.db
        .prepare(
          "SELECT id,level,text FROM chat_summaries WHERE starts_at=? AND level IN ('day','fragment') ORDER BY id",
        )
        .all(yesterdayFrom),
      sources: f.db
        .prepare(
          'SELECT summary_id,message_id FROM chat_summary_sources ORDER BY summary_id,message_id',
        )
        .all(),
    });
    let ready: ReturnType<typeof snapshot> | undefined;
    for (let i = 0; i < 3; i++) {
      if (i) {
        await f.stop();
        if (i === 2) feed.add(pollMessage(peer, 800, 'Сегодня другое обсуждение.'));
        await f.restart();
      }
      const id = f.submit(question);
      await until(() =>
        expect(
          f.sends.some(
            (row) => row.text === expected && row.reply_message?.conversation_message_id === id,
          ),
        ).toBe(true),
      );
      if (!ready) ready = snapshot();
      else expect(snapshot()).toEqual(ready);
    }
    expect(ready?.status).toMatchObject({
      conversation: 2,
      service: 0,
      available: 1,
      fragments: 1,
      covered: 1,
      dayReady: true,
    });
    expect(archiveReads).toBe(0);
    expect(f.complete).toHaveBeenCalledTimes(1);
    const input = JSON.stringify(f.complete.mock.calls[0]?.[0].messages);
    expect(input).toContain('Обсуждали концерт');
    expect(input).not.toContain('Недоступное предложение');
    expect(
      f.db
        .prepare('SELECT count(*) FROM personal_answer_sources WHERE source_id=?')
        .pluck()
        .get(first.id),
    ).toBe(3);
  } finally {
    await f.close();
  }
});

test('отзыв подтверждённой реплики при сверке пересказа не запускает вторую отправку', async () => {
  const f = await fixture({
    startAt: recapAt,
    summaryIntervalMs: 999999999,
    documentFetch: vi.fn(),
    documentConverter: async () => ({ kind: 'unavailable' }),
    uploadDocument: async () => 'doc-314_88',
  });
  const receipt = f.holdReceipt((text) => text.startsWith('Начали обсуждение.'));
  try {
    await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
    const source = await appendSource(f, 'Обсуждали поездку', 0);
    f.db
      .prepare('INSERT OR REPLACE INTO connection_source_boundaries VALUES (?,?,0,?,0,0,0)')
      .run(chat, f.scope.generation, source.id);
    f.db
      .prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'confirmed',NULL)")
      .run(source.id, chat, f.scope.generation);
    const body = 'Начали обсуждение. ' + 'Уточнили дату встречи. '.repeat(150) + 'Закончили.';
    f.complete.mockResolvedValue({ ...answer, text: body });
    const id = f.submit(question);
    // При отказе до отправки не оставляем открытые часы и БД следующим проверкам.
    await vi.waitFor(
      () => expect(f.sends.some((s) => s.text.startsWith('Начали обсуждение.'))).toBe(true),
      { timeout: 3500 },
    );
    await receipt.entered;
    const current = lifecycleBackend(f.storage).current(chat);
    const job = f.db
      .prepare('SELECT job_id FROM recap_requests WHERE publishing=1')
      .pluck()
      .get() as number;
    const binding = documentRequestStore(f.storage, current, job).answerBinding()!;
    expect(binding.current()).toBe(true);
    f.db.prepare('UPDATE recap_requests SET publishing=0 WHERE job_id=?').run(job);
    expect(binding.current()).toBe(false);
    f.db.prepare('UPDATE recap_requests SET publishing=1 WHERE job_id=?').run(job);
    expect(binding.current()).toBe(true);
    f.db
      .prepare("UPDATE recap_recovery_sources SET outcome='deleted' WHERE message_id=?")
      .run(source.id);
    expect(binding.current()).toBe(false);
    receipt.release();
    await until(async () => {
      const trace = await f.storage.traces.last(current);
      expect(trace?.payload.publication.status).toMatch(/^(failed|unknown|suppressed)$/u);
    });
    const parts = f.sends.filter((row) => row.text !== 'собираю, минутку');
    expect(parts).toHaveLength(1);
    expect(parts[0]!.reply_message?.conversation_message_id).toBe(id);
    expect(parts[0]!.text).toMatch(/^Начали обсуждение\./u);
    expect(parts[0]!.text).not.toContain('Закончили.');
  } finally {
    receipt.release();
    await f.close();
  }
});

test.each([
  {
    text: 'Что обсуждали за последние 20 минут?',
    args: { minutes: 20 },
    from: '2026-11-30T15:14:38Z',
    to: '2026-11-30T15:34:38Z',
  },
  {
    text: 'Какие темы всплывали 27 ноября с 11:10 до 11:55?',
    args: { from: '2026-11-27T11:10:00+03:00', to: '2026-11-27T11:55:00+03:00' },
    from: '2026-11-27T08:10Z',
    to: '2026-11-27T08:55Z',
  },
  {
    text: 'О чём говорили с 26 ноября 23:40 до 29 ноября 09:15?',
    args: { from: '2026-11-26T23:40:00+03:00', to: '2026-11-29T09:15:00+03:00' },
    from: '2026-11-26T20:40Z',
    to: '2026-11-29T06:15Z',
  },
  {
    text: 'О чём говорили за всю доступную историю?',
    args: { all: true },
    from: '2026-11-25T23:45Z',
    to: '2026-11-30T15:34:38Z',
  },
])('доставляет запрошенный интервал с точностью до границ — $text', async (spec) => {
  const now = Date.UTC(2026, 10, 30, 15, 34, 38);
  const f = await clarificationFixture({ startAt: now, summaryIntervalMs: 999999999 });
  try {
    const left = Date.parse(spec.from),
      right = Date.parse(spec.to);
    const history: [string, number][] = [
      ['Начали обсуждение', left],
      ['Приняли решение', Math.floor((left + right) / 2)],
      ['Отменили решение', right - 1],
      ['За верхней границей', right],
    ];
    if (!('all' in spec.args)) history.push(['До начала', left - 1]);
    const delivered = await seedClockHistory(f, history);
    f.main.mockResolvedValue({
      kind: 'tool_calls',
      calls: [{ id: 'range', name: 'chat_recap', arguments: JSON.stringify(spec.args) }],
      usage: answer.usage,
      text: null,
    });
    const id = f.submit('[club314|Пенёк] ' + spec.text);
    await delivered(id, 'Начали обсуждение, Приняли решение, Отменили решение');
    const trace = await f.trace(id);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(trace.payload.tools?.map((x) => x.name)).toEqual(['chat_recap']);
    const summarySources = f.db
      .prepare(
        `SELECT m.text FROM chat_summary_sources x JOIN messages m ON m.id=x.message_id
      WHERE x.summary_id=(SELECT id FROM chat_summaries WHERE chat_id=? AND starts_at=? AND ends_at=? AND text=? ORDER BY id DESC LIMIT 1) ORDER BY m.timestamp,m.id`,
      )
      .pluck();
    expect(
      summarySources.all(chat, left, right, 'Начали обсуждение, Приняли решение, Отменили решение'),
    ).toEqual(['Начали обсуждение', 'Приняли решение', 'Отменили решение']);
  } finally {
    await f.close();
  }
});

test('вся доступная история в пустом чате даёт ответ без вызова модели сжатия', async () => {
  const f = await clarificationFixture();
  try {
    f.main.mockResolvedValue({
      kind: 'tool_calls',
      text: null,
      calls: [{ id: 'all', name: 'chat_recap', arguments: '{"all":true}' }],
      usage: answer.usage,
    });
    const id = f.submit('[club314|Пенёк] Какие темы были за всю историю?');
    expect((await f.trace(id)).payload.resultKind).toBe('complete');
    expect(f.sends.map((x) => x.text)).toEqual([
      'За этот период нет доступных содержательных сообщений.',
    ]);
    expect(f.complete).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});
