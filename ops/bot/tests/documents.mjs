import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFile, readdir } from 'node:fs/promises';
import { readDocument } from './dist/documents/reader.js';
import { createDocumentConverter } from './dist/documents/converter.js';

const profiles = async () =>
  (await readdir('/tmp')).filter((name) => name.startsWith('penek-document-'));
const initial = await profiles();
const signal = globalThis.AbortSignal.timeout(90_000);
const file = async (name) => ({ name, bytes: await readFile('/fixtures/' + name) });
for (const [name, expected] of [
  ['lecture.docx', 'Маяк'],
  ['text.pdf', 'Обсерватория'],
  ['costs.xlsx', '337'],
  ['deadlines.pptx', '15 июня'],
]) {
  const result = await readDocument(await file(name), signal);
  assert.equal(result.kind, 'read', name + ' / ' + result.kind);
  assert.ok(
    result.parts.some((part) => part.text.includes(expected)),
    name,
  );
}

let starts = 0;
const converter = createDocumentConverter();
const controls = {
  signal,
  timeMs: 60_000,
  start() {
    starts++;
    return true;
  },
};
const pair = await converter(await file('lecture.doc'), { formats: ['docx', 'pdf'] }, controls);
assert.equal(pair.kind, 'converted');
assert.equal(pair.files.length, 2);
assert.equal(Buffer.from(pair.files[0].bytes).subarray(0, 2).toString(), 'PK');
assert.equal(Buffer.from(pair.files[1].bytes).subarray(0, 5).toString(), '%PDF-');
const workbook = await converter.create(
  'xlsx',
  JSON.stringify({ headers: ['Число'], rows: [[123]] }),
  controls,
);
assert.equal(workbook.kind, 'converted');
assert.equal(workbook.files[0]?.name, 'document.xlsx');
assert.equal(Buffer.from(workbook.files[0].bytes).subarray(0, 2).toString(), 'PK');
assert.equal(starts, 2);
assert.deepEqual(await profiles(), initial);
console.log('Внутри Пенька прочитаны DOCX, PDF, XLSX и PPTX, получены Word, PDF и Excel.');
