import { expect, test } from 'vitest';
import { priceLimit, productQuery } from '../src/web-search/products';
import { base } from './fixtures/direct-markets';

test.each([
  'вес до 250 г',
  'с доставкой до 20 декабря',
  'в кредит до 2027 года',
  'до 3 штук',
  'до 2 дней',
  'до 10 тысяч оборотов',
  'до 3 кг',
  'до 18:25',
])('величина «%s» не задаёт денежное ограничение', (value) => {
  expect(priceLimit(value)).toBeUndefined();
  expect(priceLimit(value + ', цена до 30 000 ₽')).toBe(30000);
  expect(priceLimit('Не дороже 30 тыс. руб., ' + value)).toBe(30000);
  expect(priceLimit(value + ' за 30 000 рублей')).toBe(30000);
});

test('убирает из запроса поставщику только денежный предел', () => {
  const query = base.query + ' весом до 250 г до 30 000 ₽';
  expect(productQuery(query, query).trim()).toBe(base.query + ' весом до 250 г');
  expect(priceLimit('Бюджет 25000')).toBe(25000);
  expect(priceLimit('Galaxy A56 до 30к')).toBe(30000);
});
