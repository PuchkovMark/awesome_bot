import { expect, test } from 'vitest';
import { fixture, until, chat } from './helpers/application-response-fixture';
import { memberProfile } from '../src/storage/member-profile';

function commands(app: Awaited<ReturnType<typeof fixture>>) {
  let time = 1000;
  const tick = () => app.at((time += 3000));
  async function send(text: string, contains: string, parent?: (typeof app.sends)[number]) {
    tick();
    const count = app.sends.length;
    app.submit(text, 41, parent);
    await until(() =>
      expect(app.sends.slice(count).some((m) => m.text.includes(contains))).toBe(true),
    );
    return app.sends.slice(count).find((m) => m.text.includes(contains))!;
  }
  return { send, tick };
}

test('при удалении ошибочной ручной анкеты исходные 16 полей остаются в карточке', async () => {
  const app = await fixture({
    greetings: { members: [41, 42] },
    threshold: 40,
  });
  try {
    const { send, tick } = commands(app);
    await send('/анкета', 'Ваш ответ увидят');
    const values = Array.from({ length: 16 }, (_, i) => 'Поле ' + String(i + 1).padStart(2, '0'));
    tick();
    const source = app.submit(values.map((v, i) => i + 1 + '. ' + v).join('\n'), 41);
    await app.journaled(source);
    tick();
    await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(source)));
    // Воспроизводим старое завершение без основания записи.
    app.db
      .prepare(
        "UPDATE questionnaire_progress SET state='completed',answers='{}' WHERE chat_id=? AND user_id='vk:41'",
      )
      .run(chat);
    const list = await send('/анкета изменить', '5. ');
    await send('5 А моя где', '№ 5 сохранён', list);
    const stale = await send('/анкета удалить', 'В течение 15 минут');
    expect(stale.text).toContain('сохранённые отдельно');
    const edit = await send('/анкета изменить', '5. ');
    await send('5 Исправлено', '№ 5 сохранён', edit);
    const expected = values.with(4, 'Исправлено');
    const card = memberProfile(app.db, app.scope, 'vk:42', 'vk:41', false, Date.now());
    expect(card?.pairs.map((pair) => pair.answer)).toEqual(expected);
    await send('Удалить', 'изменилась', stale);
    const updated = await send('/анкета показать', 'Исправлено');
    expect(updated.text).not.toContain('А моя где');
    expect(updated.text.indexOf('Поле 04')).toBeLessThan(updated.text.indexOf('Исправлено'));
    expect(updated.text.indexOf('Исправлено')).toBeLessThan(updated.text.indexOf('Поле 06'));
    const confirm = await send('/анкета удалить', 'В течение 15 минут');
    await send('Удалить', 'сохранённые отдельно', confirm);
    const view = await send('/анкета', 'Поле 01');
    for (const v of values) expect(view.text.split(v)).toHaveLength(2);
    expect(app.db.prepare('SELECT * FROM questionnaire_progress').all()).toHaveLength(0);
    expect(app.db.prepare('SELECT * FROM submitted_questionnaire_fields').all()).toHaveLength(16);
  } finally {
    await app.close();
  }
});

test.each(['edit', 'delete'])(
  'автор сам исправляет пустую завершённую попытку, %s',
  async (action) => {
    const app = await fixture({
      greetings: { members: [41, 42] },
      threshold: 40,
    });
    try {
      const { send } = commands(app);
      await send('/анкета', 'Ваш ответ увидят');
      app.db
        .prepare(
          "UPDATE questionnaire_progress SET state='completed',answers='{}' WHERE chat_id=? AND user_id='vk:41'",
        )
        .run(chat);
      if (action === 'edit') {
        const edit = await send('/анкета изменить', '5. ');
        await send('5 Керамика', '№ 5 сохранён', edit);
        expect((await send('/анкета показать', 'Керамика')).text.split('Керамика')).toHaveLength(2);
      } else {
        const confirm = await send('/анкета удалить', 'В течение 15 минут');
        expect(confirm.text).not.toContain('сохранённые отдельно');
        await send('Удалить', 'Анкета удалена', confirm);
        await send('/анкета', 'Ваш ответ увидят');
        expect(app.db.prepare('SELECT state FROM questionnaire_progress').pluck().get()).toBe(
          'active',
        );
      }
    } finally {
      await app.close();
    }
  },
);
