import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { maxDocumentBytes } from '../src/contracts/message-document';
import {
  conversionImage,
  conversionTimeoutMs,
  createDocumentConverter,
} from '../src/documents/converter';

let installed = false;
try {
  execFileSync('docker', ['image', 'inspect', conversionImage], { stdio: 'ignore' });
  installed = true;
} catch {
  if (process.env.TEST_DOCUMENT_CONVERTER === '1')
    throw new Error('Соберите образ конвертера по README.');
}
const live = test.skipIf(!installed);
const limits = (signal = new AbortController().signal) => ({
  signal,
  timeMs: conversionTimeoutMs,
  start: () => true as const,
});

export function pdfText(bytes: Uint8Array) {
  return execFileSync('pdftotext', ['-layout', '-', '-'], {
    input: bytes,
    encoding: 'utf8',
    maxBuffer: 24 * 1024 * 1024,
  });
}

test('предел исходника проверяется до допуска к обработке', async () => {
  const start = vi.fn(() => true as const);
  expect(
    await createDocumentConverter()(
      { name: 'длинный.txt', bytes: Buffer.alloc(maxDocumentBytes + 1) },
      { formats: ['docx', 'pdf'] },
      { ...limits(), start },
    ),
  ).toEqual({ kind: 'file_limit' });
  expect(start).not.toHaveBeenCalled();
});

live.each(['lecture.doc', 'lecture.docx'])(
  'контейнер преобразует %s с таблицей',
  async (name) => {
    const input = await readFile(new URL('./fixtures/documents/' + name, import.meta.url));
    const convert = createDocumentConverter();
    const result = await convert({ name, bytes: input }, { formats: ['docx', 'pdf'] }, limits());
    expect(result).toMatchObject({ kind: 'converted', errors: {} });
    if (result.kind !== 'converted') throw new Error('Ожидались два файла');
    const [docx, pdf] = result.files;
    expect(docx?.name).toBe('document.docx');
    expect(pdf?.name).toBe('document.pdf');
    expect(pdfText(pdf!.bytes)).toMatch(
      /Маяк[\s\S]+Проверка зачетов[\s\S]+через неделю[\s\S]+Музей/u,
    );
  },
  30_000,
);

live(
  'русский TXT размером 8 МиБ целиком попадает в обе редакции',
  async () => {
    const convert = createDocumentConverter();
    const line = '- Строка с кириллицей и номером 123. '.repeat(9).trimEnd() + '\n';
    const prefix = 'Проверка начала\n\n';
    const suffix = '\nПроверка конца';
    const size = maxDocumentBytes - Buffer.byteLength(prefix + suffix);
    const rows = Math.floor(size / Buffer.byteLength(line));
    const padding = size - rows * Buffer.byteLength(line);
    const text = prefix + line.repeat(rows) + 'x'.repeat(padding) + suffix;
    const input = Buffer.from(text);
    expect(input.length).toBe(maxDocumentBytes);
    const result = await convert(
      { name: 'текст.txt', bytes: input },
      { formats: ['docx', 'pdf'] },
      limits(),
    );
    if (result.kind !== 'converted') throw new Error(result.kind);
    expect(result.errors).toEqual({});
    const [docx, pdf] = result.files;
    const fromPdf = pdfText(pdf!.bytes).replace(/\s/gu, '');
    expect(fromPdf.length).toBe(text.replace(/\s/gu, '').length);
    expect(fromPdf.endsWith('Проверкаконца')).toBe(true);
    const decoded = await convert(docx!, { inspect: true }, limits());
    if (decoded.kind !== 'inspected') throw new Error(decoded.kind);
    expect(decoded.blocks.map(({ text }) => text)).toEqual(
      text.split('\n').filter((line) => line.trim()),
    );
  },
  100_000,
);

live(
  'отмена освобождает конвертер для следующей просьбы',
  async () => {
    const convert = createDocumentConverter();
    const file = { name: 'записка.txt', bytes: Buffer.from('Содержание') };
    const controller = new AbortController();
    const start = () => {
      controller.abort();
      return true as const;
    };
    expect(
      await convert(file, { formats: ['pdf'] }, { ...limits(controller.signal), start }),
    ).toEqual({ kind: 'cancelled' });
    expect(await convert(file, { formats: ['docx'] }, limits())).toMatchObject({
      kind: 'converted',
      files: [{ name: 'document.docx' }],
    });
  },
  20_000,
);
