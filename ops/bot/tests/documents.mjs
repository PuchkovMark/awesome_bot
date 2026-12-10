import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { readDocument } from './dist/documents/reader.js';
import { createDocumentConverter } from './dist/documents/converter.js';

const path = '/worker/worker.sock';
const file = { name: 'lecture.docx', bytes: await readFile('/fixture.docx') };
const signal = globalThis.AbortSignal.timeout(60_000);
const result = await readDocument(file, signal, path);
assert.equal(result.kind, 'read');
assert.ok(result.parts.some((part) => part.text.length > 0));
let starts = 0;
const converter = createDocumentConverter('smoke', path);
const pdf = await converter(
  file,
  { formats: ['pdf'] },
  {
    signal,
    timeMs: 60_000,
    start() {
      starts++;
      return true;
    },
  },
);
assert.equal(starts, 1);
assert.equal(pdf.kind, 'converted');
assert.equal(Buffer.from(pdf.files[0].bytes).subarray(0, 5).toString(), '%PDF-');
console.log('DOCX прочитан, PDF получен через сокет.');
