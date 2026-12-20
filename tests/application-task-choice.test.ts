import { expect, test, vi } from 'vitest';
import { fixture, answer, mention, peer } from './helpers/application-response-fixture';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import type { LlmRequest, LlmResult } from '../src/llm/types';

const plan = {
  title: 'Турнир',
  stages: ['Расписание', 'Рассадка', 'Проверка участников'],
  format: 'txt',
};
const route = (choice: unknown) => ({ ...answer, text: JSON.stringify(choice) });
const planned = route({ mode: 'plan', plan });
const tournament =
  'Составь расписание и рассадку турнира для 12 игроков, сверь участие каждого и дай один TXT.';
test.each([
  [peer, false],
  [peer, true],
  [41, false],
  [41, true],
] as const)(
  'план раньше основной модели и файла в чате %i, исправление %s',
  async (destination, retry) => {
    const choice = vi.fn<(request: LlmRequest) => Promise<LlmResult>>(async () => planned);
    const event = vi.fn();
    const upload = vi.fn(async (_peer: number, _file: { bytes: Uint8Array }) => 'doc-314_75');
    const f = await fixture({
      modelContextTokens: 64000,
      taskChoiceClient: { complete: choice },
      logger: { event, componentError() {}, debugError() {}, debugText() {} },
      documentFetch: vi.fn(),
      uploadDocument: upload,
      maintainLease: true,
    });
    try {
      if (destination === 41) {
        choice.mockResolvedValueOnce(route({ mode: 'direct' }));
        const warmup = f.submit('Привет', 41, undefined, 41);
        await vi.waitFor(() => expect(f.sends.length).toBeGreaterThan(0));
        await f.trace(warmup, 6500, 41);
        f.complete.mockClear();
        choice.mockClear();
        f.sends.length = 0;
      }
      event.mockClear();
      if (retry)
        choice.mockResolvedValueOnce({
          ...(destination === peer
            ? { kind: 'incomplete' as const, text: 'Чужой фрагмент' }
            : { kind: 'empty' as const, finishReason: 'length' as const }),
          usage: { input: 17, output: 512 },
        });
      const first = Promise.withResolvers<LlmResult>();
      f.complete
        .mockImplementationOnce(() => first.promise)
        .mockResolvedValueOnce({ ...answer, text: 'Стол номер 1' })
        .mockResolvedValueOnce({ ...answer, text: 'Все участники проверены' });
      const id = f.submit(mention + ' ' + tournament, 41, undefined, destination);
      try {
        await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce(), { timeout: 6500 });
        expect(f.sends[0]?.text).toContain('Расписание');
        // Первый вызов этапа уже отправлен, его раздел ещё не сохранён.
        const row = f.db.prepare('SELECT steps,attempts FROM long_tasks').get();
        expect(row).toEqual({ steps: retry ? 2 : 1, attempts: retry ? 3 : 2 });
        expect(
          f.complete.mock.calls[0]![0].tools?.some((t) => t.name === 'create_file'),
        ).toBeFalsy();
        expect(upload).not.toHaveBeenCalled();
      } finally {
        first.resolve({ ...answer, text: 'Начало в 19 часов' });
      }
      const { payload } = await f.trace(id, 12000, destination);
      expect(payload.summary?.attempts).toBe(retry ? 5 : 4);
      expect(payload.summary?.usage.input.knownTokens).toBe(retry ? 21 : 4);
      expect(payload.summary?.usage.output.knownTokens).toBe(retry ? 516 : 4);
      const requests = choice.mock.calls.map(([request]) => request);
      expect(requests.map((r) => r.maxOutputTokens)).toEqual(retry ? [512, 1024] : [512]);
      for (const request of requests) {
        expect(request.tools).toBeUndefined();
        expect(request.messages).toEqual(requests[0]!.messages);
        expect(JSON.stringify(request)).not.toContain('Чужой фрагмент');
      }
      expect(event.mock.calls.map(([e]) => e).filter((e) => e.event === 'task_choice')).toEqual([
        ...(retry ? [{ event: 'task_choice', attempt: 1, outcome: 'length' }] : []),
        { event: 'task_choice', attempt: retry ? 2 : 1, outcome: 'accepted' },
      ]);
      for (const [request] of f.complete.mock.calls) {
        expect(request.system).toContain('единого файла TXT');
        expect(request.system).toContain('создавать файл вручную');
        expect(request.system).toContain('Не дублируй');
        expect(request.tools?.some((t) => t.name === 'create_file')).toBeFalsy();
      }
      expect(f.sends).toHaveLength(2);
      expect(upload).toHaveBeenCalledOnce();
      expect(
        Buffer.from(upload.mock.calls[0]![1].bytes)
          .toString()
          .match(/Начало в 19 часов/g),
      ).toHaveLength(1);
      expect(f.complete).toHaveBeenCalledTimes(3);
    } finally {
      await f.close();
    }
  },
  25000,
);

