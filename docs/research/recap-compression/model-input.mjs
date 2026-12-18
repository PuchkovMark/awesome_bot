// Локальная оценка только видимых частей запроса, без серверной обёртки и генерации.
// Передать каталог двух JSON из tencent/Hy4-flash ревизии 1e3e4005da28b6ef7f53c1298b09c8e00bfc659e.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { PreTrainedTokenizer } from '@huggingface/transformers';
import { summarizeMessages } from '../../../dist/core/chat-summaries/compress.js';

function meter(dir, hashes) {
  const [data, config] = ['tokenizer.json', 'tokenizer_config.json'].map((file, index) => {
    const bytes = readFileSync(join(dir, file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hashes[index]);
    return JSON.parse(bytes.toString('utf8'));
  });
  const tokenizer = new PreTrainedTokenizer(data, config);
  return (text) => {
    const ids = tokenizer.encode(text, { add_special_tokens: false });
    assert.equal(tokenizer.decode(ids), text);
    return ids.length;
  };
}
const hy = meter(process.argv[2], [
  '2e3f3d22065c2be5765ce99ab2410411ae338b32ce809ea20dcdb61d00198e83',
  '99454b593e1f893db010ab3d8968d32ff886e3711051e3e52243f0f6fc3b92dc',
]);
const ds = meter('src/llm/tokenizers/deepseek-v4.1-flash', [
  'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
  '6ac8c8dc065ed118161d02dd532749ae3f52c243deac27872134fae2f50d8547',
]);
const source = Array.from({ length: 1500 }, (_, index) => {
  const n = index + 1;
  const marker = [1, 126, 227, 250, 750, 1499].includes(n) ? ' Факт' + n : '';
  return {
    timestamp: Date.UTC(2026, 11, 14, 21) + n * 200,
    author: 'Ира',
    text: 'Строка ' + n + '. Я сверила цены на билеты, остались вопросы к маршруту.' + marker,
  };
});
const results = [];
for (const [size, limit] of [
  [250, 8000],
  [250, 32000],
  [250, 48000],
  [500, 96000],
  [1500, 256000],
]) {
  const samples = [];
  for (let start = 0; start < source.length; start += size) {
    await summarizeMessages(source.slice(start, start + size), 'Europe/Moscow', {
      sessionId: 'token-count',
      signal: new AbortController().signal,
      inputLimit: limit,
      outputLimit: 4096,
      async invoke(request) {
        const payload = request.messages[0].text;
        const batch = JSON.parse(payload);
        if (batch.rows) {
          samples.push({
            rows: batch.rows.length,
            hy: hy(payload) + hy(request.system),
            ds: ds(payload) + ds(request.system),
          });
        }
        return { kind: 'complete', text: 'Проверка.' };
      },
    });
  }
  const sum = (key) => samples.reduce((s, p) => s + p[key], 0);
  assert.equal(sum('rows'), source.length);
  results.push({
    size,
    limit,
    primary: samples.length,
    hyInput: sum('hy'),
    hyLargest: Math.max(...samples.map((p) => p.hy)),
    dsInput: sum('ds'),
    dsLargest: Math.max(...samples.map((p) => p.ds)),
  });
}
console.log(JSON.stringify(results, null, 2));
