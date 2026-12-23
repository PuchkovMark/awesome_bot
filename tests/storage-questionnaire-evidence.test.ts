import { acceptQuestionnaireInput } from '../src/storage/questionnaire-input';
import { expect, test } from 'vitest';
import { questionnaireQuestions } from '../src/core/questionnaires/legacy-template';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { questionnaireProgressStore } from '../src/storage/questionnaire-progress-store';
import { scopeFor } from './helpers/connection-scope';
import { alice, group, profileFixture, twin } from './helpers/profile-fact-fixture';

test('квитанции персонального показа, вход и результат сохраняют связь после перезапуска', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    f.deliver(scope);
    for (const [user, start] of [
      [alice, 20],
      [twin, 40],
    ] as const) {
      const actor = questionnaireProgressStore(f.storage).participant(scope, user);
      const opened = actor.open(100, () => ({
        ref: { ...scope, key: 'test', revision: 1 },
        questions: questionnaireQuestions(['Ваше имя?']),
      }))!;
      for (const [stage, offset] of [
        ['warning', 0],
        ['questions', 1],
      ] as const) {
        actor.takePresentation(100);
        expect(
          actor.confirmPresentation(
            opened.presentation,
            stage,
            {
              messageId: String(start + offset),
              userId: 'vk:-5',
              authorName: 'Тест',
              text: stage,
              timestamp: 100 + offset,
            },
            100 + offset,
            () => true,
          ),
        ).toBe(true);
      }
      const id = await f.message(scope, user, String(start + 2), 110, false, 'Ирина');
      expect(actor.accept(opened.attempt, id, 110)).toBe(true);
      const store = questionnaireProgressStore(f.storage);
      expect(store.finish(scope, id, 120, { 1: 'Чужая цитата' }, () => true)).toBe(false);
      expect(store.finish(scope, id, 120, { 1: 'Ирина' }, () => true)).toBe(true);
      expect(store.finish(scope, id, 120, { 1: 'Ирина' }, () => true)).toBe(false);
    }
    await f.reopen();
    const current = scopeFor(f.storage, group);
    lifecycleBackend(f.storage).transaction(current, (db) => {
      const rows = db
        .prepare(
          `SELECT s.receipt,e.outcome,e.positions FROM questionnaire_show_receipts s
 JOIN questionnaire_answer_evidence e USING(presentation) WHERE stage='questions' ORDER BY s.receipt`,
        )
        .all();
      expect(rows).toEqual([
        { receipt: 21, outcome: 'answers', positions: 1 },
        { receipt: 41, outcome: 'answers', positions: 1 },
      ]);
      expect(
        db
          .prepare("SELECT count(*) FROM questionnaire_show_receipts WHERE stage='warning'")
          .pluck()
          .get(),
      ).toBe(2);
      db.exec('DELETE FROM questionnaire_inputs');
      expect(db.prepare('SELECT * FROM questionnaire_answer_evidence').all()).toHaveLength(0);
    });
  } finally {
    await f.close();
  }
});

test('два последовательных ответа удерживают исходный показ и время', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    f.deliver(scope);
    const store = questionnaireProgressStore(f.storage);
    const actor = store.participant(scope, alice);
    const opened = actor.open(100)!;
    actor.takePresentation(100);
    actor.shown(opened.presentation, 100);
    const first = await f.message(scope, alice, '100', 110, false, 'Моя где?');
    const second = await f.message(scope, alice, '101', 111, false, 'Ира');
    const late = await f.message(scope, alice, '102', 3600100, false, 'Тома');
    lifecycleBackend(f.storage).transaction(scope, (db) => {
      expect(acceptQuestionnaireInput(db, scope, alice, first, 110)).toBe(true);
      expect(acceptQuestionnaireInput(db, scope, alice, second, 3600099)).toBe(true);
      expect(acceptQuestionnaireInput(db, scope, alice, late, 3600100)).toBe(false);
    });
    expect(store.claim(scope, second, 3600200)).toBeNull();
    expect(store.release(scope, first, 3600200)).toBe(true);
    expect(store.claim(scope, second, 3600201)?.text).toBe('Ира');
    expect(store.finish(scope, second, 3600202, { 2: 'Ира' }, () => true)).toBe(true);
    expect(store.claim(scope, first, 3600203)).toBeNull();
  } finally {
    await f.close();
  }
});