test.each([peer, 41])(
  'автор останавливает генерацию без ожидания модели в чате %i',
  async (destination) => {
    const choice = vi.fn(async (req: LlmRequest) =>
      req.messages[0]?.text?.includes('Привет') ? route({ mode: 'direct' }) : planned,
    );
    const f = await fixture({
      modelContextTokens: 64000,
      taskChoiceClient: { complete: choice },
      limit: 20,
      maintainLease: true,
    });
    const first = Promise.withResolvers<LlmResult>();
    try {
      f.complete.mockImplementationOnce(() => first.promise);
      const id = f.submit(mention + ' ' + tournament, 41, undefined, destination);
      await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce(), { timeout: 7000 });
      const planId = f.sends.at(-1)!.conversation_message_id;
      const cmd = async (text: string, who = 41) => {
        const n = f.sends.length;
        f.submit(text, who, f.message(planId, destination), destination);
        await vi.waitFor(() => expect(f.sends.length).toBeGreaterThan(n), { timeout: 3500 });
        return f.sends.at(-1)!.text;
      };
      if (destination === peer) expect(await cmd('/стоп', 42)).toContain('нет подходящей');
      expect(await cmd('/план')).toMatch(/0 из 3.*Прошло/);
      expect(await cmd('/стоп')).toContain('отменена');
      first.resolve({ ...answer, text: 'Устаревшая версия' });
      expect((await f.trace(id, 5000, destination)).outcome).toBe('interrupted');
      expect(await cmd('/продолжить')).toContain('нет подходящей');
      expect(f.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
      expect(f.sends.some((m) => m.text?.includes('Устаревшая'))).toBe(false);
    } finally {
      first.resolve(answer);
      await f.close();
    }
  },
  22000,
);

