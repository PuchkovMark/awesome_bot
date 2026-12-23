import { expect, test, vi } from 'vitest';
import { searchOutput } from '../src/tools/search-output';

test.each([
  '<｜DSML｜ calls>\n<｜DSML｜ invoke name="web_search">поиск</｜DSML｜ invoke>\n</｜DSML｜ calls>',
  '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="run_code">',
  'Текст перед оборванным вызовом </||DSML|| parameter>',
  'Уже нашёл! <|DSML| function_calls><|DSML| invoke name="run_code"',
  '<dsml:invoke name="web_search">',
  '<｜DSML',
  '</｜DSML｜ parameter>',
])('блок заменяется безопасным результатом без исполнения, пример %#', (text) => {
  expect(searchOutput(text, 'Поищи на Озоне', () => 'Результаты')).toBe('Результаты');
  expect(searchOutput(text, 'Поищи на Озоне', () => undefined)).toBeUndefined();
});

test('объяснение литерала не вызывает поиск или подстановку результата', () => {
  const fallback = vi.fn();
  expect(searchOutput('DSML — формат вызовов.', 'Что означает DSML?', fallback)).toBe(
    'DSML — формат вызовов.',
  );
  expect(
    searchOutput('Это `<｜DSML｜ calls>` в начале вызова.', 'Объясни <｜DSML｜ calls>', fallback),
  ).toBe('Это [пример вызова] в начале вызова.');
  expect(fallback).not.toHaveBeenCalled();
});
