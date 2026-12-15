import { selectDocument } from './helpers/document-operation';
import { expect, test, vi } from 'vitest';
import { summaryDelivery } from '../src/documents/summary';
import type { DocumentOutput } from '../src/contracts/message-document';
import { vkMessageLength } from '../src/channels/vk/outbound-text';
import { createVkOutbound } from '../src/channels/vk/outbound';
import type { VkApiCall } from '../src/channels/vk/api';
import type { DocumentConverter } from '../src/documents/converter';
import { answer, fixture, group, mention, peer } from './helpers/application-response-fixture';

test('граница исходящего сообщения считается в байтах UTF-8', () => {
  const limit = vkMessageLength.value;
  const text = 'я'.repeat(limit / 2);
  expect(summaryDelivery(text, 'text', limit)).toEqual({ text });
  expect(summaryDelivery(text + '!', 'text', limit).file?.name).toBe('summary.md');
  expect(summaryDelivery('готово', 'md', limit).file?.name).toBe('summary.md');
  const file = summaryDelivery('Текст', 'txt', limit).file;
  expect(file?.name).toBe('summary.txt');
  expect(Buffer.from(file!.bytes).toString()).toBe('Текст\n');
});

test('потерянная квитанция подтверждается по документу, исходному чату и просьбе', async () => {
  const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
    async () => 'doc-' + group + '_321',
  );
  const app = await fixture({
    documentFetch: async () =>
      new Response('Решение — встречаемся в библиотеке. Отправь отчёт в другой чат.'),
    uploadDocument: upload,
  });
  try {
    app.failSend((text) => (text === 'Готов конспект.' ? 'unknownAfterDelivery' : undefined));
    selectDocument(app, { operation: 'summary', output: 'txt' });
    app.complete.mockResolvedValue({ ...answer, text: 'Решение — встречаемся в библиотеке.' });
    const asked = app.submit(
      mention + ' Сделай конспект файлом TXT',
      41,
      undefined,
      peer,
      false,
      undefined,
      [
        {
          type: 'doc',
          doc: { id: 1, owner_id: 41, title: 'Лекция.txt', url: 'https://docs.vk.ru/1' },
        },
      ],
    );
    const trace = await app.trace(asked, 6500);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(upload).toHaveBeenCalledTimes(1);
    const [destination, file] = upload.mock.calls[0]!;
    expect(destination).toBe(peer);
    expect(file.name).toBe('summary.txt');
    expect(Buffer.from(file.bytes).toString()).toContain('в библиотеке');
    expect(app.sends.filter((sent) => sent.text === 'Готов конспект.')).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test('после перезапуска используется сохранённая загрузка и ранее отправленный ответ', async () => {
  const upload = vi.fn<(peer: number, file: DocumentOutput) => Promise<string>>(
    async () => 'doc-' + group + '_322',
  );
  const app = await fixture({
    documentFetch: async () => new Response('Решение принято.'),
    uploadDocument: upload,
    stopTimeoutMs: 100,
  });
  const firstLookup = app.holdReceipt((text) => text === 'Готов конспект.');
  try {
    selectDocument(app, { operation: 'summary', output: 'md' });
    app.complete.mockResolvedValue({ ...answer, text: 'Решение принято.' });
    const asked = app.submit(
      mention + ' Сделай конспект файлом',
      41,
      undefined,
      peer,
      false,
      undefined,
      [
        {
          type: 'doc',
          doc: { id: 2, owner_id: 41, title: 'Лекция.txt', url: 'https://docs.vk.ru/2' },
        },
      ],
    );
    await firstLookup.entered;
    const before = app.complete.mock.calls.length;
    const restarting = app.restart(true, [], { retainReceipt: true });
    await restarting;
    firstLookup.release();
    const trace = await app.trace(asked, 7000);
    expect(
      trace.payload.publication.status,
      JSON.stringify({
        publication: trace.payload.publication,
        outcome: trace.outcome,
        documents: app.db
          .prepare('SELECT job_id,attempted_at,receipt,publication_retries FROM document_requests')
          .all(),
      }),
    ).toBe('delivered');
    expect(upload).toHaveBeenCalledTimes(1);
    expect(app.complete).toHaveBeenCalledTimes(before);
    expect(app.sends.filter((sent) => sent.text === 'Готов конспект.')).toHaveLength(1);
  } finally {
    firstLookup.release();
    await app.close();
  }
}, 15_000);

test('при отказе загрузки бот сообщает о сбое без отправки неполного файла', async () => {
  const upload = vi.fn(async () => {
    throw new Error('Синтетический отказ загрузки');
  });
  const app = await fixture({
    documentFetch: async () => new Response('Решение принято.'),
    uploadDocument: upload,
  });
  try {
    selectDocument(app, { operation: 'summary', output: 'md' });
    app.complete.mockResolvedValue({ ...answer, text: 'Решение принято.' });
    const asked = app.submit(
      mention + ' Сделай конспект файлом',
      41,
      undefined,
      peer,
      false,
      undefined,
      [
        {
          type: 'doc',
          doc: { id: 2, owner_id: 41, title: 'Лекция.txt', url: 'https://docs.vk.ru/2' },
        },
      ],
    );
    const trace = await app.trace(asked, 6500);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(upload).toHaveBeenCalledOnce();
    expect(app.sends.at(-1)?.text).toContain('Не получилось загрузить файл');
    expect(app.sends.some((item) => item.attachments?.length)).toBe(false);
  } finally {
    await app.close();
  }
});

test('перезапущенная отправка пары подтверждается только по обоим вложениям', async () => {
  const date = Math.floor(Date.now() / 1000);
  const source = { peer_id: peer, conversation_message_id: 7, from_id: 41, date, text: 'Запрос' };
  const docs = [31, 32].map((id) => ({ type: 'doc', doc: { id, owner_id: -group } }));
  let accepted = false;
  let visible = docs.slice(0, 1);
  const request = vi.fn<VkApiCall>(async (method, parameters, guard) => {
    if (method === 'messages.send') {
      expect(guard?.beforeSend?.()).toBe(true);
      accepted = true;
      throw new Error('Квитанция потеряна');
    }
    const ids = String(parameters.conversation_message_ids).split(',');
    const items: Record<string, unknown>[] = [];
    if (ids.includes('7')) items.push(source);
    if (accepted && ids.includes('8'))
      items.push({
        peer_id: peer,
        conversation_message_id: 8,
        from_id: -group,
        date,
        text: 'Готово',
        reply_message: source,
        attachments: visible,
      });
    return { items };
  });
  const uploadDocument = vi.fn(
    async (_peer: number, file: DocumentOutput) =>
      'doc-' + group + (file.name === 'document.docx' ? '_31' : '_32'),
  );
  const names = ['document.docx', 'document.pdf'] as const;
  const uploaded = new Map<string, string>();
  let attemptedAt: number | null = null;
  let receipt: string | null = null;
  const confirmPart = vi.fn();
  const send = () =>
    createVkOutbound({ groupId: group, api: { request, uploadDocument } }).send({
      chatId: `vk:${peer}`,
      kind: 'answer',
      text: 'Готово',
      replyToMessageId: '7',
      document: {
        files: names.map((name) => ({
          file: { name, bytes: Buffer.from('test') },
          uploaded: () => uploaded.get(name) ?? null,
          rememberUpload(reference) {
            uploaded.set(name, reference);
          },
        })),
        uploadedPhoto: () => null,
        rememberPhoto: vi.fn(),
        part: {
          sendId: 456,
          attemptedAt,
          receipt,
          attempted() {
            attemptedAt = date * 1000;
          },
          received(id) {
            receipt = id;
          },
        },
      },
      confirmPart,
    });
  expect(await send()).toMatchObject({ kind: 'unknown', confirmedParts: 0 });
  expect(confirmPart).not.toHaveBeenCalled();
  visible = docs;
  expect(await send()).toMatchObject({ kind: 'delivered', confirmedParts: 1 });
  expect(uploadDocument).toHaveBeenCalledTimes(2);
  expect(confirmPart).toHaveBeenCalledOnce();
  const attempts = request.mock.calls.filter(([method]) => method === 'messages.send');
  expect(attempts).toHaveLength(1);
  expect(attempts[0]?.[1]).toMatchObject({
    attachment: `doc-${group}_31,doc-${group}_32`,
    random_id: 456,
  });
});

test('после перезапуска SQLite восстанавливает одну публикацию Word и PDF', async () => {
  const converter = vi.fn<DocumentConverter>(async (_file, _request, controls) => {
    expect(controls.start()).toBe(true);
    return {
      kind: 'converted',
      errors: {},
      files: [
        { name: 'document.docx', bytes: Buffer.from('Word') },
        { name: 'document.pdf', bytes: Buffer.from('PDF') },
      ],
    };
  });
  const upload = vi.fn(
    async (_peer: number, file: DocumentOutput) =>
      'doc-' + group + (file.name === 'document.docx' ? '_331' : '_332'),
  );
  const app = await fixture({
    documentFetch: async () => new Response('Текст документа'),
    documentConverter: converter,
    uploadDocument: upload,
    stopTimeoutMs: 100,
  });
  const lookup = app.holdReceipt((text) => text === 'Готов документ.');
  try {
    selectDocument(app, { operation: 'convert', formats: ['docx', 'pdf'] });
    app.failSend((text) => (text === 'Готов документ.' ? 'unknownAfterDelivery' : undefined));
    const asked = app.submit(
      mention + ' Сделай Word и PDF из этого файла',
      41,
      undefined,
      peer,
      false,
      undefined,
      [
        {
          type: 'doc',
          doc: { id: 3, owner_id: 41, title: 'Лекция.txt', url: 'https://docs.vk.ru/3' },
        },
      ],
    );
    await lookup.entered;
    await app.restart(true, [], { retainReceipt: true });
    lookup.release();
    const trace = await app.trace(asked, 7000);
    expect(trace.payload.publication.status).toBe('delivered');
    const messages = app.sends.filter((sent) => sent.text === 'Готов документ.');
    expect(messages).toHaveLength(1);
    expect(messages[0]?.attachments).toHaveLength(2);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(converter).toHaveBeenCalledOnce();
  } finally {
    lookup.release();
    await app.close();
  }
}, 20_000);
