import { expect, test, vi } from 'vitest';
import { answer, fixture, mention, peer } from './helpers/application-response-fixture';
import type { LlmRequest, LlmResult } from '../src/llm/types';

const plan = { title: 'Турнир', stages: ['Столы', 'Время'] };
const route = (data: unknown) => ({ ...answer, text: JSON.stringify(data) });
const control = (action: string) => ({ mode: 'control', action });
const wait = { timeout: 12500 };

test.each([peer, 41])(
  'долгий этап, остановка, ответ на подтверждение и поздний результат в %i',
  async (destination) => {
    const delayed = Promise.withResolvers<LlmResult>();
    const choice = vi.fn(async (req: LlmRequest) => {
      const { current } = JSON.parse(req.messages[0]!.text!);
      if (current.includes('передышку')) return route(control('pause'));
      if (current.includes('Погнали')) return route(control('resume'));
      return route({ mode: 'plan', plan });
    });
    const app = await fixture({
      modelContextTokens: 64000,
      taskChoiceClient: { complete: choice },
      limit: 30,
      maintainLease: true,
    });
    try {
      app.complete
        .mockImplementationOnce(() => delayed.promise)
        .mockResolvedValueOnce({ ...answer, text: 'Стол 1' })
        .mockResolvedValueOnce({ ...answer, text: 'С 19:30 до 21:30' });
      const id = app.submit(
        mention + ' Сделай турнир и проверь время.',
        41,
        undefined,
        destination,
      );
      await vi.waitFor(() => expect(app.complete).toHaveBeenCalledOnce(), wait);
      const onPlan = app.message(app.sends[0]!.conversation_message_id, destination);
      app.submit('Давай возьмём передышку', 41, onPlan, destination);
      await vi.waitFor(() => expect(app.sends.at(-1)?.text).toMatch(/пауз/i), wait);
      const paused = app.sends.at(-1)!;
      expect(app.db.prepare('SELECT count(*) FROM author_work_pauses').pluck().get()).toBe(1);
      delayed.resolve({ ...answer, text: 'Устаревшая версия' });
      app.submit(
        'Погнали дальше',
        41,
        app.message(paused.conversation_message_id, destination),
        destination,
      );
      await vi.waitFor(
        () => expect(app.sends.some((s) => s.text?.includes('21:30'))).toBe(true),
        wait,
      );
      await app.trace(id, 10000, destination);
      expect(app.sends.filter((s) => s.text?.includes('21:30'))).toHaveLength(1);
      expect(app.sends.some((s) => s.text?.includes('Устаревшая версия'))).toBe(false);
      expect(app.db.prepare('SELECT count(*) FROM author_work_pauses').pluck().get()).toBe(0);
    } finally {
      delayed.resolve(answer);
      await app.close();
    }
  },
  50000,
);

test('поправка пришла до подтверждения паузы, начатая сверка больше не годится', async () => {
  const interrupted = Promise.withResolvers<LlmResult>();
  const pause = Promise.withResolvers<void>();
  const choice = vi.fn(async (request: LlmRequest) => {
    const { current } = JSON.parse(request.messages[0]!.text!);
    if (current.includes('погоди')) {
      await pause.promise;
      return route(control('pause'));
    }
    if (current.includes('19:30')) return route({ mode: 'update', redo: [2], plan });
    return route({ mode: 'plan', plan });
  });
  const app = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: { complete: choice },
    limit: 25,
    maintainLease: true,
  });
  try {
    app.complete
      .mockResolvedValueOnce({ ...answer, text: 'Сохранённая рассадка.' })
      .mockImplementationOnce(() => interrupted.promise)
      .mockResolvedValueOnce({ ...answer, text: 'Игра с 19:30 до 21:30.' });
    const id = app.submit(mention + ' Организуй турнир с семи до девяти.');
    await vi.waitFor(() => expect(app.complete).toHaveBeenCalledTimes(2), wait);
    const first = app.message(app.sends[0]!.conversation_message_id);
    app.submit('Секундочку, погоди', 41, first);
    await vi.waitFor(() => expect(choice).toHaveBeenCalledTimes(2), wait);
    const edit = app.submit('Начнём в 19:30', 41, first);
    await app.journaled(edit);
    expect(app.db.prepare('SELECT COUNT(*) FROM author_work_checks').pluck().get()).toBe(2);
    pause.resolve();
    await vi.waitFor(
      () => expect(app.sends.some((s) => s.text?.includes('паузу'))).toBe(true),
      wait,
    );
    interrupted.resolve({ ...answer, text: 'Устаревшее время 19:00.' });
    await app.trace(id, 18000);
    expect(app.sends.filter((s) => s.text?.includes('Сохранённая рассадка.'))).toHaveLength(1);
    expect(app.sends.at(-1)?.text).toContain('19:30 до 21:30');
    expect(app.sends.some((s) => s.text?.includes('Устаревшее время'))).toBe(false);
    expect(app.complete).toHaveBeenCalledTimes(3);
  } finally {
    pause.resolve();
    interrupted.resolve(answer);
    await app.close();
  }
}, 50000);

