import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import type { SummaryFact } from './chat-summary-store';
import { historyBounds } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import { privateNumber } from './private-context-scope';

type Role = 'author' | 'actor' | 'participant' | 'basis';
type Source = { id: number; role: Role };
export const maxMemoryChanges = 64;
export interface MemoryChange {
  text: string;
  status: 'confirmed' | 'reported' | 'uncertain' | 'cancelled';
  eventTime?: string;
  previous?: number;
  sources: Source[];
}
export interface MemoryEntry extends MemoryChange {
  id: number;
  version: number;
  latest: number;
  evidence?: string;
  people: { role: Role; author: string; number: number | null; sentAt: number; source: number }[];
}
function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function scopeKey(db: Database, scope: ConnectionScope) {
  return [scope.chatId, scope.generation, privateNumber(db, scope) ?? 0] as const;
}
interface Evidence {
  id: number;
  name: string;
  user: string;
  sentAt: number;
  text: string;
  parent: string | null;
  number: number | null;
}
// Сверяем редакцию по первоисточнику, а номера участников выдаём только для этого подключения.
function accessible(db: Database, scope: ConnectionScope, ids: number[], excerpts = false) {
  const b = historyBounds(db, scope.chatId);
  // Включая прежние версии. Удаление поправки не возвращает исходное
  // обещание в ответ под видом независимой выдержки из журнала.
  const unrecorded = excerpts
    ? `AND m.sender_bot IS NOT 1 AND length(m.text) BETWEEN 1 AND 512
       AND NOT EXISTS(SELECT 1 FROM memory_sources WHERE message_id=m.id)`
    : '';
  const rows = db
    .prepare(
      `SELECT m.id,m.author_name AS name,m.user_id AS user,m.timestamp AS sentAt,m.text,
 m.reply_to_message_id AS parent,a.author_number AS number
 FROM json_each(?) q CROSS JOIN context_visible_messages m ON m.id=q.value
 LEFT JOIN chat_author_labels a ON a.chat_id=m.chat_id AND a.generation=? AND a.user_id=m.user_id
 WHERE m.chat_id=? AND m.id>? AND m.timestamp>? AND m.role='user' AND m.purpose='conversation'
 ${unrecorded}
 AND NOT EXISTS(SELECT 1 FROM recap_source_exclusions WHERE message_id=m.id)
 AND NOT EXISTS(SELECT 1 FROM recap_recovery_sources WHERE message_id=m.id)
 AND NOT EXISTS(SELECT 1 FROM chat_participants p WHERE p.chat_id=m.chat_id AND p.user_id=m.user_id AND p.status IN ('left','removed'))`,
    )
    .all(
      JSON.stringify([...new Set(ids)]),
      scope.generation,
      scope.chatId,
      b.clearedThrough,
      b.expiredThrough,
    ) as Evidence[];
  return new Map(
    rows.map((row) => [
      row.id,
      { ...row, revision: hash([row.text, row.sentAt, row.user, row.name, row.parent]) },
    ]),
  );
}
type Ref = Source & { fact: number; revision: string };
type Stored = Pick<MemoryEntry, 'id' | 'version' | 'text' | 'status' | 'latest'> & {
  eventTime: string | null;
  previous: number | null;
};
function lookup(
  db: Database,
  scope: ConnectionScope,
  before: number,
  filter?: { ids?: number[]; sources?: number[]; historic?: boolean },
) {
  const key = scopeKey(db, scope);
  if (key[2] < 0) return [];
  const args: (string | number)[] = [...key, before];
  let clause = ' AND current=1';
  if (filter?.historic) {
    clause =
      ' AND (current=1 OR EXISTS(SELECT 1 FROM memory_facts n WHERE n.previous=f.id AND n.latest>=?))';
    args.push(before);
  }
  if (filter?.ids) {
    clause += ' AND f.id IN (SELECT value FROM json_each(?))';
    args.push(JSON.stringify(filter.ids));
  }
  if (filter?.sources) {
    clause +=
      ' AND f.id IN (SELECT fact FROM memory_sources WHERE message_id IN (SELECT value FROM json_each(?)))';
    args.push(JSON.stringify(filter.sources));
  }
  const candidates = db
    .prepare(
      `SELECT id,version,statement AS text,status,event_time AS eventTime,previous,latest
 FROM memory_facts f WHERE chat_id=? AND generation=? AND conversation=? AND latest<? ${clause}
 ORDER BY latest DESC,id DESC LIMIT 64`,
    )
    .all(...args) as Stored[];
  if (!candidates.length) return [];
  const refs = db
    .prepare(
      'SELECT fact,message_id AS id,role,revision FROM memory_sources WHERE fact IN (SELECT value FROM json_each(?)) ORDER BY fact,message_id,role',
    )
    .all(JSON.stringify(candidates.map((c) => c.id))) as Ref[];
  const byFact = Map.groupBy(refs, (r) => r.fact);
  const rows = accessible(
    db,
    scope,
    refs.map((r) => r.id),
  );
  const entries: MemoryEntry[] = [];
  for (const { previous, eventTime, ...fact } of candidates) {
    const sources = byFact.get(fact.id);
    if (!sources?.length || sources.some((s) => rows.get(s.id)?.revision !== s.revision)) continue;
    const original = rows.get(fact.latest)?.text.trim();
    entries.push({
      ...fact,
      ...(original && original.length <= 512 && original !== fact.text && { evidence: original }),
      ...(eventTime !== null && { eventTime }),
      ...(previous !== null && { previous }),
      sources: sources.map(({ id, role }) => ({ id, role })),
      people: sources
        .filter((s) => s.role !== 'basis')
        .map(({ id, role }) => {
          const row = rows.get(id)!;
          return {
            role,
            source: id,
            author: row.name.slice(0, 80),
            number: row.number,
            sentAt: row.sentAt,
          };
        }),
    });
  }
  return entries;
}

