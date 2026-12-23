import { expect, test, vi } from 'vitest';
import { answerDocument } from '../src/app/answer-document';
import { uploadVkDocument } from '../src/channels/vk/document-upload';
import { penekPrefix, vkAnswerFits, vkMentionPrefix } from '../src/channels/vk/outbound-text';
import type { DocumentOutput } from '../src/contracts/message-document';
import type { DocumentConverter } from '../src/documents/converter';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';
import { completion, llmConfig } from './helpers/llm-http';
import { documentUsage } from './helpers/document-usage';

const body =
  'Выбрал поезд в 18:10.\n' + 'Сравнил три маршрута. '.repeat(90) + '\nhttps://example.org/train';
const signal = new AbortController().signal;
const unavailable: DocumentConverter = async () => ({ kind: 'unavailable' });
const upload = () =>
  vi.fn<(destination: number, file: DocumentOutput) => Promise<string>>(async () => 'doc-314_63');

test.each([133_352, 900_000])(
  'длинный ответ DeepSeek через %i мс, без повтора',
  async (elapsed) => {
    const writer = upload();
    const reply = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>(() => reply.promise);
    const app = await fixture({
      model: llmConfig.model,
      modelContextTokens: 1_000_000,
      maintainLease: true,
      modelClients: {},
      delegation: 'trial',
      documentFetch: vi.fn(),
      documentConverter: unavailable,
      uploadDocument: writer,
    });
    try {
      if (elapsed === 900_000) documentUsage(app, peer, 30, true);
      vi.stubGlobal('fetch', fetch);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const id = app.submit(mention + ' Напиши подробную памятку на 3000 символов.');
      await until(() => expect(fetch).toHaveBeenCalledOnce());
      app.at(elapsed);
      await vi.advanceTimersByTimeAsync(elapsed);
      expect(fetch).toHaveBeenCalledOnce();
      expect(writer).not.toHaveBeenCalled();
      expect(app.sends).toHaveLength(0);
      const text = body + '\nМАЯК-42';
      reply.resolve(Response.json(completion(text)));
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
      const trace = await app.trace(id, 7000);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(fetch).toHaveBeenCalledOnce();
      expect(app.sends).toHaveLength(1);
      expect(trace.payload.resultKind).toBe('complete');
      expect(trace.payload.diagnostics?.modelMs).toBeGreaterThanOrEqual(elapsed);
      expect(trace.payload.diagnostics?.attempts[0]?.durationMs).toBe(
        trace.payload.diagnostics?.modelMs,
      );
      expect(writer).toHaveBeenCalledOnce();
      expect(Buffer.from(writer.mock.calls[0]![1].bytes).toString()).toBe(text);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      await app.close();
    }
  },
  // За 15 виртуальных минут очередь выполняет около 900 проверок с настоящей SQLite.
  // Это время самого теста. Ожидание публикации после ответа ограничено прежними 7 с.
  30_000,
);

test('после оформления учитываются отдельно видимые графемы и байты UTF-8', async () => {
  for (const prefix of ['', penekPrefix, vkMentionPrefix(41, 'Саша')]) {
    const visible = prefix.replace(/\[id\d+\|([^\]]+)\]/gu, '$1');
    for (const delta of [-1, 0, 1]) {
      const text = 'я'.repeat(1499 + delta - [...visible].length) + '🧑‍🔬';
      expect(vkAnswerFits(text, prefix)).toBe(delta <= 0);
      const bytes = '😀'.repeat(990) + 'a'.repeat(40 + delta - Buffer.byteLength(prefix));
      expect(Buffer.byteLength(prefix + bytes)).toBe(4000 + delta);
      expect(vkAnswerFits(bytes, prefix)).toBe(delta <= 0);
      const result = await answerDocument(bytes, { signal, prefix });
      expect(!!result.file).toBe(delta > 0);
    }
  }
});

