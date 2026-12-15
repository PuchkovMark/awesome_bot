import { test, expect } from 'vitest';
import { corpus, wordErrors } from './fixtures/voice/benchmark';

test('синтетическая выборка содержит двенадцать разных вопросов с контрольными словами', () => {
  expect(new Set(corpus.map((entry) => entry.text)).size).toBe(12);
  for (const duration of [5, 20, 60])
    expect(corpus.filter((c) => c.seconds === duration)).toHaveLength(4);
  expect(wordErrors('Пенёк пришёл в среду', 'Пенек пришёл в пятницу')).toEqual({
    insert: 0,
    remove: 0,
    replace: 1,
    errors: 1,
    words: 4,
  });
  expect(wordErrors('книга для тебя', 'книга только для тебя').insert).toBe(1);
  expect(wordErrors('не надо', 'надо').remove).toBe(1);
});
