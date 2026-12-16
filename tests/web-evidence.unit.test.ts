import { test, expect } from 'vitest';
import { webEvidence } from '../src/tools/web-evidence';
import type { ToolContext } from '../src/contracts/tool';

test('отбор не принимает выдуманную цитату, чужую ссылку и неподтверждённый результат', async () => {
  let live = true;
  const f = webEvidence(() => live);
  const pick = (parts: object[], fits = () => true) =>
    f.tool.execute(
      { parts },
      {} as ToolContext,
      { id: 'pick', name: f.tool.name, arguments: '{}' },
      fits,
    );
  const ref = 'ref_a';
  const card = { ref, title: 'Часы', excerpt: 'Открыто с 10:00.', published: 'сегодня' };
  f.remember(card);
  expect(JSON.parse(f.compact(JSON.stringify({ ref, excerpt: 'ложная цитата' }))!)).toEqual({
    status: 'invalid_selection',
  });
  f.remember({ ...card, ref: 'ref_b', excerpt: 'Открыто с 11:00.', published: 'вчера' });
  expect((await pick([{ ref, excerpt: 'с 11:00' }])).outcome).toBe('denied');
  expect((await pick([{ ref: 'ref_other' }])).outcome).toBe('denied');
  expect((await pick([{ ref }], () => false)).outcome).toBe('denied');
  live = false;
  expect((await pick([{ ref }])).outcome).toBe('denied');
  live = true;
  const ok = await pick([{ ref }, { ref }, { ref: 'ref_b', excerpt: 'с 11:00' }]);
  expect(JSON.parse(ok.text).results).toEqual([
    card,
    expect.objectContaining({ published: 'вчера', excerpt: 'с 11:00', truncated: true }),
  ]);
  expect(f.available()).toBe(false);
});
