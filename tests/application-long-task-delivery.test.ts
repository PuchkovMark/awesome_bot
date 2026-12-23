import { askProgress, workWords } from './helpers/author-work-words';
import { documentUsage } from './helpers/document-usage';
import { estimateRequestInput } from '../src/core/context/budget';
import { expect, test, vi } from 'vitest';
import { taskCaption, answerDocument } from '../src/app/answer-document';
import { maxDocumentBytes, type DocumentOutput } from '../src/contracts/message-document';
import { answer, fixture, mention, peer } from './helpers/application-response-fixture';

const title = 'Сравнение маршрутов';
const stages = ['Поезд', 'Автобус', 'Стоимость', 'Итог'];
const conclusion = 'Выбрал поезд в 18:10.';
const sections = [
  'Прямой маршрут. ' + 'Подробности поездки. '.repeat(78) + 'https://example.org/trip',
  'Автобус с пересадкой.',
  'За двоих 602 рубля.',
  conclusion,
];
const expected = [title, ...sections.map((s, i) => stages[i] + '\n' + s)].join('\n\n');

async function setup(personaClient?: import('../src/llm/types').LlmClient) {
  const upload = vi.fn<(destination: number, file: DocumentOutput) => Promise<string>>(
    async () => 'doc-314_91',
  );
  const download = vi.fn<typeof fetch>(async () => new Response(expected));
  const convert = vi.fn(async () => ({ kind: 'unavailable' as const }));
  const app = await fixture({
    taskChoiceClient: workWords(),
    ...(personaClient && { personaClient }),
    modelContextTokens: 64000,
    maintainLease: true,
    documentFetch: download,
    documentConverter: convert,
    uploadDocument: upload,
  });
  const start = (destination = peer, format?: 'pdf' | 'txt') => {
    app.complete.mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [
        {
          id: 'progress',
          name: 'start_long_task',
          arguments: JSON.stringify({ title, stages, format }),
        },
      ],
      text: null,
      usage: answer.usage,
    });
    for (const text of sections) app.complete.mockResolvedValueOnce({ ...answer, text });
    return app.submit(mention + ' Подробно сравни поезд и автобус.', 41, undefined, destination);
  };
  return { app, start, upload, download, convert };
}

test.each([true, false])(
  'Один вызов на план, точные байты TXT и отсутствие этапов при отказе, модель доступна %s',
  async (available) => {
    let connected = false;
    const complete = vi.fn(async (request: import('../src/llm/types').LlmRequest) => {
      expect(request.tools).toBeUndefined();
      expect(JSON.parse(request.messages[0]!.text!).persona.name).toBe('Макс');
      return !connected || available
        ? { ...answer, text: 'Поехали!\n{{data}}' }
        : ({ kind: 'error', code: 'network', message: 'сбой' } as const);
    });
    const { app, start, upload } = await setup({ complete });
    connected = true;
    complete.mockClear();
    try {
      const request = start(peer, 'txt');
      expect((await app.trace(request, 12000)).payload.publication.status).toBe('delivered');
      expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
      if (available) {
        expect(app.sends.map((m) => m.text)).toEqual([
          expect.stringContaining('Поехали!\n' + title),
          expect.stringContaining('Поехали!\n' + conclusion),
        ]);
        expect(upload).toHaveBeenCalledOnce();
        expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe(expected);
        expect(
          app.db
            .prepare(
              "SELECT operation,outcome FROM tool_activity WHERE operation IN ('start_long_task','delivered_document') ORDER BY id",
            )
            .all(),
        ).toEqual([
          { operation: 'start_long_task', outcome: 'success' },
          { operation: 'delivered_document', outcome: 'ok' },
        ]);
        expect(complete).toHaveBeenCalledTimes(2);
      } else {
        expect(app.sends.map((m) => m.text)).toEqual([
          'Модель сейчас недоступна. Не удалось сформулировать ответ.',
        ]);
        expect(app.complete).toHaveBeenCalledOnce();
        expect(complete).toHaveBeenCalledOnce();
        expect(upload).not.toHaveBeenCalled();
      }
    } finally {
      await app.close();
    }
  },
  20000,
);

