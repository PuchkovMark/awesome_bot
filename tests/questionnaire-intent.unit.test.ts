import { expect, test } from 'vitest';
import {
  questionnaireIntent,
  skipEvidence,
  answerAtPosition,
  answerEvidence,
  confirmsSkip,
} from '../src/core/questionnaire/intent';
import { legacyQuestionnaire } from '../src/core/questionnaires/legacy-template';

test('вопрос о просмотре не подтверждает ни ответ, ни пропуск даже при цитировании одного слова', () => {
  for (const text of [
    'А моя где',
    'Пенёк, где мои ответы?',
    'Как её посмотреть?',
    'Мою анкету покажешь',
    'А где же теперь моя анкета',
    'Можно увидеть его ответы?',
    'Пенек а где найти анкету подруги',
    'Где мои ответы, Пенёк?',
  ]) {
    const verifies = answerEvidence(text, legacyQuestionnaire.questions);
    expect(verifies(5, text), text).toBe(false);
    expect(verifies(5, text.split(' ')[0]!), text).toBe(false);
    expect(confirmsSkip(text, text), text).toBe(false);
  }
  for (const text of [
    'Казань',
    'Как все',
    'Где угодно',
    'Моя профессия — врач',
    'Мне нравится, как она рисует',
    'Моя работа мне нравится',
    'Мне 24',
    'Я люблю чай',
  ])
    expect(answerEvidence(text, legacyQuestionnaire.questions)(3, text), text).toBe(true);
  expect(answerEvidence('Кофе или чай? Чай', legacyQuestionnaire.questions)(8, 'Чай')).toBe(true);
  expect(
    answerEvidence('Ответ: Где моя машина?', legacyQuestionnaire.questions)(10, 'Где моя машина?'),
  ).toBe(true);
  expect(
    answerEvidence('10. Ответ: Где моя машина?', legacyQuestionnaire.questions)(
      10,
      'Где моя машина?',
    ),
  ).toBe(true);
});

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
