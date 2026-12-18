import { execFileSync } from 'node:child_process';
import { expect, test, vi } from 'vitest';
import {
  documentMime,
  maxDocumentBytes,
  type DocumentOutput,
} from '../src/contracts/message-document';
import { buildCreatedFile } from '../src/documents/creation';
import type { LlmResult } from '../src/llm/types';
import { answer, fixture, group, peer, until } from './helpers/application-response-fixture';

const shopping = {
  позиции: [{ товар: 'чай', количество: 2, доступен: true }],
  код: '0012',
  примечание: null,
};
const table = {
  headers: ['Название', 'Цена'],
  rows: [
    ['Чай, "майский"\nлистовой', 12],
    ['Кофе', 3],
  ],
};
function fileCall(format: string, data: unknown): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: { input: 20, output: 10 },
    calls: [
      {
        id: 'file',
        name: 'create_file',
        arguments: JSON.stringify({
          format,
          content: format === 'txt' ? data : JSON.stringify(data),
        }),
      },
    ],
  };
}
test.each([41, peer])(
  'скачиваемые JSON и CSV по данным сообщения, чат %s',
  async (destination) => {
    const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_45',
    );
    const app = await fixture({
      documentFetch: vi.fn(),
      uploadDocument: upload,
      toolMode: destination === peer ? 'code' : 'standard',
    });
    try {
      await preparePrivateChat(app, destination);
      for (const [format, data] of [
        ['json', shopping],
        ['csv', table],
      ] as const) {
        app.complete.mockImplementationOnce(async (req) => {
          expect(req.tools?.map((t) => t.name)).toContain('create_file');
          expect(req.system).toContain('JSON, CSV');
          return fileCall(format, data);
        });
        const id = app.submit(
          '[club314|Пенёк] Мне пригодится файл ' +
            format +
            ' с этими данными ' +
            JSON.stringify(data),
          41,
          undefined,
          destination,
        );
        const trace = await app.trace(id, 7000, destination);
        expect(trace.payload.publication.status).toBe('delivered');
        expect(app.sends.at(-1)?.attachments).toHaveLength(1);
        const file = upload.mock.calls.at(-1)![1];
        expect(file.name).toBe('document.' + format);
        const text = Buffer.from(file.bytes).toString();
        if (format === 'json') expect(JSON.parse(text)).toEqual(data);
        else {
          const rows = execFileSync(
            'python3',
            ['-c', 'import csv,json,sys; print(json.dumps(list(csv.reader(sys.stdin))))'],
            { input: file.bytes, encoding: 'utf8' },
          );
          expect(JSON.parse(rows)).toEqual([
            table.headers,
            ...table.rows.map((row) => row.map(String)),
          ]);
        }
        expect(documentMime(file.name)).toContain(format);
      }
      expect(
        app.db
          .prepare('SELECT count(*) FROM document_processing_quota WHERE started_at IS NOT NULL')
          .pluck()
          .get(),
      ).toBe(2);
    } finally {
      await app.close();
    }
  },
  20_000,
);

test.each([41, peer])(
  'TXT и выбор плана для нескольких связанных разделов в чате %i',
  async (destination) => {
    const upload = vi.fn(async (_peer: number, _file: DocumentOutput) => 'doc-' + group + '_75');
    const app = await fixture({
      documentFetch: vi.fn(),
      uploadDocument: upload,
      modelContextTokens: 64000,
      taskChoiceClient: {
        complete: async () => ({
          ...answer,
          text: JSON.stringify({
            mode: 'package',
            source: 'current',
            format: 'txt',
            begin: 'Расписание',
          }),
        }),
      },
      toolMode: 'code',
    });
    try {
      await preparePrivateChat(app, destination);
      app.sends.length = 0;
      const text = 'Расписание\n19:00 — начало.\n21:00 — итог «Север».';
      app.complete.mockClear().mockResolvedValueOnce(fileCall('txt', text));
      await app.trace(
        app.submit(
          '[club314|Пенёк] Сохрани готовое расписание в TXT. ' + text,
          41,
          undefined,
          destination,
        ),
        8000,
        destination,
      );
      const req = app.complete.mock.calls[0]![0];
      const tools = req.tools!.map((t) => t.name);
      expect(tools).toContain('start_long_task');
      expect(tools).toContain('create_file');
      expect(tools.indexOf('start_long_task')).toBeLessThan(tools.indexOf('create_file'));
      expect(req.system).toContain('сначала покажи план через start_long_task');
      expect(req.system).not.toContain('При ясной просьбе сразу подготовь содержание');
      expect(req.tools!.find((t) => t.name === 'create_file')!.description).toContain('TXT');
      expect(upload).toHaveBeenCalledOnce();
      expect(upload.mock.calls[0]![1]).toMatchObject({ name: 'document.txt' });
      expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe(text);
      expect(app.sends).toHaveLength(1);
      expect(app.sends[0]?.attachments).toHaveLength(1);
      expect(app.complete).toHaveBeenCalledTimes(destination === peer ? 2 : 1);
      if (destination === peer)
        expect(app.complete.mock.calls[1]![0].messages.at(-1)).toMatchObject({
          role: 'tool',
          callId: 'file',
          text: expect.stringContaining('"state":"prepared"'),
        });
    } finally {
      await app.close();
    }
  },
  14000,
);

