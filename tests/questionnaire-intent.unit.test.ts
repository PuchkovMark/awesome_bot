import { expect, test } from 'vitest';
import {
  questionnaireIntent,
  skipEvidence,
  answerAtPosition,
} from '../src/core/questionnaire/intent';

test('цель обрабатывается отдельно от цитаты и распределения по полям', () => {
  expect(questionnaireIntent('{"intent":"view_self"}')).toBe('view_self');
  for (const value of [
    'null',
    '{"intent":"save"}',
    '{"intent":"answers","tool":"write"}',
    '{}',
    'так',
  ])
    expect(questionnaireIntent(value)).toBe('unclear');
  const evidence = '{"skipAll":"Пропускаю всё"}';
  expect(skipEvidence('Пропускаю всё.', evidence)).toBe('Пропускаю всё');
  expect(skipEvidence('Я не говорил «Пропускаю всё»', evidence)).toBeNull();
  expect(skipEvidence('Пропускаю всё.', '{"1":null}')).toBeNull();
  expect(answerAtPosition('1. Лена\n2. Москва', 1, 'Москва')).toBe(false);
  expect(answerAtPosition('1. Лена\n2. Москва', 2, 'Москва')).toBe(true);
  expect(answerAtPosition('«Ирина»', 1, 'Ирина')).toBe(false);
  expect(answerAtPosition('Пенёк, .', 1, '.')).toBe(false);
  expect(answerAtPosition('Ия', 2, 'Ия')).toBe(true);
});