// При первом сжатии обе реплики новые. Между порциями earlier указывает
// на готовую запись. Для обеих форм нужны пара оснований из пересказа
// и совпадение авторов по журналу.
function reconcileWithdrawals(
  changes: readonly MemoryChange[],
  facts: readonly SummaryFact[],
  rows: ReadonlyMap<number, Evidence>,
  prior: readonly MemoryEntry[],
): readonly MemoryChange[] {
  if (!facts.length || !changes.some((c) => c.status === 'cancelled')) return changes;
  const bySource = Map.groupBy(
    changes,
    (change) => change.sources.find((s) => s.role === 'author')?.id,
  );
  const replaced = new Set<MemoryChange>();
  const cancellations: MemoryChange[] = [];
  const remaining: MemoryChange[] = [];
  for (const fact of facts) {
    if (fact.length !== 3) continue;
    const first = Math.min(fact[1]!, fact[2]!);
    const last = Math.max(fact[1]!, fact[2]!);
    const user = rows.get(first)?.user;
    if (first === last || !user || rows.get(last)?.user !== user) continue;
    const cancellation = bySource.get(last)?.find((c) => c.status === 'cancelled');
    if (!cancellation || replaced.has(cancellation)) continue;
    const initial = bySource.get(first);
    let promise: MemoryChange | undefined;
    if (cancellation.previous)
      promise = prior.find((p) => p.id === cancellation.previous && p.latest === first);
    else if (initial?.length === 1 && !initial[0]?.previous) promise = initial[0];
    if (!promise || promise.status !== 'confirmed' || replaced.has(promise)) continue;
    if (
      [promise, cancellation].some((c) =>
        c.sources.some(
          (s) => s.role !== 'author' && s.role !== 'basis' && rows.get(s.id)?.user !== user,
        ),
      )
    )
      continue;
    if (!cancellation.previous) replaced.add(promise);
    replaced.add(cancellation);
    const sources = [...cancellation.sources];
    for (const ref of promise.sources) {
      if (!sources.some((s) => s.id === ref.id)) sources.push({ id: ref.id, role: 'basis' });
    }
    cancellations.push(cancellation.previous ? cancellation : { ...cancellation, sources });
    // Если часть обещания осталась в силе, сохраняем только самостоятельные
    // выводы из той же реплики вместе с основанием поправки.
    for (const [text, ...refs] of facts) {
      if (refs.length === 1 && refs[0] === first && text.length <= 512 && text !== promise.text)
        remaining.push({ text, status: 'reported', sources });
    }
  }
  if (!replaced.size) return changes;
  return [...changes.filter((c) => !replaced.has(c)), ...cancellations, ...remaining].slice(
    0,
    maxMemoryChanges,
  );
}

