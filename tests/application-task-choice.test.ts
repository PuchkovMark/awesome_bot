import { expect, test, vi } from 'vitest';
import { fixture, answer, mention, peer } from './helpers/application-response-fixture';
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
test.each([peer, 41])(
  'план раньше основной модели и файла в чате %i',
  async (destination) => {
    const choice = vi.fn(async (_request: LlmRequest) => planned);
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
      const first = Promise.withResolvers<LlmResult>();
      f.complete
        .mockImplementationOnce(() => first.promise)
        .mockResolvedValueOnce({ ...answer, text: 'Стол номер 1' })
        .mockResolvedValueOnce({ ...answer, text: 'Все участники проверены' });
      const id = f.submit(mention + ' ' + tournament, 41, undefined, destination);
      try {
        await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce(), { timeout: 6500 });
        expect(f.sends[0]?.text).toContain('Расписание');
        expect(
          f.complete.mock.calls[0]![0].tools?.some((t) => t.name === 'create_file'),
        ).toBeFalsy();
        expect(upload).not.toHaveBeenCalled();
      } finally {
        first.resolve({ ...answer, text: 'Начало в 19 часов' });
      }
      const { payload } = await f.trace(id, 12000, destination);
      expect(payload.summary?.attempts).toBe(4);
      expect(payload.summary?.usage.input.knownTokens).toBe(4);
      expect(choice).toHaveBeenCalledOnce();
      expect(choice.mock.calls[0]![0].tools).toBeUndefined();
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

test.each([true, false])(
  'поправка во время проверки меняет только затронутые разделы, ответ на план — %s',
  async (onPlan) => {
    const choice = vi.fn(async (req: LlmRequest) =>
      JSON.parse(req.messages[0]!.text!).activePlan
        ? route({ mode: 'update', redo: [1, 3] })
        : route({ mode: 'plan', plan: { title: plan.title, stages: plan.stages } }),
    );
    const f = await fixture({
      modelContextTokens: 64000,
      taskChoiceClient: { complete: choice },
      limit: 20,
      maintainLease: true,
    });
    const check = Promise.withResolvers<LlmResult>();
    try {
      f.complete
        .mockResolvedValueOnce({ ...answer, text: 'Начало в 18 часов.' })
        .mockResolvedValueOnce({ ...answer, text: 'Сохранённая рассадка.' })
        .mockImplementationOnce(() => check.promise)
        .mockResolvedValueOnce({ ...answer, text: 'Начало в 19 часов.' })
        .mockResolvedValueOnce({ ...answer, text: 'Сверено время старта.' });
      const id = f.submit(mention + ' ' + tournament);
      await vi.waitFor(() => expect(f.complete).toHaveBeenCalledTimes(3), { timeout: 8000 });
      const first = f.sends.at(-1)!;
      f.submit(
        'Начнём на час позже, в 19.',
        41,
        f.message(onPlan ? first.conversation_message_id : id, peer),
        peer,
      );
      await vi.waitFor(
        () => expect(f.db.prepare('SELECT count(*) FROM long_task_edits').pluck().get()).toBe(1),
        { timeout: 3000 },
      );
      check.resolve({ ...answer, text: 'Старая сверка.' });
      await f.trace(id, 12000);
      const output = f.sends.at(-1)!.text;
      expect(output).toContain('Начало в 19 часов.');
      expect(output).toContain('Сохранённая рассадка.');
      expect(output).not.toContain('Старая сверка');
      expect(f.sends.some((m) => m.text?.includes('Начало в 18 часов.'))).toBe(false);
      expect(f.complete).toHaveBeenCalledTimes(5);
      expect(f.complete.mock.calls[3]![0].messages.at(-1)?.text).toContain('на час позже');
    } finally {
      check.resolve(answer);
      await f.close();
    }
  },
  26000,
);

test('сбой выбора не открывает генерацию, даже если в запросе указали инструмент', async () => {
  const f = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: { complete: async () => ({ ...answer, text: 'не JSON' }) },
  });
  try {
    const id = f.submit(mention + ' создай отчёт через create_file');
    await f.trace(id, 7000);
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
