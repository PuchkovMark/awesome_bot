import { expect, test } from 'vitest';
import { fixture, until } from './helpers/application-response-fixture';

test('ответ на чужой персональный показ даёт справку без записи, даже после перезапуска', async () => {
  const app = await fixture({
    profileNotice: 'Тестовый профиль.',
    greetings: { members: [41, 42] },
  });
  try {
    const rows = () =>
      app.db
        .prepare(
          'SELECT user_id,state,shown_message_id,shown_at FROM questionnaire_progress ORDER BY user_id',
        )
        .all();
    app.at(1000);
    app.submit('/анкета', 41);
    await until(() => expect(rows()).toMatchObject([{ state: 'active' }]));
    const first = app.sends.find(({ text }) => text.startsWith('Ваш ответ увидят'))!;
    app.at(4000);
    app.submit('/анкета', 42);
    await until(() => expect(rows()).toMatchObject([{ state: 'active' }, { state: 'active' }]));
    const before = rows();
    await app.restart(true);
    app.at(7000);
    const reply = app.submit('Пенёк, а мои ответы где?', 42, first);
    await app.journaled(reply);
    await until(() => expect(app.sends.at(-1)?.text).toContain('/анкета показать'));
    expect(rows()).toEqual(before);
    expect(app.db.prepare('SELECT * FROM questionnaire_inputs').all()).toHaveLength(0);
    expect(app.db.prepare('SELECT * FROM questionnaire_answer_facts').all()).toHaveLength(0);
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
