import { test, expect } from 'vitest';
import { renderGreeting } from '../../src/core/greetings/text';
test('явный текст приветствия не добавляет вступление и повторно не раскрывает подстановки', () => {
  const input = {
    opening: 'Добро пожаловать!',
    count: 1,
    custom: true,
    name: '{правила}',
    rules: 'Закрыто',
    template: 'Привет, {имя}! @all',
  };
  expect(renderGreeting(input).text).toBe('Привет, {правила}! @\u200ball');
  expect(renderGreeting({ ...input, template: '{профиль}', count: 2 })).toEqual({
    text: input.opening,
    fallback: true,
  });
});
