import { expect, test } from 'vitest';
import { checkSeating, longTaskChecks } from '../src/evals/long-tasks';
test('локальная оценка включает границу окна, выборку и четыре версии плана', () => {
  const checks = longTaskChecks();
  expect(checks.map((c) => c.outcome)).toEqual(['passed', 'passed']);
  expect(JSON.stringify(checks)).not.toContain('Цена 300');
});

test('сверка всех 36 мест замечает неверный стол игрока 9, даже когда вся рассадка верна', () => {
  const rounds = [
    [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
      [9, 10, 11, 12],
    ],
    [
      [1, 2, 5, 9],
      [3, 6, 7, 10],
      [4, 8, 11, 12],
    ],
    [
      [1, 3, 6, 11],
      [2, 7, 8, 9],
      [4, 5, 10, 12],
    ],
  ];
  const seats = [
    [1, 1, 1],
    [1, 1, 2],
    [1, 2, 1],
    [1, 3, 3],
    [2, 1, 3],
    [2, 2, 1],
    [2, 2, 2],
    [2, 3, 2],
    [3, 1, 2],
    [3, 2, 3],
    [3, 3, 1],
    [3, 3, 3],
  ];
  expect(checkSeating(rounds)).toBe(true);
  expect(checkSeating(rounds, seats)).toBe(true);
  expect(checkSeating(rounds, seats.slice(1))).toBe(false);
  expect(checkSeating(rounds, seats.with(8, [3, 1, 1]))).toBe(false);
  expect(
    checkSeating(
      rounds.with(2, [
        [4, 3, 2, 1],
        [2, 7, 8, 9],
        [4, 5, 10, 12],
      ]),
    ),
  ).toBe(false);
  expect(
    checkSeating(
      rounds.with(2, [
        [4, 3, 2, 1],
        [5, 7, 8, 9],
        [6, 10, 11, 12],
      ]),
    ),
  ).toBe(false);
});