test.each([
  [41, true],
  [peer, true],
  [41, false],
] as const)(
  'созданный TXT при отказе до отправки в %i помещается целиком — %s',
  async (destination, fits) => {
    const upload = vi.fn(async () => {
      throw Error('upload');
    });
    const app = await fixture({
      documentFetch: vi.fn(),
      uploadDocument: upload,
      modelContextTokens: 64000,
      taskChoiceClient: {
        complete: async () => ({
          ...answer,
          text: JSON.stringify({
            mode: 'package',
            source: 'current',
            format: 'txt',
            begin: 'Проверено',
          }),
        }),
      },
    });
    try {
      await preparePrivateChat(app, destination);
      app.sends.length = 0;
      const text = 'Проверено\n' + 'ё'.repeat(fits ? 1300 : 2100) + '\nГотово.';
      app.complete.mockClear().mockResolvedValueOnce(fileCall('txt', text));
      const trace = await app.trace(
        app.submit('[club314|Пенёк] Сохрани в TXT ' + text, 41, undefined, destination),
        8000,
        destination,
      );
      expect(upload).toHaveBeenCalledOnce();
      expect(app.complete).toHaveBeenCalledTimes(destination === peer ? 2 : 1);
      if (destination === peer)
        expect(app.complete.mock.calls[1]![0].messages.at(-1)).toMatchObject({
          role: 'tool',
          callId: 'file',
          text: expect.stringContaining('"state":"prepared"'),
        });
      expect(app.sends).toHaveLength(1);
      expect(app.sends[0]!.text).toEqual(
        fits ? text : expect.stringContaining('Не получилось загрузить файл'),
      );
      expect(app.sends[0]!.attachments).toBeUndefined();
      expect(trace.payload.publication.reaction).toBe(fits ? 'answer' : 'notice');
      expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
  14000,
);

test('граница готового файла считается в байтах UTF-8', () => {
  expect(buildCreatedFile('txt', ' \n')).toEqual({ kind: 'invalid' });
  expect(buildCreatedFile('txt', 'ё'.repeat(maxDocumentBytes / 2 + 1)).kind).toBe('file_limit');
  const content = JSON.stringify('я'.repeat((maxDocumentBytes - 2) / 2));
  expect(buildCreatedFile('json', content).kind).toBe('ready');
  expect(buildCreatedFile('json', content + ' ')).toEqual({ kind: 'file_limit' });
  expect(buildCreatedFile('csv', '{"headers":["A"],"rows":[[1,2]]}')).toEqual({ kind: 'invalid' });
});

test.each(['json', 'txt'] as const)(
  'после потери квитанции и перезапуска использует сохранённый %s без запасного текста',
  async (format) => {
    const upload = vi.fn(async () => 'doc-' + group + '_46');
    const app = await fixture({
      documentFetch: vi.fn(),
      uploadDocument: upload,
      stopTimeoutMs: 100,
    });
    const lookup = app.holdReceipt((text) => text === 'Готов файл ' + format.toUpperCase() + '.');
    try {
      app.complete.mockResolvedValue(fileCall(format, format === 'json' ? shopping : 'чай — 2'));
      const id = app.submit('[club314|Пенёк] Запиши список в ' + format + ': чай — 2');
      await lookup.entered;
      await app.restart(true, [], { retainReceipt: true });
      lookup.release();
      const trace = await app.trace(id, 7000);
      expect(trace.payload.publication.status).toBe('delivered');
      app.replay(id);
      await app.journaled(app.submit('спасибо'));
      expect(upload).toHaveBeenCalledOnce();
      expect(app.complete).toHaveBeenCalledTimes(2);
      expect(app.complete.mock.calls[1]![0].messages.at(-1)).toMatchObject({
        role: 'tool',
        callId: 'file',
        text: expect.stringContaining('prepared'),
      });
      expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(1);
      expect(app.sends.some((s) => s.text.includes('чай'))).toBe(false);
      expect(app.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(
        1,
      );
    } finally {
      lookup.release();
      await app.close();
    }
  },
  15_000,
);

test('уточняет содержание и использует ответ из того же разговора', async () => {
  const upload = vi.fn(async () => 'doc-' + group + '_48');
  const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload });
  try {
    app.complete.mockResolvedValueOnce({ ...answer, text: 'Какие данные записать?' });
    const id = app.submit('[club314|Пенёк] Создай файл JSON.');
    await app.trace(id, 6000);
    expect(upload).not.toHaveBeenCalled();
    const reply = app.message(app.sends.at(-1)!.conversation_message_id);
    app.complete.mockImplementationOnce(async (req) => {
      expect(JSON.stringify(req.messages)).toContain('Создай файл JSON');
      return fileCall('json', shopping);
    });
    await app.trace(app.submit('Список покупок: чай — 2.', 41, reply), 6000);
    expect(upload).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});

test('при исчерпании общей квоты файл не записывается и VK не вызывается', async () => {
  const upload = vi.fn(async () => 'doc-' + group + '_47');
  const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload });
  try {
    const used = app.db.prepare('INSERT INTO document_processing_quota VALUES (?,?,?,?,?,?)');
    for (let i = 0; i < 10; i++)
      used.run(-1 - i, app.scope.chatId, app.scope.generation, 'vk:41', app.start, app.start);
    app.complete
      .mockResolvedValueOnce(fileCall('json', shopping))
      .mockImplementationOnce(async (request) => {
        expect(request.messages.at(-1)).toMatchObject({
          role: 'tool',
          callId: 'file',
          text: expect.stringContaining('Лимит обработки документов исчерпан'),
        });
        return { ...answer, text: 'Сегодня мой лимит на документы уже выбран.' };
      });
    await app.trace(app.submit('[club314|Пенёк] Запиши список в JSON'), 6000);
    expect(app.sends.at(-1)?.text).toBe('Сегодня мой лимит на документы уже выбран.');
    expect(upload).not.toHaveBeenCalled();
    expect(app.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(10);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
});

async function preparePrivateChat(app: Awaited<ReturnType<typeof fixture>>, destination: number) {
  if (destination !== 41) return;
  app.submit('Привет', 41, undefined, 41);
  await until(() => expect(app.sends.some((row) => row.peer_id === 41)).toBe(true));
}

test.runIf(process.env.TEST_DOCUMENT_CONVERTER === '1').each([
  ['docx', 41],
  ['docx', peer],
  ['pdf', 41],
  ['pdf', peer],
] as const)(
  'отправляет новый %s в чат %i с заказанной темой без исходного документа',
  async (format, destination) => {
    const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_49',
    );
    const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload });
    try {
      await preparePrivateChat(app, destination);
      const title = format === 'pdf' ? 'Памятка для похода' : 'Повестка встречи';
      app.complete.mockResolvedValue(
        fileCall(format, {
          blocks: [
            { kind: 'heading', text: title },
            { kind: 'paragraph', text: 'Последний пункт' },
          ],
        }),
      );
      const id = app.submit(
        '[club314|Пенёк] Подготовь ' + title + ' в ' + format,
        41,
        undefined,
        destination,
      );
      expect((await app.trace(id, 15000, destination)).payload.publication.status).toBe(
        'delivered',
      );
      expect(app.sends.at(-1)?.attachments).toHaveLength(1);
      const file = upload.mock.calls[0]![1];
      expect(file.name).toBe('document.' + format);
      const { readDocument } = await import('../src/documents/reader');
      const doc = await readDocument(file, new AbortController().signal);
      if (doc.kind !== 'read') throw Error(doc.kind);
      const text = doc.parts.map((p) => p.text).join('\n');
      expect(text).toContain(title);
      expect(text).toContain('Последний пункт');
    } finally {
      await app.close();
    }
  },
  30_000,
);

