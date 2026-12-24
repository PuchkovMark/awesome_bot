import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import type { SummaryFact } from './chat-summary-store';
import { historyBounds } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import { privateNumber } from './private-context-scope';
import {
  commonInterests,
  interestKey,
  jointStatement,
  preference,
  smallTalk,
  withdrawnInterest,
} from './memory-statements';

type Role = 'author' | 'actor' | 'participant' | 'basis';
type Source = { id: number; role: Role };
export const maxMemoryChanges = 128;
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
  platformId: string;
  name: string;
  user: string;
  sentAt: number;
  text: string;
  parent: string | null;
  number: number | null;
}
// Сверяем редакцию по первоисточнику, а номера участников выдаём только для этого подключения.
function accessible(
  db: Database,
  scope: ConnectionScope,
  ids: number[],
  use: 'observation' | 'excerpt' | 'evidence',
) {
  const b = historyBounds(db, scope.chatId);
  // Включая прежние версии. Удаление поправки не возвращает исходное
  // обещание в ответ под видом независимой выдержки из журнала.
  const unrecorded =
    use === 'excerpt'
      ? `AND m.sender_bot IS NOT 1 AND length(m.text) BETWEEN 1 AND 512
       AND NOT EXISTS(SELECT 1 FROM memory_sources WHERE message_id=m.id)`
      : '';
  // Отменённая реплика может оставаться основанием уже проверенной поправки.
  // Сама по себе она больше не годится для новой записи или цитаты.
  const eligible =
    use === 'evidence'
      ? ''
      : 'AND NOT EXISTS(SELECT 1 FROM memory_retired_sources WHERE message_id=m.id)';
  const rows = db
    .prepare(
      `SELECT m.id,m.platform_message_id AS platformId,m.author_name AS name,m.user_id AS user,m.timestamp AS sentAt,m.text,
 m.reply_to_message_id AS parent,a.author_number AS number
 FROM json_each(?) q CROSS JOIN context_visible_messages m ON m.id=q.value
 LEFT JOIN chat_author_labels a ON a.chat_id=m.chat_id AND a.generation=? AND a.user_id=m.user_id
 WHERE m.chat_id=? AND m.id>? AND m.timestamp>? AND m.role='user' AND m.purpose='conversation'
 ${unrecorded} ${eligible}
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
const maxCandidates = 64;
function readLimit(limit?: number) {
  return limit && Number.isSafeInteger(limit) && limit > 0
    ? Math.min(limit, maxCandidates)
    : maxCandidates;
}
function lookup(
  db: Database,
  scope: ConnectionScope,
  before: number,
  filter?: { ids?: number[]; sources?: number[]; historic?: boolean; speaker?: string },
  limit = maxCandidates,
): MemoryEntry[] {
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
  if (filter?.speaker) {
    // Сначала определяем исполнителя в этой беседе. Совпадение имени
    // или упоминание человека в цитате не означает, что это его обещание.
    clause += ` AND EXISTS (
      SELECT 1 FROM memory_sources s JOIN context_visible_messages m ON m.id=s.message_id
      WHERE s.fact=f.id AND m.chat_id=f.chat_id AND m.user_id=? AND
       (s.role='actor' OR (s.role='author' AND NOT EXISTS(
         SELECT 1 FROM memory_sources a WHERE a.fact=f.id AND a.role='actor'))))`;
    args.push(filter.speaker);
  }
  const candidates = db
    .prepare(
      `SELECT id,version,statement AS text,status,event_time AS eventTime,previous,latest
 FROM memory_facts f WHERE chat_id=? AND generation=? AND conversation=? AND latest<? ${clause}
 ORDER BY latest DESC,id DESC LIMIT ?`,
    )
    .all(...args, limit) as Stored[];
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
    'evidence',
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
  // Если верхняя часть списка потеряла основания, добираем разрешённые
  // записи из прежнего окна. Ограничение не меняет видимый результат.
  if (limit < maxCandidates && candidates.length === limit && entries.length < limit)
    return lookup(db, scope, before, filter).slice(0, limit);
  return entries;
}

type ReconciledChange = MemoryChange & { withdrawnSource?: number };

// Наблюдатель может сохранить только итог частичного отказа, а пару
// сообщений указать в пересказе. В исходной реплике должны найтись разные
// слова из обеих частей поправки. Одного «принести» недостаточно.
function quotesWithdrawal(
  original: string,
  update: string,
  fact: string,
  withdrawal: string,
  proposals: MemoryChange[],
) {
  const kept = proposals.find(
    (p) =>
      p.status === 'confirmed' &&
      (update === withdrawal + ' ' + p.text || update === p.text + ' ' + withdrawal),
  );
  if (!kept) return false;
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu));
  const before = words(original);
  const summary = words(fact);
  const refused = words(withdrawal);
  const retained = words(kept.text);
  return (
    [...refused].some((word) => before.has(word) && summary.has(word) && !retained.has(word)) &&
    [...retained].some((word) => before.has(word) && !refused.has(word))
  );
}

// В одной строке пересказа могут оказаться отказ и другое поручение.
// Для такой строки связываем только прямой повтор действия с тем же
// дополнением целиком («принесу ключ» и «не смогу принести ключ»).
function directCommitment(change: MemoryChange) {
  const phrase = change.text.trim().toLowerCase().replace(/^я\s+/u, '');
  const refusal = /^не\s+(?:(?:смогу|буду)\s+)?/u;
  if (refusal.test(phrase) !== (change.status === 'cancelled')) return;
  const action = phrase.replace(refusal, '').replace(/^обеща(?:ю|л[аи]?)\s+/u, '');
  const [, verb, subject] = /^(\p{L}{3,})(?:у|ю|ть|ти)\s+([^.!?]+)[.!]?$/u.exec(action) ?? [];
  if (verb && subject) return { verb, subject };
}

// Даже два номера могут относиться к разным поручениям одного автора.
// В перечислении можно отказаться только от одного предмета.
function differentCommitments(promise: MemoryChange, cancellation: MemoryChange) {
  const before = directCommitment(promise);
  const after = directCommitment(cancellation);
  if (!before || !after) return false;
  if (before.verb !== after.verb) return true;
  return (
    before.subject !== after.subject &&
    !before.subject.split(/,\s*|\s+и\s+/u).includes(after.subject)
  );
}

function* withdrawalPairs(
  facts: readonly SummaryFact[],
  rows: ReadonlyMap<number, Evidence>,
  bySource: ReadonlyMap<number | undefined, MemoryChange[]>,
) {
  for (const [text, ...refs] of facts) {
    if (refs.length === 2) {
      yield { text, first: Math.min(...refs), last: Math.max(...refs) };
      continue;
    }
    if (refs.length < 3) continue;
    const promises = new Map<string, number | null>();
    const observed = refs.filter((id) => bySource.has(id));
    for (const id of observed.sort((a, b) => a - b)) {
      const source = rows.get(id);
      const proposals = bySource.get(id);
      if (!source || proposals?.length !== 1) continue;
      const change = proposals[0]!;
      if (change.previous || change.text !== source.text.trim()) continue;
      const action = directCommitment(change);
      if (!action) continue;
      const key = JSON.stringify([source.user, action.verb, action.subject]);
      if (change.status === 'confirmed') promises.set(key, promises.has(key) ? null : id);
      if (change.status === 'cancelled') {
        const first = promises.get(key);
        promises.delete(key);
        if (first) yield { text, first, last: id };
      }
    }
  }
}

// При первом сжатии обе реплики новые. Между порциями earlier указывает
// на готовую запись. Для обеих форм нужны пара оснований из пересказа
// и совпадение авторов по журналу.
function reconcileWithdrawals(
  changes: readonly MemoryChange[],
  facts: readonly SummaryFact[],
  rows: ReadonlyMap<number, Evidence>,
  prior: readonly MemoryEntry[],
): readonly ReconciledChange[] {
  if (!facts.length || !changes.some((c) => c.status === 'cancelled')) return changes;
  const bySource = Map.groupBy(
    changes,
    (change) => change.sources.find((s) => s.role === 'author')?.id,
  );
  const replaced = new Set<MemoryChange>();
  const cancellations: ReconciledChange[] = [];
  const remaining: MemoryChange[] = [];
  for (const { text, first, last } of withdrawalPairs(facts, rows, bySource)) {
    const original = rows.get(first);
    const update = rows.get(last);
    if (first === last || !original || !update || update.user !== original.user) continue;
    const proposals = bySource.get(last) ?? [];
    const cancellation = proposals.find((c) => c.status === 'cancelled');
    if (!cancellation || replaced.has(cancellation)) continue;
    const initial = bySource.get(first);
    let promise: MemoryChange | undefined;
    if (cancellation.previous)
      promise = prior.find((p) => p.id === cancellation.previous && p.latest === first);
    else if (initial?.length === 1 && !initial[0]?.previous) promise = initial[0];
    if (promise) {
      if (promise.status !== 'confirmed' || replaced.has(promise)) continue;
      if (!cancellation.previous && differentCommitments(promise, cancellation)) continue;
    } else if (
      initial ||
      cancellation.previous ||
      !quotesWithdrawal(original.text, update.text.trim(), text, cancellation.text, proposals)
    )
      continue;
    if (
      [promise, cancellation].some((c) =>
        c?.sources.some(
          (s) =>
            s.role !== 'author' && s.role !== 'basis' && rows.get(s.id)?.user !== original.user,
        ),
      )
    )
      continue;
    if (promise && !cancellation.previous) replaced.add(promise);
    replaced.add(cancellation);
    const sources = [...cancellation.sources];
    for (const ref of promise?.sources ?? [{ id: first }]) {
      if (!sources.some((s) => s.id === ref.id)) sources.push({ id: ref.id, role: 'basis' });
    }
    cancellations.push(
      cancellation.previous ? cancellation : { ...cancellation, sources, withdrawnSource: first },
    );
    if (!promise) continue;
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
  const cancelled = new Set(
    changes.flatMap((change) =>
      change.status === 'cancelled' && !change.previous
        ? change.sources.filter((s) => s.role === 'author').map((s) => s.id)
        : [],
    ),
  );
  const paired: number[] = [];
  if (cancelled.size)
    for (const fact of facts) {
      if (fact.length !== 3 || !cancelled.has(Math.max(fact[1]!, fact[2]!))) continue;
      const first = Math.min(fact[1]!, fact[2]!);
      if (allowed.has(first)) paired.push(first);
    }
  const previousPromises =
    withdrawals.length && sourceIds.length
      ? lookup(db, scope, Math.max(...sourceIds), { ids: withdrawals })
      : [];
  const rows = accessible(
    db,
    scope,
    [...sourceIds, ...paired, ...previousPromises.flatMap((c) => c.sources.map((s) => s.id))],
    'observation',
  );
  // Номера earlier указывают на снимок до порции. Продолжаем цепочку
  // по порядку сообщений, даже если модель перечислила поправки наоборот.
  const successors = new Map<number, number>();
  const preferences = new Map<string, Set<string>>();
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
    const current = rows.get(author.id)!;
    const priorKey = prior && preference(prior, prior.evidence ?? prior.text);
    if (prior && priorKey) {
      const original = accessible(db, scope, [prior.latest], 'evidence').get(prior.latest);
      if (original?.user !== current.user) continue;
    }
    if (prior?.status === 'confirmed' && change.status === 'cancelled') {
      // От своего поручения может отказаться только сам исполнитель.
      // Объявление об отмене общей встречи вправе передать и другой участник.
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
      'evidence',
    );
    if (sources.some((s) => !evidence.has(s.id))) continue;
    const keyText = preference(change, current.text);
    if (keyText) {
      let known = preferences.get(current.user);
      if (!known) {
        known = new Set<string>();
        for (const entry of lookup(db, scope, author.id, { speaker: current.user })) {
          const previous = preference(entry, entry.evidence ?? entry.text);
          if (previous) known.add(previous);
        }
        preferences.set(current.user, known);
      }
      if ((!prior && known.has(keyText)) || keyText === priorKey) {
        // Иначе после исправления повтор прежнего выбора вернётся как
        // самостоятельная цитата. Исходный факт может быть обработан повторно.
        db.prepare(
          'INSERT OR IGNORE INTO memory_retired_sources(message_id) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM memory_sources WHERE message_id=?)',
        ).run(author.id, author.id);
        continue;
      }
    }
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
    if (priorKey) preferences.get(current.user)?.delete(priorKey);
    if (keyText) preferences.get(current.user)!.add(keyText);
    // В одной порции нет предыдущей версии, которая удерживала бы исходную
    // реплику после удаления отказа или возврата к более раннему снимку.
    if (change.withdrawnSource)
      db.prepare('INSERT OR IGNORE INTO memory_retired_sources(message_id) VALUES(?)').run(
        change.withdrawnSource,
      );
    if (change.previous && prior) successors.set(change.previous, row.id);
    if (prior) db.prepare('UPDATE memory_facts SET current=0 WHERE id=?').run(prior.id);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO memory_sources(fact,message_id,revision,role) VALUES(?,?,?,?)',
    );
    for (const s of sources) insert.run(row.id, s.id, evidence.get(s.id)!.revision, s.role);
  }
}
function focus(db: Database, scope: ConnectionScope, before: number) {
  const ids = db
    .prepare(
      'SELECT fact FROM memory_reflections WHERE chat_id=? AND generation=? AND conversation=? AND position>0 ORDER BY position',
    )
    .pluck()
    .all(...scopeKey(db, scope)) as number[];
  return ids.length
    ? lookup(db, scope, before, { ids }).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
    : [];
}

// Индекс возвращает только номера. Содержимое и редакции проходят общий
// допуск в read и excerpts, включая исключения и отзыв прежних версий.
function authored(
  db: Database,
  scope: ConnectionScope,
  before: number,
  speaker: string,
  phrases: readonly string[],
) {
  const match = phrases.map((phrase) => '"' + phrase.replaceAll('"', '""') + '"').join(' OR ');
  if (!match) return [];
  const bounds = historyBounds(db, scope.chatId);
  return db
    .prepare(
      `SELECT m.id FROM messages_fts
  JOIN context_visible_messages m ON m.id=messages_fts.rowid
  WHERE messages_fts MATCH ? AND m.chat_id=? AND m.user_id=? AND m.role='user'
  AND m.purpose='conversation' AND m.sender_bot IS NOT 1
  AND (NOT EXISTS(SELECT 1 FROM memory_retired_sources WHERE message_id=m.id)
    OR EXISTS(SELECT 1 FROM memory_sources WHERE message_id=m.id))
  AND m.id>? AND m.timestamp>? AND m.id<?
  ORDER BY m.id DESC LIMIT 12`,
    )
    .pluck()
    .all(
      match,
      scope.chatId,
      speaker,
      bounds.clearedThrough,
      bounds.expiredThrough,
      before,
    ) as number[];
}

const interestPhrases = ['люблю', 'увлекаюсь', 'нравятся', 'нравится', 'разлюбил', 'разлюбила'];

// Возвращаем только цитаты по запросу. Один или оба автора могли не попасть
// в заметки Observer. Ранее отозванные и изменённые основания не переиспользуем.
function interestPair(
  db: Database,
  scope: ConnectionScope,
  before: number,
  speaker: string,
  other: string,
) {
  function byAuthor(user: string) {
    const ids = authored(db, scope, before, user, interestPhrases);
    const fresh = accessible(db, scope, ids, 'excerpt');
    const records = lookup(db, scope, before, { speaker: user });
    const saved = new Map(records.map((entry) => [entry.latest, entry]));
    const permitted = accessible(db, scope, [...saved.keys()], 'evidence');
    const selected = new Set([...fresh.keys(), ...permitted.keys()]);
    const withdrawn = new Set<string>();
    const entries: MemoryEntry[] = [];
    const quotes = new Map<string, Evidence & { revision: string }>();
    // Читаем от новых к старым. Позднее подтверждение имеет собственный источник.
    for (const id of [...selected].sort((a, b) => b - a)) {
      const row = fresh.get(id) ?? permitted.get(id);
      if (!row || row.user !== user || row.number === null) continue;
      const refusal = withdrawnInterest(row.text);
      if (refusal === null) break;
      if (refusal) {
        withdrawn.add(refusal);
        continue;
      }
      const key = interestKey(row.text);
      if (!key || withdrawn.has(key) || quotes.has(key)) continue;
      const entry = saved.get(id);
      if (entry) {
        if (!preference(entry, row.text)) continue;
        entries.push(entry);
      }
      quotes.set(key, row);
    }
    return { entries, quotes };
  }
  const left = byAuthor(speaker);
  const right = byAuthor(other);
  const interests = commonInterests(left.entries, right.entries);
  if (!interests.length) {
    for (const [key, row] of left.quotes) {
      const match = right.quotes.get(key);
      if (match) return { interests, citations: [row, match] };
    }
  }
  return { interests, citations: [] };
}

function excerpt({ text, name, number, sentAt }: Evidence) {
  return { text, author: name.slice(0, 80), number, sentAt };
}

export function memoryStore(storage: object) {
  const life = lifecycleBackend(storage);
  return {
    pair(scope: ConnectionScope, before: number, speaker: string, reply: number, event: boolean) {
      if (reply >= before) return;
      const peer = (db: Database) => accessible(db, scope, [reply], 'evidence').get(reply);
      return life.transaction(scope, (db) => {
        const other = peer(db);
        if (
          !other ||
          other.user === speaker ||
          other.number === null ||
          privateNumber(db, scope) !== null
        )
          return;
        const first = event ? lookup(db, scope, before, { speaker }) : [];
        const second = event ? lookup(db, scope, before, { speaker: other.user }) : [];
        const shared = [...first, ...second].filter(
          (entry) =>
            entry.status === 'confirmed' &&
            !entry.evidence &&
            !entry.people.some((p) => p.role === 'actor') &&
            entry.people.some((p) => p.role === 'participant') &&
            jointStatement.test(entry.text),
        );
        const rows = accessible(
          db,
          scope,
          shared.flatMap((e) => e.people.map((p) => p.source)),
          'evidence',
        );
        const joint = shared
          .filter((entry) => {
            const author = rows.get(entry.latest);
            const participant = entry.people.find((p) => p.role === 'participant');
            const target = participant && rows.get(participant.source);
            return (
              author &&
              target &&
              author.parent === target.platformId &&
              target.user === (author.user === speaker ? other.user : speaker)
            );
          })
          .sort((a, b) => b.latest - a.latest);
        const select = (d: Database) => interestPair(d, scope, before, speaker, other.user);
        const { interests, citations } = event ? { interests: [], citations: [] } : select(db);
        return {
          joint,
          interests,
          excerpts: citations.length
            ? {
                sources: citations.map((r) => r.id),
                rows: citations.map(excerpt),
                current: () =>
                  life.transaction(scope, (d) => {
                    const fresh = select(d).citations;
                    return citations.every(
                      (row, i) =>
                        fresh[i]?.id === row.id &&
                        fresh[i]?.revision === row.revision &&
                        fresh[i]?.number === row.number,
                    );
                  }),
              }
            : undefined,
          current: () =>
            life.transaction(scope, (d) => {
              const row = peer(d);
              if (row?.revision !== other.revision || row.number !== other.number) return false;
              if (!interests.length) return true;
              const current = select(d).interests;
              return interests.every((entry, i) => current[i]?.id === entry.id);
            }),
        };
      });
    },
    focus(scope: ConnectionScope, before: number) {
      return life.transaction(scope, (db) => focus(db, scope, before));
    },
    reflection(scope: ConnectionScope, before: number) {
      return life.transaction(scope, (db) => {
        const key = scopeKey(db, scope);
        if (key[2] < 0) return;
        const where = 'chat_id=? AND generation=? AND conversation=?';
        const cursor = (d: Database) =>
          (d
            .prepare('SELECT through_id FROM memory_reflections WHERE ' + where + ' AND position=0')
            .pluck()
            .get(...key) as number | undefined) ?? 0;
        const previous = cursor(db);
        const ids = db
          .prepare(
            'SELECT id FROM memory_facts WHERE ' +
              where +
              ' AND current=1 AND id>? AND latest<? ORDER BY id LIMIT 48',
          )
          .pluck()
          .all(...key, previous, before) as number[];
        if (ids.length < 24) return;
        const through = ids.at(-1)!;
        const fresh = lookup(db, scope, before, { ids });
        const entries = [...focus(db, scope, before), ...fresh];
        const valid = (d: Database) => {
          if (scopeKey(d, scope)[2] !== key[2]) return false;
          const now = lookup(d, scope, before, { ids: entries.map((e) => e.id) });
          return (
            now.length === entries.length &&
            entries.every((e) =>
              now.some(
                (n) => n.id === e.id && JSON.stringify(n.people) === JSON.stringify(e.people),
              ),
            )
          );
        };
        const advance = (d: Database, value: number) =>
          d
            .prepare(
              'INSERT OR REPLACE INTO memory_reflections(chat_id,generation,conversation,position,through_id) VALUES(?,?,?,0,?)',
            )
            .run(...key, value);
        // Вся порция могла стать недоступной. Не застреваем перед следующей.
        if (!fresh.length) {
          advance(db, through);
          return;
        }
        return {
          entries,
          current: () => life.transaction(scope, (d) => valid(d)),
          // Фиксируем границу только в момент отправки, до перехода в сеть.
          // При неизвестном исходе не списываем ту же порцию повторно.
          sent() {
            const claimed = life.transaction(scope, (d) => {
              if (cursor(d) !== previous || !valid(d)) return false;
              advance(d, through);
              return true;
            });
            if (!claimed) return;
            return () =>
              life.transaction(scope, (d) => {
                if (cursor(d) === through) advance(d, previous);
              });
          },
          save(chosen: readonly number[]) {
            return life.transaction(scope, (d) => {
              if (
                cursor(d) !== through ||
                !valid(d) ||
                chosen.length > 8 ||
                new Set(chosen).size !== chosen.length ||
                chosen.some((id) => !entries.some((e) => e.id === id))
              )
                return false;
              d.prepare('DELETE FROM memory_reflections WHERE ' + where + ' AND position>0').run(
                ...key,
              );
              const insert = d.prepare(
                'INSERT INTO memory_reflections(chat_id,generation,conversation,position,fact) VALUES(?,?,?,?,?)',
              );
              chosen.forEach((id, i) => insert.run(...key, i + 1, id));
              return true;
            });
          },
        };
      });
    },
    authored(scope: ConnectionScope, before: number, speaker: string, phrases: readonly string[]) {
      return life.transaction(scope, (db) => authored(db, scope, before, speaker, phrases));
    },
    excerpts(scope: ConnectionScope, before: number, ids: number[], speaker?: string) {
      const read = (selected: number[]) =>
        life.transaction(scope, (db) => accessible(db, scope, selected, 'excerpt'));
      const found = read(ids.filter((id) => id < before));
      const rows = [...found.values()]
        .filter((row) => !speaker || row.user === speaker)
        .filter((row) => !smallTalk.test(row.text.trim()) && !/^(?:\/.*)?$/u.test(row.text.trim()))
        .slice(0, 4)
        .sort((a, b) => a.id - b.id);
      if (!rows.length) return;
      const sources = rows.map((r) => r.id);
      return {
        sources,
        rows: rows.map(excerpt),
        current() {
          const latest = read(sources);
          return rows.every((row) => {
            const actual = latest.get(row.id);
            return actual?.revision === row.revision && actual.number === row.number;
          });
        },
      };
    },
    related(scope: ConnectionScope, before: number, text: string, count?: number) {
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
        const ids = [...new Set(matches)].slice(0, maxCandidates);
        const limit = readLimit(count);
        // Важен порядок FTS. Сначала проверяем только нужные номера.
        const top = ids.slice(0, limit);
        let found = lookup(db, scope, before, { ids: top });
        if (found.length < top.length && top.length < ids.length)
          found = lookup(db, scope, before, { ids });
        return found.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).slice(0, limit);
      });
    },
    read(
      scope: ConnectionScope,
      before: number,
      filter?: Parameters<typeof lookup>[3] & { limit?: number },
    ) {
      return life.transaction(scope, (db) =>
        lookup(db, scope, before, filter, readLimit(filter?.limit)),
      );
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

export { restoreMemory } from './memory-restore';
