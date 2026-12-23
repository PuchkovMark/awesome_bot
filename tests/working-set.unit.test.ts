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

test('после роста повторно сжимает только новые строки, сохраняет пары и проверенные факты', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ text: 'Строка ' + i }));
  const initial = { current: { text: 'Что решили?' }, persona: { name: 'А' }, history: rows };
  const request = llmRequest({
    [requestMeter]: (r) => {
      const body = JSON.parse(r.messages[0]!.text!);
      return body.history
        ? body.history.length * 53000 + r.messages.filter((m) => m.role === 'tool').length * 100000
        : 12000;
    },
    messages: [{ role: 'user', text: JSON.stringify(initial) }],
  });
  const shrink = historyCompactor();
  const starts: string[] = [];
  const pick = async (r: typeof request) => {
    const quote = JSON.parse(r.messages[0]!.text!).earlier[0].text;
    starts.push(quote);
    return JSON.stringify({ facts: [{ source: 1, quote }] });
  };
  const first = await shrink(request, 616000, pick);
  expect(estimateRequestInput(first)).toBe(318000);
  const pairs = [1, 2, 3].flatMap((i) => [
    { role: 'assistant' as const, toolCalls: [{ name: 'read', id: 'r' + i, arguments: '{}' }] },
    { role: 'tool' as const, callId: 'r' + i, text: 'Результат ' + i },
  ]);
  const grown = { ...request, messages: [...request.messages, ...pairs] };
  const next = await shrink(grown, 616000, pick);
  expect(estimateRequestInput(next)).toBe(406000);
  expect(next.messages.slice(1)).toEqual(pairs);
  expect(JSON.parse(next.messages[0]!.text!)).toMatchObject({
    current: initial.current,
    persona: initial.persona,
    history: rows.slice(8),
    earlier: {
      partial: true,
      excerpts: [
        { source: 1, quote: 'Строка 0' },
        { source: 5, quote: 'Строка 4' },
      ],
    },
  });
  expect(await shrink(grown, 616000, pick)).toEqual(next);
  expect(starts).toEqual(['Строка 0', 'Строка 4']);
  const shifted = { ...initial, history: rows.map((_, i) => ({ text: 'Другая ' + i })) };
  const changed = await shrink(
    { ...grown, messages: [{ role: 'user', text: JSON.stringify(shifted) }, ...pairs] },
    616000,
    pick,
  );
  expect(changed.messages[0]?.text).not.toContain('Строка');
});

test('при критической нагрузке ошибка разбора выдержек не блокирует пересборку', async () => {
  const compact = historyCompactor();
  const req = llmRequest({
    [requestMeter]: (r) => JSON.parse(r.messages[0]!.text!).history?.length * 1000 || 10,
    messages: [
      {
        role: 'user',
        text: JSON.stringify({
          current: { text: 'Проверь' },
          history: Array.from({ length: 10 }, (_, i) => ({ text: String(i) })),
        }),
      },
    ],
  });
  let calls = 0;
  const bad = async () => {
    calls++;
    return 'Не JSON';
  };
  expect(await compact(req, 11000, bad)).toBe(req);
  expect(await compact(req, 11000, bad)).toBe(req);
  expect(calls).toBe(1);
  expect(estimateRequestInput(await compact(req, 10000, bad))).toBeLessThan(10000);
});
