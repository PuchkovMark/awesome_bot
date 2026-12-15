// Расшифровки получает только локальный процесс. В отчёт идут агрегаты.
import { readFileSync } from 'node:fs';
import { corpus as synthetic, words, wordErrors } from '../../../tests/fixtures/voice/benchmark.ts';
import { strict as assert } from 'node:assert';

const consented = process.argv[2] === '--consented';
const corpus = consented ? JSON.parse(readFileSync('corpus.json', 'utf8')) : synthetic;
const data = readFileSync(0, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
if (consented) {
  const keys = [...new Set(data.map((r) => r.engine + '-' + r.model))].sort();
  assert.deepEqual(keys, ['direct-base', 'direct-small', 'mcp-base', 'mcp-small']);
}
const decimal = new Map(
  Object.entries({
    одиннадцать: '11',
    семь: '7',
    три: '3',
    две: '2',
    четыре: '4',
    первого: '1',
    восьмое: '8',
  }),
);
const normalized = (text) =>
  ' ' +
  words(text)
    .map((word) => decimal.get(word) ?? word)
    .join(' ') +
  ' ';
const count = (text, marker) => normalized(text).split(normalized(marker)).length - 1;
const rounded = (x) => Math.round(x * 1000) / 1000;
for (const [key, records] of Object.entries(
  Object.groupBy(data, (r) => r.engine + '-' + r.model),
)) {
  const cold = records[0];
  assert.equal(records.length, corpus.length + 3);
  assert(cold.first && cold.clip === corpus[0].id);
  const timings = [];
  let cpu = 0,
    dateReviews = 0;
  const totals = { insert: 0, remove: 0, replace: 0, errors: 0, words: 0 };
  const markers = { dates: [0, 0], names: [0, 0], numbers: [0, 0], negation: [0, 0] };
  for (const sample of corpus) {
    const matches = records.filter((r) => !r.first && r.clip === sample.id);
    assert.equal(matches.length, 1);
    const result = matches[0];
    const errors = wordErrors(sample.text, result.text);
    if (consented && sample.dates.length && errors.errors) dateReviews++;
    for (const key in totals) totals[key] += errors[key];
    for (const [label, counts] of Object.entries(markers)) {
      for (const item of label === 'negation' && !consented ? ['не'] : sample[label]) {
        const expected = count(sample.text, item);
        counts[0] += Math.min(expected, count(result.text, item));
        counts[1] += expected;
      }
    }
    cpu += result.cpu;
    timings.push(result.ms / (sample.seconds * 1000));
  }
  timings.sort((a, b) => a - b);
  const mid = timings.length / 2;
  const controls = ['silence', 'noise'].map((clip) =>
    Number(words(records.find((r) => r.clip === clip).text).length > 0),
  );
  console.log(
    JSON.stringify({
      key,
      coldMs: cold.ms,
      coldCpu: cold.cpu,
      coldKiB: cold.rss,
      cpuMs: cpu,
      peakKiB: Math.max(...records.map((r) => r.rss)),
      ...(consented && { dateReviews, count: corpus.length }),
      median: rounded(
        timings.length % 2 ? timings[Math.floor(mid)] : (timings[mid - 1] + timings[mid]) / 2,
      ),
      p95: rounded(timings[Math.ceil(timings.length * 0.95) - 1]),
      ...totals,
      wer: rounded((100 * totals.errors) / totals.words),
      markers,
      controls,
    }),
  );
}
