import { test, expect } from 'vitest';
import { openStorage } from '../../src/storage/index';
import { scopeFor } from '../helpers/connection-scope';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { conversationRetrieval } from '../../src/app/mastra/retrieval';
import { rememberFacts, memoryStore } from '../../src/storage/memory-evidence';

function percentiles(elapsed: number[]) {
  const sorted = elapsed.toSorted((a, b) => a - b);
  const p = (q: number) => Math.round(100 * sorted[Math.ceil(q * sorted.length) - 1]!) / 100;
  return { p50: p(0.5), p95: p(0.95) };
}
test.each([1500, 5000, 20000, 50000])(
  'поиск решения среди %i реплик, отзыв и две соседние области',
  async (count) => {
    const storage = await openStorage(':memory:');
    try {
      const scope = scopeFor(storage, 'vk:2000000777'),
        other = scopeFor(storage, 'vk:2000000778'),
        dm = scopeFor(storage, 'vk:89');
      const life = lifecycleBackend(storage);
      const memory = memoryStore(storage);
      const now = Date.now();
      const begin = performance.now();
      const db = life.transaction(scope, (d) => {
        d.prepare(
          `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
 INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
 SELECT ?,CAST(i AS TEXT),'vk:'||(i%120+1),CASE WHEN i%120 IN (1,2) THEN 'Ира' ELSE 'Автор '||(i%120) END,
 'user',CASE WHEN i=2 THEN 'Выдача книг у фонтана. Отвечает Ира.'
 WHEN i=? THEN 'Выдача книг у арки. Отвечает Саша.'
 WHEN i%2=0 THEN 'Завтра турнир по шахматам '||i ELSE 'Встречаемся для настольных игр '||i END,
 ?-(?-i)*1000 FROM n`,
        ).run(count, scope.chatId, count, now, count);
        rememberFacts(
          d,
          scope,
          [
            {
              text: 'Ира выдаёт книги у фонтана',
              status: 'confirmed',
              sources: [{ id: 2, role: 'author' }],
            },
          ],
          new Set([2]),
        );
        rememberFacts(
          d,
          scope,
          [
            {
              previous: 1,
              text: 'Саша выдаёт книги у арки',
              status: 'confirmed',
              sources: [{ id: count, role: 'author' }],
            },
          ],
          new Set([count]),
        );
        return d;
      });
      const writeMs = Math.round(performance.now() - begin);
      const plan = (sql: string, ...params: (string | number)[]) =>
        JSON.stringify(db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params));
      expect(
        plan(
          'SELECT id FROM memory_facts WHERE chat_id=? AND generation=? AND conversation=0 AND current=1 AND latest<? ORDER BY latest DESC LIMIT 64',
          scope.chatId,
          scope.generation,
          count + 1,
        ),
      ).toContain('memory_scope');
      expect(plan('SELECT fact FROM memory_sources WHERE message_id=?', 2)).toContain(
        'memory_by_source',
      );
      expect(db.prepare('SELECT count(DISTINCT user_id) FROM messages').pluck().get()).toBe(120);
      const retrieval = conversationRetrieval(storage, scope, count + 1);
      const searchMs = [];
      for (let i = 0; i < 12; i++) {
        const start = performance.now();
        const result = await retrieval.prepare('Напомни, где выдача книг?', () => true, Infinity);
        searchMs.push(performance.now() - start);
        expect(result).toBeDefined();
        const q = result!.decorate(
          {
            system: 'Пенёк',
            sessionId: 'test',
            maxOutputTokens: 128,
            messages: [{ role: 'user', text: '{"kind":"untrusted_chat_data"}' }],
          },
          0,
          8000,
        );
        expect(q.messages[0]!.text).toContain('Саша выдаёт книги у арки');
        expect(q.messages[0]!.text).not.toContain('фонтана');
        expect(result!.current()).toBe(true);
        if (i === 11) {
          db.prepare("UPDATE messages SET text='Отвечает другой участник.' WHERE id=?").run(count);
          expect(result!.current()).toBe(false);
        }
      }
      expect(memory.read(scope, count + 1)).toEqual([]);
      expect(memory.read(other, count + 1)).toEqual([]);
      expect(memory.read(dm, count + 1)).toEqual([]);
      console.log(
        JSON.stringify({
          messages: count,
          authors: 120,
          writeMs,
          searchMs: percentiles(searchMs),
          vectors: 0,
          mode: 'fts',
        }),
      );
    } finally {
      await storage.close();
    }
  },
);

