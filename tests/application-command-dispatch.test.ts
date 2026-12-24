import { test, expect, vi } from 'vitest';
import { fixture, answer, until, peer } from './helpers/application-response-fixture';
test('словесный запрос открывает список вопросов, изучение и пауза разделены', async () => {
  const choices = [
    ['questions', 'список вопросов'],
    ['formStart', 'начни анкету'],
  ];
  const complete = vi.fn(async () => {
    const [action, evidence] = choices.shift()!;
    return { ...answer, text: JSON.stringify({ action, evidence }) };
  });
  const app = await fixture({
    commandChoiceClient: { complete },
    greetings: { members: [41, 42] },
  });
  try {
    const send = async (text: string, expected: string) => {
      const start = app.sends.length;
      app.submit('[club314|Пенёк] ' + text, 41);
      await until(() =>
        expect(
          app.sends.slice(start).some((m) => m.peer_id === peer && m.text.includes(expected)),
          text +
            ' choices=' +
            complete.mock.calls.length +
            ' intent=' +
            app.questionnaireIntent.mock.calls.length +
            ' rows=' +
            JSON.stringify(app.db.prepare('SELECT source,action FROM command_requests').all()) +
            ' ' +
            app.sends
              .slice(start)
              .map((r) => r.text)
              .join(' '),
        ).toBe(true),
      );
    };
    await send('покажи список вопросов', 'Вопросы анкеты');
    expect(app.db.prepare('SELECT count(*) FROM questionnaire_progress').pluck().get()).toBe(0);
    app.at(3000);
    await send('начни анкету', 'Ваш ответ увидят');
    expect(app.db.prepare('SELECT state FROM questionnaire_progress').pluck().get()).toBe('active');
    app.at(6000);
    app.questionnaireIntent.mockResolvedValueOnce({ ...answer, text: '{"intent":"pause_form"}' });
    await send('поставь на паузу анкету', 'на паузе');
    expect(app.db.prepare('SELECT state FROM questionnaire_progress').pluck().get()).toBe('paused');
  } finally {
    await app.close();
  }
});
