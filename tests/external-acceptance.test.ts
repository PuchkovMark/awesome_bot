import { test, expect } from 'vitest';
import {
  articleFor,
  cohort,
  inConversationSet,
  pilot,
  revisions,
  stimulus,
} from './fixtures/external-acceptance';
import { dialogues } from './fixtures/intent-selection';

test('196. Обе версии проходят одну сотню, случаи 186 уже входят в неё', () => {
  const rows = cohort(revisions.before, 'full');
  expect(cohort(revisions.after, 'full')).toEqual(rows);
  const set = rows.filter(inConversationSet);
  expect(set).toHaveLength(30);
  for (const group of ['chat', 'public', 'uncertain'])
    expect(set.filter((r) => r.group === group)).toHaveLength(10);
  expect(
    cohort(revisions.after, 'pilot')
      .map((r) => r.id)
      .sort(),
  ).toEqual([...pilot].sort());
  expect(() => cohort(revisions.before, 'pilot')).toThrow(/Проба/u);
  expect(() => cohort('HEAD', 'full')).toThrow(/версия/u);
  expect(() => cohort(revisions.after, 'full', rows.slice(1))).toThrow(/уникальных/u);
  expect(() => cohort(revisions.before, 'full', [...rows.slice(1), rows[1]!])).toThrow(
    /уникальных/u,
  );
  expect(() =>
    cohort(
      revisions.after,
      'full',
      rows.map((r) => ({ ...r, group: 'chat' })),
    ),
  ).toThrow(/категорий/u);
  expect(() => cohort(revisions.before, 'full', rows.toReversed())).toThrow(/порядок/u);
});
test('196. Условие вопроса не содержит ключа оценивания, источник не раскрывает категорию', () => {
  for (const row of dialogues) {
    const issued = stimulus(row);
    expect(Object.keys(issued).sort()).toEqual([
      'author',
      'context',
      'elapsedMs',
      'file',
      'question',
      'reply',
    ]);
    expect(JSON.stringify(issued)).not.toContain(row.id);
    const article = articleFor(row);
    if (article) {
      expect(JSON.stringify(article)).not.toContain(row.id);
      expect(row.source === 'both' || row.source === 'public').toBe(true);
    } else expect(row.title).toBeUndefined();
  }
});
