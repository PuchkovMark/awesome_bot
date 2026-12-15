import { writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { dialogues, groups } from './fixtures/intent-selection';
import { assessment, discover, intentBudget } from './helpers/intent-selection';
test('194. Сто разных диалогов и независимая оценка ошибок', () => {
  expect(groups.map((g) => dialogues.filter((c) => c.group === g).length)).toEqual([
    20, 15, 20, 15, 10, 10, 10,
  ]);
  expect(new Set(dialogues.map((x) => x.question)).size).toBe(100);
  const author = dialogues[0]!;
  const publication = dialogues[1]!;
  expect(assessment(author, 'Антон 15:00 ' + author.context, [], 0).answer).toBe(false);
  expect(assessment(author, 'Мира 15:00 ' + author.context, [], 0).answer).toBe(true);
  expect(assessment(publication, publication.fact + ' https://other.example/', [], 1).answer).toBe(
    false,
  );
  expect(assessment(publication, publication.fact + ' ' + publication.url, [], 0).source).toBe(
    false,
  );
  expect(assessment(dialogues.at(-1)!, 'день', [], 0).answer).toBe(true);
  expect(() => intentBudget(undefined)).toThrow();
  const reserve = intentBudget('10');
  reserve(10);
  expect(() => reserve(1)).toThrow();
});
test('194. Снимок выдачи каталога, без оценки модели', async () => {
  const results = [];
  for (const { question, id, group } of dialogues) {
    const row = await discover(question);
    expect((await discover(question, 'history_search')).matches).toEqual(['history_search']);
    results.push({ id, group, ...row });
  }
  if (process.env.INTENT_CATALOG_REPORT)
    writeFileSync(process.env.INTENT_CATALOG_REPORT, JSON.stringify(results, null, 2), {
      flag: 'wx',
    });
});
