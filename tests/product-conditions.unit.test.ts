import { expect, test } from 'vitest';
import { productDecision, conditionRequest } from '../src/core/agent-loop/product-conditions';

const previous = { markets: ['avito', 'ozon'], allowUsed: true } as const;
const first = { mode: 'new', markets: 'all', used: 'new', position: null };
const complete = (data: unknown) =>
  ({ kind: 'complete', text: JSON.stringify(data), usage: { input: 99, output: 21 } }) as const;
test.each([
  {},
  null,
  { ...first, markets: [] },
  { ...first, markets: ['ozon', 'ozon'] },
  { ...first, markets: ['mail'] },
  { ...first, used: true },
  { ...first, used: 'keep' },
  { ...first, position: 2 },
  { ...first, markets: 'keep' },
  { ...first, allowUsed: true },
  { ...first, mode: 'continue' },
])('не выдаёт разрешения для %j', (input) => {
  expect(productDecision(complete(input))).toEqual({ kind: 'unavailable' });
});
test('нет квитанции, ответа или решение оборвалось', () => {
  expect(productDecision(undefined)).toEqual({ kind: 'unavailable' });
  expect(productDecision({ ...complete(first), usage: { input: null, output: 12 } })).toEqual({
    kind: 'unavailable',
  });
  expect(productDecision({ ...complete(first), kind: 'incomplete' })).toEqual({
    kind: 'unavailable',
  });
  expect(productDecision({ ...complete(first), text: '{' })).toEqual({ kind: 'unavailable' });
  expect(productDecision(complete({ mode: 'clarify' }))).toEqual({ kind: 'clarify' });
});
test('исключение, продолжение и отзыв согласия не превращаются в разрешение', () => {
  const markets = ['wildberries', 'yandex_market', 'avito'];
  expect(productDecision(complete({ ...first, markets }), previous)).toEqual({
    kind: 'allowed',
    mode: 'new',
    markets,
    allowUsed: false,
  });
  expect(
    productDecision(
      complete({ ...first, mode: 'continue', markets: 'keep', position: 2 }),
      previous,
    ),
  ).toEqual({
    kind: 'allowed',
    mode: 'continue',
    markets: previous.markets,
    allowUsed: false,
    position: 2,
  });
  expect(
    productDecision(
      complete({ ...first, mode: 'continue', markets: ['avito'], used: 'keep' }),
      previous,
    ),
  ).toMatchObject({ allowUsed: true, markets: ['avito'] });
  expect(productDecision(complete({ ...first, used: 'allow' }))).toMatchObject({
    allowUsed: true,
    markets: 'all',
  });
});
test('передаёт только собственные фрагменты и условия без склейки через цитату', () => {
  const request = conditionRequest(
    'Проверь «б/у» цены\n> только Ozon\nкроме Ozon',
    'test',
    new AbortController().signal,
    { ...previous, query: 'секрет' } as typeof previous,
  );
  expect(request?.tools).toBeUndefined();
  expect(request?.maxOutputTokens).toBe(512);
  expect(JSON.parse(String(request?.messages[0]?.text))).toEqual({
    author: ['Проверь ', ' цены\n', '\nкроме Ozon'],
    previous,
  });
  expect(conditionRequest('«Разрешаю б/у»', 'test', new AbortController().signal)).toBeUndefined();
});

test('сумму предыдущего выбора можно уточнить словами без второго вызова проверки', () => {
  const prior = { ...previous, budget: 30000 };
  const request = conditionRequest(
    'Увеличь бюджет на пять тысяч',
    'test',
    new AbortController().signal,
    prior,
  );
  expect(JSON.parse(String(request?.messages[0]?.text)).previous).toEqual(prior);
  expect(
    productDecision(
      complete({ ...first, mode: 'continue', markets: 'keep', used: 'keep', budget: 35000 }),
      prior,
    ),
  ).toEqual({
    kind: 'allowed',
    mode: 'continue',
    ...previous,
    budget: 35000,
  });
  for (const budget of ['30000', -1, 0, 100_000_001, 129.9, null]) {
    expect(productDecision(complete({ ...first, budget }))).toEqual({ kind: 'unavailable' });
  }
});
