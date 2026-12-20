import { call, calls, task, trial, result } from './helpers/delegation-fixture';
import { expect, test, vi } from 'vitest';
import { fixture, answer, mention, peer } from './helpers/application-response-fixture';
const plan = {
  title: 'Сравнение предложений',
  stages: ['Варианты', 'Проверка цен', 'Сумма', 'Вывод'],
};

test('после серверной ошибки без usage успешная попытка того же шага сохраняет раздел', async () => {
  const f = await fixture({ modelContextTokens: 64000, maintainLease: true });
  try {
    f.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        calls: [{ id: 'plan-retry', name: 'start_long_task', arguments: JSON.stringify(plan) }],
        text: null,
        usage: answer.usage,
      })
      .mockResolvedValueOnce({ kind: 'error', code: 'server', message: 'Ошибка' });
    for (const text of ['Первый раздел', 'Цена 301 рубль', 'Всего 602 рубля', 'Выбираем второе'])
      f.complete.mockResolvedValueOnce({ ...answer, text });
    const id = f.submit(mention + ' сравни варианты и составь отчёт');
    await f.trace(id, 10000);
    expect(f.sends).toHaveLength(2);
    expect(f.sends[1]?.text).toMatch(/Первый раздел[\s\S]*Выбираем второе/);
    expect(f.complete).toHaveBeenCalledTimes(6);
    expect(f.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    expect(
      f.db
        .prepare(
          "SELECT count(*) FROM token_budget_attempts WHERE purpose='direct' AND input_tokens IS NULL AND output_tokens IS NULL",
        )
        .pluck()
        .get(),
    ).toBe(1);
  } finally {
    await f.close();
  }
}, 15000);

test.each([peer, 41])(
  '/план до первого ответа модели, после публикации и по завершении в чате %i',
  async (destination) => {
    const f = await fixture({ modelContextTokens: 64000, limit: 16, maintainLease: true });
    const first = Promise.withResolvers<import('../src/llm/types').LlmResult>();
    const stage = Promise.withResolvers<import('../src/llm/types').LlmResult>();
    const ask = async (text: string, reply?: number, author = 41) => {
      const count = f.sends.length;
      f.submit(
        text,
        author,
        reply === undefined ? undefined : f.message(reply, destination),
        destination,
      );
      await vi.waitFor(() => expect(f.sends.length, text).toBe(count + 1), { timeout: 4000 });
      return f.sends.at(-1)!.text;
    };
    try {
      f.complete
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => stage.promise)
        .mockResolvedValueOnce({ ...answer, text: 'Итоговый расчёт.' });
      const request = f.submit(
        mention + ' Составь расписание турнира и сверь смету.',
        41,
        undefined,
        destination,
      );
      await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce(), { timeout: 6500 });
      const initial = f.complete.mock.calls[0]![0];
      expect(initial.system).toContain('сначала покажи план через start_long_task');
      expect(initial.system).not.toContain('Состояние работы автора');
      expect(await ask('/план')).toContain('Уже работаю');
      expect(await ask('/план', request)).toContain('Плана пока нет');
      if (destination === peer) {
        expect(await ask('/план', request, 42)).toContain('нет незавершённых');
      } else {
        expect(await ask('/новый-контекст Отпуск')).toContain('№2');
        expect(await ask('/план')).toContain('нет незавершённых');
        expect(await ask('/план', request)).toContain('нет незавершённых');
        expect(await ask('/контекст 1')).toContain('№1');
        expect(await ask('/план')).toContain('Уже работаю');
      }
      expect(f.complete).toHaveBeenCalledOnce();
      first.resolve(
        calls(call('start_long_task', 'start', { ...plan, stages: ['Расписание', 'Смета'] })),
      );
      await vi.waitFor(() => expect(f.complete).toHaveBeenCalledTimes(2), { timeout: 6500 });
      expect(f.complete.mock.calls[1]![0].system).not.toContain('сначала покажи план');
      expect(await ask('/план', f.sends.at(-1)!.conversation_message_id)).toContain('0 из 2');
      stage.resolve({ ...answer, text: 'Начало в 12 часов.' });
      expect((await f.trace(request, 8000, destination)).payload.publication.status).toBe(
        'delivered',
      );
      expect(await ask('/план')).toContain('нет незавершённых');
      expect(f.complete).toHaveBeenCalledTimes(3);
    } finally {
      first.resolve(answer);
      stage.resolve(answer);
      await f.close();
    }
  },
  30000,
);

