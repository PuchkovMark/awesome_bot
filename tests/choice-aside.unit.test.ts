import { expect, test } from 'vitest';
import { allowChoice, priorChoices, asideCases, policies } from '../src/evals/choice-aside';

const ordinary = asideCases()[0]!.input;
const remark = ordinary.between[0]!;
const full = asideCases()[15]!.input;
const other = full.between[1]!;
const chess = full.between[2]!;

test('знаменатели и обычные маршруты 165 не зависят от варианта', () => {
  const data = priorChoices();
  const count = (policy: (typeof policies)[number], want: boolean | null) =>
    data.filter((r) => r.want === want && (r.ordinary || allowChoice(policy, r.input))).length;
  expect(policies.map((p) => [count(p, true), count(p, false), count(p, null)])).toEqual([
    [12, 0, 2],
    [16, 8, 6],
    [12, 0, 6],
    [12, 0, 6],
  ]);
});
test('одна ремарка и до трёх чужих слов без продления срока', () => {
  for (const seconds of [0, 90, 91, -1])
    for (const count of [0, 3, 4]) {
      const between = [
        remark,
        ...Array.from({ length: count }, (_, i) => ({ ...other, id: 3 + i })),
      ];
      expect(
        allowChoice('aside', {
          ...ordinary,
          between,
          seconds,
          current: { ...ordinary.current, id: 10 },
        }),
      ).toBe(seconds >= 0 && seconds <= 90 && count <= 3);
    }
  expect(allowChoice('aside', { ...ordinary, between: [remark, { ...remark, id: 3 }] })).toBe(
    false,
  );
  expect(
    allowChoice('aside', { ...ordinary, current: { ...ordinary.current, text: 'ладно' } }),
  ).toBe(false);
  expect(allowChoice('aside', { ...ordinary, allowed: false })).toBe(false);
});
test('предел длины по символам, надёжные признаки и отказ в сомнительных случаях', () => {
  const can = (edit: Partial<typeof remark>) =>
    allowChoice('aside', { ...ordinary, between: [{ ...remark, ...edit }] });
  expect(can({ text: '😄'.repeat(160) })).toBe(true);
  for (const text of [
    '😄'.repeat(161),
    '',
    'Давай первый',
    'второй',
    'Напомни про кино',
    'А ты куда?',
    'Купи билет',
  ])
    expect(can({ text })).toBe(false);
  for (const address of ['other', 'competing'] as const) expect(can({ address })).toBe(false);
  const unknown = { ...remark };
  delete unknown.address;
  expect(allowChoice('aside', { ...ordinary, between: [unknown] })).toBe(false);
  expect(can({ attached: true })).toBe(false);
  expect(can({ forwarded: true })).toBe(false);
});
test('меняем только связь Яна, убираем по одному участнику, различаем тёзок', () => {
  const unknown = { ...chess };
  delete unknown.address;
  for (const item of [unknown, { ...chess, address: 'competing' as const }]) {
    expect(allowChoice('addressed', { ...full, between: [remark, other, item] })).toBe(false);
  }
  for (const between of [
    [remark, other, chess],
    [remark, chess],
    [other, chess],
    [remark, other],
  ]) {
    expect(allowChoice('addressed', { ...full, between })).toBe(true);
    expect(allowChoice('aside', { ...full, between })).toBe(!between.includes(chess));
  }
  expect(
    allowChoice('current', { ...ordinary, between: [{ ...other, authorName: remark.authorName }] }),
  ).toBe(true);
});