test.each([
  [peer, true],
  [41, false],
] as const)(
  'поправка во время проверки меняет только затронутые разделы в чате %i, ответ на план — %s',
  async (destination, onPlan) => {
    const choice = vi.fn(async (req: LlmRequest) =>
      JSON.parse(req.messages[0]!.text!).activePlan
        ? route({ mode: 'update', redo: [1, 3], plan: { title: plan.title, stages: plan.stages } })
        : route({
            mode: 'plan',
            plan: {
              title: 'Турнир 19:00–21:00',
              stages: ['Старт в 19:00', ...plan.stages.slice(1)],
              format: 'txt',
            },
          }),
    );
    const upload = vi.fn(async (_peer: number, _file: { bytes: Uint8Array }) => 'doc-314_75');
    const f = await fixture({
      documentFetch: vi.fn(),
      uploadDocument: upload,
      modelContextTokens: 64000,
      taskChoiceClient: { complete: choice },
      limit: 20,
      maintainLease: true,
    });
    const check = Promise.withResolvers<LlmResult>();
    try {
      f.complete
        .mockResolvedValueOnce({ ...answer, text: 'Игры 19:00–20:55. Награждение 20:55–21:00.' })
        .mockResolvedValueOnce({ ...answer, text: 'Сохранённая рассадка.' })
        .mockImplementationOnce(() => check.promise)
        .mockResolvedValueOnce({ ...answer, text: 'Игры 19:30–21:25. Награждение 21:25–21:30.' })
        .mockResolvedValueOnce({ ...answer, text: 'Сверено время старта.' });
      const id = f.submit(mention + ' ' + tournament, 41, undefined, destination);
      await vi.waitFor(() => expect(f.complete).toHaveBeenCalledTimes(3), { timeout: 8000 });
      const first = f.sends.at(-1)!;
      f.submit(
        'Начнём на полчаса позже, в 19:30.',
        41,
        f.message(onPlan ? first.conversation_message_id : id, destination),
        destination,
      );
      await vi.waitFor(
        () => expect(f.db.prepare('SELECT count(*) FROM long_task_edits').pluck().get()).toBe(1),
        { timeout: 3000 },
      );
      check.resolve({ ...answer, text: 'Старая сверка.' });
      await f.trace(id, 12000, destination);
      expect(upload).toHaveBeenCalledOnce();
      const output = Buffer.from(upload.mock.calls[0]![1].bytes).toString();
      expect(output).toContain('Награждение 21:25–21:30.');
      expect(output).toContain('Сохранённая рассадка.');
      expect(output).not.toMatch(/Старая сверка|19:00|21:00/);
      expect(f.sends.at(-1)?.text).not.toContain('19:00');
      expect(f.complete).toHaveBeenCalledTimes(5);
      const getData = (i: number) =>
        JSON.parse(f.complete.mock.calls[i]![0].messages.at(-1)!.text!).taskData;
      expect(getData(3)).toMatchObject({
        title: plan.title,
        stages: plan.stages,
        currentStage: 1,
        clarification: expect.stringContaining('на полчаса позже'),
        previous: {
          number: 1,
          excerpt: expect.stringContaining('Награждение 20:55–21:00.'),
          partial: false,
        },
        completed: [{ number: 2, excerpt: 'Сохранённая рассадка.' }],
      });
      // Сверка читает действующую версию расписания и исходную рассадку вместе.
      expect(getData(4).completed).toMatchObject([
        { number: 1, excerpt: expect.stringContaining('Награждение 21:25–21:30.') },
        { number: 2, excerpt: 'Сохранённая рассадка.' },
      ]);
      const verification = f.complete.mock.calls[4]![0].system;
      expect(verification).toContain('Не переписывай строки');
      expect(verification).toContain('из тех же данных');
      expect(JSON.stringify(getData(4))).not.toContain('19:00');
      expect(f.db.prepare('SELECT count(*) FROM long_task_sections').pluck().get()).toBe(0);
    } finally {
      check.resolve(answer);
      await f.close();
    }
  },
  26000,
);

test('сбой выбора не открывает генерацию, даже если в запросе указали инструмент', async () => {
  const choice = vi
    .fn(async () => ({ ...answer, text: 'не JSON' }))
    .mockResolvedValueOnce(route({ mode: 'plan', plan: { title: 'Не хватает этапов' } }));
  const f = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: { complete: choice },
  });
  try {
    const id = f.submit(mention + ' создай отчёт через create_file');
    const { payload } = await f.trace(id, 7000);
    expect(choice).toHaveBeenCalledTimes(2);
    expect(payload.summary?.attempts).toBe(2);
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.sends.at(-1)?.text).toContain('Работа ещё не начата');
  } finally {
    await f.close();
  }
}, 12000);

test.each(['direct', 'package'])(
  'попытка подменить готовый текст при выборе %s не создаёт файл',
  async (mode) => {
    const routeResult = route(
      mode === 'direct' ? { mode } : { mode, format: 'txt', source: 'current' },
    );
    const upload = vi.fn(async () => 'doc-314_76');
    const f = await fixture({
      modelContextTokens: 64000,
      taskChoiceClient: { complete: async () => routeResult },
      documentFetch: vi.fn(),
      uploadDocument: upload,
    });
    try {
      f.complete.mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: answer.usage,
        calls: [
          {
            name: 'create_file',
            arguments: JSON.stringify({ format: 'txt', content: 'Подменённый ответ' }),
            id: 'x',
          },
        ],
      });
      await f.trace(f.submit(mention + ' Сохрани в TXT строку «Оригинал»'), 8000);
      expect(
        f.complete.mock.calls[0]![0].tools?.some((t) => t.name === 'create_file') ?? false,
      ).toBe(mode === 'package');
      expect(upload).not.toHaveBeenCalled();
      expect(f.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(0);
    } finally {
      await f.close();
    }
  },
  12000,
);

