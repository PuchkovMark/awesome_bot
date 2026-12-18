import { expect, test } from 'vitest';
import { compactionLevel, historyCompactor } from '../src/core/context/compact-working-set';
import { workingSet } from '../src/core/context/working-set';
import { requestMeter } from '../src/contracts/request-meter';
import { estimateRequestInput } from '../src/core/context/budget';
import { llmRequest } from './helpers/llm-http';

test('границы давления и внезапная порция данных', () => {
  expect(
    [699, 700, 701, 849, 850, 851, 949, 950, 951, 3000].map((n) => compactionLevel(n, 1000)),
  ).toEqual([
    'normal',
    'select',
    'select',
    'select',
    'summarize',
    'summarize',
    'summarize',
    'rebuild',
    'rebuild',
    'rebuild',
  ]);
});
test('доступны начало, середина и конец, выбор подтверждается буквальным совпадением и не снимает отзыв', () => {
  let valid = true;
  const pages = workingSet(() => valid);
  const pad = ' данные'.repeat(80000);
  const text = 'начало 172' + pad + 'цена 330, поправка 350' + pad + 'конец 491';
  const ref = pages.observe('read_document', text);
  expect(ref).toBe('m1');
  expect(pages.observe('read_document', text)).toBe(ref);
  for (const token of ['начало 172', 'поправка 350', 'конец 491'])
    expect(pages.read(JSON.stringify({ ref, offset: text.indexOf(token) }))).toContain(token);
  expect(pages.read(JSON.stringify({ ref, quotes: ['поправка 250'] }))).toBeUndefined();
  const quotes = ['начало 172', 'цена 330, поправка 350', 'конец 491'];
  expect(pages.read(JSON.stringify({ ref, quotes }))).toContain('"selected":true');
  const result = pages.project(
    llmRequest({ messages: ['1', '2'].map((callId) => ({ role: 'tool', callId, text })) }),
  );
  const visible = JSON.stringify(result.messages);
  expect(visible).not.toContain(' данные');
  for (const q of quotes) expect(visible.split(q)).toHaveLength(2);
  expect(visible).toContain('partial');
  valid = false;
  expect(pages.read(JSON.stringify({ ref, offset: 0 }))).toBeUndefined();
  expect(workingSet(() => true).read(JSON.stringify({ ref, offset: 0 }))).toBeUndefined();
});

test.each([true, false])(
  'сжатие проверяет цитаты и сохраняет последнее уточнение. Группа %s',
  async (group) => {
    const history = Array.from({ length: 40 }, (_, i) => ({
      text: 'Число ' + i + ' ' + 'в'.repeat(300),
      author: 'X',
    }));
    const data = {
      current: { text: 'Проверь сумму' },
      reply: { text: 'Основание' },
      ...(group && { history }),
    };
    const request = llmRequest({
      [requestMeter]: (r) => r.messages.reduce((acc, m) => acc + (m.text?.length ?? 0), 300),
      messages: [
        ...(group
          ? []
          : history.map((row) => ({
              role: 'user' as const,
              text: JSON.stringify({ history: row }),
            }))),
        { role: 'user', text: JSON.stringify(data) },
      ],
    });
    const limit = Math.floor(estimateRequestInput(request) * 1.1);
    const compact = historyCompactor();
    let calls = 0;
    const reduce = async () => {
      calls++;
      return JSON.stringify({
        facts: [
          { source: 1, quote: 'Число 0' },
          { source: 2, quote: 'Подмена' },
        ],
      });
    };
    const reduced = await compact(request, limit, reduce);
    expect(estimateRequestInput(reduced) / limit).toBeLessThan(0.6);
    expect(estimateRequestInput(reduced) / limit).toBeGreaterThan(0.49);
    const text = JSON.stringify(reduced);
    expect(text).toContain('Число 0');
    expect(text).toContain('Число 39');
    expect(text).not.toContain('Подмена');
    expect(text).toContain('Основание');
    expect(text).toContain('Проверь сумму');
    await compact(request, limit, reduce);
    expect(calls).toBe(1);
  },
);