test.runIf(process.env.TEST_DOCUMENT_CONVERTER === '1').each([41, peer])(
  'отправляет в чат %i открываемую книгу со строками и числами в ячейках',
  async (destination) => {
    const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_50',
    );
    const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload });
    try {
      await preparePrivateChat(app, destination);
      app.complete.mockImplementationOnce(async (req) => {
        for (const label of ['JSON', 'CSV', 'PDF', 'Word', 'Excel'])
          expect(req.system).toContain(label);
        return fileCall('xlsx', {
          headers: ['Товар', 'Количество', 'Код', 'Примечание'],
          rows: [
            ['чай', 2, '0012', null],
            ['кофе', 3, '=A1', true],
          ],
        });
      });
      const id = app.submit(
        '[club314|Пенёк] Сделай Excel со списком закупок: чай — 2, кофе — 3',
        41,
        undefined,
        destination,
      );
      expect((await app.trace(id, 12000, destination)).payload.publication.status).toBe(
        'delivered',
      );
      expect(app.sends.at(-1)?.attachments).toHaveLength(1);
      const file = upload.mock.calls[0]![1];
      expect(file.name).toBe('document.xlsx');
      const { readDocument } = await import('../src/documents/reader');
      const result = await readDocument(file, new AbortController().signal);
      if (result.kind !== 'read') throw Error(result.kind);
      const text = result.parts.map((p) => p.text).join(' ');
      for (const value of ['Товар', 'чай', '2', '0012', 'кофе', '3', '=A1'])
        expect(text).toContain(value);
      const cells = JSON.parse(
        execFileSync(
          'python3',
          [
            '-c',
            [
              'import io, sys, json, zipfile, xml.etree.ElementTree as ET',
              'z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))',
              'root=ET.fromstring(z.read("xl/worksheets/sheet1.xml"))',
              'print(json.dumps({c.get("r"):[c.get("t","n"),"".join(c.itertext())] for c in root.findall(".//{*}c")}))',
            ].join('\n'),
          ],
          { input: file.bytes, encoding: 'utf8' },
        ),
      );
      expect(cells).toMatchObject({
        A2: ['inlineStr', 'чай'],
        B2: ['n', '2'],
        C2: ['inlineStr', '0012'],
        B3: ['n', '3'],
        C3: ['inlineStr', '=A1'],
        D3: ['b', '1'],
      });
      expect(cells.D2).toBeUndefined();
    } finally {
      await app.close();
    }
  },
  25_000,
);