test('пауза, одно напоминание, отказ нового задания и замена после приёма', async () => {
  const delayed = Promise.withResolvers<LlmResult>();
  const client = {
    complete: async (request: LlmRequest) => {
      const { current } = JSON.parse(request.messages[0]!.text!);
      if (current.includes('отложим')) return route(control('pause'));
      if (current.includes('новую смету'))
        return route({ mode: 'clarify', question: 'Какие позиции нужно учесть?' });
      if (current.includes('напиши')) return route(control('new'));
      return route(current.includes('турнир') ? { mode: 'plan', plan } : { mode: 'direct' });
    },
  };
  const app = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: client,
    limit: 25,
    maintainLease: true,
  });
  const say = async (text: string) => {
    const id = app.submit(text, 41, undefined, 41);
    await app.trace(id, 15000, 41);
    return app.sends.at(-1)?.text;
  };
  const until = () => app.db.prepare('SELECT until_at FROM author_work_pauses').pluck().get();
  try {
    app.complete
      .mockImplementationOnce(() => delayed.promise)
      .mockResolvedValue({ ...answer, text: 'Рад встрече!' });
    app.submit('Спланируй турнир', 41, undefined, 41);
    await vi.waitFor(() => expect(app.complete).toHaveBeenCalledOnce(), wait);
    expect(await say('Давай пока отложим')).toContain('паузу');
    delayed.resolve(answer);
    const expiry = until();
    expect(expiry).toBeGreaterThan(Date.now());
    expect(await say('Как дела?')).toContain('на паузе');
    expect(await say('Привет ещё раз')).not.toContain('на паузе');
    expect(await say('А новую смету?')).toContain('позиции');
    expect(until()).toBe(expiry);
    await say('Теперь напиши четверостишие про море');
    expect(until()).toBeUndefined();
    expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
  } finally {
    delayed.resolve(answer);
    await app.close();
  }
}, 60000);

test('прежняя запись с дробью не меняет работу, досрочная выдача ждёт выбора автора', async () => {
  const delayed = Promise.withResolvers<LlmResult>();
  const client = {
    complete: async (request: LlmRequest) => {
      const { current, work } = JSON.parse(request.messages[0]!.text!);
      if (current.includes('заверши')) return route(control('finish'));
      if (current.includes('первый') && work.finishing)
        return route({ ...control('deliver'), sections: [1] });
      return route(current.includes('турнир') ? { mode: 'plan', plan } : { mode: 'direct' });
    },
  };
  const app = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: client,
    limit: 25,
    maintainLease: true,
  });
  try {
    app.complete
      .mockResolvedValueOnce({ ...answer, text: 'Играем за столом 5.' })
      .mockImplementationOnce(() => delayed.promise);
    const id = app.submit('Подготовь турнир', 41, undefined, 41);
    await vi.waitFor(() => expect(app.complete).toHaveBeenCalledTimes(2), wait);
    for (const text of ['/план', '/стоп', '/продолжить']) {
      const before = app.sends.length;
      app.submit(text, 41, undefined, 41);
      await vi.waitFor(() => expect(app.sends.length).toBeGreaterThan(before), wait);
      expect(app.sends.at(-1)?.text).not.toMatch(/отменена|продолжаю|из 2|паузу/iu);
      expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(1);
    }
    const finish = app.submit('Пожалуйста, заверши сейчас', 41, undefined, 41);
    await app.trace(finish, 15000, 41);
    const ask = app.sends.at(-1)!;
    expect(ask.text).toContain('Что из готового выдать');
    expect(ask.text).not.toContain('столом 5');
    delayed.resolve({ ...answer, text: 'Запоздалый результат' });
    app.submit('Дай только первый раздел', 41, app.message(ask.conversation_message_id, 41), 41);
    await app.trace(id, 15000, 41);
    expect(app.sends.at(-1)?.text).toContain('Играем за столом 5');
    expect(app.sends.at(-1)?.text).toContain('Пропущено по выбору автора — Время');
    expect(app.sends.some((s) => s.text?.includes('Запоздалый результат'))).toBe(false);
  } finally {
    delayed.resolve(answer);
    await app.close();
  }
}, 60000);

