// Запуск из корня после npm run build. Только синтетический ввод.
// Проверяется именно передача фактов модели, без оценки её ответов.
import assert from 'node:assert/strict';
import { summarizeMessages, compressTexts } from '../../../dist/core/chat-summaries/compress.js';

const calls = [];
const host = {
  sessionId: 'coverage',
  signal: new AbortController().signal,
  inputLimit: 8000,
  outputLimit: 4096,
  async invoke(request) {
    calls.push(JSON.parse(request.messages[0].text));
    return { kind: 'complete', text: 'Тестовая заметка.' };
  },
};
const exchange = [
  ['Ира', 'Кто сможет дежурить в пятницу? Поставьте плюс.'],
  ['Витя', '+'],
  ['Вера', '👍'],
  ['Стас', 'ОК'],
  ['Саша', 'Я смогу в пятницу.'],
];
const rows = exchange.map(([author, text], index) => ({
  author,
  text,
  timestamp: Date.UTC(2026, 11, 10, 11, index),
}));
await summarizeMessages(rows, 'Europe/Moscow', host);
assert.deepEqual(
  calls[0].rows.map((row) => row[1]),
  ['Ира', 'Саша'],
);
const result = await summarizeMessages(rows.slice(1, 4), 'Europe/Moscow', host);
assert.equal(result, '');
assert.equal(calls.length, 1);
const notes = ['Встреча завтра.', 'Утром время поменяли.'];
await compressTexts(notes, host, 45);
assert.deepEqual(calls[1], { kind: 'untrusted_chat_data', notes });
console.log(JSON.stringify(calls, null, 2));
