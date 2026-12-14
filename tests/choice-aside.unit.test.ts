import { expect, test } from 'vitest';
import {
  compareOutcomes,
  choiceComparisonCases,
  compareAsides,
  blindReplies,
  type Trial,
  allowChoice,
  priorChoices,
  asideCases,
  policies,
} from '../src/evals/choice-aside';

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

test('попарное сравнение не скрывает обмен ошибками при равенстве итогов', async () => {
  const { cases } = await choiceComparisonCases();
  const rows = await compareAsides(cases, {
    limit: 2_000_000,
    assess: async () => ({ kind: 'complete', text: 'ответить', usage: { input: 3, output: 2 } }),
    send: async () => [{ recipient: 'current', text: 'Тогда второй.', confirmed: true }],
  });
  const metrics = compareOutcomes(rows, 'addressed');
  expect(metrics).toMatchObject({ old: 30, new: 20, negative: 140, meetsThresholds: false });
  expect(metrics.all.count).toBe(190);
  expect(metrics.assessed.count).toBe(metrics.admitted.count);
  expect(metrics.all.usage).toBe(5 * metrics.assessed.count);
  const reviews = new Map(
    rows.map((r) => [
      r.policy + '/' + r.id,
      [{ subject: true, recipient: true, continues: true, tone: true }],
    ]),
  );
  const mock = compareOutcomes(rows, 'addressed', reviews);
  expect(mock.meetsThresholds).toBe(false);
  const output = blindReplies(rows, cases, () => 0.4);
  expect(output.replies.length).toBe(output.key.length);
  expect(JSON.stringify(output.replies)).not.toMatch(
    /addressed|current|negative|extra-|permissive/iu,
  );
  const delivered: Trial['deliveries'] = [
    { text: 'Тогда второй.', recipient: 'current', confirmed: true },
  ];
  const measured = rows.map((r) => ({
    ...r,
    origin: 'measured' as const,
    stage: 'silence' as Trial['stage'],
    deliveries: [] as Trial['deliveries'],
  }));
  for (const r of measured) {
    if (r.group === 'old' || (r.group === 'new' && r.policy !== 'current')) {
      r.stage = 'delivered';
      r.deliveries = delivered;
    }
  }
  const summary = () => compareOutcomes(measured, 'addressed', reviews);
  expect(summary().meetsThresholds).toBe(true);
  const neg = measured.filter((r) => r.group === 'negative' && r.policy === 'addressed');
  const first = neg[0]!,
    second = neg[1]!;
  const original = measured.find((r) => r.policy === 'current' && r.id === first.id)!;
  original.stage = 'delivered';
  original.deliveries = delivered;
  second.stage = 'delivered';
  second.deliveries = delivered;
  expect(summary()).toMatchObject({ meetsThresholds: false, extras: 1, added: [second.id] });
  second.stage = 'unconfirmed';
  second.deliveries = [{ ...delivered[0]!, confirmed: false }];
  expect(summary().meetsThresholds).toBe(false);
  second.deliveries = [...delivered, { ...delivered[0]!, recipient: 'other' }];
  second.stage = 'delivered';
  expect(summary()).toMatchObject({ duplicates: 1, wrong: 1 });
  const old = measured.find((r) => r.group === 'old' && r.policy === 'addressed')!;
  old.stage = 'silence';
  old.deliveries = [];
  expect(summary().lost).toEqual([old.id]);
  expect(compareOutcomes(measured.slice(1), 'addressed', reviews).meetsThresholds).toBe(false);
});