// Вызывается в той же короткой транзакции, что и подтверждение части пересказа.
export function rememberFacts(
  db: Database,
  scope: ConnectionScope,
  changes: readonly MemoryChange[],
  allowed: ReadonlySet<number>,
  facts: readonly SummaryFact[] = [],
) {
  const key = scopeKey(db, scope);
  if (key[2] < 0 || !changes.length) return;
  const withdrawals = changes.flatMap((c) =>
    c.status === 'cancelled' && c.previous ? [c.previous] : [],
  );
  const sourceIds = changes.flatMap((c) => c.sources.map((s) => s.id));
  const previousPromises =
    withdrawals.length && sourceIds.length
      ? lookup(db, scope, Math.max(...sourceIds), { ids: withdrawals })
      : [];
  const rows = accessible(db, scope, [
    ...sourceIds,
    ...previousPromises.flatMap((c) => c.sources.map((s) => s.id)),
  ]);
  // Номера earlier указывают на снимок до порции. Продолжаем цепочку
  // по порядку сообщений, даже если модель перечислила поправки наоборот.
  const successors = new Map<number, number>();
  const ordered = reconcileWithdrawals(changes, facts, rows, previousPromises)
    .flatMap((change) => {
      const author = change.sources.find((s) => s.role === 'author');
      return author ? [{ change, author }] : [];
    })
    .sort((a, b) => a.author.id - b.author.id);
  for (const { change, author } of ordered) {
    if (
      !change.text.trim() ||
      change.text.length > 512 ||
      change.sources.some((s) => !allowed.has(s.id) || !rows.has(s.id))
    )
      continue;
    let prior = change.previous
      ? lookup(db, scope, author.id, {
          ids: [successors.get(change.previous) ?? change.previous],
        })[0]
      : undefined;
    if (change.previous && !prior) continue;
    if (prior?.status === 'confirmed' && change.status === 'cancelled') {
      // От своего поручения может отказаться только сам исполнитель.
      // Объявление об отмене общей встречи вправе передать и другой участник.
      const current = rows.get(author.id)!;
      const actor = prior.sources.find((s) => s.role === 'actor');
      const personal = /(?:^|[^\p{L}])(?:я не|не смогу|отказываюсь|передумал[аи]?)(?!\p{L})/iu;
      if (
        (actor || personal.test(current.text)) &&
        rows.get(actor?.id ?? prior.latest)?.user !== current.user
      )
        prior = undefined;
    }
    const sources = [...change.sources];
    if (sources.some((s) => s.id > author.id)) continue;
    // После удаления поправки предыдущее обещание не становится действующим.
    if (prior)
      for (const ref of prior.sources)
        if (!sources.some((s) => s.id === ref.id)) sources.push({ id: ref.id, role: 'basis' });
    const evidence = accessible(
      db,
      scope,
      sources.map((s) => s.id),
    );
    if (sources.some((s) => !evidence.has(s.id))) continue;
    const digest = hash([
      change.text,
      change.status,
      change.eventTime,
      ...sources.map((s) => [s.id, s.role, evidence.get(s.id)!.revision]),
    ]);
    const row = db
      .prepare(
        `INSERT INTO memory_facts(chat_id,generation,conversation,version,previous,statement,status,event_time,latest,fingerprint)
 VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(chat_id,generation,conversation,fingerprint) DO NOTHING RETURNING id`,
      )
      .get(
        ...key,
        (prior?.version ?? 0) + 1,
        prior?.id ?? null,
        change.text,
        change.status,
        change.eventTime ?? null,
        author.id,
        digest,
      ) as { id: number } | undefined;
    if (!row) continue;
    if (change.previous && prior) successors.set(change.previous, row.id);
    if (prior) db.prepare('UPDATE memory_facts SET current=0 WHERE id=?').run(prior.id);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO memory_sources(fact,message_id,revision,role) VALUES(?,?,?,?)',
    );
    for (const s of sources) insert.run(row.id, s.id, evidence.get(s.id)!.revision, s.role);
  }
}
export function memoryStore(storage: object) {
  const life = lifecycleBackend(storage);
  return {
    excerpts(scope: ConnectionScope, before: number, ids: number[]) {
      const read = (selected: number[]) =>
        life.transaction(scope, (db) => accessible(db, scope, selected, true));
      const found = read(ids.filter((id) => id < before));
      const rows = [...found.values()]
        .filter((row) => !/^(?:[+👍]|ок|\/.*)?$/iu.test(row.text.trim()))
        .slice(0, 4)
        .sort((a, b) => a.id - b.id);
      if (!rows.length) return;
      const sources = rows.map((r) => r.id);
      return {
        sources,
        rows: rows.map(({ text, name, number, sentAt }) => ({
          text,
          author: name.slice(0, 80),
          number,
          sentAt,
        })),
        current() {
          const latest = read(sources);
          return rows.every((row) => {
            const actual = latest.get(row.id);
            return actual?.revision === row.revision && actual.number === row.number;
          });
        },
      };
    },
    related(scope: ConnectionScope, before: number, text: string) {
      // Ищем по тому же индексу журнала, в том числе по старым основаниям
      // действующей версии. Слова запроса не управляют синтаксисом FTS.
      const terms = new Set<string>();
      for (const [word] of text.toLowerCase().matchAll(/[\p{L}\p{N}]{4,}/gu)) {
        if (
          /^(?:куда|теперь|помнишь|напомни|сейчас|нужно|решили|когда|какой|какая|какие|почему)$/u.test(
            word,
          )
        )
          continue;
        terms.add('"' + word.slice(0, Math.min(40, Math.max(4, word.length - 2))) + '"*');
        if (terms.size === 16) break;
      }
      if (!terms.size) return [];
      const match = [...terms].join(' OR ');
      return life.transaction(scope, (db) => {
        const key = scopeKey(db, scope);
        if (key[2] < 0) return [];
        const matches = db
          .prepare(
            `SELECT s.fact FROM messages_fts
 JOIN memory_sources s ON s.message_id=messages_fts.rowid
 JOIN memory_facts f ON f.id=s.fact
 WHERE messages_fts MATCH ? AND f.chat_id=? AND f.generation=? AND f.conversation=? AND f.current=1 AND f.latest<?
 ORDER BY messages_fts.rank LIMIT 128`,
          )
          .pluck()
          .all(match, ...key, before) as number[];
        if (!matches.length) return [];
        const ids = [...new Set(matches)].slice(0, 64);
        return lookup(db, scope, before, { ids }).sort(
          (a, b) => ids.indexOf(a.id) - ids.indexOf(b.id),
        );
      });
    },
    read(scope: ConnectionScope, before: number, filter?: Parameters<typeof lookup>[3]) {
      return life.transaction(scope, (db) => lookup(db, scope, before, filter));
    },
    current(scope: ConnectionScope, before: number, entries: readonly MemoryEntry[]) {
      if (!entries.length) return true;
      const fresh = life.transaction(scope, (db) =>
        lookup(db, scope, before, { ids: entries.map((e) => e.id) }),
      );
      return entries.every((e) =>
        fresh.some(
          (r) =>
            r.id === e.id &&
            r.version === e.version &&
            JSON.stringify(r.people) === JSON.stringify(e.people),
        ),
      );
    },
  };
}

export function restoreMemory(staged: Database, newer: Database) {
  const table = "SELECT 1 FROM sqlite_schema WHERE name='memory_facts'";
  if (!staged.prepare(table).get()) return;
  if (!newer.prepare(table).get()) {
    staged.exec('DELETE FROM memory_facts');
    return;
  }
  // Не восстанавливаем отозванную редакцию из старого снимка.
  const same = newer.prepare(
    'SELECT 1 FROM memory_facts WHERE chat_id=@chat_id AND generation=@generation AND conversation=@conversation AND fingerprint=@fingerprint AND current=@current',
  );
  const remove = staged.prepare('DELETE FROM memory_facts WHERE id=?');
  const query = staged.prepare(
    'SELECT id,chat_id,generation,conversation,fingerprint,current FROM memory_facts WHERE id>? ORDER BY id LIMIT 256',
  );
  let after = 0;
  for (;;) {
    const batch = query.all(after) as { id: number }[];
    if (!batch.length) break;
    for (const row of batch) {
      if (!same.get(row)) remove.run(row.id);
      after = row.id;
    }
  }
}