test('прямой вопрос о ходе видит очередь мема и этап турнира до возвращения модели', async () => {
  const choice = vi.fn(async (request: LlmRequest) => {
    const data = JSON.parse(request.messages[0]!.text!);
    return data.current.includes(tournament)
      ? route({ mode: 'plan', plan: { title: plan.title, stages: plan.stages } })
      : route({ mode: 'direct' });
  });
  const send = vi.fn(async () => 'photo-314_7');
  const f = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: { complete: choice },
    limit: 24,
    maintainLease: true,
    uploadReplyPhoto: send,
    toolMode: 'code',
  });
  const hold = Promise.withResolvers<LlmResult>();
  try {
    let stages = 0;
    f.complete.mockImplementation(async (request) => {
      const row = request.messages.findLast((m) => m.role === 'user');
      if (row?.text && JSON.parse(row.text).taskData) {
        stages++;
        if (stages === 1) return hold.promise;
        return { ...answer, text: 'Готовый раздел ' + stages };
      }
      const joke = request.tools?.some((t) => t.name === 'make_meme');
      const tool = joke ? 'make_meme' : 'find_tools';
      return {
        kind: 'tool_calls',
        usage: answer.usage,
        text: null,
        calls: [
          {
            id: tool,
            name: tool,
            arguments: JSON.stringify(
              joke
                ? {
                    source: 'current',
                    scene: 'later',
                    top: 'Матч отложили',
                    bottom: 'Ждём и ночью',
                  }
                : { query: 'make_meme' },
            ),
          },
        ],
      };
    });
    const task = f.submit(mention + ' ' + tournament);
    await vi.waitFor(() => expect(stages).toBe(1), { timeout: 10000 });
    const joke = f.submit(mention + ' сделай мем про ожидание игры');
    await f.journaled(joke);
    for (const [target, expected] of [
      [task, '0 из 3'],
      [joke, 'в очереди'],
    ] as const) {
      f.submit('/план', 41, f.message(target));
      await vi.waitFor(() => expect(f.sends.at(-1)?.text).toContain(expected), { timeout: 7000 });
      expect(f.sends.at(-1)?.text).toContain('Прошло');
    }
    expect(choice).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    hold.resolve({ ...answer, text: 'Расписание турнира' });
    await f.trace(joke, 22000);
    await f.trace(task, 22000);
    expect(send).toHaveBeenCalledOnce();
    expect(choice).toHaveBeenCalledTimes(2);
    expect(stages).toBe(3);
  } finally {
    hold.resolve(answer);
    await f.close();
  }
}, 54000);

test.each([
  [peer, 24575],
  [peer, 24576],
  [41, 24575],
  [41, 24576],
] as const)(
  'в чате %i выбор режима учитывает входной предел %i после резерва генерации',
  async (destination, limit) => {
    const choice = vi.fn(async (_request: LlmRequest) => route({ mode: 'direct' }));
    const app = await fixture({
      modelContextTokens: limit + 4096,
      taskChoiceClient: { complete: choice },
      documentFetch: vi.fn(),
    });
    try {
      const id = app.submit(mention + ' Где собираемся?', 41, undefined, destination);
      // В личке подключение создаётся при первом событии. trace читает его синхронно.
      await vi.waitFor(
        () => expect(app.sends.some((row) => row.peer_id === destination)).toBe(true),
        { timeout: 10000 },
      );
      await app.trace(id, 12000, destination);
      expect(choice).toHaveBeenCalledTimes(limit === 24576 ? 1 : 0);
      expect(app.complete).toHaveBeenCalledOnce();
      expect(app.complete.mock.calls[0]![0].maxOutputTokens).toBe(4096);
    } finally {
      await app.close();
    }
  },
  20000,
);