test('в PDF попадает полный исходный текст, заказанный TXT не вызывает конвертер', async () => {
  const convert = vi.fn<DocumentConverter>(async (file, request, ctrl) => {
    expect(ctrl.start()).toBe(true);
    expect(request).toEqual({ formats: ['pdf'] });
    return {
      kind: 'converted',
      files: [
        {
          name: 'document.pdf',
          bytes: Buffer.concat([Buffer.from('%PDF-1.7\n'), file.bytes, Buffer.from('\n%%EOF')]),
        },
      ],
      errors: {},
    };
  });
  const result = await answerDocument(body, { signal, converter: convert });
  expect(result.file?.name).toBe('document.pdf');
  expect(Buffer.from(result.file!.bytes).toString()).toBe('%PDF-1.7\n' + body + '\n%%EOF');
  expect(result.text).toContain('Выбрал поезд в 18:10.');
  expect(result.text).toContain('со ссылками');
  const txt = await answerDocument('Да.', { signal, converter: convert, format: 'txt' });
  expect(txt.file?.name).toBe('document.txt');
  expect(convert).toHaveBeenCalledOnce();
  const broken = await answerDocument(body, {
    signal,
    converter: async () => ({
      kind: 'converted',
      files: [{ name: 'document.pdf', bytes: Buffer.from('%PDF-1.7\nобрыв') }],
      errors: {},
    }),
  });
  expect(broken.file?.name).toBe('document.txt');
  expect(Buffer.from(broken.file!.bytes).toString()).toBe(body);
  const fallback = await answerDocument(body, { signal, converter: unavailable, format: 'pdf' });
  expect(fallback.text).toContain('PDF подготовить не удалось');
  expect(Buffer.from(fallback.file!.bytes).toString()).toBe(body);
  expect(
    (await answerDocument(body, { signal, start: () => 'quota_exhausted' })).file,
  ).toBeUndefined();
  expect((await answerDocument(body, { signal: AbortSignal.abort() })).file).toBeUndefined();
});

test.each([41, peer])(
  'одна запись с полным TXT при недоступном PDF, диалог %i',
  async (destination) => {
    const writer = upload();
    const app = await fixture({
      documentFetch: vi.fn(),
      documentConverter: unavailable,
      uploadDocument: writer,
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((x) => x.peer_id === 41)).toBe(true));
        app.sends.length = 0;
      }
      app.complete.mockResolvedValue({ ...answer, text: body });
      const id = app.submit(mention + ' Сравни поезда.', 41, undefined, destination);
      expect((await app.trace(id, 7000, destination)).payload.publication.status).toBe('delivered');
      expect(app.sends).toHaveLength(1);
      expect(app.sends[0]?.text).toContain('Выбрал поезд в 18:10.');
      expect(app.sends[0]?.attachments).toHaveLength(1);
      expect(writer).toHaveBeenCalledOnce();
      expect(writer.mock.calls[0]?.[0]).toBe(destination);
      const file = writer.mock.calls[0]![1];
      expect(file.name).toBe('document.txt');
      expect(Buffer.from(file.bytes).toString()).toBe(body);
      expect(
        app.db
          .prepare('SELECT count(*) FROM document_processing_quota WHERE started_at IS NOT NULL')
          .pluck()
          .get(),
      ).toBe(1);
      expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
  13000,
);

test.each([41, peer])(
  'до отправки отвалился загрузчик, полный текст одним сообщением в %i',
  async (destination) => {
    const writer = upload().mockRejectedValue(new Error('upload'));
    const app = await fixture({
      documentFetch: vi.fn(),
      documentConverter: unavailable,
      uploadDocument: writer,
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((x) => x.peer_id === 41)).toBe(true));
        app.sends.length = 0;
      }
      app.complete.mockClear().mockResolvedValue({ ...answer, text: body });
      const id = app.submit(mention + ' Сравни поезда.', 41, undefined, destination);
      const trace = await app.trace(id, 7000, destination);
      expect(trace.payload.publication).toMatchObject({ status: 'delivered', reaction: 'answer' });
      expect(app.sends).toHaveLength(1);
      expect(app.sends[0]?.text).toBe(body);
      expect(app.sends[0]?.attachments).toBeUndefined();
      expect(writer).toHaveBeenCalledOnce();
      expect(app.complete).toHaveBeenCalledOnce();
      expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
  12000,
);

