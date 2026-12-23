import { expect, test } from 'vitest';
import { matchesProduct, productQuery } from '../src/web-search/products';

const family = 'Samsung Galaxy A56';
const question = 'Найди на Ozon новый ' + family + ' 8/256 ГБ. Покажи цену без карты.';
const card = (version: string) => ({
  url: 'https://ozon.ru/product/phone-44/',
  title: family + ' ' + version,
});

test.each(['8/256', '8/256 ГБ', '8 ГБ/256 ГБ', '8GB / 256GB'])(
  'сохраняем запись %s один раз, учитываем эквивалентные карточки',
  (size) => {
    const query = productQuery(family + ' ' + size, question);
    expect(query).toBe(family + ' ' + size + ' без карты');
    for (const version of ['8/256', '8/256 ГБ', '8 ГБ / 256 ГБ', '8gb/256gb'])
      expect(matchesProduct(query, card(version)), version).toBe(true);
    for (const version of [
      '8/128 ГБ',
      '12/256 ГБ',
      '8/2560 ГБ',
      '8/256 ТБ',
      '256/8',
      '256 ГБ',
      '8/256 Pro',
    ])
      expect(matchesProduct(query, card(version)), version).toBe(false);
  },
);

test('пропущенный объём остаётся условием при сверке карточки', () => {
  const query = productQuery(family, question);
  expect(matchesProduct(query, card('8/256'))).toBe(true);
  expect(matchesProduct(query, card('8/128'))).toBe(false);
});