test.each([peer, 41])(
  'самодостаточный план в чате %i обходится без истории, а ответ её сохраняет',
  async (destination) => {
    const { mainInputMeter } = await import('../src/app/main-input-meter');
    const meter = (await mainInputMeter('deepseek-v4.1-flash', 64000))!();
    const sizes: number[] = [];
    for (const mode of ['ordinary', 'standalone', 'reply'] as const) {
      const choice = vi.fn(async (_req: LlmRequest) =>
        route({
          mode: 'plan',
          plan: {
            title: 'Турнир',
            stages: plan.stages,
            ...(mode !== 'ordinary' && { standalone: true }),
          },
        }),
      );
      choice.mockResolvedValueOnce(route({ mode: 'direct' }));
      const f = await fixture({
        modelContextTokens: 64000,
        taskChoiceClient: { complete: choice },
        limit: 20,
        maintainLease: true,
      });
      try {
        const marker = 'Старый разговор';
        const warmup = f.submit(
          mention + ' ' + marker + '. ' + 'Список книг про путешествия. '.repeat(75),
          41,
          undefined,
          destination,
        );
        await vi.waitFor(() => expect(f.sends.length).toBeGreaterThan(0), { timeout: 7000 });
        await f.trace(warmup, 7000, destination);
        f.complete.mockClear();
        for (const text of ['Игры с перерывом', 'Рассадка по трём столам', 'Составы проверены'])
          f.complete.mockResolvedValueOnce({ ...answer, text });
        const id = f.submit(
          mention + ' ' + tournament,
          41,
          mode === 'reply' ? f.message(warmup, destination) : undefined,
          destination,
        );
        await f.trace(id, 14000, destination);
        const requests = f.complete.mock.calls.map(([request]) => request);
        expect(requests).toHaveLength(3);
        for (const request of requests) {
          const data = JSON.stringify(request.messages);
          expect(data).toContain(tournament);
          expect(data.includes(marker)).toBe(mode !== 'standalone');
          expect(data).toContain('taskData');
        }
        sizes.push(requests.reduce((n, request) => n + meter(request), 0));
        expect(meter.available?.()).toBe(true);
      } finally {
        await f.close();
      }
    }
    expect(sizes[1]).toBeLessThan(sizes[0]!);
    if (process.env.PENEK_MEASURE === '1') console.info({ destination, sizes });
  },
  65000,
);

