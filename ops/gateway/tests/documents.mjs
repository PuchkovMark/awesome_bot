// Только стенд 189. В VK не попадают байты образцов или каталог OpenClaw.
// Для сравнения сохраняются отдельно лишь имена, типы, размеры и SHA-256.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [mode, fixture] = process.argv.slice(2);
const expected = join(fixture, '..', 'documents-189.json');
const title = 'OpenClaw VK test 189';

function pdf() {
  const line = 'BT /F1 18 Tf 80 640 Td (' + title + ') Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + line.length + ' >>\nstream\n' + line + 'endstream',
  ];
  let body = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  objects.forEach((object, i) => {
    offsets.push(String(body.length).padStart(10, '0') + ' 00000 n ');
    body += i + 1 + ' 0 obj\n' + object + '\nendobj\n';
  });
  const start = body.length;
  body += 'xref\n0 ' + offsets.length + '\n' + offsets.join('\n') + '\n';
  body +=
    'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return Buffer.from(body, 'ascii');
}
function rows(name) {
  return readFileSync(join(fixture, name), 'utf8').trim().split('\n').map(JSON.parse);
}

if (mode === 'prepare') {
  const { default: Presentation } = await import('pptxgenjs');
  const deck = new Presentation();
  deck.addSlide().addText(title, { x: 0.75, y: 1, w: 8, h: 1 });
  const files = [
    {
      name: 'stand-189.pptx',
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      bytes: await deck.write({ outputType: 'nodebuffer' }),
    },
    { name: 'stand-189.pdf', type: 'application/pdf', bytes: pdf() },
  ];
  const proof = files.map(({ name, type, bytes }) => ({
    name,
    type,
    size: bytes.length,
    hash: createHash('sha256').update(bytes).digest('hex'),
  }));
  writeFileSync(expected, JSON.stringify(proof), { flag: 'wx', mode: 0o600 });
  process.stdout.write(
    JSON.stringify(files.map(({ name, bytes }) => ({ name, data: bytes.toString('base64') }))),
  );
} else if (mode === 'verify') {
  const files = JSON.parse(readFileSync(expected, 'utf8'));
  const uploads = rows('calls.jsonl').filter((r) => r.method === 'private-document-189');
  const answers = rows('answers.jsonl');
  const sent = answers.filter(
    (r) =>
      r.text.includes('stand-189.') ||
      r.attachments?.some((a) => a.doc?.id === 1891 || a.doc?.id === 1892),
  );
  assert.equal(uploads.length, 2);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0].conversation_message_id, sent[1].conversation_message_id);
  assert.equal(
    answers.filter((row) => row.text === '[OpenClaw] Подготовлены два материала 189.').length,
    1,
  );
  for (const [i, file] of files.entries()) {
    const id = 1891 + i;
    assert.deepEqual(uploads[i], { method: 'private-document-189', peer: 73, id, ...file });
    assert.equal(sent[i].peer_id, 73);
    assert.equal(sent[i].text, '[OpenClaw] Файл «' + file.name + '».');
    assert.deepEqual(sent[i].attachments, [{ type: 'doc', doc: { owner_id: -42, id } }]);
  }
  assert.ok(!answers.some((row) => /\/workspace\/|\.vk-private\/|^MEDIA:/mu.test(row.text)));
  console.log(
    'Личка 189. Доставлены один PPTX и один PDF. Совпали тип, размер и SHA-256 каждого файла.',
  );
} else throw Error('Укажите prepare или verify.');