test('большой файл переживает 504 до ключа, один запрос модели, две передачи и одна квитанция', async () => {
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('<html>Gateway timeout</html>', { status: 504 }))
    .mockImplementationOnce(async () => {
      expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(1);
      return Response.json({ file: 'proof' });
    });
  const app = await fixture({
    documentFetch: vi.fn(),
    documentConverter: unavailable,
    uploadDocument: (peer, file, guard) =>
      uploadVkDocument(
        async (method) => {
          if (method === 'docs.getMessagesUploadServer')
            return { upload_url: 'https://pu.vk.ru/upload' };
          if (method === 'docs.save') return { type: 'doc', doc: { owner_id: -314, id: 63 } };
          throw Error();
        },
        peer,
        file,
        guard?.signal,
        post,
        undefined,
        guard?.isCurrent,
        guard?.allow,
      ),
  });
  try {
    app.complete.mockResolvedValue({ ...answer, text: body.repeat(2) });
    const id = app.submit(mention + ' Сравни поезда.');
    expect((await app.trace(id, 7000)).payload.publication).toMatchObject({
      status: 'delivered',
      reaction: 'answer',
    });
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0]?.attachments).toHaveLength(1);
    expect(app.complete).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1]!.body).toBe(post.mock.calls[1]![1]!.body);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 12000);

test('истечение срока файла не разрешает отправлять содержимое текстом', async () => {
  const writer = upload().mockImplementationOnce(async () => {
    app.db.prepare('UPDATE document_requests SET expires_at=?').run(Date.now() - 1);
    throw Error('upload');
  });
  const app = await fixture({
    documentFetch: vi.fn(),
    documentConverter: unavailable,
    uploadDocument: writer,
  });
  try {
    app.complete.mockResolvedValue({ ...answer, text: body });
    const id = app.submit(mention + ' Сравни поезда.');
    const trace = await app.trace(id, 7000);
    expect(trace.payload.publication.status).toBe('suppressed');
    expect(writer).toHaveBeenCalledOnce();
    expect(app.sends).toHaveLength(0);
  } finally {
    await app.close();
  }
}, 12000);

test('при окончательном отказе большого файла подтверждается только уведомление', async () => {
  const writer = upload().mockRejectedValue(new Error('upload'));
  const app = await fixture({
    documentFetch: vi.fn(),
    documentConverter: unavailable,
    uploadDocument: writer,
  });
  try {
    app.complete.mockResolvedValue({ ...answer, text: body.repeat(2) });
    const id = app.submit(mention + ' Сравни поезда.');
    expect((await app.trace(id, 7000)).payload.publication).toMatchObject({
      status: 'delivered',
      reaction: 'notice',
      rowId: 'document_upload_failed',
    });
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0]?.text).toContain('Не получилось загрузить файл');
    expect(app.sends[0]?.attachments).toBeUndefined();
    expect(writer).toHaveBeenCalledOnce();
    expect(app.complete).toHaveBeenCalledOnce();
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 12000);

test('перезапуск во время сверки не повторяет загрузку, генерацию и публикацию', async () => {
  const writer = upload();
  const app = await fixture({
    stopTimeoutMs: 100,
    documentFetch: vi.fn(),
    documentConverter: unavailable,
    uploadDocument: writer,
  });
  const locked = app.holdReceipt((t) => t.startsWith('Выбрал поезд'));
  try {
    app.complete.mockResolvedValue({ ...answer, text: body });
    const id = app.submit(mention + ' Сравни поезда.');
    await vi.waitFor(() => locked.entered, {
      timeout: 8000,
      message: 'Не дождались начала проверки квитанции VK',
    });
    const calls = app.complete.mock.calls.length;
    await app.restart(true, [], { retainReceipt: true });
    locked.release();
    expect((await app.trace(id, 7000)).payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(1);
    expect(writer).toHaveBeenCalledOnce();
    expect(app.complete.mock.calls.length).toBe(calls);
  } finally {
    locked.release();
    await app.close();
  }
}, 30000);

test('без допуска документов текст не уходит в конвертер и загрузчик', async () => {
  const writer = upload();
  const converter = vi.fn<DocumentConverter>(unavailable);
  const app = await fixture({ documentConverter: converter, uploadDocument: writer });
  try {
    app.complete.mockResolvedValue({ ...answer, text: body });
    const id = app.submit(mention + ' Сравни поезда.');
    expect((await app.trace(id, 7000)).payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0]!.text).toContain('недоступна');
    expect(writer).not.toHaveBeenCalled();
    expect(converter).not.toHaveBeenCalled();
    expect(app.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
}, 12000);
