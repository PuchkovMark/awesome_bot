import { expect, test } from 'vitest';
import { delegationBudget } from '../src/core/agent-loop/delegation-budget';

test('6 + 5 + 5, четыре чтения, два вывода и один финал', () => {
  const b = delegationBudget(6, true);
  expect(b.limit()).toBe(6);
  expect(b.available(1, 1)).toBe(true);
  expect(b.limit()).toBe(6);
  b.sent(1, 0);
  expect(b.limit()).toBe(11);
  expect(b.sent(1, 0)).toBe(false);
  b.sent(2, 0);
  expect(b.limit()).toBe(16);
  expect(b.available(3, 1)).toBe(false);
  for (let step = 1; step < 9; step++) {
    expect(b.available(1, 1)).toBe(true);
    b.sent(1, step);
  }
  expect(b.available(1, 1)).toBe(false);
  for (let step = 1; step <= 4; step++) {
    expect(b.available(2, 1)).toBe(true);
    b.sent(2, step);
  }
  expect(b.used() + 2).toBe(16);
  expect(b.available(2, 1)).toBe(false);
  expect(b.available(1, 2)).toBe(false);
});

test('отказ до отправки и повтор не расширяют окно шагов', () => {
  const b = delegationBudget(6, true);
  expect(b.finish(1)).toBe(false);
  expect(b.sent(1, 0)).toBe(false);
  expect(b.limit()).toBe(6);
  expect(b.sent(2, 0)).toBe(true);
  expect(b.sent(2, 0)).toBe(false);
  expect(b.used()).toBe(1);
  expect(b.limit()).toBe(11);
});

test.each([false, true])(
  'принятая просьба сохраняет счётчики и две ветви, расширенный режим %s',
  (expanded) => {
    const b = delegationBudget(6, expanded, true);
    expect(b.limit()).toBe(Infinity);
    for (let step = 0; step < 70; step++)
      for (const branch of [1, 2]) {
        expect(b.available(branch, 100)).toBe(true);
        expect(b.sent(branch, step)).toBe(true);
        expect(b.sent(branch, step)).toBe(false);
      }
    expect(b.used()).toBe(140);
    expect(b.finish(1)).toBe(true);
    expect(b.available(1, 100)).toBe(false);
    expect(b.available(2, 100)).toBe(true);
    expect(b.available(3, 100)).toBe(false);
  },
);
