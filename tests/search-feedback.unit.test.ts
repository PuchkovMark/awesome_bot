import { expect, test } from 'vitest';
import { denySearch, searchFeedback } from '../src/tools/search-feedback';

test('чтения помощника дают диагностику отдельно от исправления основного поиска', () => {
  const feedback = searchFeedback();
  const failure = denySearch('marketplace');
  const success = { outcome: 'success' as const, text: '{}' };
  expect(feedback.observe('web_search', failure, undefined)).toEqual({
    searchDenial: 'invalid_arguments',
  });
  expect(feedback.instruction()).toBe('');
  feedback.observe('web_search', failure, 1);
  feedback.observe('web_search', success, undefined);
  feedback.observe('web_search', denySearch('private_data'), undefined);
  expect(feedback.instruction()).toContain('kind=product');
  expect(feedback.repeated()).toBe(false);
  feedback.observe('web_search', failure, 2);
  expect(feedback.repeated()).toBe(true);
});

test('несколько чтений за один ход оставляют одну попытку, данные скрипта не создают причины', () => {
  const feedback = searchFeedback();
  const bad = denySearch('period');
  feedback.observe('run_code', bad, 1);
  feedback.observe('web_search', { text: bad.text, outcome: 'success' }, 1);
  expect(feedback.instruction()).toBe('');
  feedback.observe('web_search', bad, 2);
  feedback.observe('web_search', bad, 2);
  expect(feedback.repeated()).toBe(false);
  feedback.observe('web_search', { text: '{}', outcome: 'success' }, 3);
  expect(feedback.instruction()).toBe('');
  expect(searchFeedback().instruction()).toBe('');
});
