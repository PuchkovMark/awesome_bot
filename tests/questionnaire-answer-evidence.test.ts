import { expect, test } from 'vitest';
import { fixture, answer, until } from './helpers/application-response-fixture';
import { answerAtPosition, skipEvidence } from '../src/core/questionnaire/intent';
import { questionnaireProgressStore } from '../src/storage/questionnaire-progress-store';
import { questionnaireQuestions } from '../src/core/questionnaires/legacy-template';
import { profileFixture, alice, group } from './helpers/profile-fact-fixture';

test('из решения о пропуске нельзя вырезать отрицание или процитировать часть слова', () => {
  for (const [text, quote] of [
    ['Пенёк, я не пропускаю всё', 'пропускаю всё'],
    ['Не пропускаю всё', 'Не пропускаю всё'],
    ['Я НЕ хочу пропустить весь список', 'пропустить весь список'],
    ['Перепропускаю всё', 'пропускаю всё'],
    ['Цитирую «Пропускаю всё»', 'Пропускаю всё'],
  ] as const) {
    expect(skipEvidence(text, JSON.stringify({ skipAll: quote })), text).toBeNull();
  }
  const skipAll = 'Оставлю все вопросы без ответа';
  expect(skipEvidence('Пенёк, ' + skipAll + '!', JSON.stringify({ skipAll }))).toBe(skipAll);
});

test('границы позиций сохраняются в одной строке, после обращения и внутри маркированного списка', () => {
  for (const text of [
    '1. Аня 2. Омск',
    'Пенёк, 1) Аня, 2) Омск',
    '1: Аня; 2: Омск',
    '• 1. Аня\r\n• 2. Омск',
    '1) Аня\n2) Омск',
  ]) {
    expect(answerAtPosition(text, 1, 'Аня'), text).toBe(true);
    expect(answerAtPosition(text, 2, 'Омск'), text).toBe(true);
    expect(answerAtPosition(text, 1, 'Омск'), text).toBe(false);
    expect(answerAtPosition(text, 2, 'Аня'), text).toBe(false);
  }
  expect(answerAtPosition('2. «Казань» 1. Аня', 2, 'Аня')).toBe(false);
  expect(answerAtPosition('1. Аня 2. 12.05.1999', 2, '12.05.1999')).toBe(true);
  expect(answerAtPosition('Я встаю в 7:30', 2, '7:30')).toBe(true);
  expect(answerAtPosition('Я в Омске. Люблю кино.', 1, 'кино')).toBe(true);
});

test('цифра внутри возраста и часть имени не подтверждают ответ, цельное число с точкой сохраняется', () => {
  expect(answerAtPosition('1. 27.', 1, '27')).toBe(true);
  expect(answerAtPosition('1. 27. 2. Аня', 1, '27')).toBe(true);
  expect(answerAtPosition('1. 27. 2. Аня', 2, 'Аня')).toBe(true);
  expect(answerAtPosition('1. 27. 2. Аня', 1, 'Аня')).toBe(false);
  expect(answerAtPosition('1. 27 лет', 1, '7')).toBe(false);
  expect(answerAtPosition('Мне 27 лет', 1, '2')).toBe(false);
  expect(answerAtPosition('2. Анна', 2, 'Ан')).toBe(false);
  expect(answerAtPosition('2. Анна, но зови Ан', 2, 'Ан')).toBe(true);
});

test('транзакция отклоняет чужую позицию и ложный пропуск до изменения попытки', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice]);
    f.deliver(scope);
    const store = questionnaireProgressStore(f.storage);
    const actor = store.participant(scope, alice);
    const { attempt, presentation } = actor.open(100, () => ({
      ref: { chatId: scope.chatId, generation: scope.generation, key: 'paired', revision: 1 },
      questions: questionnaireQuestions(['Имя?', 'Город?']),
    }))!;
    actor.takePresentation(100);
    actor.shown(presentation, 100);
    const id = await f.message(scope, alice, '452', 120, false, 'Не пропускаю всё. 1) Аня 2) Омск');
    expect(actor.accept(attempt, id, 120)).toBe(true);
    expect(store.finish(scope, id, 130, {}, () => true, 'пропускаю всё')).toBe(false);
    expect(store.finish(scope, id, 130, { '1': 'Омск' }, () => true)).toBe(false);
    expect(store.receipt(scope, id, alice, attempt)).toBeUndefined();
    expect(store.finish(scope, id, 130, { '1': 'Аня', '2': 'Омск' }, () => true)).toBe(true);
    expect(store.receipt(scope, id, alice, attempt)).toEqual({ outcome: 'answers', positions: 2 });
  } finally {
    await f.close();
  }
});

test('две ошибочные оценки модели не закрывают показ, следующий ответ доступен', async () => {
  const app = await fixture({ profileNotice: 'Тестовая беседа.' });
  try {
    const state = () =>
      app.db
        .prepare("SELECT state,shown_at,attempt FROM questionnaire_progress WHERE user_id='vk:41'")
        .get();
    const values = () =>
      app.db
        .prepare(
          'SELECT position,value FROM questionnaire_answer_facts a JOIN profile_facts f ON f.id=a.fact_id ORDER BY position',
        )
        .all();
    app.at(1000);
    app.submit('/анкета');
    await until(() => expect(state()).toMatchObject({ state: 'active' }));
    const before = state();
    const list = app.sends.find(({ text }) => text.startsWith('Ваш ответ увидят'))!;
    app.at(2000);
    app.questionnaireIntent.mockResolvedValueOnce({ ...answer, text: '{"intent":"skip"}' });
    app.complete.mockResolvedValueOnce({ ...answer, text: '{"skipAll":"пропускаю всё"}' });
    await app.published(app.submit('Я не пропускаю всё', 41, list));
    expect(state()).toEqual(before);
    expect(values()).toEqual([]);
    expect(app.sends.at(-1)?.text).toContain('Ничего не записал');
    const fields = (name: string, drink: string) =>
      JSON.stringify(
        Object.fromEntries(
          Array.from({ length: 16 }, (_, index) => [
            index + 1,
            index === 1 ? name : index === 7 ? drink : null,
          ]),
        ),
      );
    app.at(4000);
    app.complete.mockResolvedValueOnce({ ...answer, text: fields('чай', 'Аня') });
    await app.published(app.submit('2) Аня 8) чай', 41, list));
    expect(state()).toEqual(before);
    expect(values()).toEqual([]);
    app.at(6000);
    app.complete.mockResolvedValueOnce({ ...answer, text: fields('Аня', 'чай') });
    await app.published(app.submit('2) Аня, 8) чай', 41, list));
    expect(state()).toMatchObject({ state: 'completed' });
    expect(values()).toEqual([
      { position: 2, value: 'Аня' },
      { position: 8, value: 'чай' },
    ]);
  } finally {
    await app.close();
  }
}, 30000);