test('при занятой беседе /план видит очередь автора и не подменяет чужую просьбу своей', async () => {
  const f = await fixture({ modelContextTokens: 64000, limit: 12 });
  const first = Promise.withResolvers<import('../src/llm/types').LlmResult>();
  try {
    f.complete.mockImplementationOnce(() => first.promise);
    const request = f.submit(mention + ' Подготовь отчёт', 41);
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce(), { timeout: 6500 });
    const queued = f.submit(mention + ' Сравни цены', 42);
    await f.journaled(queued);
    f.submit('/план', 42);
    await vi.waitFor(() => expect(f.sends.at(-1)?.text).toContain('в очереди'), { timeout: 4000 });
    f.submit('/план', 42, f.message(request));
    await vi.waitFor(() => expect(f.sends.at(-1)?.text).toContain('По этому сообщению'), {
      timeout: 4000,
    });
    expect(f.complete).toHaveBeenCalledOnce();
    first.resolve(answer);
    await f.trace(queued, 8000);
    expect(f.complete).toHaveBeenCalledTimes(2);
  } finally {
    first.resolve(answer);
    await f.close();
  }
}, 24000);
test('команда /план не ждёт модели, показывает только свою работу и не вызывает модель', async () => {
  const f = await fixture({ modelContextTokens: 64000 });
  const stage = Promise.withResolvers<import('../src/llm/types').LlmResult>();
  try {
    f.complete
      .mockResolvedValueOnce(
        calls(call('start_long_task', 'start', { ...plan, stages: ['Смета', 'Итог'] })),
      )
      .mockImplementationOnce(() => stage.promise)
      .mockResolvedValueOnce({ ...answer, text: 'Итоговый расчёт.' });
    const id = f.submit(mention + ' Подготовь расчёт в два этапа');
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledTimes(2), { timeout: 6500 });
    f.submit('/план', 41);
    await vi.waitFor(() => expect(f.sends.at(-1)?.text).toContain('0 из 2'), { timeout: 4000 });
    expect(f.sends.at(-1)?.text).not.toContain('Смета');
    f.submit('/план', 42);
    await vi.waitFor(() => expect(f.sends.at(-1)?.text).toContain('нет незавершённых'), {
      timeout: 4000,
    });
    expect(f.complete).toHaveBeenCalledTimes(2);
    stage.resolve({ ...answer, text: 'Сумма 455.' });
    expect((await f.trace(id, 8000)).payload.publication.status).toBe('delivered');
    expect(f.complete).toHaveBeenCalledTimes(3);
  } finally {
    stage.resolve(answer);
    await f.close();
  }
}, 24000);

