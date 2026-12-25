import { test, expect, vi } from 'vitest';
import { fixture, answer, until } from './helpers/application-response-fixture';
import type { LlmClient } from '../src/llm/types';
import { memberProfile } from '../src/storage/member-profile';

const settings = {
  greetings: { members: [41, 42] },
  limit: 25,
  threshold: 25,
  modelContextTokens: 32768,
};

test('после потери подтверждения правки и перезапуска повторная страница не меняет карточку', async () => {
  const edit = 'измени в моей анкете город на Казань';
  const complete = vi
    .fn<LlmClient['complete']>()
    .mockResolvedValue({ ...answer, text: JSON.stringify({ action: 'formEdit', evidence: edit }) });
  const app = await fixture({ ...settings, commandChoiceClient: { complete } });
  try {
    app.at(1000);
    const original = app.submit('Город: Пермь\nИмя: Лиза\nРабота (только боту): мастер');
    await app.journaled(original);
    app.at(4000);
    const save = app.submit('Пенёк, сохрани эту анкету', 42, app.message(original));
    await app.published(save);
    app.at(7000);
    app.failSend((text) => (text.includes('исправлен') ? 'unknownAfterDelivery' : undefined));
    const id = app.submit('[club314|Пенёк] ' + edit);
    await app.trace(id, 15000);
    const operations = () =>
      app.db.prepare('SELECT action,recorded FROM questionnaire_operations ORDER BY request').all();
    expect(operations()).toEqual([
      { action: 'save', recorded: 3 },
      { action: 'edit', recorded: 1 },
    ]);
    app.failSend(undefined);
    await app.restart(true);
    app.replay(save);
    app.replay(id);
    await app.emptyPoll();
    expect(operations()).toHaveLength(2);
    app.at(23000);
    const view = app.submit('/анкета показать @id41', 42);
    await app.published(view);
    expect(app.sends.at(-1)?.text).toContain('Казань');
    expect(app.sends.at(-1)?.text).not.toMatch(/мастер|Пермь/u);
    expect(
      memberProfile(app.db, app.scope, 'vk:42', 'vk:41', false, Date.now())
        ?.pairs.map((item) => item.answer)
        .sort(),
    ).toEqual(['Казань', 'Лиза']);
    expect(app.db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    await app.close();
  }
}, 45000);

test('перезапуск между показом и 16 ответами сохраняет редакцию, повтор не открывает новую попытку', async () => {
  const app = await fixture(settings);
  try {
    app.at(1000);
    await app.published(app.submit('/анкета'));
    const parent = app.sends.at(-1)!;
    await until(() =>
      expect(app.db.prepare('SELECT state FROM questionnaire_progress').pluck().get()).toBe(
        'active',
      ),
    );
    await app.restart(true);
    app.at(7000);
    const values = Array.from({ length: 16 }, (_, i) => 'Ответ автора ' + (i + 1));
    app.complete.mockResolvedValueOnce({
      ...answer,
      text: JSON.stringify(Object.fromEntries(values.map((v, i) => [i + 1, v]))),
    });
    const source = app.submit(values.join('\n'), 41, parent);
    await app.published(source);
    expect(app.sends.at(-1)?.text).toContain('16');
    await app.restart(true);
    app.replay(source);
    await app.emptyPoll();
    expect(
      app.db.prepare('SELECT outcome,positions FROM questionnaire_answer_evidence').all(),
    ).toEqual([{ outcome: 'answers', positions: 16 }]);
    expect(
      memberProfile(app.db, app.scope, 'vk:42', 'vk:41', false, Date.now())?.pairs.map(
        (item) => item.answer,
      ),
    ).toEqual(values);
  } finally {
    await app.close();
  }
}, 45000);
