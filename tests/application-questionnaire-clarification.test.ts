import { expect, test } from 'vitest';
import { fixture, until, answer } from './helpers/application-response-fixture';

test('даже при ошибке обеих оценок вопрос о своей анкете не становится пятым ответом', async () => {
  const app = await fixture({});
  try {
    const progress = () =>
      app.db
        .prepare("SELECT state,shown_at,attempt FROM questionnaire_progress WHERE user_id='vk:41'")
        .get();
    const fields = () =>
      app.db
        .prepare(
          'SELECT position,value FROM questionnaire_answer_facts a JOIN profile_facts f ON f.id=a.fact_id',
        )
        .all();
    app.at(1000);
    app.submit('/анкета');
    await until(() => expect(progress()).toMatchObject({ state: 'active' }));
    const original = progress();
    const list = app.sends.find(({ text }) => text.startsWith('Ваш ответ увидят'))!;
    const submit = async (value: string) => {
      app.questionnaireIntent.mockResolvedValueOnce({ ...answer, text: '{"intent":"answers"}' });
      const byNumber = Object.fromEntries(
        Array.from({ length: 16 }, (_, i) => [i + 1, i === 4 ? value : null]),
      );
      app.complete.mockResolvedValueOnce({ ...answer, text: JSON.stringify(byNumber) });
      await app.published(app.submit(value, 41, list));
    };
    app.at(3000);
    await submit('А моя где');
    expect(progress()).toEqual(original);
    expect(fields()).toEqual([]);
    expect(app.sends.at(-1)?.text).toContain('/анкета показать');
    app.at(6000);
    await submit('Замужем');
    expect(progress()).toMatchObject({ state: 'completed' });
    expect(fields()).toEqual([{ position: 5, value: 'Замужем' }]);
  } finally {
    await app.close();
  }
});

test('справка, пустой разбор и вопрос не закрывают список, следующий короткий ответ сохраняется', async () => {
  const app = await fixture({});
  try {
    const state = () =>
      app.db
        .prepare("SELECT state,shown_at,attempt FROM questionnaire_progress WHERE user_id='vk:41'")
        .get();
    const facts = () =>
      app.db
        .prepare(
          'SELECT position,value FROM questionnaire_answer_facts a JOIN profile_facts f ON f.id=a.fact_id',
        )
        .all();
    app.at(1000);
    app.submit('/анкета');
    await until(() => expect(state()).toMatchObject({ state: 'active' }));
    const shown = state();
    const list = app.sends.find(({ text }) => text.startsWith('Ваш ответ увидят'))!;
    const fields = (value: string | null) =>
      JSON.stringify(
        Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i + 1, i === 1 ? value : null])),
      );
    app.questionnaireIntent.mockResolvedValueOnce({ ...answer, text: '{"intent":"view_self"}' });
    app.at(3000);
    await app.published(app.submit('А моя где', 41, list));
    expect(app.sends.at(-1)?.text).toContain('/анкета показать');
    expect(app.complete).not.toHaveBeenCalled();
    expect(state()).toEqual(shown);
    app.at(6000);
    app.complete.mockResolvedValueOnce({ ...answer, text: fields(null) });
    await app.published(app.submit('Не уверен', 41, list));
    expect(state()).toEqual(shown);
    expect(facts()).toEqual([]);
    app.at(9000);
    app.complete.mockResolvedValueOnce({ ...answer, text: fields('.') });
    await app.published(app.submit('.', 41, list));
    expect(state()).toEqual(shown);
    expect(facts()).toEqual([]);
    app.at(12000);
    app.questionnaireIntent.mockResolvedValueOnce({ ...answer, text: '{"intent":"view_self"}' });
    app.complete.mockReset().mockResolvedValue({ ...answer, text: fields('Ия') });
    const question = app.submit('Как её посмотреть?', 41, list);
    const next = app.submit('Ия', 41, list);
    await app.published(question);
    await app.published(next);
    expect(state()).toMatchObject({ state: 'completed' });
    expect(facts()).toEqual([{ position: 2, value: 'Ия' }]);
    expect(app.complete).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});

test('явный полный пропуск требует двух независимых подтверждений', async () => {
  const app = await fixture({});
  try {
    const state = () =>
      app.db
        .prepare("SELECT state FROM questionnaire_progress WHERE user_id='vk:41'")
        .pluck()
        .get();
    app.at(1000);
    app.submit('/анкета');
    await until(() => expect(state()).toBe('active'));
    const list = app.sends.find(({ text }) => text.startsWith('Ваш ответ увидят'))!;
    app.questionnaireIntent.mockResolvedValue({ ...answer, text: '{"intent":"skip"}' });
    app.complete.mockResolvedValue({ ...answer, text: '{"skipAll":"Пропускаю всё"}' });
    app.at(4000);
    await app.published(app.submit('Цитата «Пропускаю всё»', 41, list));
    expect(state()).toBe('active');
    app.at(7000);
    await app.published(app.submit('Пропускаю всё', 41, list));
    expect(state()).toBe('completed');
    expect(app.sends.at(-1)?.text).toContain('пропущены');
    expect(
      app.db
        .prepare('SELECT outcome FROM questionnaire_answer_evidence ORDER BY message_id DESC')
        .pluck()
        .get(),
    ).toBe('skipped');
  } finally {
    await app.close();
  }
});