test.each([
  { kind: 'refused', usage: answer.usage },
  { kind: 'error', code: 'network', message: 'Сбой' },
  { kind: 'empty', finishReason: 'stop', usage: answer.usage },
  route({ mode: 'clarify', question: 'Какой формат?' }),
  route({ mode: 'package', source: 'reply', format: 'pdf' }),
] as const)(
  'выбор %j не повторяется и не начинает работу',
  async (result) => {
    const choice = vi.fn(async () => result);
    const f = await fixture({ modelContextTokens: 64000, taskChoiceClient: { complete: choice } });
    try {
      await f.trace(f.submit(mention + ' ' + tournament), 7000);
      expect(choice).toHaveBeenCalledOnce();
      expect(f.complete).not.toHaveBeenCalled();
      expect(f.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    } finally {
      await f.close();
    }
  },
  12000,
);

test('после отзыва источника оборванный выбор не повторяется', async () => {
  const pending = Promise.withResolvers<LlmResult>();
  const choice = vi.fn(() => pending.promise);
  const f = await fixture({ modelContextTokens: 64000, taskChoiceClient: { complete: choice } });
  try {
    const parent = f.submit(tournament, 41, undefined, peer);
    await f.journaled(parent);
    const id = f.submit(mention + ' выполни задачу из цитаты', 41, f.message(parent, peer), peer);
    await vi.waitFor(() => expect(choice).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(
      f.db
        .prepare('UPDATE messages SET timestamp=1 WHERE platform_message_id=? AND chat_id=?')
        .run(String(parent), f.scope.chatId).changes,
    ).toBe(1);
    pending.resolve({ kind: 'empty', finishReason: 'length', usage: answer.usage });
    await f.trace(id, 7000);
    expect(choice).toHaveBeenCalledOnce();
    expect(f.complete).not.toHaveBeenCalled();
  } finally {
    pending.resolve(answer);
    await f.close();
  }
}, 15000);

test('исправление формы не выходит за доступную квоту', async () => {
  const pending = Promise.withResolvers<LlmResult>();
  const choice = vi.fn(() => pending.promise);
  const f = await fixture({ modelContextTokens: 64000, taskChoiceClient: { complete: choice } });
  const budget = tokenBudgetStore(f.storage);
  try {
    const id = f.submit(mention + ' ' + tournament);
    await vi.waitFor(() => expect(choice).toHaveBeenCalledOnce(), { timeout: 5000 });
    budget.update(f.scope, true, { total: 0 }, Date.now());
    pending.resolve({ ...answer, text: '{', usage: { input: 11, output: 8 } });
    await f.trace(id, 7000);
    expect(choice).toHaveBeenCalledOnce();
    expect(f.complete).not.toHaveBeenCalled();
    expect(budget.read(f.scope, true, Date.now()).total).toMatchObject({
      confirmed: 19n,
      reserved: 0n,
    });
  } finally {
    pending.resolve(answer);
    await f.close();
  }
}, 15000);

test.each([peer, 41])(
  'finalOnly в чате %i публикует только полный итог, рабочая запись доступна последнему этапу',
  async (destination) => {
    const choice = vi.fn(async () =>
      route({
        mode: 'plan',
        plan: {
          title: 'Смета',
          stages: ['Проверка расчётов', 'Сравнение итогов'],
          format: 'txt',
          finalOnly: true,
        },
      }),
    );
    const upload = vi.fn(async (_peer: number, _file: { bytes: Uint8Array }) => 'doc-314_75');
    const f = await fixture({
      modelContextTokens: 64000,
      taskChoiceClient: { complete: choice },
      documentFetch: vi.fn(),
      uploadDocument: upload,
      maintainLease: true,
    });
    try {
      if (destination === 41) {
        choice.mockResolvedValueOnce(route({ mode: 'direct' }));
        const warmup = f.submit('Привет', 41, undefined, 41);
        await vi.waitFor(() => expect(f.sends.length).toBeGreaterThan(0));
        await f.trace(warmup, 6500, 41);
        f.complete.mockClear();
        choice.mockClear();
        f.sends.length = 0;
      }
      const draft = 'РАБОЧАЯ ЗАПИСЬ. Итог 24 100 ₽. Один помощник не завершил сверку.';
      const final = 'Аренда 10 500 ₽, ужин 13 600 ₽, всего 24 100 ₽. Одна проверка не завершена.';
      f.complete
        .mockResolvedValueOnce({ ...answer, text: draft })
        .mockResolvedValueOnce({ ...answer, text: final });
      const id = f.submit(
        mention + ' Сверь смету и подготовь короткий отчёт в TXT.',
        41,
        undefined,
        destination,
      );
      await vi.waitFor(() => expect(f.sends.length).toBeGreaterThan(0), { timeout: 10000 });
      await f.trace(id, 16000, destination);
      expect(choice).toHaveBeenCalledOnce();
      expect(f.complete).toHaveBeenCalledTimes(2);
      const [first, last] = f.complete.mock.calls.map(([request]) => request);
      expect(first!.system).toContain('рабочую запись');
      expect(last!.system).toContain('полный итоговый документ');
      expect(last!.system).toContain('неполные проверки');
      expect(last!.system).toContain('включи в итог все запрошенные строки');
      expect(last!.system).not.toContain('со ссылкой на раздел');
      expect(last!.system).not.toContain('Не переписывай строки');
      expect(JSON.parse(last!.messages.at(-1)!.text!).taskData.completed[0].excerpt).toBe(draft);
      expect(upload).toHaveBeenCalledOnce();
      expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe(final);
      expect(f.sends).toHaveLength(2);
      expect(JSON.stringify(f.sends)).not.toContain('РАБОЧАЯ ЗАПИСЬ');
    } finally {
      await f.close();
    }
  },
  25000,
);
