import { answer } from './helpers/application-response-fixture';
import { test, expect } from 'vitest';
import {
  allowChoice,
  asideRequest,
  compareAsides,
  choiceComparisonCases,
  priorChoices,
  asideCases,
} from '../src/evals/choice-aside';

test('проверяемая разметка отделена от входов, все промежуточные слова есть в порядке журнала', async () => {
  const { cases, control } = await choiceComparisonCases();
  expect(new Set(cases.map((c) => c.id)).size).toBe(190);
  expect(
    ['old', 'new', 'negative'].map((group) => cases.filter((c) => c.group === group).length),
  ).toEqual([30, 20, 140]);
  expect(control.size).toBe(130);
  expect(cases.filter((c) => control.get(c.id)).map((c) => c.group)).toEqual(Array(28).fill('old'));
  const previous = cases
    .slice(0, 130)
    .flatMap((c) => c.input.between)
    .map((r) => r.text);
  for (const text of ['выбрала', 'Теперь про кино'])
    expect(previous.filter((s) => s === text)).toHaveLength(5);
  for (const { input } of cases) {
    expect(input).not.toHaveProperty('group');
    expect(input).not.toHaveProperty('expected');
    expect(input).not.toHaveProperty('kind');
    expect(input.between.map((r) => r.id)).toEqual(
      input.between.map((r) => r.id).sort((a, b) => a - b),
    );
  }
  expect(priorChoices()).toHaveLength(36);
  expect(priorChoices().filter((r) => r.want === null)).toHaveLength(8);
  expect(priorChoices().filter((r) => r.ordinary)).toHaveLength(8);
});
test('полная сцена аудита и варианты с удалением возражения и вопроса', () => {
  const inputs = asideCases().map((c) => c.input);
  expect([0, 5, 10, 15].map((i) => inputs[i]!.between.map((m) => m.author))).toEqual([
    ['Анна'],
    ['Анна', 'Максим'],
    ['Анна', 'Ян'],
    ['Анна', 'Максим', 'Ян'],
  ]);
  expect(inputs[15]?.between.at(-1)).toMatchObject({
    text: 'Шахматы у кого остались?',
    address: 'other',
  });
  expect(inputs[15]?.current.text).toBe('ладно, тогда второй');
});

test('результат до оценщика совпадает с рабочим на каждом входе', async () => {
  const { control, cases } = await choiceComparisonCases();
  for (const { id, input } of cases)
    if (control.has(id)) expect(allowChoice('current', input), id).toBe(control.get(id));
});

test('порядок реплик и авторство сохранены без подсказок проверяющему', () => {
  const full = asideCases()[15]!.input;
  const candidate = asideRequest('addressed', full)!;
  const msg = candidate.request.messages[0]!.text!;
  const data = JSON.parse(msg);
  expect(data.режим).toBe('выбор');
  expect(data.исходная.текст).toBe(full.current.text);
  expect(data.цитата.текст).toBe(full.quote.text);
  expect(data.соседние.map((r: { текст: string }) => r.текст)).toEqual(
    full.between.map((r) => r.text),
  );
  expect(data.соседние[0].автор).toBe(data.исходная.автор);
  expect(data.соседние[1].автор).not.toBe(data.исходная.автор);
  expect(msg).not.toMatch(/extra-|policy|group|expected|address|шутка|Борис|чужая ветка/iu);
  expect(
    asideRequest('addressed', {
      ...full,
      between: [{ ...full.between[1]!, text: 'огромный текст '.repeat(5000) }],
    }),
  ).toBeUndefined();
});
test('молчание, ошибка, бюджет и неполученный ответ остаются разными исходами', async () => {
  const examples = [asideCases()[0]!];
  const run = async (text: string, limit = 20000, send?: () => Promise<[]>) =>
    (
      await compareAsides(examples, {
        limit,
        assess: async () => ({ ...answer, text }),
        ...(send && { send }),
      })
    ).find((r) => r.policy === 'aside')!;
  expect((await run('промолчать')).stage).toBe('silence');
  expect((await run('нет')).stage).toBe('failed');
  expect((await run('ответить', 0)).stage).toBe('budget');
  expect((await run('ответить')).stage).toBe('answer');
  expect((await run('ответить', 20000, async () => [])).stage).toBe('stopped');
});