test('две поправки в одном разделе меняют исходное расписание и сохраняют единственный заголовок', async () => {
  const f = await fixture({ modelContextTokens: 64000 });
  try {
    const edit = (id: string, before: string, after: string) =>
      call('correct_task_section', id, { number: 1, before, after });
    f.complete
      .mockResolvedValueOnce(
        calls(call('start_long_task', 'p', { title: 'Вечер', stages: ['Расписание', 'Рассадка'] })),
      )
      .mockResolvedValueOnce({ ...answer, text: 'Расписание\nСтол C — 4. Стол A — 5.' })
      .mockResolvedValueOnce(
        calls(edit('c', 'Стол C — 4', 'Стол C — 5'), edit('a', 'Стол A — 5', 'Стол A — 4')),
      )
      .mockResolvedValueOnce({ ...answer, text: 'Всего 9 мест.' });
    const id = f.submit(mention + ' Проверь программу и расстановку.');
    await f.trace(id, 10000);
    const final = f.sends.at(-1)?.text;
    expect(final).toContain('Стол C — 5. Стол A — 4.');
    expect(final?.split('Расписание')).toHaveLength(2);
    expect(f.sends).toHaveLength(2);
  } finally {
    await f.close();
  }
}, 17000);
test('по решению модели Пенёк показывает один план, уступает очередь и отвечает исходному автору', async () => {
  const f = await fixture({ modelContextTokens: 64000 });
  try {
    f.complete.mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [{ id: 'plan-1', name: 'start_long_task', arguments: JSON.stringify(plan) }],
      text: null,
      usage: answer.usage,
    });
    for (const text of ['Первое и второе', 'Цена 301 рубль', 'Всего 602 рубля', 'Выбираем второе'])
      f.complete.mockResolvedValueOnce({ ...answer, text });
    const id = f.submit(mention + ' сравни варианты и составь отчёт');
    await f.trace(id, 5000);
    expect(f.complete.mock.calls[0]![0].tools?.map((t) => t.name)).toContain('start_long_task');
    expect(f.sends.map((s) => s.text)).toEqual([
      expect.stringContaining('1. Варианты'),
      expect.stringMatching(/Первое и второе[\s\S]*Цена 301[\s\S]*602[\s\S]*Выбираем второе/),
    ]);
    expect(f.sends.map((s) => s.reply_message?.conversation_message_id)).toEqual([id, id]);
    expect(f.complete.mock.calls).toHaveLength(5);
    expect(f.db.prepare('SELECT count(*) FROM long_task_sections').pluck().get()).toBe(0);
    expect(f.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    expect(f.db.prepare('SELECT count(*) FROM request_quota_admissions').pluck().get()).toBe(1);
  } finally {
    await f.close();
  }
}, 12000);
test('два обрыва одного раздела не создают публикаций черновиков и не дублируют совпадающий текст', async () => {
  const f = await fixture({ model: 'deepseek-v4.1-flash', modelContextTokens: 1_000_000 });
  const usage = { input: 50, output: 4096 };
  try {
    f.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        calls: [
          {
            id: 'plan-2',
            name: 'start_long_task',
            arguments: JSON.stringify({ ...plan, stages: ['Смета', 'Решение'] }),
          },
        ],
        text: null,
        usage: answer.usage,
      })
      .mockResolvedValueOnce({ kind: 'incomplete', text: 'Ставка 15. Две маши', usage })
      .mockResolvedValueOnce({ kind: 'incomplete', text: 'Две машины. Цена доста', usage })
      .mockResolvedValueOnce({ ...answer, text: 'Цена доставки 30.' })
      .mockResolvedValueOnce({ ...answer, text: 'Итого тридцать.' });
    await f.trace(f.submit(mention + ' подготовь смету в два этапа'), 15000);
    expect(f.sends).toHaveLength(2);
    expect(f.sends[1]!.text).toContain('Ставка 15. Две машины. Цена доставки 30.');
    expect(f.sends[1]!.text).toContain('Итого тридцать.');
    expect(f.complete.mock.calls.map(([r]) => r.maxOutputTokens)).toEqual([
      384000, 384000, 384000, 384000, 384000,
    ]);
    expect(f.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
}, 25000);
test('при проверке исправление из середины черновика входит только в готовый результат', async () => {
  const f = await fixture({ modelContextTokens: 64000 });
  try {
    const section = 'Основания. Цена за сутки 300. Последние условия в приложении.';
    f.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        calls: [
          {
            id: 'plan-3',
            name: 'start_long_task',
            arguments: JSON.stringify({ ...plan, stages: ['Условия', 'Сверка'] }),
          },
        ],
        text: null,
        usage: answer.usage,
      })
      .mockResolvedValueOnce({ ...answer, text: section })
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        calls: [
          {
            id: 'edit',
            name: 'correct_task_section',
            arguments: JSON.stringify({ number: 1, before: 'сутки 300', after: 'сутки 350' }),
          },
        ],
        text: null,
        usage: answer.usage,
      })
      .mockResolvedValueOnce({ ...answer, text: 'Стоимость двух суток 700.' });
    await f.trace(f.submit(mention + ' сверь смету, поправка до 350 за сутки'), 10000);
    expect(f.sends).toHaveLength(2);
    expect(f.sends[0]!.text).not.toContain('Основания.');
    expect(f.sends[1]!.text).toContain('сутки 350');
    expect(f.sends[1]!.text).not.toContain('сутки 300');
    expect(f.sends[1]!.text).toContain('двух суток 700.');
  } finally {
    await f.close();
  }
}, 15000);
test('два помощника на всю работу, учитывается один выбор режима на все этапы', async () => {
  const app = await trial();
  const active = () =>
    app.db
      .prepare('SELECT branch_mask AS mask,allowed_steps AS allowed,steps FROM long_tasks')
      .get();
  const seen: unknown[] = [];
  try {
    app.main.mockResolvedValueOnce(calls(call('start_long_task', 'initial', plan)));
    for (const [i, stage] of plan.stages.entries()) {
      if (i < 2) app.main.mockResolvedValueOnce(calls(task('check' + i)));
      app.main.mockImplementationOnce(async (req) => {
        seen.push([active(), req.tools?.some((s) => s.name === 'delegate') ?? false]);
        return { ...answer, text: stage + ' проверены.' };
      });
    }
    app.helper
      .mockResolvedValueOnce(result('Первый вариант'))
      .mockResolvedValueOnce(result('Второй вариант'));
    const { payload } = await app.trace(
      app.submit(mention + ' сравни варианты и приведи проверенную сумму'),
      15000,
    );
    expect(app.helper).toHaveBeenCalledTimes(2);
    expect(payload.diagnostics?.delegation?.map((branch) => branch.state)).toEqual([
      'complete',
      'complete',
    ]);
    expect(payload.diagnostics?.calls.filter((c) => c.name === 'delegate')).toHaveLength(2);
    expect(payload.diagnostics?.attempts.map((a) => a.attempt)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // Выбор режима, семь основных вызовов, по одному у каждого помощника.
    expect(payload.summary?.attempts).toBe(10);
    expect(payload.summary?.usage).toMatchObject({
      input: { knownTokens: 67 },
      output: { knownTokens: 22 },
    });
    expect(JSON.stringify(payload.diagnostics)).not.toContain('Первый вариант');
    expect(seen).toHaveLength(4);
    expect(seen[0]).toMatchObject([{ mask: 1, allowed: 6, steps: 2 }, expect.any(Boolean)]);
    expect(seen[1]).toMatchObject([{ mask: 3, allowed: 6, steps: 5 }, expect.any(Boolean)]);
    expect(seen[2]).toMatchObject([{ mask: 3, allowed: 6, steps: 8 }, false]);
    expect(app.requests()).toBe(1);
    expect(app.sends).toHaveLength(2);
  } finally {
    await app.close();
  }
}, 20000);

test.each([
  [peer, 'return (21 - 19) * 60'],
  [41, 'return (21 - 19) * 60'],
  [peer, 'await callTool("history_search",{query:"время"});return (21 - 19) * 60'],
] as const)(
  'после finish этап сохраняет расчёт и план, а следующий снова может читать в чате %i — %s',
  async (destination, code) => {
    const f = await fixture({
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 1_000_000,
      toolMode: 'code',
      maintainLease: true,
    });
    try {
      const stages = ['Расписание', 'Проверка'];
      f.complete.mockResolvedValueOnce(
        calls(call('start_long_task', 'plan', { title: 'Вечер', stages })),
      );
      if (destination !== peer)
        f.complete.mockResolvedValueOnce(
          calls(call('find_tools', 'history', { query: 'history_search' })),
        );
      f.complete
        .mockResolvedValueOnce(calls(call('run_code', 'minutes', { code, finish: true })))
        .mockResolvedValueOnce({ ...answer, text: 'Доступно 120 минут.' })
        .mockResolvedValueOnce({ ...answer, text: 'Сумма длительностей совпала.' });
      const id = f.submit(mention + ' Расписание с 19 до 21 и сверка', 41, undefined, destination);
      await vi.waitFor(() => expect(f.complete).toHaveBeenCalled(), { timeout: 6500 });
      const trace = await f.trace(id, 13000, destination);
      expect(trace.payload.publication.status).toBe('delivered');
      const requests = f.complete.mock.calls.map(([r]) => r);
      const prior = requests.at(-2)!;
      expect(prior.messages.at(-1)).toMatchObject({ role: 'tool', callId: 'minutes', text: '120' });
      expect(prior.tools?.map((t) => t.name) ?? []).not.toContain('run_code');
      const step = (request: typeof prior) =>
        JSON.parse(request.messages.findLast((m) => m.role === 'user')!.text).taskData;
      expect(step(prior)).toMatchObject({ currentStage: 1, stages });
      expect(step(requests.at(-1)!)).toMatchObject({
        currentStage: 2,
        completed: [{ excerpt: 'Доступно 120 минут.' }],
      });
      expect(requests.at(-1)!.tools?.some((t) => t.name === 'run_code')).toBe(true);
      expect(f.sends).toHaveLength(2);
      expect(f.sends[1]!.text).toContain('Сумма длительностей совпала.');
    } finally {
      await f.close();
    }
  },
  20000,
);

test('этапы одного задания переживают 16 шагов и 32 попытки без повторного допуска', async () => {
  const app = await fixture({
    model: 'deepseek-v4.1-flash',
    modelContextTokens: 1_000_000,
    toolMode: 'code',
  });
  try {
    app.complete.mockResolvedValueOnce(calls(call('start_long_task', 'plan', plan)));
    for (const stage of plan.stages) {
      for (let i = 0; i < 8; i++)
        app.complete.mockResolvedValueOnce(
          calls(call('run_code', stage + i, { code: 'return ' + i })),
        );
      app.complete.mockResolvedValueOnce({ ...answer, text: stage + ' проверено.' });
    }
    await app.trace(app.submit(mention + ' сравни предложения по плану'), 30000);
    expect(app.complete).toHaveBeenCalledTimes(37);
    for (const stage of plan.stages) {
      const outputs = app.complete.mock.calls.flatMap(([request]) =>
        request.messages.filter((m) => m.role === 'tool' && m.callId.startsWith(stage)),
      );
      for (let i = 0; i < 8; i++)
        expect(outputs).toContainEqual({ role: 'tool', callId: stage + i, text: String(i) });
    }
    expect(app.sends).toHaveLength(2);
    expect(app.sends[1]?.text).toContain('Вывод проверено.');
    expect(app.db.prepare('SELECT count(*) FROM request_quota_admissions').pluck().get()).toBe(1);
    expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 35000);

test('после просмотра каталога можно составить план, отправка и допуск остаются однократными', async () => {
  const f = await fixture({ modelContextTokens: 64000 });
  try {
    f.complete
      .mockResolvedValueOnce(calls(call('find_tools', 'lookup', { query: 'read_document' })))
      .mockResolvedValueOnce(
        calls(
          call('start_long_task', 'choose', { title: 'Турнир', stages: ['Расписание', 'Финал'] }),
        ),
      )
      .mockResolvedValueOnce({ ...answer, text: 'Старт первого тура в 11 часов.' })
      .mockResolvedValueOnce({ ...answer, text: 'Финал в 15 часов.' });
    const id = f.submit(mention + ' Составь план турнира с расписанием и финалом');
    await f.trace(id, 12000);
    expect(f.complete.mock.calls[1]?.[0].tools?.map((t) => t.name)).toContain('start_long_task');
    expect(f.complete.mock.calls[2]?.[0].tools?.map((t) => t.name)).not.toContain(
      'start_long_task',
    );
    expect(f.sends.map((s) => s.text)).toEqual([
      expect.stringContaining('1. Расписание'),
      expect.stringMatching(/11 часов[\s\S]*15 часов/u),
    ]);
    expect(f.db.prepare('SELECT count(*) FROM request_quota_admissions').pluck().get()).toBe(1);
    expect(f.complete).toHaveBeenCalledTimes(4);
  } finally {
    await f.close();
  }
}, 20000);
test('после трёх ошибок в личке итог этапа сохраняет план и результат, следующий этап независим', async () => {
  const f = await fixture({ modelContextTokens: 64000, toolMode: 'code', maintainLease: true });
  try {
    const stages = ['Длительность', 'Проверка'];
    f.complete
      .mockResolvedValueOnce(calls(call('start_long_task', 'plan', { title: 'Вечер', stages })))
      .mockResolvedValueOnce(calls(call('find_tools', 'history', { query: 'history_search' })))
      .mockResolvedValueOnce(calls(call('run_code', 'saved', { code: 'return (21-19)*60' })));
    for (let i = 0; i < 3; i++)
      f.complete.mockResolvedValueOnce(
        calls(call('run_code', 'e' + i, { code: 'throw Error(' + i + ')' })),
      );
    f.complete
      .mockResolvedValueOnce({ ...answer, text: 'Длительность 120 минут.' })
      .mockResolvedValueOnce({ ...answer, text: 'Дополнительные условия проверить не удалось.' });
    const id = f.submit('Посчитай с 19 до 21 и проверь допусловия', 41, undefined, 41);
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalled(), { timeout: 6500 });
    expect((await f.trace(id, 15000, 41)).payload.publication.status).toBe('delivered');
    const requests = f.complete.mock.calls.map(([r]) => r);
    expect(requests).toHaveLength(8);
    expect(requests[5]!.system).toContain('Смени способ');
    const final = requests[6]!;
    expect(final.tools).toBeUndefined();
    expect(final.messages).toContainEqual({ role: 'tool', callId: 'saved', text: '120' });
    expect(
      JSON.parse(final.messages.findLast((m) => m.role === 'user')!.text).taskData,
    ).toMatchObject({ currentStage: 1, stages });
    expect(requests[7]!.tools?.some((t) => t.name === 'run_code')).toBe(true);
    expect(requests[7]!.system).not.toContain('Смени способ');
    expect(f.sends).toHaveLength(2);
    expect(f.sends[1]!.text).toContain('Длительность 120 минут.');
  } finally {
    await f.close();
  }
}, 24000);
