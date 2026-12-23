import { expect, test } from 'vitest';
import { formatGreeting } from '../src/core/greetings/text';

test('имя добавляется только к личному приветствию, формулировка модели сохраняется', () => {
  const opening = 'Рад встрече!';
  expect(formatGreeting({ count: 1, opening, name: 'Саша' })).toBe('Саша! Рад встрече!');
  expect(formatGreeting({ count: 1, opening })).toBe(opening);
  expect(formatGreeting({ count: 2, opening, name: 'Саша' })).toBe(opening);
  expect(formatGreeting({ count: 1, opening, template: 'Правила клуба.' })).toBe(
    'Рад встрече!\nПравила клуба.',
  );
});

test('шаблон подставляет только доступные материалы и убирает прежнюю подстановку анкеты', () => {
  const options = {
    count: 1,
    opening: 'Добро пожаловать в беседу!',
    name: '{персонаж}',
    template: '{приветствие}\n{персонаж}. {правила}\n{профиль}\n{анкета}{анкета}',
    persona: 'Лесной сторож',
    rules: 'Берегите лес.',
    facts: [{ fieldKey: 'interest', value: 'шахматы' }],
  };
  const text =
    '{персонаж}! Добро пожаловать в беседу!\nЛесной сторож. Берегите лес.\ninterest: шахматы';
  expect(formatGreeting(options)).toBe(text);
  expect(formatGreeting({ ...options, template: 'x'.repeat(4000) })).toBe(
    '{персонаж}! Добро пожаловать в беседу!',
  );
});