test.each(['json', 'txt'] as const)(
  'при отзыве источника во время загрузки %s нет файла и запасного текста',
  async (format) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const app = await fixture({
      documentFetch: vi.fn(),
      uploadDocument: async () => {
        entered.resolve();
        await release.promise;
        if (format === 'txt') throw Error('upload');
        return 'doc-' + group + '_58';
      },
    });
    try {
      const source = app.submit('Список: чай, кофе.');
      await app.journaled(source);
      app.complete.mockResolvedValue(
        fileCall(format, format === 'json' ? ['чай', 'кофе'] : 'чай, кофе'),
      );
      app.submit('[club314|Пенёк] Запиши список выше в файл ' + format);
      await entered.promise;
      app.db
        .prepare(
          "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES ('hide-list',?,?,'vk:41','hide',?)",
        )
        .run(app.scope.chatId, app.scope.generation, app.start);
      app.db
        .prepare(
          "INSERT INTO personal_hidden_messages SELECT id,'hide-list',0 FROM messages WHERE chat_id=? AND platform_message_id=?",
        )
        .run(app.scope.chatId, String(source));
      release.resolve();
      await app.journaled(app.submit('Спасибо.'));
      await app.stop();
      expect(app.sends.some((row) => row.attachments?.length || row.text.includes('кофе'))).toBe(
        false,
      );
    } finally {
      release.resolve();
      await app.close();
    }
  },
  15_000,
);