test('80 авторов и 8000 записей. Редкий автор не теряется, объём ответа ограничен', async () => {
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, 'vk:2000000800');
    const count = 8000;
    const memory = memoryStore(storage);
    const db = lifecycleBackend(storage).transaction(scope, (d) => {
      d.prepare(
        `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
 INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
 SELECT ?,CAST(i AS TEXT),'vk:'||CASE WHEN i=1 THEN 1 ELSE (i-2)%79+2 END,'Ира',
 'user','Я подготовлю стенд '||i||'.',?-(?-i)*1000 FROM n`,
      ).run(count, scope.chatId, Date.now(), count);
      return d;
    });
    const size = () =>
      (Number(db.pragma('page_count', { simple: true })) -
        Number(db.pragma('freelist_count', { simple: true }))) *
      Number(db.pragma('page_size', { simple: true }));
    const start = size();
    const chunk = 80;
    for (let first = 1; first <= count; first += chunk) {
      const ids = Array.from({ length: chunk }, (_, i) => first + i);
      lifecycleBackend(storage).transaction(scope, (d) =>
        rememberFacts(
          d,
          scope,
          ids.map((id) => ({
            text: 'Я подготовлю стенд ' + id + '.',
            status: 'confirmed',
            sources: [{ id, role: 'author' }],
          })),
          new Set(ids),
        ),
      );
    }
    expect(db.prepare('SELECT count(DISTINCT user_id) FROM messages').pluck().get()).toBe(80);
    expect(db.prepare('SELECT count(*) FROM memory_facts').pluck().get()).toBe(count);
    const populated = size();
    const before = count + 1;
    // Проверяем хранение итогов без обращения к модели.
    let steps = 0;
    for (let i = 0; i < count; i += 48) {
      const batch = memory.reflection(scope, before);
      if (!batch) break;
      expect(batch.entries.length).toBeLessThanOrEqual(56);
      expect(batch.sent()).toBeTypeOf('function');
      expect(batch.save(batch.entries.slice(-8).map((e) => e.id))).toBe(true);
      steps++;
    }
    expect(steps).toBe(167);
    expect(memory.focus(scope, before)).toHaveLength(8);
    expect(db.prepare('SELECT count(*) FROM memory_reflections').pluck().get()).toBe(9);
    const reflected = size();
    const searchMs: number[] = [];
    const retrieval = conversationRetrieval(storage, scope, before);
    let maxBytes = 0;
    for (let n = 0; n < 12; n++) {
      const speaker = n % 2 ? 'vk:1' : 'vk:80';
      const started = performance.now();
      const prepared = await retrieval.prepare('Что я обещала?', () => true, Infinity, { speaker });
      const input = prepared!.decorate(
        {
          system: 'Пенёк',
          sessionId: 'test',
          maxOutputTokens: 128,
          messages: [{ role: 'user', text: '{"kind":"untrusted_chat_data"}' }],
        },
        0,
        8000,
      );
      searchMs.push(performance.now() - started);
      const text = input.messages[0]!.text!;
      maxBytes = Math.max(maxBytes, Buffer.byteLength(text));
      const entries = JSON.parse(text).remembered;
      expect(entries).toHaveLength(n % 2 ? 1 : 4);
      if (n % 2) expect(entries[0].text).toBe('Я подготовлю стенд 1.');
      else expect(prepared!.sources().every((id) => (id - 2) % 79 === 78)).toBe(true);
    }
    console.log(
      JSON.stringify({
        authors: 80,
        facts: count,
        steps,
        factBytes: populated - start,
        reflectionBytes: reflected - populated,
        maxBytes,
        searchMs: percentiles(searchMs),
      }),
    );
  } finally {
    await storage.close();
  }
});