test('в подпись к файлу не попадают обрывки оформленного заголовка', () => {
  const note = '**Проверка.**\n' + conclusion + '\n' + 'Подробности поездки. '.repeat(42);
  for (const text of [note, '**Проверка.**', '**Проверка.']) {
    expect(taskCaption(title, text)).not.toContain('*');
    expect(taskCaption(title, text)).toContain(title);
  }
  expect(taskCaption(title, note)).toContain(conclusion);
});

test('до публикации проверяется размер полного файла, подпись не обрывает вывод', async () => {
  expect(taskCaption(title, conclusion + ' https://example.org/' + 'a'.repeat(600))).toBe(
    conclusion + '\nВ файле — «' + title + '», все разделы и выводы.',
  );
  const start = vi.fn(() => true);
  const result = await answerDocument('я'.repeat(maxDocumentBytes / 2 + 1), {
    signal: new AbortController().signal,
    start,
  });
  expect(result.file).toBeUndefined();
  expect(result.text).toContain('8 МиБ');
  expect(start).not.toHaveBeenCalled();
});

test('статичный план и один итог с TXT отвечают исходному сообщению, сохранённый файл можно прочесть по ответу', async () => {
  const { app, start, upload, download, convert } = await setup();
  try {
    documentUsage(app, peer, 30, true);
    const request = start();
    expect((await app.trace(request, 8000)).payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(2);
    const [plan, final] = app.sends;
    expect(plan!.attachments).toBeUndefined();
    expect(plan!.text).toBe(title + '\n1. Поезд\n2. Автобус\n3. Стоимость\n4. Итог');
    expect(final!.attachments).toHaveLength(1);
    expect(final!.text).toContain(conclusion);
    expect(final!.text).toContain('все разделы');
    for (const part of app.sends)
      expect(part.reply_message).toMatchObject({ conversation_message_id: request, from_id: 41 });
    expect(upload).toHaveBeenCalledOnce();
    expect(convert).toHaveBeenCalledOnce();
    const [chat, file] = upload.mock.calls[0]!;
    expect(chat).toBe(peer);
    expect(file.name).toBe('document.txt');
    expect(Buffer.from(file.bytes).toString()).toBe(expected);
    expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
    expect(
      app.db
        .prepare(
          "SELECT text FROM messages WHERE role='assistant' AND purpose='conversation' ORDER BY id",
        )
        .pluck()
        .all(),
    ).toEqual([plan!.text, final!.text]);
    const delivered = app.message(final!.conversation_message_id);
    const attachment = delivered.attachments![0] as { doc: Record<string, unknown> };
    Object.assign(attachment.doc, {
      ext: 'txt',
      title: 'document.txt',
      url: 'https://docs.vk.ru/91',
    });
    const tool = (name: string, id: string, args: Record<string, unknown>) => ({
      kind: 'tool_calls' as const,
      text: null,
      calls: [{ name, id, arguments: JSON.stringify(args) }],
      usage: answer.usage,
    });
    app.complete
      .mockResolvedValueOnce(tool('find_tools', 'search', { query: 'read_document' }))
      .mockResolvedValueOnce(
        tool('run_code', 'read', {
          finish: true,
          code: 'return await callTool("read_document", {query:"За двоих"});',
        }),
      )
      .mockResolvedValueOnce({ ...answer, text: 'В тексте указано 602 рубля за двоих.' });
    const next = app.submit(mention + ' Какова стоимость за двоих в этом файле?', 41, delivered);
    expect((await app.trace(next, 8000)).payload.publication.status).toBe('delivered');
    expect(download.mock.calls.map(([url]) => String(url))).toEqual(['https://docs.vk.ru/91']);
    expect(app.sends).toHaveLength(3);
  } finally {
    await app.close();
  }
}, 24000);

test('в личке план отвечает автору, итог без цитирования, недоступный PDF явно заменяется на TXT', async () => {
  const { app, start, upload, convert } = await setup();
  try {
    app.submit('Привет', 41, undefined, 41);
    await vi.waitFor(() => expect(app.sends.some((x) => x.peer_id === 41)).toBe(true), {
      timeout: 4000,
    });
    app.sends.length = 0;
    const request = start(41, 'pdf');
    expect((await app.trace(request, 8000, 41)).payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(2);
    expect(app.sends[0]!.reply_message?.conversation_message_id).toBe(request);
    expect(app.sends[1]!.reply_message).toBeUndefined();
    expect(app.sends[1]!.text).toContain('PDF подготовить не удалось');
    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]![0]).toBe(41);
    expect(convert).toHaveBeenCalledOnce();
    expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe(expected);
  } finally {
    await app.close();
  }
}, 18000);

