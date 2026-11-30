import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const revision = '614241f622f53c4eeff9890bdc4f31cfecc418b3';
const directory = resolve(
  process.argv[2] || process.env.HISTORY_MODEL_PATH || '.awesome-models/e5',
);
/** @type {Array<[string, number, string]>} */
const files = [
  ['config.json', 655, '60a2a84020f1d74cc53ea9e8c4e91cf4af6c2b68'],
  ['tokenizer_config.json', 443, '059214673d9d6d2ee319411e2ffec8c024b816d5'],
  ['special_tokens_map.json', 167, 'e0b1d18ecd0ae4ff1d47bd297d910c0cf83e504b'],
  ['tokenizer.json', 17082730, '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'],
  [
    'onnx/model.onnx',
    470268510,
    'ca456c06b3a9505ddfd9131408916dd79290368331e7d76bb621f1cba6bc8665',
  ],
];
/** @param {string} path @param {number} size @param {string} digest */
async function valid(path, size, digest) {
  if ((await stat(path).catch(() => null))?.size !== size) return false;
  const hash =
    digest.length === 40 ? createHash('sha1').update('blob ' + size + '\0') : createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex') === digest;
}
for (const [name, size, digest] of files) {
  const path = join(directory, name);
  if (await valid(path, size, digest)) continue;
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.part';
  try {
    const response = await globalThis.fetch(
      'https://huggingface.co/intfloat/multilingual-e5-small/resolve/' + revision + '/' + name,
    );
    if (!response.ok || !response.body)
      throw Error('Ошибка загрузки ' + name + ' (HTTP ' + response.status + ')');
    const file = await open(temporary, 'wx');
    try {
      await file.writeFile(response.body);
    } finally {
      await file.close();
    }
    if (!(await valid(temporary, size, digest)))
      throw Error('Контрольная сумма не совпала для ' + name);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
process.stdout.write('Модель E5 готова в ' + directory + '\n');
