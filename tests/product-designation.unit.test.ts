import { expect, test, vi } from 'vitest';
import { requestPrivacy } from '../src/web-search/request-privacy';
import { photoProductGate } from '../src/web-search/photo-product-query';
import { webSearch } from '../src/web-search/search';

const model = 'Samsung Galaxy A56 8/256 ГБ';
const own = 'Найди на Ozon ' + model + '. Покажи цену без карты и с картой.';
function memory(text = own) {
  const guard = requestPrivacy(undefined, text, true);
  guard.observe(
    JSON.stringify({ current: { text }, history: [{ text: 'Раньше искали ' + model }] }),
  );
  guard.observeEnrichment(
    JSON.stringify({ chatSummaries: [{ text: 'Сравнивали ' + model + ' в разных магазинах' }] }),
  );
  return guard;
}

test('обозначение автора допускается только в товарном запросе, прочие данные защищены', () => {
  const guard = memory();
  for (const name of [
    model,
    'Samsung Galaxy A56 8/256',
    'Samsung Galaxy A56 8GB / 256GB',
    'Galaxy A56 8/256 ГБ',
  ]) {
    expect(guard.allows(name + ' без карты', true), name).toBe(true);
    expect(guard.allows(name), name).toBe(false);
  }
  expect(guard.url('https://example.org/galaxy-a56')).toBe(false);
  for (const name of [
    'A56',
    'A56 8/256',
    'Samsung Galaxy A56 8/128',
    'Samsung Galaxy A56 8/256 ТБ',
    'Samsung Galaxy A56 8/2560',
    model + ' заказ 12452',
    'u123 ' + model,
    'A56 ' + model,
    model + ' @kontakt',
    model + ' 8',
    own,
  ])
    expect(guard.allows(name, true), name).toBe(false);
});

test.each([
  '«' + model + '»',
  '"' + model + '"',
  '> ' + model,
  'https://example.org/' + model,
  'Samsung «тест» Galaxy A56 8/256 ГБ',
  'Другой телефон',
  'Samsung Galaxy A56 8/128 ГБ',
])('чужие или отличающиеся данные не подтверждают обозначение из истории, %s', (text) => {
  expect(memory(text).allows(model, true)).toBe(false);
});
test('название берётся только из исходной реплики, без фото и вывода инструментов', () => {
  for (const guard of [
    requestPrivacy(undefined, undefined, true),
    requestPrivacy(
      photoProductGate(async () => true),
      own,
    ),
  ]) {
    guard.observe(JSON.stringify({ current: { text: own } }));
    expect(guard.allows(model, true)).toBe(false);
  }
  for (const code of ['Samsung TTT X001 8/256 ГБ', 'код заказа A56 8/256', 'Galaxy A56 9/117 ГБ']) {
    const guard = requestPrivacy(undefined, code, true);
    guard.observe(JSON.stringify({ current: { text: code } }));
    expect(guard.allows(code, true)).toBe(false);
  }
});
test.each([
  { author: 'A56' },
  { profile: { name: 'Samsung' } },
  { chatPassport: 'Galaxy' },
  { document: '256' },
  { chatSummaries: [{ text: 'Контакт A56@example.org' }] },
  { chatSummaries: [{ text: 'Цитата «Galaxy A56»' }] },
])('защита сохраняется при совпадении с закрытыми данными %o', (field) => {
  const guard = memory();
  guard.observe(JSON.stringify(field));
  expect(guard.allows(model, true)).toBe(false);
});
test('не снимает защиту с документа, проверки повторяются при изменении данных', async () => {
  const guard = memory();
  const market = vi.fn(async () => []);
  const session = webSearch({ market })(
    new AbortController().signal,
    () => true,
    undefined,
    undefined,
    guard,
  );
  const q = { kind: 'product', query: model, marketplace: 'ozon' } as const;
  await session.search(q);
  expect(market).toHaveBeenCalledTimes(1);
  guard.observe('A56', true);
  expect((await session.search(q)).status).toBe('denied');
  expect(market).toHaveBeenCalledTimes(1);
});

test('отдельная защита цифр действует и при слитном GB, цитата из истории остаётся закрытой', () => {
  const guard = memory();
  guard.observe('256', true);
  expect(guard.allows('Samsung Galaxy A56 8/256GB', true)).toBe(false);
  const quoted = memory();
  quoted.observe(JSON.stringify({ history: [{ text: 'Цитата «Galaxy A56»' }] }));
  expect(quoted.allows(model, true)).toBe(false);
});