test('после потери квитанции итог распознаётся по файлу без новой отправки и без новых этапов', async () => {
  const { app, start, upload, convert } = await setup();
  try {
    let sends = 0;
    app.failSend((text) =>
      text.startsWith(conclusion) && ++sends === 1 ? 'unknownAfterDelivery' : undefined,
    );
    const request = start(peer, 'txt');
    expect((await app.trace(request, 8000)).payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(2);
    expect(upload).toHaveBeenCalledOnce();
    expect(convert).not.toHaveBeenCalled();
    expect(sends).toBe(1);
    expect(app.complete).toHaveBeenCalledTimes(5);
    expect(app.db.prepare('SELECT count(*) FROM document_requests').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 16000);

test('после первого отказа загрузка повторяется через пять секунд без нового плана или генерации', async () => {
  const { app, start, upload, convert } = await setup();
  try {
    upload.mockRejectedValueOnce(new Error('upload'));
    const request = start();
    await vi.waitFor(
      () =>
        expect(
          app.db.prepare("SELECT retry FROM long_tasks WHERE state='ready'").pluck().get(),
        ).toBe(1),
      { timeout: 8000 },
    );
    expect(app.sends).toHaveLength(1);
    app.at(5500);
    const { payload } = await app.trace(request, 8000);
    expect(payload.publication.status).toBe('delivered');
    // Выбор режима, вызов start_long_task и четыре раздела. Повтор доставки бесплатен.
    expect(payload.summary?.attempts).toBe(6);
    expect(payload.summary?.usage.input.knownTokens).toBe(6);
    expect(payload.diagnostics?.attempts.map((a) => a.attempt)).toEqual([1, 2, 3, 4, 5]);
    expect(payload.diagnostics?.waitMs).toBeLessThan(5500);
    expect(app.sends).toHaveLength(2);
    expect(app.complete).toHaveBeenCalledTimes(5);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(convert).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]![1]).toEqual(upload.mock.calls[1]![1]);
    expect(
      app.db
        .prepare(
          "SELECT sends,result,(SELECT count(*) FROM token_work_intervals i WHERE i.job_id=r.job_id AND i.kind='upload') uploads FROM token_work_reports r WHERE planned_at IS NOT NULL",
        )
        .get(),
    ).toEqual({ sends: 2, result: 'delivered', uploads: 2 });
  } finally {
    await app.close();
  }
}, 21000);

async function waitForRetry(app: Awaited<ReturnType<typeof setup>>['app'], count: number) {
  await vi.waitFor(
    () =>
      expect(
        app.db
          .prepare(
            `SELECT retry FROM long_tasks JOIN queue_jobs ON queue_jobs.id=long_tasks.job_id WHERE long_tasks.state='ready' AND queue_jobs.state='queued'`,
          )
          .pluck()
          .get(),
      ).toBe(count),
    { timeout: 10000 },
  );
}

test('при задержке файла статус и ответ автора используют живую очередь, чужому участнику статус не виден', async () => {
  const { app, start, upload, convert } = await setup();
  try {
    upload.mockRejectedValueOnce(new Error('no_file_no_tmp_dir'));
    start();
    await waitForRetry(app, 1);
    const before = app.db.prepare('SELECT send_id, expires_at FROM document_requests').get();
    const plan = app.message(app.sends[0]!.conversation_message_id);
    app.submit(askProgress, 41, plan);
    await vi.waitFor(() => expect(app.sends.at(-1)?.text).toContain('Повторю автоматически'), {
      timeout: 4000,
    });
    expect(app.complete).toHaveBeenCalledTimes(5);
    app.complete.mockResolvedValueOnce({ ...answer, text: 'Жду загрузки.' });
    await app.trace(app.submit(mention + ' ну скоро там?', 41), 8000);
    expect(app.complete.mock.calls.at(-1)?.[0].system).toContain('Повторю автоматически');
    app.complete.mockResolvedValueOnce({ ...answer, text: 'Не вижу твоих заданий.' });
    await app.trace(app.submit(mention + ' ну скоро там?', 42), 8000);
    expect(app.complete.mock.calls.at(-1)?.[0].system).not.toContain('Повторю автоматически');
    expect(app.db.prepare('SELECT send_id, expires_at FROM document_requests').get()).toEqual(
      before,
    );
    expect(upload).toHaveBeenCalledOnce();
    expect(convert).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
}, 30000);

test('после двух отказов и перезапуска готовый файл доставляется даже через два часа без новой генерации', async () => {
  const { app, start, upload, convert } = await setup();
  try {
    upload
      .mockRejectedValueOnce(new Error('no_file_no_tmp_dir'))
      .mockRejectedValueOnce(new Error('upload'));
    const request = start();
    await waitForRetry(app, 1);
    const first = app.db.prepare('SELECT send_id,expires_at FROM document_requests').get();
    app.at(5500);
    await waitForRetry(app, 2);
    expect(app.sends).toHaveLength(1);
    expect(app.db.prepare('SELECT count(*) FROM long_task_sections').pluck().get()).toBe(
      sections.length,
    );
    await app.restart(true);
    expect(app.db.prepare('SELECT send_id,expires_at FROM document_requests').get()).toEqual(first);
    expect(upload).toHaveBeenCalledTimes(2);
    app.at(7200500);
    expect((await app.trace(request, 10000)).payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(2);
    expect(app.sends[1]!.attachments).toHaveLength(1);
    expect(app.sends[1]!.reply_message?.conversation_message_id).toBe(request);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls[2]![1]).toEqual(upload.mock.calls[0]![1]);
    expect(app.complete).toHaveBeenCalledTimes(5);
    expect(convert).toHaveBeenCalledOnce();
    expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 30000);

test('после последней разрешённой попытки одно объяснение без утверждения о доставке', async () => {
  const { app, start, upload, convert } = await setup();
  try {
    upload.mockRejectedValue(new Error('upload'));
    const request = start();
    await waitForRetry(app, 1);
    app.at(5500);
    await waitForRetry(app, 2);
    expect(app.sends).toHaveLength(1);
    app.at(82800500);
    expect((await app.trace(request, 8000)).payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(2);
    expect(app.sends[1]!.text).toContain('загрузить файл в VK');
    expect(app.sends[1]!.attachments).toBeUndefined();
    expect(app.sends[1]!.reply_message?.conversation_message_id).toBe(request);
    expect(app.complete).toHaveBeenCalledTimes(5);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(convert).toHaveBeenCalledOnce();
    expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 26000);

test('правка исходной просьбы во время загрузки снимает итог и удаляет черновик', async () => {
  const { app, start, upload } = await setup();
  const gate = Promise.withResolvers<string>();
  try {
    upload.mockImplementationOnce(() => gate.promise);
    const request = start();
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce(), { timeout: 8000 });
    expect(app.sends).toHaveLength(1);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(1);
    expect(
      app.db
        .prepare(
          "UPDATE messages SET text='Другая задача' WHERE chat_id=? AND platform_message_id=? AND role='user'",
        )
        .run(app.scope.chatId, String(request)).changes,
    ).toBe(1);
    gate.resolve('doc-314_91');
    expect((await app.trace(request, 8000)).payload.publication.status).toBe('suppressed');
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0]!.attachments).toBeUndefined();
    expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    expect(app.db.prepare('SELECT count(*) FROM long_task_sections').pluck().get()).toBe(0);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
  } finally {
    gate.resolve('doc-314_91');
    await app.close();
  }
}, 25000);

test('статичный план при потере квитанции сверяется по ключу и не дублируется', async () => {
  const { app, start, upload } = await setup();
  try {
    let sends = 0;
    app.failSend((text) =>
      text.startsWith(title) && ++sends === 1 ? 'unknownAfterDelivery' : undefined,
    );
    const request = start();
    expect((await app.trace(request, 8000)).payload.publication.status).toBe('delivered');
    expect(sends).toBe(1);
    expect(app.sends).toHaveLength(2);
    expect(app.sends[0]?.text).toContain('1. Поезд');
    expect(app.sends[0]?.reply_message?.conversation_message_id).toBe(request);
    expect(app.sends[1]?.text).toContain(conclusion);
    expect(upload).toHaveBeenCalledOnce();
    expect(app.complete).toHaveBeenCalledTimes(5);
  } finally {
    await app.close();
  }
}, 16000);

test('четыре раздела крупнее одной генерации собираются без повторной передачи полного текста', async () => {
  const upload = vi.fn<(destination: number, file: DocumentOutput) => Promise<string>>(
    async () => 'doc-314_92',
  );
  const app = await fixture({
    model: 'deepseek-v4.1-flash',
    modelContextTokens: 1_000_000,
    uploadDocument: upload,
    documentFetch: vi.fn(async () => new Response('')),
    documentConverter: vi.fn(async () => ({ kind: 'unavailable' as const })),
  });
  try {
    const parts = stages.map(
      (name, i) => name + ' ' + 'а'.repeat(97_000) + ' Контрольная строка ' + i + '.',
    );
    app.complete.mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [
        {
          id: 'report',
          name: 'start_long_task',
          arguments: JSON.stringify({ title, stages, format: 'txt' }),
        },
      ],
      text: null,
      usage: answer.usage,
    });
    for (const text of parts)
      app.complete.mockResolvedValueOnce({
        ...answer,
        text,
        usage: { input: 5000, output: 97_100 },
      });
    const started = performance.now();
    await app.trace(app.submit(mention + ' составь развёрнутый отчёт о маршрутах'), 20000);
    const requests = app.complete.mock.calls.map(([r]) => r);
    expect(requests).toHaveLength(5);
    const sizes = parts.map((text, i) => {
      const request = requests[i + 1]!;
      // Разность измерений убирает постоянный вклад системы и схем.
      const measure = (body: string) =>
        estimateRequestInput({ ...request, messages: [{ role: 'user', text: body }] });
      const size = measure(text) - measure('а') + 1;
      expect(size).toBeLessThanOrEqual(request.maxOutputTokens);
      expect(JSON.stringify(request.messages)).not.toContain('Контрольная строка');
      return size;
    });
    const inputs = requests.map(estimateRequestInput);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(
      Math.max(...requests.map((r) => r.maxOutputTokens)),
    );
    if (process.env.PENEK_MEASURE === '1')
      console.info(
        JSON.stringify({
          inputs,
          outputs: requests.map((r) => r.maxOutputTokens),
          sizes,
          elapsed: Math.round(performance.now() - started),
        }),
      );
    expect(app.sends).toHaveLength(2);
    expect(upload).toHaveBeenCalledOnce();
    const full = [title, ...parts.map((body, i) => stages[i] + '\n' + body)].join('\n\n');
    expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString() === full).toBe(true);
    expect(app.db.prepare('SELECT COUNT(*) FROM long_task_sections').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 30000);

test('изменённый запрос снимает отложенный файл, пока очередь обрабатывает новые просьбы', async () => {
  const { app, start, upload } = await setup();
  try {
    upload.mockRejectedValueOnce(new Error('upload'));
    const request = start(peer, 'txt');
    await waitForRetry(app, 1);
    const next = app.submit(mention + ' Сколько будет дважды два?');
    expect((await app.trace(next, 8000)).payload.publication.status).toBe('delivered');
    expect(
      app.db
        .prepare(
          "UPDATE messages SET text='Передумал' WHERE chat_id=? AND platform_message_id=? AND role='user'",
        )
        .run(app.scope.chatId, String(request)).changes,
    ).toBe(1);
    expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
    app.at(65000);
    await app.restart(true);
    expect(upload).toHaveBeenCalledOnce();
    expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(0);
  } finally {
    await app.close();
  }
}, 25000);

test.each([false, true])(
  'отложенный ответ принадлежит только исходному личному разговору, удаление %s',
  async (remove) => {
    const { app, start, upload } = await setup();
    const ask = async (text: string) => {
      const before = app.sends.length;
      app.submit(text, 41, undefined, 41);
      await vi.waitFor(() => expect(app.sends.length).toBe(before + 1), { timeout: 6000 });
      return app.sends.at(-1)!.text;
    };
    try {
      const hello = app.submit('Привет', 41, undefined, 41);
      await vi.waitFor(() => expect(app.sends.some((r) => r.peer_id === 41)).toBe(true), {
        timeout: 6000,
      });
      await app.trace(hello, 8000, 41);
      upload.mockRejectedValueOnce(new Error('upload'));
      const id = start(41, 'txt');
      await waitForRetry(app, 1);
      expect(await ask('/новый-контекст Второй')).toContain('Второй');
      if (remove) {
        const confirmation = (await ask('/удалить-контекст 1')).split('\n').at(-1)!;
        await ask(confirmation);
        expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
        app.at(65000);
        expect(await ask('/контексты')).toContain('Второй');
        expect(upload).toHaveBeenCalledOnce();
        expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(0);
      } else {
        app.at(6000);
        expect((await app.trace(id, 8000, 41)).payload.publication.status).toBe('delivered');
        const final = app.sends.at(-1)!;
        expect(final.attachments).toHaveLength(1);
        expect(final.reply_message).toBeUndefined();
        expect(
          app.db
            .prepare(
              "SELECT p.number FROM private_context_messages p JOIN messages m ON m.id=p.message_id WHERE m.chat_id='vk:41' AND m.platform_message_id=?",
            )
            .pluck()
            .get(String(final.conversation_message_id)),
        ).toBe(1);
        expect(
          app.db
            .prepare("SELECT active FROM private_context_heads WHERE chat_id='vk:41'")
            .pluck()
            .get(),
        ).toBe(2);
      }
      expect(app.db.prepare('SELECT count(*) FROM long_tasks').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
  26000,
);

test('потеря подтверждения отправки после задержки не запускает повторную загрузку и отправку', async () => {
  const { app, start, upload } = await setup();
  try {
    upload.mockRejectedValueOnce(new Error('upload'));
    let sent = 0;
    app.failSend((text) => {
      if (text.startsWith(conclusion)) {
        sent++;
        return 'unknown';
      }
    });
    const id = start(peer, 'txt');
    await waitForRetry(app, 1);
    app.at(5500);
    expect((await app.trace(id, 10000)).payload.publication.status).toBe('unknown');
    app.at(65000);
    await app.restart(true);
    await app.journaled(app.submit('Спасибо'));
    expect(sent).toBe(1);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(app.complete).toHaveBeenCalledTimes(5);
    expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(0);
  } finally {
    await app.close();
  }
}, 27000);

test('остановка во время загрузки до отправки позволяет продолжить с готового файла', async () => {
  const { app, start, upload, convert } = await setup();
  const gate = Promise.withResolvers<string>();
  try {
    upload.mockImplementationOnce(() => gate.promise);
    const request = start();
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce(), { timeout: 9000 });
    const before = app.db.prepare('SELECT send_id,attempted_at FROM document_requests').get();
    expect(before).toMatchObject({ attempted_at: null });
    await app.restart(true);
    gate.resolve('doc-314_98');
    await vi.waitFor(() => expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(1), {
      timeout: 6500,
    });
    expect(app.sends.at(-1)?.reply_message?.conversation_message_id).toBe(request);
    expect(app.complete).toHaveBeenCalledTimes(5);
    expect(convert).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[1]![1]).toEqual(upload.mock.calls[0]![1]);
    expect(
      app.db
        .prepare("SELECT outcome FROM tool_activity WHERE operation='delivered_document'")
        .pluck()
        .all(),
    ).toEqual(['ok']);
    expect(app.db.prepare('SELECT count(*) FROM document_requests').pluck().get()).toBe(0);
  } finally {
    gate.resolve('doc-314_98');
    await app.close();
  }
}, 26000);

test('вопрос о ходе в личке не переносит сведения между разговорами и не ускоряет повтор', async () => {
  const { app, start, upload } = await setup();
  try {
    const ask = async (command: string) => {
      const count = app.sends.length;
      app.submit(command, 41, undefined, 41);
      await vi.waitFor(() => expect(app.sends.length, command).toBe(count + 1), { timeout: 4000 });
      return app.sends.at(-1)!.text;
    };
    const hello = app.submit('Привет', 41, undefined, 41);
    await vi.waitFor(() => expect(app.sends.some((x) => x.peer_id === 41)).toBe(true), {
      timeout: 4000,
    });
    await app.trace(hello, 7000, 41);
    upload.mockRejectedValueOnce(new Error('no_file_no_tmp_dir'));
    start(41, 'txt');
    await waitForRetry(app, 1);
    const calls = app.complete.mock.calls.length;
    expect(await ask('/новый-контекст Отпуск')).toContain('№2');
    expect(await ask(askProgress)).toContain('нет незавершённых');
    expect(await ask('/контекст 1')).toContain('№1');
    expect(await ask(askProgress)).toContain('Повторю автоматически');
    expect(app.complete).toHaveBeenCalledTimes(calls);
    expect(upload).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
}, 25000);
