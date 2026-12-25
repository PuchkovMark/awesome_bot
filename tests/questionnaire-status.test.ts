import { expect, test } from 'vitest';
import { fixture } from './helpers/application-response-fixture';
import { questionnaireStatuses } from '../src/storage/questionnaire-status';
import { submittedQuestionnaires } from '../src/storage/migrations/139-submitted-questionnaires';
import { saveSubmittedQuestionnaire } from '../src/core/questionnaire/text';

test('сохранённая анкета относится к автору исходника и исчезает с последним подтверждением', async () => {
  const app = await fixture({
    limit: 25,
    threshold: 25,
    modelContextTokens: 32768,
    greetings: { members: [41, 42] },
  });
  try {
    app.at(1000);
    const statuses = () => questionnaireStatuses(app.db, app.scope, Date.now());
    const source = app.submit('Имя: Лена\nГород (только боту): Киров', 42);
    await app.journaled(source);
    expect(statuses().get('vk:42')).toBe('empty');
    await app.trace(app.submit(saveSubmittedQuestionnaire, 41, app.message(source)), 15000);
    expect(statuses().get('vk:42')).toBe('filled');
    expect(statuses().get('vk:41')).toBe('empty');
    const count = () =>
      app.db.prepare('SELECT COUNT(*) FROM submitted_questionnaire_fields').pluck().get();
    expect(count()).toBe(2);
    app.db.transaction(() => {
      // В момент миграции 139 основанием служила отдельная команда.
      app.db
        .prepare("UPDATE messages SET text='/сохранить-анкету' WHERE role='user' AND text=?")
        .run(saveSubmittedQuestionnaire);
      app.db.exec(
        'DROP TABLE submitted_questionnaire_fields; DROP INDEX submitted_questionnaire_source;' +
          submittedQuestionnaires.sql,
      );
      expect(count()).toBe(2);
      app.db.exec("DELETE FROM profile_facts WHERE field_key='name'");
      expect(statuses().get('vk:42')).toBe('filled');
      app.db.exec("DELETE FROM profile_facts WHERE field_key='city'");
      expect(statuses().get('vk:42')).toBe('empty');
    })();
  } finally {
    await app.close();
  }
}, 30000);