test('стоп во время загрузки связного текста без плана и продолжение с тем же файлом', async () => {
  const first = Promise.withResolvers<string>();
  const upload = vi
    .fn(async (_peer: number, _file: { bytes: Uint8Array }) => 'doc-314_77')
    .mockImplementationOnce(() => first.promise);
  const client = {
    complete: async (request: LlmRequest) => {
      const { current } = JSON.parse(request.messages[0]!.text!);
      return route(
        current.includes('погоди')
          ? control('pause')
          : current.includes('Готов')
            ? control('resume')
            : { mode: 'direct' },
      );
    },
  };
  const app = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: client,
    limit: 20,
    maintainLease: true,
    documentFetch: vi.fn(),
    uploadDocument: upload,
  });
  try {
    app.complete.mockResolvedValueOnce({
      ...answer,
      text: 'Держите игровое поле открытым для всех участников. '.repeat(106) + 'ИГРА-73',
    });
    const id = app.submit(mention + ' Подготовь большую памятку ведущему.');
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce(), wait);
    app.submit('Ещё погоди', 41, app.message(id));
    await vi.waitFor(() => expect(app.sends.at(-1)?.text).toContain('на паузу'), wait);
    first.resolve('doc-314_76');
    expect(app.sends.some((s) => s.attachments?.length)).toBe(false);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(1);
    app.submit('Готов, отправляй', 41, app.message(id));
    await vi.waitFor(
      () => expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(1),
      wait,
    );
    expect(app.complete).toHaveBeenCalledOnce();
    for (const [, file] of upload.mock.calls)
      expect(Buffer.from(file.bytes)).toEqual(Buffer.from(upload.mock.calls[0]![1].bytes));
  } finally {
    first.resolve('doc-314_76');
    await app.close();
  }
}, 50000);

test('вместо остановленной работы можно заказать точную упаковку готового текста', async () => {
  const delayed = Promise.withResolvers<LlmResult>();
  const choice = vi.fn(async (request: LlmRequest) => {
    const { current } = JSON.parse(request.messages[0]!.text!);
    if (current.includes('подождём')) return route(control('pause'));
    if (current.includes('Оригинал'))
      return route({ mode: 'package', format: 'txt', source: 'current' });
    return route({ mode: 'plan', plan });
  });
  const upload = vi.fn(async (_peer: number, _file: { bytes: Uint8Array }) => 'doc-314_78');
  const app = await fixture({
    modelContextTokens: 64000,
    documentFetch: vi.fn(),
    uploadDocument: upload,
    taskChoiceClient: { complete: choice },
    limit: 20,
    maintainLease: true,
  });
  try {
    app.complete
      .mockImplementationOnce(() => delayed.promise)
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        usage: answer.usage,
        calls: [
          {
            name: 'create_file',
            id: 'done',
            arguments: JSON.stringify({ format: 'txt', content: 'Оригинал' }),
          },
        ],
      });
    app.submit(mention + ' Проверь турнир');
    await vi.waitFor(() => expect(app.complete).toHaveBeenCalledOnce(), wait);
    await app.trace(
      app.submit('Давай подождём', 41, app.message(app.sends[0]!.conversation_message_id)),
      12000,
    );
    delayed.resolve(answer);
    await app.trace(app.submit(mention + ' Сохрани в TXT строку «Оригинал»'), 16000);
    expect(choice).toHaveBeenCalledTimes(3);
    expect(app.db.prepare('SELECT count(*) FROM author_work_pauses').pluck().get()).toBe(0);
    expect(app.complete.mock.calls[1]?.[0].tools?.some((t) => t.name === 'create_file')).toBe(true);
    expect(upload).toHaveBeenCalledOnce();
    expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe('Оригинал');
  } finally {
    delayed.resolve(answer);
    await app.close();
  }
}, 48000);
