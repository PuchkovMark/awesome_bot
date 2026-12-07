import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import {
  conversionImage,
  conversionTimeoutMs,
  createDocumentConverter,
  type DocumentBlock,
} from '../src/documents/converter';
import { editBatches, editDecision, editFragments } from '../src/documents/editing';

const admission = {
  timeMs: conversionTimeoutMs,
  signal: new AbortController().signal,
  start: () => true as const,
};
let installed = false;
try {
  execFileSync('docker', ['image', 'inspect', conversionImage], { stdio: 'ignore' });
  installed = true;
} catch {
  if (process.env.TEST_DOCUMENT_CONVERTER === '1') throw new Error('Соберите образ конвертера.');
}

test('валидатор проверяет место, точное совпадение и область выданных фрагментов', () => {
  const first = { id: 1, location: 'Таблица. Срок сдачи', text: '12 марта' };
  const second = { id: 2, location: 'Другой раздел', text: '12 марта, затем 12 марта' };
  const original = new Map([
    [first.id, first],
    [second.id, second],
  ]);
  const replacement = { before: '12 марта', after: '18 марта' };
  const model = (block: number, before = replacement.before) =>
    JSON.stringify({ status: 'ok', edits: [{ ...replacement, before, block }] });
  expect(editDecision(model(1), [first], original)).toEqual({
    kind: 'edits',
    edits: [{ ...replacement, block: 1 }],
  });
  expect(editDecision(model(2), [first], original)).toEqual({ kind: 'invalid' });
  expect(editDecision(model(1, '15 марта'), [first], original)).toEqual({ kind: 'invalid' });
  expect(editDecision(model(2), [second], original)).toMatchObject({ kind: 'clarify' });
});

test('проверка всего документа покрывает каждый фрагмент в исходном порядке', () => {
  const original: DocumentBlock[] = Array.from({ length: 20 }, (_, i) => ({
    id: i + 1,
    location: 'Раздел',
    text: 'строка ' + i,
  }));
  const fragments = editFragments('Исправь опечатки во всём документе', original);
  expect([...editBatches(fragments, (batch) => batch.length <= 3)].flat()).toEqual(original);
  const long = { id: 21, location: 'Раздел', text: 'Русский текст 😺 '.repeat(3000) };
  const split = editFragments('Исправь опечатки', [long]);
  expect(split.length).toBeGreaterThan(1);
  expect(split.map(({ text }) => text).join('')).toBe(long.text);
  expect(split.every(({ text }) => text.isWellFormed())).toBe(true);
});

const live = test.skipIf(!installed);
const entry = (bytes: Uint8Array, name: string) =>
  execFileSync(
    'python3',
    [
      '-c',
      'import io,sys,zipfile; sys.stdout.buffer.write(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read(sys.argv[1]))',
      name,
    ],
    { input: bytes },
  );

live(
  'правка в ячейке сохраняет структуру Word и вид PDF на двух страницах',
  async () => {
    const converter = createDocumentConverter();
    const file = {
      name: 'редакция.docx',
      bytes: await readFile(new URL('./fixtures/documents/editor-layout.docx', import.meta.url)),
    };
    const inspected = await converter(file, { inspect: true }, admission);
    if (inspected.kind !== 'inspected') throw new Error(inspected.kind);
    const target = inspected.blocks.find(
      ({ location, text }) => location.includes('Срок сдачи') && text === '12 марта',
    );
    expect(target).toBeDefined();
    const edited = await converter(
      inspected.file,
      {
        formats: ['docx', 'pdf'],
        edits: [{ block: target!.id, before: '12 марта', after: '18 марта' }],
      },
      admission,
    );
    if (edited.kind !== 'converted') throw new Error(edited.kind);
    expect(edited.errors).toEqual({});
    const [word, pdf] = edited.files;
    const xml = entry(word!.bytes, 'word/document.xml').toString();
    expect(xml).toContain('Контрольная дата другого раздела — 12 марта.');
    expect(xml).toMatch(/<w:b\/><\/w:rPr><w:t xml:space="preserve">18 <\/w:t>/u);
    for (const name of [
      'word/styles.xml',
      'word/numbering.xml',
      'word/media/layout.png',
      'word/_rels/document.xml.rels',
    ])
      expect(entry(word!.bytes, name)).toEqual(entry(file.bytes, name));
    expect(entry(file.bytes, 'word/document.xml').toString()).toContain('>12 </w:t>');
    const text = execFileSync('pdftotext', ['-layout', '-', '-'], {
      input: pdf!.bytes,
      encoding: 'utf8',
    });
    const pages = text.split('\f').filter((page) => page.trim());
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatch(/12 марта[\s\S]+Срок сдачи\s+18 марта/u);
    expect(pages[0]).toContain('Последняя ячейка читается целиком.');
    expect(pages[1]).toContain('Подпись под рисунком на второй странице.');
  },
  30_000,
);

live(
  'точечная правка длинного TXT сохраняет все остальные абзацы',
  async () => {
    const paragraphs = Array.from(
      { length: 2000 },
      (_, i) =>
        `Абзац ${i + 1}. ${'Русский текст для проверки полноты страницы. '.repeat(12).trim()}`,
    );
    paragraphs[1000] = 'Уточнить текст дкумента в середине.';
    const worker = createDocumentConverter();
    const inspected = await worker(
      { name: 'текст.txt', bytes: Buffer.from(paragraphs.join('\n')) },
      { inspect: true },
      admission,
    );
    if (inspected.kind !== 'inspected') throw new Error(inspected.kind);
    const response = await worker(
      inspected.file,
      {
        formats: ['docx', 'pdf'],
        edits: [{ block: 1001, before: 'дкумента', after: 'документа' }],
      },
      admission,
    );
    if (response.kind !== 'converted') throw new Error(response.kind);
    expect(response.errors).toEqual({});
    const [docx, pdf] = response.files;
    const actual = await worker(docx!, { inspect: true }, admission);
    if (actual.kind !== 'inspected') throw new Error(actual.kind);
    paragraphs[1000] = 'Уточнить текст документа в середине.';
    expect(actual.blocks.map(({ text }) => text)).toEqual(paragraphs);
    const text = execFileSync('pdftotext', ['-', '-'], {
      input: pdf!.bytes,
      encoding: 'utf8',
      maxBuffer: 4_000_000,
    });
    expect(text.replace(/\s+/gu, ' ')).toContain(paragraphs[1000]);
    expect(text).toMatch(/Абзац 1\.[\s\S]+Абзац 2000\./u);
  },
  45_000,
);
