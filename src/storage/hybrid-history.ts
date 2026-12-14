import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { lifecycleBackend } from './lifecycle-store';
import { embeddingVersion } from '../embeddings/e5';
import { historyParameters } from './semantic-history-store';
import {
  authorJoin,
  historyRecord,
  projection,
  visibleHistory,
  searchableHistoryText,
} from './context-reader';
import type { HybridHit, HybridSnapshot, HistorySelection, HistoryRow } from './context-reader';
import { requireInput } from './validation';

const lexicalStop = new Set(
  'а в во и из за на у с со к о об от по до мы вы я он она это этой какой какая какие когда как где кто что чем для про ли же бы или перед после решили договорились нас мне наш нашу'.split(
    ' ',
  ),
);
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const depth = 64;
const minSimilarity = 0.775;

export function hybridHistory(
  storage: object,
  scope: ConnectionScope,
  q: HistorySelection,
  vector?: Float32Array,
): HybridSnapshot {
  const phrase = q.query?.trim();
  requireInput(
    !!phrase &&
      phrase.length <= 512 &&
      !phrase.includes('\0') &&
      Number.isSafeInteger(q.cutoffId) &&
      q.limit >= 1 &&
      q.limit <= 40,
  );
  const query = phrase!;
  const terms = [...new Set(query.toLocaleLowerCase('ru').match(/[\p{L}\p{N}]+/gu) ?? [])]
    .filter((x) => !lexicalStop.has(x))
    .slice(0, 16);
  const life = lifecycleBackend(storage);
  function snapshot(db: Database) {
    const base = [visibleHistory, 'm.id<?'];
    const params: (number | string)[] = [
      scope.generation,
      ...historyParameters(db, scope),
      q.cutoffId,
    ];
    if (q.from !== undefined) {
      base.push('m.timestamp>=?');
      params.push(q.from);
    }
    if (q.to !== undefined) {
      base.push('m.timestamp<?');
      params.push(q.to);
    }
    if (q.author !== undefined) {
      base.push('m.user_id=?');
      params.push(q.author);
    }
    if (q.authorNumber !== undefined) {
      base.push('a.author_number=?');
      params.push(q.authorNumber);
    }
    const tables = ' FROM personal_visible_messages m ' + authorJoin;
    const where = ' WHERE ' + base.join(' AND ');
    const from = tables + where;
    const sources = from + ' AND ' + searchableHistoryText;
    const matching = db
      .prepare(
        'SELECT m.id' +
          sources +
          ' AND m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?) ORDER BY m.timestamp DESC,m.id DESC LIMIT ?',
      )
      .pluck();
    const lexical = new Map<number, number>();
    for (const term of [...terms, query]) {
      const ids = matching.all(...params, quote(term), depth) as number[];
      const weight = term === query ? 4 : 1 / Math.sqrt(ids.length || 1);
      ids.forEach((id, i) => lexical.set(id, (lexical.get(id) ?? 0) + weight / (1 + i / 100)));
    }
    const scores = new Map<number, number>();
    const rank = (a: [number, number], b: [number, number]) => b[1] - a[1] || b[0] - a[0];
    function fuse(list: [number, number][]) {
      list
        .slice(0, depth)
        .forEach(([id], i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (10 + i)));
    }
    fuse([...lexical].sort(rank));
    let coverage: HybridSnapshot['coverage'] = 'unavailable';
    if (vector) {
      const currentVersion = db
        .prepare('SELECT version FROM semantic_history_state WHERE generation=?')
        .pluck()
        .get(scope.generation);
      const semantic: [number, number][] = [];
      const phrases = new Map<number, string>();
      let missing = currentVersion !== embeddingVersion;
      if (!missing) {
        const indexed =
          tables +
          ' LEFT JOIN semantic_history_items i ON i.message_id=m.id AND i.generation=?' +
          where +
          ' AND ' +
          searchableHistoryText;
        // У реплик бота нет метки автора. Поколение индекса задаёт проверенная область.
        const rows = db.prepare('SELECT m.id,substr(m.text,1,257) AS prefix,i.vector' + indexed);
        for (const row of rows.iterate(
          params[0],
          scope.generation,
          ...params.slice(1),
        ) as Iterable<{ id: number; prefix: string; vector: Buffer | null }>) {
          if (!row.vector) {
            missing = true;
            continue;
          }
          const weights =
            row.vector.byteOffset % 4 === 0
              ? new Float32Array(row.vector.buffer, row.vector.byteOffset, 384)
              : new Float32Array(Uint8Array.from(row.vector).buffer);
          let dot = 0;
          for (let i = 0; i < 384; i++) dot += weights[i]! * vector[i]!;
          if (dot >= minSimilarity) {
            semantic.push([row.id, dot]);
            if (row.prefix.length <= 256)
              phrases.set(row.id, row.prefix.toLowerCase().replace(/\d+/gu, '#'));
          }
        }
      }
      coverage = missing ? 'partial' : 'complete';
      // Повтор одного короткого объявления с разными номерами не занимает всю первую страницу.
      const seen = new Set<string>(),
        unique: [number, number][] = [],
        repeated: [number, number][] = [];
      for (const entry of semantic.sort(rank)) {
        const key = phrases.get(entry[0]);
        if (key && seen.has(key)) repeated.push(entry);
        else {
          unique.push(entry);
          if (key) seen.add(key);
        }
      }
      fuse([...unique, ...repeated]);
    }
    const ranked = [...scores].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    // Для длинных источников сохраняем и начало, и конец, где часто записано решение.
    const read =
      'SELECT ' +
      projection +
      `,a.author_number AS authorNumber,
      (SELECT max(ticket) FROM semantic_history_items WHERE message_id=m.id) AS sourceRevision,
      CASE WHEN length(m.text)>2048 THEN substr(m.text,-768) END AS tail`;
    function excerpt(row: HistoryRow & { tail?: string }) {
      const record = historyRecord(row, 2048);
      if (!row.tail) return record;
      return {
        ...record,
        text: Array.from(record.text).slice(0, 1277).join('') + ' … ' + row.tail,
        truncated: true,
      };
    }
    const columns = [8192, 8192, ...params];
    const byId = db.prepare(read + sources + ' AND m.id=?');
    const replyWhere = from + ' AND m.reply_to_message_id=?';
    const count = db.prepare('SELECT count(*)' + replyWhere).pluck();
    const replies = db.prepare(read + replyWhere + ' ORDER BY m.timestamp DESC,m.id DESC LIMIT ?');
    const hits: HybridHit[] = ranked.slice(0, q.limit).map(([id]) => {
      const message = excerpt(byId.get(...columns, id) as HistoryRow);
      const related = replies.all(...columns, message.messageId, q.limit) as HistoryRow[];
      return {
        message,
        replies: related.map(excerpt),
        replyCount: count.get(...params, message.messageId) as number,
      };
    });
    return { found: ranked.length, hits, coverage };
  }
  // Повторные проверки одного входа не требуют пересчёта векторов без изменений БД
  // или границ хранения. Учитываем записи и своего, и сторонних соединений.
  const stamp = (db: Database) =>
    JSON.stringify([
      db.prepare('SELECT total_changes()').pluck().get(),
      db.pragma('data_version', { simple: true }),
      ...historyParameters(db, scope),
    ]);
  const { original, version } = life.transaction(scope, (db) => ({
    original: snapshot(db),
    version: stamp(db),
  }));
  let checked = version;
  const fingerprint = JSON.stringify(original);
  return {
    ...original,
    current: () =>
      life.transaction(scope, (db) => {
        const current = stamp(db);
        if (current === checked) return true;
        if (JSON.stringify(snapshot(db)) !== fingerprint) return false;
        checked = current;
        return true;
      }),
  };
}
