import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { readDocument, textDocument } from '../src/documents/reader';

let worker = false;
try {
  execFileSync('docker', ['image', 'inspect', 'awesome-bot-document-reader:112'], {
    stdio: 'ignore',
  });
  worker = true;
} catch {
  if (process.env.TEST_DOCUMENT_READER === '1')
    throw new Error('Соберите обработчик документов по README.');
}

const live = test.skipIf(!worker);
const open = async (name: string, signal = new AbortController().signal) =>
  readDocument(
    {
      name,
      bytes: await readFile(new URL('./fixtures/documents/' + name, import.meta.url)),
    },
    signal,
  );

test('Markdown сохраняет заголовок и читает UTF-16 с BOM', () => {
  expect(
    textDocument({
      name: 'notes.md',
      bytes: Buffer.from('\ufeff# Практикум\r\nЛаборатория', 'utf16le'),
    }),
  ).toMatchObject({
    kind: 'read',
    parts: [{ location: 'Практикум', text: '# Практикум\nЛаборатория' }],
  });
});

live.each(['lecture.doc', 'lecture.docx'])(
  'порядок текста и таблицы в %s',
  async (name) => {
    const result = await open(name);
    expect(result.kind).toBe('read');
    if (result.kind !== 'read') return;
    const text = result.parts.map((part) => part.text).join('\n');
    expect(text).toMatch(/Маяк[\s\S]+Проверка зачетов[\s\S]+через неделю[\s\S]+Музей/u);
  },
  20_000,
);

live.each(['costs.xls', 'costs.xlsx'])(
  'листы и сохранённые значения в %s',
  async (name) => {
    const result = await open(name);
    expect(result.kind).toBe('read');
    if (result.kind !== 'read') return;
    expect(
      result.parts.some((part) => part.location.includes('Май') && part.text.includes('337')),
    ).toBe(true);
    expect(
      result.parts.some((part) => part.location.includes('Июнь') && part.text.includes('839')),
    ).toBe(true);
    expect(result.parts.some((part) => part.text.includes('472'))).toBe(true);
  },
  20_000,
);

live.each(['deadlines.ppt', 'deadlines.pptx'])(
  'разные слайды и встроенный рисунок в %s',
  async (name) => {
    const result = await open(name);
    expect(result).toMatchObject({
      kind: 'read',
      parts: expect.arrayContaining([
        { location: expect.stringContaining('2'), text: expect.stringContaining('15 июня') },
        { location: expect.stringContaining('4'), text: expect.stringContaining('20 августа') },
      ]),
      images: [
        expect.objectContaining({ location: expect.stringContaining('3'), mediaType: 'image/png' }),
      ],
    });
  },
  20_000,
);

live(
  'PDF помечает страницу без текста и сохраняет номер страницы',
  async () => {
    expect(await open('text.pdf')).toMatchObject({
      kind: 'read',
      parts: [
        { location: expect.stringContaining('1'), text: expect.stringContaining('Обсерватория') },
      ],
      skipped: [],
    });
    expect(await open('mixed.pdf')).toMatchObject({
      kind: 'read',
      parts: [
        { location: expect.stringContaining('1'), text: expect.stringContaining('Павильон') },
      ],
      skipped: [expect.stringContaining('2')],
    });
  },
  32_000,
);

test('слишком большой и отменённый документ обрабатываются без запуска контейнера', async () => {
  const signal = new AbortController();
  expect(
    await readDocument(
      { name: 'too-big.txt', bytes: Buffer.alloc(8 * 1024 * 1024 + 1) },
      signal.signal,
    ),
  ).toEqual({ kind: 'limit' });
  signal.abort();
  expect(await open('text.pdf', signal.signal)).toEqual({ kind: 'unavailable' });
});

live(
  'отсутствующий кэш формулы не подменяется вычисленным значением',
  async () => {
    const result = await open('formula-without-cache.xlsx');
    expect(result).toMatchObject({
      kind: 'read',
      parts: expect.arrayContaining([
        { location: expect.stringContaining('Май'), text: 'A3 = [нет сохранённого значения]' },
      ]),
    });
  },
  20_000,
);

live(
  'защищённый PDF и повреждённый ZIP получают разные статусы',
  async () => {
    expect(await open('protected.pdf')).toEqual({ kind: 'protected' });
    expect(
      await readDocument(
        {
          name: 'broken.docx',
          bytes: Buffer.from('504b0304000062726f6b656e', 'hex'),
        },
        new AbortController().signal,
      ),
    ).toMatchObject({ kind: expect.stringMatching(/invalid|unsupported/) });
  },
  28_000,
);
