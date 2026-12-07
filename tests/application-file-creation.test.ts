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
        arguments: JSON.stringify({ format, content: JSON.stringify(data) }),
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
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((row) => row.peer_id === 41)).toBe(true));
      }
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
        else expect(text).toBe('Название,Цена\r\n"Чай, ""майский""\nлистовой",12\r\nКофе,3\r\n');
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

test('граница готового файла считается в байтах UTF-8', () => {
  const content = JSON.stringify('я'.repeat((maxDocumentBytes - 2) / 2));
  expect(buildCreatedFile('json', content).kind).toBe('ready');
  expect(buildCreatedFile('json', content + ' ')).toEqual({ kind: 'file_limit' });
  expect(buildCreatedFile('csv', '{"headers":["A"],"rows":[[1,2]]}')).toEqual({ kind: 'invalid' });
});

test('повтор после потери квитанции и перезапуска использует сохранённый файл', async () => {
  const upload = vi.fn(async () => 'doc-' + group + '_46');
  const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload, stopTimeoutMs: 100 });
  const lookup = app.holdReceipt((text) => text === 'Готов файл JSON.');
  try {
    app.complete.mockResolvedValue(fileCall('json', shopping));
    const id = app.submit('[club314|Пенёк] Запиши список в JSON: чай — 2');
    await lookup.entered;
    await app.restart(true, [], { retainReceipt: true });
    lookup.release();
    const trace = await app.trace(id, 7000);
    expect(trace.payload.publication.status).toBe('delivered');
    app.replay(id);
    await app.journaled(app.submit('спасибо'));
    expect(upload).toHaveBeenCalledOnce();
    expect(app.complete).toHaveBeenCalledOnce();
    expect(app.sends.filter((s) => s.attachments?.length)).toHaveLength(1);
    expect(app.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(1);
  } finally {
    lookup.release();
    await app.close();
  }
}, 15_000);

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
    app.complete.mockResolvedValue(fileCall('json', shopping));
    await app.trace(app.submit('[club314|Пенёк] Запиши список в JSON'), 6000);
    expect(app.sends.at(-1)?.text).toMatch(/Лимит обработки документов исчерпан/u);
    expect(upload).not.toHaveBeenCalled();
    expect(app.db.prepare('SELECT count(*) FROM document_processing_quota').pluck().get()).toBe(10);
    expect(app.db.prepare('SELECT count(*) FROM document_request_files').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
});

test.runIf(process.env.TEST_DOCUMENT_CONVERTER === '1').each(['docx', 'pdf'] as const)(
  'отправляет новый %s с заказанной темой без исходного документа',
  async (format) => {
    const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_49',
    );
    const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload });
    try {
      const title = format === 'pdf' ? 'Памятка для похода' : 'Повестка встречи';
      app.complete.mockResolvedValue(
        fileCall(format, {
          blocks: [
            { kind: 'heading', text: title },
            { kind: 'paragraph', text: 'Последний пункт' },
          ],
        }),
      );
      const id = app.submit('[club314|Пенёк] Подготовь ' + title + ' в ' + format);
      expect((await app.trace(id, 15000)).payload.publication.status).toBe('delivered');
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

test.runIf(process.env.TEST_DOCUMENT_CONVERTER === '1')(
  'отправляет открываемую книгу со строками и числами в ячейках',
  async () => {
    const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
      async () => 'doc-' + group + '_50',
    );
    const app = await fixture({ documentFetch: vi.fn(), uploadDocument: upload });
    try {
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
      const id = app.submit('[club314|Пенёк] Сделай Excel со списком закупок: чай — 2, кофе — 3');
      expect((await app.trace(id, 12000)).payload.publication.status).toBe('delivered');
      expect(app.sends.at(-1)?.attachments).toHaveLength(1);
      const file = upload.mock.calls[0]![1];
      expect(file.name).toBe('document.xlsx');
      const { readDocument } = await import('../src/documents/reader');
      const result = await readDocument(file, new AbortController().signal);
      if (result.kind !== 'read') throw Error(result.kind);
      const text = result.parts.map((p) => p.text).join(' ');
      for (const value of ['Товар', 'чай', '2', '0012', 'кофе', '3', '=A1'])
        expect(text).toContain(value);
      const { execFileSync } = await import('node:child_process');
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
