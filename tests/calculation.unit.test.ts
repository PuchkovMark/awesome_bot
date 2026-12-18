import { expect, test } from 'vitest';
import { calculate } from '../src/tools/calculation';
const source = (ref: string, text: string) => ({ ref, text, messageIds: [1] });
const materials = new Map([
  ['price', source('price', 'Билет 104,55 руб. Скидка 10 %.')],
  ['people', source('people', '3 человека, 0 детей')],
  ['dates', source('dates', '2026-12-15T23:00 и 2026-12-16T00:00Z')],
]);
const left = { ref: 'price', quote: '104,55 руб', value: '104.55', unit: 'руб' };
const right = { ref: 'people', quote: '3 человека', value: '3', unit: 'человека' };
test('точная арифметика и единицы до округления', () => {
  expect(calculate({ operation: 'multiply', left, right }, materials)).toMatchObject({
    value: '313.65',
    unit: 'руб',
  });
  expect(
    calculate(
      {
        operation: 'percent',
        left,
        right: { ref: 'price', quote: '10 %', value: '10', unit: '%' },
      },
      materials,
    ),
  ).toMatchObject({ value: '10.46', rounding: 'half_away_from_zero' });
  expect(calculate({ operation: 'add', left, right }, materials)).toBeUndefined();
  expect(
    calculate(
      {
        operation: 'divide',
        left,
        right: { ref: 'people', quote: '0 детей', value: '0', unit: 'детей' },
      },
      materials,
    ),
  ).toBeUndefined();
  for (const value of ['100', '4', '104', '', '1+1', 'eval(0)'])
    expect(
      calculate({ operation: 'multiply', left: { ...left, value }, right }, materials),
    ).toBeUndefined();
});
test('календарные сутки и разница моментов с местным временем и UTC', () => {
  const d = (value: string) => ({ ref: 'dates', value, quote: value, unit: '' });
  const times = { left: d('2026-12-15T23:00'), right: d('2026-12-16T00:00Z'), precision: 0 };
  expect(
    calculate({ ...times, operation: 'hours_between' }, materials, 'Europe/Moscow')?.value,
  ).toBe('4');
  expect(
    calculate({ ...times, operation: 'days_between' }, materials, 'Europe/Moscow')?.value,
  ).toBe('1');
});
