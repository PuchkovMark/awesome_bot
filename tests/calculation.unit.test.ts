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

test.each([' ', '\u00a0', '\u202f'])(
  'сумма с разделителем %j, включая проверку границ цитаты',
  (space) => {
    const amount = '3' + space + '500';
    const price = amount + ' ₽';
    const m = new Map([
      [
        'current',
        source('current', JSON.stringify({ text: 'Аренда ' + price + ' в час. Всего 3 часа.' })),
      ],
    ]);
    const total = (value: string, quote = price) =>
      calculate(
        {
          operation: 'multiply',
          left: { ref: 'current', quote, value, unit: '₽' },
          right: { ref: 'current', quote: '3 часа', value: '3', unit: '' },
        },
        m,
      );
    expect(total('3500')).toMatchObject({ value: '10500.00', quote: '10500.00 ₽' });
    expect(total(amount)?.value).toBe('10500.00');
    expect(total('500')).toBeUndefined();
    expect(total('500', '500 ₽')).toBeUndefined();
    expect(total('3500', '3500 ₽')).toBeUndefined();
  },
);

test('два промежуточных результата в рублях складываются с сохранением единиц', () => {
  const m = new Map([
    ['current', source('current', 'Зал 3 500 ₽ на 3 часа, 16 человек по 850 ₽.')],
  ]);
  const num = (quote: string, value: string, unit: string) => ({
    ref: 'current',
    quote,
    value,
    unit,
  });
  const part = (ref: string, price: string, count: string, quote: string) => {
    const result = calculate(
      { operation: 'multiply', left: num(quote, price, '₽'), right: num(count, count, '') },
      m,
    )!;
    m.set(ref, source(ref, JSON.stringify(result)));
    return { ref, quote: result.quote, unit: result.unit, value: result.value };
  };
  const a = part('hall', '3500', '3', '3 500 ₽'),
    b = part('meal', '850', '16', '850 ₽');
  expect(calculate({ operation: 'add', left: a, right: b }, m)).toMatchObject({
    quote: '24100.00 ₽',
  });
  expect(calculate({ operation: 'add', left: a, right: { ...b, unit: '$' } }, m)).toBeUndefined();
});

test('цена за единицу и число оплаченных единиц дают совместимые суммы без подмены цитат', () => {
  const text = 'Аренда на 3 часа по 3500 рублей, ужин на 16 человек по 850 рублей.';
  const m = new Map([['current', source('current', text)]]);
  const line = (ref: string, price: string, count: string, unit: string) => {
    const left = { ref: 'current', quote: price + ' рублей', unit: 'рублей', value: price };
    const right = { ref: 'current', quote: count + ' ' + unit, value: count, unit: '' };
    const part = calculate({ operation: 'multiply', left, right }, m)!;
    expect(part.right.quote).toBe(count + ' ' + unit);
    expect(part.unit).toBe('рублей');
    expect(
      calculate({ operation: 'multiply', left, right: { ...right, value: '99' } }, m),
    ).toBeUndefined();
    m.set(ref, source(ref, JSON.stringify(part)));
    return { ref, quote: part.quote, value: part.value, unit: part.unit };
  };
  const rent = line('rent', '3500', '3', 'часа');
  const meal = line('meal', '850', '16', 'человек');
  for (const [left, right] of [
    [rent, meal],
    [meal, rent],
  ] as const) {
    expect(calculate({ operation: 'add', left, right }, m)?.quote).toBe('24100.00 рублей');
  }
});

test.each(['−', '-', '−  ', '−\u202f'])('знак %s сверяется и в цитате, и в полном поле', (sign) => {
  const quote = sign + '500 ₽';
  const m = new Map([['amount', source('amount', JSON.stringify({ text: quote + ' и 200 ₽' }))]]);
  const sum = (value: string, excerpt = quote) =>
    calculate(
      {
        operation: 'add',
        left: { ref: 'amount', quote: excerpt, value, unit: '₽' },
        right: { ref: 'amount', quote: '200 ₽', value: '200', unit: '₽' },
      },
      m,
    );
  expect(sum('500')).toBeUndefined();
  expect(sum('500', '500 ₽')).toBeUndefined();
  expect(sum('-500')).toMatchObject({ quote: '-300.00 ₽', left: { quote } });
  expect(sum(sign + '500')?.value).toBe('-300.00');
});

test.each(['мм', 'м²', 'м/с'])('единица м не подменяет %s даже на границе цитаты', (unit) => {
  const m = new Map([['measure', source('measure', '30 ' + unit + ' и 1 м.')]]);
  const operand = (value: string, quote: string) => ({ ref: 'measure', value, quote, unit: 'м' });
  for (const quote of ['30 м', '30 ' + unit]) {
    expect(
      calculate({ operation: 'add', left: operand('30', quote), right: operand('1', '1 м') }, m),
    ).toBeUndefined();
  }
});

test('Маяк. В смете слова остаются в цитатах, цифры подставлять вместо них нельзя', () => {
  const text =
    'Аренда зала — 3 500 ₽ в час за всю группу. Зал бронируется ровно на три часа. Заказано два рейса, туда и обратно. Каждый рейс стоит 4 600 ₽ за всю группу. Ужин — 850 ₽ с человека. Игровые материалы — 240 ₽ на каждого участника.';
  const values = new Map([
    ['doc', source('doc', text)],
    ['current', source('current', 'Будет 16 участников, начало в 18:45.')],
  ]);
  const charge = (price: string, quote: string, value: string, ref = 'doc') =>
    calculate(
      {
        operation: 'multiply',
        left: { ref: 'doc', value: price.replace(' ', ''), quote: price + ' ₽', unit: '₽' },
        right: { ref, value, quote, unit: '' },
      },
      values,
    );
  expect(charge('3 500', 'три часа', '3')).toBeUndefined();
  expect(charge('4 600', 'два рейса', '2')).toBeUndefined();
  expect(charge('4 600', '2 рейса', '2')).toBeUndefined();
  expect(charge('850', '16 участников', '16', 'current')?.quote).toBe('13600.00 ₽');
  expect(charge('240', '16 участников', '16', 'current')?.quote).toBe('3840.00 ₽');
});
