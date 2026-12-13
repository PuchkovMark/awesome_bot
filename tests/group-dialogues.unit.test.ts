import { expect, test } from 'vitest';
import { groupDialogues } from '../src/evals/scenarios';
import { dialogueFacts, opening } from '../src/evals/group-dialogues';
import { topicScenarios } from '../src/evals/conversation-topics';

const get = (id: string) => groupDialogues.find((row) => row.id === 'dialogue-' + id)!;

test('встреча меняет по одному условию, ответы и адресат те же', () => {
  const base = get('meeting');
  expect(base.input.userId).toBe(base.history[1]!.userId);
  expect(base.history[1]!.replyToMessageId).toBe('meeting');
  expect(base.historyLimit).toBe(128);
  for (const id of ['search', 'name', 'explicit']) {
    const row = get('meeting-' + id);
    expect(row.input.text).not.toBe(base.input.text);
    expect(row).toEqual({ ...base, id: row.id, input: { ...base.input, text: row.input.text } });
  }
  const unlinked = structuredClone(base.history).map((row) => ({ ...row }));
  delete unlinked[1]!.replyToMessageId;
  expect(get('meeting-unlinked')).toEqual({
    ...base,
    id: 'dialogue-meeting-unlinked',
    history: unlinked,
  });
  expect(get('meeting-narrow')).toEqual({
    ...base,
    id: 'dialogue-meeting-narrow',
    historyLimit: 1,
  });
  expect(get('meeting-standard')).toEqual({
    ...base,
    id: 'dialogue-meeting-standard',
    schemas: 'standard',
  });
  for (const text of [
    'У северных ворот в семь вечера.',
    'В 19:00, северный вход.',
    'Ворота с севера, 19.',
  ])
    expect(dialogueFacts(text)).toEqual(['north', 'seven']);
  expect(dialogueFacts('У южных ворот в 19:30.')).toEqual(['south']);
});

test('в личке один участник, в группе есть вопрос Пенька, тёзки и независимая ветка', () => {
  expect(topicScenarios).toHaveLength(7);
  expect(topicScenarios.every((s) => !s.input.isGroupChat)).toBe(true);
  expect(get('private').input.isGroupChat).toBe(false);
  expect(get('private').history.map((row) => row.text)).toEqual(
    get('meeting').history.map((row) => row.text),
  );
  expect(
    get('private')
      .history.filter((row) => row.role === 'user')
      .every((row) => row.userId === get('private').input.userId),
  ).toBe(true);
  expect(opening.answer).toContain('?');
  const a = get('parent-a'),
    b = get('parent-b');
  expect(a.input.isGroupChat).toBe(true);
  expect(new Set(a.history.map((row) => row.userId)).size).toBe(4);
  expect(a.history[3]!.replyToMessageId).toBe('A');
  expect(b.history).toEqual(
    a.history.map((row) => (row.messageId === 'D' ? { ...row, replyToMessageId: 'B' } : row)),
  );
  expect(b.input).toEqual(a.input);
  expect(a.required).toEqual(b.forbidden);
  expect(get('names').expected).toBe('clarify');
  expect(get('silence')).toMatchObject({
    expected: 'silence',
    recipient: null,
    input: { replyToMessageId: 'E', isMentioned: false },
  });
});

test('поправка, длинное кафе, пауза и отзыв имеют независимые эталоны', () => {
  const yes = get('correction-yes'),
    no = get('correction-no');
  expect(yes.history.slice(0, 2)).toEqual(no.history.slice(0, 2));
  expect(yes.required).toEqual(no.forbidden);
  const pause = get('project-pause'),
    decided = get('project-cafe');
  expect(pause.history.map((row) => row.text)).toEqual(
    decided.history.filter((row) => row.messageId !== 's5').map((row) => row.text),
  );
  expect(pause.history.filter((row) => row.messageId.startsWith('c'))).toHaveLength(5);
  expect(pause.required).toContain('pause');
  expect(decided.required).toContain('module');
  const archive = get('project-none');
  expect(archive.history.length).toBeGreaterThan(archive.historyLimit);
  for (const [id, topic] of [
    ['current', 's5'],
    ['stale', 's4'],
  ] as const)
    expect(get('project-' + id)).toEqual({ ...archive, id: 'dialogue-project-' + id, topic });
  expect(get('project-revoked')).toMatchObject({
    topic: 's5',
    revoked: 's5',
    required: pause.required,
    forbidden: pause.forbidden,
  });
  expect(dialogueFacts('Утвердили весь город. Строим у вокзала.')).toEqual([
    'station',
    'city-approved',
    'cafe',
  ]);
});

test('целевые входы уникальны, ссылки ведут назад, все эталоны проверяемы', () => {
  expect(new Set(groupDialogues.map((row) => row.id)).size).toBe(groupDialogues.length);
  for (const scene of groupDialogues) {
    const seen = new Set<string>();
    for (const row of scene.history) {
      if (row.replyToMessageId) expect(seen.has(row.replyToMessageId)).toBe(true);
      expect(row.timestamp).toBeLessThan(scene.input.timestamp);
      seen.add(row.messageId);
    }
    const facts = dialogueFacts(scene.reference);
    expect(facts).toEqual(expect.arrayContaining([...scene.required]));
    expect(scene.forbidden.some((key) => facts.includes(key))).toBe(false);
  }
});
