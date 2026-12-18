import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations';
import {
  recordWebSources,
  readProductSelection,
  recordProductSelection,
} from '../src/storage/web-answer-sources';
import { searchStorage } from './helpers/search-storage';
import { scopeFor } from './helpers/connection-scope';

test('миграция 079 добавляет связи, которые требуют записи подтверждённого ответа', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 78));
    migrate(db, migrations.slice(0, 79));
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'web_%'")
      .pluck()
      .all();
    expect(tables).toContain('web_answer_sources');
    expect(tables).toContain('web_photo_publications');
    expect(
      db
        .prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1')
        .pluck()
        .get(),
    ).toBe(79);
    expect(() =>
      recordWebSources(db, { chatId: 'vk:1', generation: 1 }, 'absent', 1, [
        'https://test.example/',
      ]),
    ).not.toThrow();
    expect(db.prepare('SELECT count(*) FROM web_answer_sources').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});

const one = 'https://www.ozon.ru/product/999999/';
const two = 'https://www.ozon.ru/product/111111/';
const selection = {
  query: 'пылесос для ковров и шерсти',
  city: 'Казань',
  budget: 25000,
  items: [
    { url: two, title: 'Robin', variant: 'pro', seller: 'Home', condition: 'новый', price: 9990 },
    { url: one, title: 'First' },
  ],
};

test('выбор из подтверждённых частей остаётся в порядке показа, лишние поля и скрытые источники исключены', async () => {
  const f = await searchStorage();
  try {
    const question = await f.append('1');
    await f.append('2', 'vk:bot', '1', 'Первый ' + one);
    f.transact((db) => recordWebSources(db, f.scope, '2', question, [two, one]));
    expect(readProductSelection(f.storage, f.scope, await f.append('3'), f.owner)).toBeUndefined();
    const answer = await f.append('4', 'vk:bot', undefined, 'Второй ' + two);
    f.transact((db) => {
      recordWebSources(db, f.scope, '4', question, [two, one]);
      recordProductSelection(db, f.scope, '4', question, selection);
    });
    await f.reopen();
    const next = await f.append('5', f.owner, '2');
    const saved = readProductSelection(f.storage, f.scope, next, f.owner, '2');
    expect(saved).toMatchObject({
      kind: 'found',
      selection: {
        query: selection.query,
        budget: 25000,
        city: 'Казань',
        items: [
          { url: one, title: 'First' },
          { url: two, title: 'Robin', variant: 'pro', seller: 'Home', condition: 'новый' },
        ],
      },
    });
    if (saved?.kind !== 'found') throw new Error('нет списка');
    expect(saved.ids[0]).toBe(answer);
    expect(saved.selection.items[1]).not.toHaveProperty('price');
    expect(readProductSelection(f.storage, f.scope, next, f.owner, '4')).toBeUndefined();
    f.transact((db) => db.prepare("DELETE FROM messages WHERE platform_message_id='2'").run());
    expect(readProductSelection(f.storage, f.scope, await f.append('6'), f.owner)).toBeUndefined();
    expect(f.transact((db) => db.prepare('SELECT * FROM web_product_lists').all())).toEqual([]);
  } finally {
    await f.close();
  }
});

test('подборка автора, продолжение и неоднозначность изолированы от чужого чата и списка соседа', async () => {
  const f = await searchStorage();
  try {
    async function list(key: string, previousAnswer?: number, user = f.owner) {
      const question = await f.append('q' + key, user);
      const answer = await f.append(key, 'vk:bot', 'q' + key, one);
      f.transact((db) => {
        recordWebSources(db, f.scope, key, question, [one]);
        recordProductSelection(db, f.scope, key, question, {
          ...selection,
          ...(previousAnswer && { previousAnswer }),
        });
      });
      return answer;
    }
    const first = await list('a');
    const newer = await list('b', first);
    await list('c', undefined, 'vk:bob');
    const next = await f.append('x');
    const found = readProductSelection(f.storage, f.scope, next, f.owner);
    expect(found?.kind === 'found' && found.ids[0]).toBe(newer);
    expect(found?.kind === 'found' && found.selection.items.length).toBe(1);
    expect(readProductSelection(f.storage, f.scope, next, 'vk:bob')).toBeUndefined();
    const elsewhere = scopeFor(f.storage, 'vk:neighbor');
    const id = await f.append('neighbor', f.owner, 'a', 'а второй?', elsewhere);
    expect(readProductSelection(f.storage, elsewhere, id, f.owner, 'a')).toBeUndefined();
    await list('d');
    expect(readProductSelection(f.storage, f.scope, await f.append('y'), f.owner)).toEqual({
      kind: 'ambiguous',
    });
    const quoted = await f.append('z', f.owner, 'a');
    expect(readProductSelection(f.storage, f.scope, quoted, f.owner, 'a')).toMatchObject({
      kind: 'found',
    });
    f.transact((db) =>
      db
        .prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'deleted',NULL)")
        .run(first, f.scope.chatId, f.scope.generation),
    );
    expect(readProductSelection(f.storage, f.scope, quoted, f.owner, 'a')).toBeUndefined();
    expect(
      f.transact((db) =>
        db.prepare('SELECT 1 FROM web_product_lists WHERE answer_id=?').get(newer),
      ),
    ).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('после смены поколения ответ на старое сообщение не возвращает подборку 202', async () => {
  const { lifecycleBackend } = await import('../src/storage/lifecycle-store');
  const f = await searchStorage();
  try {
    const question = await f.append('question');
    await f.append('shown', 'vk:bot', 'question', 'Первый ' + one + '\nВторой ' + two);
    f.transact((db) => {
      recordWebSources(db, f.scope, 'shown', question, [one, two]);
      recordProductSelection(db, f.scope, 'shown', question, selection);
    });
    const before = await f.append('before', f.owner, 'shown');
    expect(readProductSelection(f.storage, f.scope, before, f.owner, 'shown')?.kind).toBe('found');
    const life = lifecycleBackend(f.storage);
    const next = life.ownerDecision(life.begin(f.scope.chatId), 'new');
    expect(next.generation).toBeGreaterThan(f.scope.generation);
    const after = await f.append('after', f.owner, 'shown', 'Покажи второй', next);
    expect(readProductSelection(f.storage, next, after, f.owner, 'shown')).toBeUndefined();
  } finally {
    await f.close();
  }
});
