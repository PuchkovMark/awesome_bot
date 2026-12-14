import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { maxDocumentBytes } from '../src/contracts/message-document';
import { conversionTimeoutMs, createDocumentConverter } from '../src/documents/converter';

const installed = existsSync('/usr/local/bin/document-worker');
if (!installed && process.env.TEST_DOCUMENT_CONVERTER === '1')
  throw new Error('Запустите проверки в образе Пенька по README.');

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
  'обработчик преобразует %s с таблицей',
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
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    expect(hash(fromPdf)).toBe(hash(text.replace(/\s/gu, '')));
    const decoded = await convert(docx!, { inspect: true }, limits());
    if (decoded.kind !== 'inspected') throw new Error(decoded.kind);
    expect(decoded.blocks.map(({ text }) => text)).toEqual(
      text.split('\n').filter((line) => line.trim()),
    );
  },
  100_000,
);

live(
  'пакет с распакованным объёмом свыше 64 МиБ отклоняется',
  async () => {
    const bytes = execFileSync('python3', [
      '-c',
      [
        'import io, sys, zipfile',
        'out = io.BytesIO()',
        'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:',
        '    z.writestr("[Content_Types].xml", "<Types/>")',
        '    z.writestr("word/document.xml", "<document/>")',
        '    with z.open("word/media/sample", "w") as part:',
        '        chunk = bytes(1024 * 1024)',
        '        for _ in range(64): part.write(chunk)',
        'sys.stdout.buffer.write(out.getvalue())',
      ].join('\n'),
    ]);
    expect(bytes.length).toBeLessThan(maxDocumentBytes);
    expect(
      await createDocumentConverter()(
        { name: 'большой пакет.docx', bytes },
        { formats: ['pdf'] },
        limits(),
      ),
    ).toEqual({ kind: 'package_limit' });
  },
  20_000,
);

live(
  'защищённый режим правки Word требует доступную копию',
  async () => {
    const source = await readFile(
      new URL('./fixtures/documents/editor-layout.docx', import.meta.url),
    );
    const bytes = execFileSync(
      'python3',
      [
        '-c',
        [
          'import io,sys,zipfile',
          'archive=io.BytesIO(sys.stdin.buffer.read())',
          'with zipfile.ZipFile(archive,"a") as z:',
          '    z.writestr("word/settings.xml", \'<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>\')',
          'sys.stdout.buffer.write(archive.getvalue())',
        ].join('\n'),
      ],
      { input: source },
    );
    expect(
      await createDocumentConverter()({ name: 'locked.docx', bytes }, { inspect: true }, limits()),
    ).toEqual({ kind: 'protected' });
  },
  20_000,
);

live(
  'проект VBA внутри DOCX отклоняется до выдачи Word или запуска Writer',
  async () => {
    const bytes = execFileSync(
      'python3',
      [
        '-c',
        [
          'import io,sys,zipfile',
          'out=io.BytesIO(sys.stdin.buffer.read())',
          'with zipfile.ZipFile(out,"a") as archive:',
          '    archive.writestr("word/vbaProject.bin", b"fixture")',
          'sys.stdout.buffer.write(out.getvalue())',
        ].join('\n'),
      ],
      { input: await readFile(new URL('./fixtures/documents/lecture.docx', import.meta.url)) },
    );
    expect(
      await createDocumentConverter()(
        { name: 'lecture.docx', bytes },
        { formats: ['docx', 'pdf'] },
        limits(),
      ),
    ).toEqual({ kind: 'unsupported' });
  },
  20_000,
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

live(
  'создание Word и многостраничной памятки PDF из блоков',
  async () => {
    const create = createDocumentConverter().create;
    const blocks = [
      { kind: 'heading', text: 'Памятка для похода' },
      ...Array.from({ length: 95 }, (_, i) => ({
        kind: 'paragraph',
        text: 'Пункт ' + (i + 1) + '. Проверь снаряжение.',
      })),
      { kind: 'paragraph', text: 'Последний пункт — взять карту.' },
    ];
    const content = JSON.stringify({ blocks });
    const word = await create('docx', content, limits());
    const pdf = await create('pdf', content, limits());
    if (word.kind !== 'converted' || pdf.kind !== 'converted') throw Error('Документы не созданы');
    const decoded = execFileSync(
      'python3',
      [
        '-c',
        [
          'import io, sys, zipfile, xml.etree.ElementTree as ET',
          'z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))',
          'w="{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"',
          'root=ET.fromstring(z.read("word/document.xml"))',
          'print(root.find(".//"+w+"pStyle").attrib[w+"val"])',
          'print("\\n".join(p.text or "" for p in root.iter(w+"t")))',
        ].join('\n'),
      ],
      { input: word.files[0]!.bytes, encoding: 'utf8' },
    )
      .trim()
      .split('\n');
    expect(decoded).toEqual(['Heading1', ...blocks.map((b) => b.text)]);
    const pages = pdfText(pdf.files[0]!.bytes).trimEnd().split('\f');
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]).toContain('Памятка для похода');
    expect(pages.at(-1)).toContain('Последний пункт — взять карту.');
  },
  30_000,
);
