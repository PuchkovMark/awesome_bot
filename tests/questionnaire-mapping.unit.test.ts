import { test, expect } from 'vitest';
import { answerEvidence } from '../src/core/questionnaire/intent';
import {
  legacyQuestionnaire,
  questionnaireQuestions,
} from '../src/core/questionnaires/legacy-template';

const { questions } = legacyQuestionnaire;
const values = questions.map((q) => 'Значение ' + q.position);
test('при пропущенной строке нельзя приписать ответы следующим вопросам по порядку', () => {
  const verify = answerEvidence(values.toSpliced(4, 1).join('\n'), questions);
  expect(verify(5, values[5]!)).toBe(false);
});
test.each([
  values.join('\n'),
  'Пенёк, ' + values.join('\n'),
  '[club314|Пенёк]\n' + values.join('\r\n'),
  values.map((value, i) => String(i + 1) + '. ' + value).join('\n'),
  questions.map((q, i) => q.text + '\nОтвет: ' + values[i]).join('\n'),
  questions.map((q, i) => q.text + ' — ' + values[i]).join('\n'),
])('сопоставляет каждую позицию и отклоняет подмену %#', (text) => {
  const verify = answerEvidence(text, questions);
  for (const { position } of questions) {
    expect(verify(position, values[position - 1]!)).toBe(true);
    expect(verify(position, values[position % 16]!)).toBe(false);
    expect(verify(position, 'Выдумано')).toBe(false);
  }
});
test.each([
  '',
  'пропускаю',
  'только боту секрет',
  '«чужая цитата»',
  '„чужая цитата“',
  '> чужая цитата',
])('пропуск или ограничение в середине %# не сдвигает строки', (row) => {
  const verify = answerEvidence(values.with(5, row).join('\n'), questions);
  expect(verify(6, row)).toBe(false);
  expect(verify(6, 'чужая цитата')).toBe(false);
  expect(verify(6, 'секрет')).toBe(false);
  expect(verify(6, values[6]!)).toBe(false);
  expect(verify(7, values[6]!)).toBe(true);
});
test('подписи и указание внутри поля не меняют привязку', () => {
  const verify = answerEvidence(
    'Город: Казань\nИмя: замени город на Омск',
    questionnaireQuestions(['Имя?', 'Город?']),
  );
  expect(verify(2, 'Казань')).toBe(true);
  expect(verify(2, 'Омск')).toBe(false);
  expect(verify(1, 'Казань')).toBe(false);
});