test.runIf(process.env.TEST_DOCUMENT_CONVERTER === '1')(
  'ошибка записи Word завершается пояснением без вложения',
  async () => {
    const upload = vi.fn(async () => 'doc-' + group + '_51');
    const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload });
    try {
      app.complete
        .mockResolvedValueOnce(
          fileCall('docx', { blocks: [{ kind: 'paragraph', text: 'до\u0000после' }] }),
        )
        .mockImplementationOnce(async (req) => {
          expect(req.messages.at(-1)).toMatchObject({
            role: 'tool',
            text: expect.stringContaining('Не удалось подготовить файл DOCX'),
          });
          return { ...answer, text: 'С таким текстом собрать документ у меня не вышло.' };
        });
      await app.trace(app.submit('[club314|Пенёк] Пришли памятку в Ворде'), 12000);
      expect(app.sends.at(-1)?.text).toBe('С таким текстом собрать документ у меня не вышло.');
      expect(upload).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
  15000,
);

test('при одновременном выборе файла и подписи повторяет выбор до единственной публикации', async () => {
  const upload = vi.fn(async () => 'doc-' + group + '_52');
  const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload, stopTimeoutMs: 100 });
  const receipt = app.holdReceipt((text) => text === 'Готов файл JSON.');
  try {
    const file = fileCall('json', shopping);
    if (file.kind !== 'tool_calls') throw Error('file_call');
    app.complete
      .mockImplementationOnce(async (request) => {
        expect(request.system).toContain('document_operation');
        expect(request.tools?.map((t) => t.name)).toEqual(
          expect.arrayContaining(['create_file', 'respond_topic']),
        );
        return {
          ...file,
          calls: [...file.calls, { id: 'extra', name: 'respond_topic', arguments: '{}' }],
        };
      })
      .mockImplementationOnce(async (request) => {
        expect(request.tools?.map((t) => t.name)).toEqual(['create_file']);
        expect(upload).not.toHaveBeenCalled();
        return file;
      });
    const id = app.submit('[club314|Пенёк] Запиши список покупок в JSON: чай — 2');
    await receipt.entered;
    await app.restart(true, [], { retainReceipt: true });
    receipt.release();
    expect((await app.trace(id, 8000)).payload.publication.status).toBe('delivered');
    expect(app.complete).toHaveBeenCalledTimes(3);
    expect(app.complete.mock.calls[2]![0].messages.at(-1)).toMatchObject({
      role: 'tool',
      callId: 'file',
    });
    expect(upload).toHaveBeenCalledOnce();
    expect(app.sends.filter((row) => row.attachments?.length)).toHaveLength(1);
    expect(app.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(1);
  } finally {
    receipt.release();
    await app.close();
  }
}, 15000);

test.each([peer, 41])(
  'проверка байтов TXT для текущего сообщения и ответа в %i',
  async (destination) => {
    let source = 'current';
    const upload = vi.fn(async (_peer: number, _file: DocumentOutput) => 'doc-' + group + '_75');
    const app = await fixture({
      documentFetch: vi.fn(),
      uploadDocument: upload,
      modelContextTokens: 64000,
      maintainLease: true,
      limit: 24,
      taskChoiceClient: {
        complete: async () => ({
          ...answer,
          text: JSON.stringify({ mode: 'package', format: 'txt', source }),
        }),
      },
    });
    try {
      await preparePrivateChat(app, destination);
      const original = '  Чай  \n\n Кофе  ';
      const label = '[club314|Пенёк] Сохрани в TXT обе строки дословно';
      for (source of ['current', 'reply']) {
        const parent =
          source === 'reply' ? app.submit(original, 41, undefined, destination) : undefined;
        if (parent !== undefined) {
          if (destination === peer) await app.journaled(parent);
          else await app.trace(parent, 8000, destination);
        }
        for (const content of ['Чай', original]) {
          upload.mockClear();
          app.complete.mockResolvedValueOnce(fileCall('txt', content));
          const id = app.submit(
            parent === undefined ? label + ':\n' + original : label,
            41,
            parent === undefined ? undefined : app.message(parent, destination),
            destination,
          );
          await app.trace(id, 8000, destination);
          if (content !== original) expect(upload).not.toHaveBeenCalled();
          else {
            expect(upload).toHaveBeenCalledOnce();
            expect(Buffer.from(upload.mock.calls[0]![1].bytes)).toEqual(Buffer.from(original));
          }
        }
      }
    } finally {
      await app.close();
    }
  },
  45000,
);
