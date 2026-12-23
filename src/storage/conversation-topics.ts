import { decisionReader } from './context-reader';
import { topicLifetime } from '../contracts/conversation-topic';
import { topicForgetIntent, topicTitleKey } from '../core/context/topic-forget-intent';
import type { TopicEdit, TopicReceipt } from '../contracts/conversation-topic';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { historyBounds, historySourcesVisible } from './history-retention-store';

type Topic = { id: number; revision: number; closed: number; last_input: number; last_at: number };
const visibleFact = `NOT EXISTS (
  SELECT 1 FROM topic_fact_sources s WHERE s.fact_id=f.id AND NOT EXISTS
  (SELECT 1 FROM context_visible_messages m WHERE m.id=s.message_id AND m.chat_id=?
   AND m.id>? AND m.timestamp>? AND m.id<=?))`;
function bounds(db: Database, scope: ConnectionScope, cutoff: number) {
  const b = historyBounds(db, scope.chatId);
  return [scope.chatId, b.clearedThrough, b.expiredThrough, cutoff] as const;
}
export function topicAt(db: Database, scope: ConnectionScope, id: number, cutoff: number) {
  return db
    .prepare(
      `SELECT id,revision,closed,last_input,last_at FROM conversation_topics
    WHERE chat_id=? AND generation=? AND id=? AND last_at>? AND last_input<=?
    AND (NOT EXISTS(SELECT 1 FROM private_context_heads h WHERE h.chat_id=conversation_topics.chat_id)
      OR EXISTS(SELECT 1 FROM topic_messages p JOIN context_visible_messages m ON m.id=p.message_id WHERE p.topic_id=conversation_topics.id))`,
    )
    .get(scope.chatId, scope.generation, id, Date.now() - topicLifetime, cutoff) as
    Topic | undefined;
}
function sourceIds(db: Database, fact: number) {
  return db
    .prepare('SELECT message_id FROM topic_fact_sources WHERE fact_id=? ORDER BY message_id')
    .pluck()
    .all(fact) as number[];
}
function facts(
  db: Database,
  scope: ConnectionScope,
  topic: number,
  cutoff: number,
  key: string,
  exact: boolean,
  offset = 0,
) {
  const currentText =
    exact || key
      ? ''
      : String(
          db
            .prepare('SELECT text FROM messages WHERE id=? AND chat_id=?')
            .pluck()
            .get(cutoff, scope.chatId) ?? '',
        ).toLocaleLowerCase('ru');
  const rows = db
    .prepare(
      `SELECT f.id,f.key,f.value FROM topic_facts f WHERE topic_id=?
    AND ${exact ? 'key=?' : "key NOT IN ('@title','@summary') AND (instr(search_key,?) OR ?='')"} AND ${visibleFact}
    ORDER BY (f.search_key=?) DESC,(instr(?,f.search_key)>0) DESC,f.id DESC LIMIT 12 OFFSET ?`,
    )
    .all(
      topic,
      exact ? key : key.toLocaleLowerCase('ru'),
      ...(exact ? [] : [key]),
      ...bounds(db, scope, cutoff),
      key.toLocaleLowerCase('ru'),
      currentText,
      offset,
    ) as {
    id: number;
    key: string;
    value: string;
  }[];
  return rows.map((r) => ({ ...r, sources: sourceIds(db, r.id) }));
}
export function topicChoices(
  db: Database,
  scope: ConnectionScope,
  cutoff: number,
  archive = false,
  offset = 0,
) {
  const b = bounds(db, scope, cutoff);
  const rows = db
    .prepare(
      `SELECT t.id,t.revision,t.closed,f.id AS fact,CASE f.key WHEN '@title' THEN f.value ELSE 'Тема ' || t.id END AS title,
    EXISTS(SELECT 1 FROM topic_messages l WHERE l.topic_id=t.id AND l.message_id=?) AS linked
    FROM conversation_topics t JOIN topic_facts f ON f.id=(SELECT f.id FROM topic_facts f WHERE f.topic_id=t.id AND ${visibleFact} ORDER BY (f.key='@title') DESC,f.id DESC LIMIT 1)
    WHERE t.chat_id=? AND t.generation=? AND t.last_at>? AND t.last_input<=?
    AND (t.closed=? OR EXISTS(SELECT 1 FROM topic_messages WHERE topic_id=t.id AND message_id=?))
    ORDER BY linked DESC,
    EXISTS(SELECT 1 FROM topic_messages l JOIN context_visible_messages m ON m.id=l.message_id
      WHERE l.topic_id=t.id AND l.contribution=1 AND m.user_id=(SELECT user_id FROM messages WHERE id=?)
      AND m.id>? AND m.timestamp>? AND m.id<=?) DESC,t.last_at DESC,t.id DESC LIMIT 8 OFFSET ?`,
    )
    .all(
      cutoff,
      ...b,
      scope.chatId,
      scope.generation,
      Date.now() - topicLifetime,
      cutoff,
      Number(archive),
      cutoff,
      cutoff,
      b[1],
      b[2],
      cutoff,
      offset,
    ) as {
    id: number;
    revision: number;
    closed: number;
    fact: number;
    title: string;
    linked: number;
  }[];
  return rows.map((r) => ({ ...r, sources: sourceIds(db, r.fact) }));
}
export function topicDetails(
  db: Database,
  scope: ConnectionScope,
  topic: number,
  cutoff: number,
  key = '',
  offset = 0,
  after = 0,
) {
  const t = topicAt(db, scope, topic, cutoff);
  if (!t) return;
  const b = bounds(db, scope, cutoff);
  const changes = t.closed
    ? facts(db, scope, topic, cutoff, '@summary', true)
    : facts(db, scope, topic, cutoff, key, false, offset);
  const pending =
    t.closed || key
      ? []
      : (db
          .prepare(
            `SELECT m.id,substr(m.text,1,240) AS text,length(m.text)>240 AS truncated
    FROM topic_messages l JOIN context_visible_messages m ON m.id=l.message_id
    WHERE l.topic_id=? AND l.pending=1 AND m.chat_id=? AND m.id>? AND m.timestamp>? AND m.id<? AND m.id>?
    ORDER BY m.id LIMIT 9`,
          )
          .all(topic, ...b, after) as { id: number; text: string; truncated: number }[]);
  return { topic: t.id, revision: t.revision, closed: !!t.closed, changes, pending };
}
export function topicMessageChunk(
  db: Database,
  scope: ConnectionScope,
  topic: number,
  input: number,
  message: number,
  start: number,
) {
  if (
    !topicAt(db, scope, topic, input) ||
    message >= input ||
    !historySourcesVisible(db, scope.chatId, [message])
  )
    return;
  return db
    .prepare(
      `SELECT substr(m.text,?,240) AS text,length(m.text)>? AS more FROM topic_messages l
    JOIN context_visible_messages m ON m.id=l.message_id JOIN conversation_topics t ON t.id=l.topic_id
    WHERE t.closed=0 AND l.topic_id=? AND l.pending=1 AND m.id=? AND m.chat_id=?`,
    )
    .get(start + 1, start + 240, topic, message, scope.chatId) as
    { text: string; more: number } | undefined;
}
export function linkTopicReply(db: Database, scope: ConnectionScope, input: number, reply: string) {
  const row = db
    .prepare(
      `SELECT t.id,m.id AS parent,request.text FROM context_visible_messages m JOIN topic_messages l ON l.message_id=m.id
    JOIN context_visible_messages request ON request.id=? AND request.chat_id=m.chat_id
    JOIN conversation_topics t ON t.id=l.topic_id WHERE m.chat_id=? AND m.platform_message_id=? AND t.chat_id=? AND t.generation=?`,
    )
    .get(input, scope.chatId, reply, scope.chatId, scope.generation) as
    { id: number; parent: number; text: string } | undefined;
  if (!row || !historySourcesVisible(db, scope.chatId, [input, row.parent])) return;
  const t = topicAt(db, scope, row.id, input);
  if (!t) return;
  // Связь для чтения сохраняется, но даже отклонённая просьба не становится вкладом.
  db.prepare('INSERT OR IGNORE INTO topic_messages(message_id,topic_id,pending) VALUES(?,?,?)').run(
    input,
    t.id,
    Number(topicForgetIntent(row.text).kind === 'none'),
  );
  // Поступление прямого ответа сохраняет цепочку, в том числе когда бот промолчал.
  db.prepare(
    'UPDATE conversation_topics SET last_at=max(last_at,(SELECT timestamp FROM messages WHERE id=?)) WHERE id=?',
  ).run(input, t.id);
}
function put(db: Database, topic: number, key: string, value: string, sources: number[]) {
  db.prepare('DELETE FROM topic_facts WHERE topic_id=? AND key=?').run(topic, key);
  const id = db
    .prepare('INSERT INTO topic_facts(topic_id,key,search_key,value) VALUES(?,?,?,?)')
    .run(topic, key, key.toLocaleLowerCase('ru'), value).lastInsertRowid;
  const record = db.prepare('INSERT INTO topic_fact_sources VALUES(?,?)');
  for (const source of new Set(sources)) record.run(id, source);
}
// Проверяем все доступные заголовки, в том числе в архиве и за пределами страницы модели.
// Нейтральная подпись после отзыва источника не заменяет заголовок.
function uniqueNamedTopic(db: Database, scope: ConnectionScope, input: number, title: string) {
  const rows = db
    .prepare(
      `SELECT t.id, f.value FROM conversation_topics t JOIN topic_facts f ON f.topic_id=t.id
     WHERE t.chat_id=? AND t.generation=? AND t.last_at>? AND t.last_input<=?
     AND f.key='@title' AND ${visibleFact}`,
    )
    .iterate(
      scope.chatId,
      scope.generation,
      Date.now() - topicLifetime,
      input,
      ...bounds(db, scope, input),
    ) as Iterable<{ id: number; value: string }>;
  let match: number | undefined;
  for (const row of rows) {
    if (topicTitleKey(row.value) !== title) continue;
    if (match !== undefined) return;
    match = row.id;
  }
  return match;
}

export function namedTopic(db: Database, scope: ConnectionScope, title: string) {
  const id = uniqueNamedTopic(db, scope, Number.MAX_SAFE_INTEGER, topicTitleKey(title));
  if (id) return topicAt(db, scope, id, Number.MAX_SAFE_INTEGER);
}
export function applyTopicEdit(
  db: Database,
  scope: ConnectionScope,
  input: number,
  edit: TopicEdit,
  admin = false,
): TopicReceipt | 'forgotten' | 'denied' | 'conflict' | 'clarify' {
  const m = db
    .prepare(
      "SELECT timestamp,user_id,text FROM context_visible_messages WHERE id=? AND chat_id=? AND role='user' AND purpose='conversation'",
    )
    .get(input, scope.chatId) as { timestamp: number; user_id: string; text: string } | undefined;
  const sources = [
    ...new Set([
      input,
      ...edit.evidence,
      ...[...edit.incoming, ...edit.outgoing].flatMap((c) => c.sources),
    ]),
  ];
  if (
    !m ||
    m.timestamp <= Date.now() - topicLifetime ||
    sources.some((id) => id > input) ||
    !historySourcesVisible(db, scope.chatId, sources) ||
    db.prepare('SELECT 1 FROM topic_inputs WHERE message_id=?').get(input)
  )
    return 'conflict';
  const create = edit.action === 'create';
  const t = create ? undefined : topicAt(db, scope, edit.topic, input);
  if (
    create
      ? !edit.title || edit.topic !== 0 || edit.revision !== 0
      : !t || t.revision !== edit.revision
  )
    return 'conflict';
  const intent = topicForgetIntent(m.text);
  if (edit.action !== 'forget' && (edit.forgetRequest || intent.kind !== 'none')) return 'clarify';
  if (edit.action === 'forget' && t) {
    const request = edit.forgetRequest;
    if (!request || request.userId !== m.user_id || request.text !== m.text) return 'conflict';
    if (intent.kind !== 'request' || uniqueNamedTopic(db, scope, input, intent.title) !== t.id)
      return 'clarify';
    const b = bounds(db, scope, input);
    const contributor = db
      .prepare(
        `SELECT 1 FROM topic_messages l JOIN context_visible_messages m ON m.id=l.message_id
      WHERE l.topic_id=? AND (l.contribution=1 OR (l.pending=1 AND m.id IN (SELECT value FROM json_each(?)))) AND m.user_id=? AND m.chat_id=? AND m.id>? AND m.timestamp>? AND m.id<? LIMIT 1`,
      )
      .get(t.id, JSON.stringify(edit.evidence), m.user_id, ...b);
    if (!contributor && !admin) return 'denied';
    db.prepare('DELETE FROM conversation_topics WHERE id=?').run(t.id);
    db.prepare('INSERT INTO topic_inputs VALUES(?)').run(input);
    return 'forgotten';
  }
  if (
    (t?.closed && (edit.action !== 'update' || edit.incoming.length || edit.outgoing.length)) ||
    (edit.action === 'close' && (!edit.summary || edit.outgoing.length))
  )
    return 'conflict';
  const expected = new Map<string, string>();
  for (const c of [...edit.incoming, ...edit.outgoing]) {
    if (c.key.startsWith('@') || !c.key.trim() || !c.value.trim()) return 'conflict';
    const previous =
      expected.get(c.key) ??
      (t ? facts(db, scope, t.id, input, c.key, true)[0]?.value : undefined) ??
      null;
    if (previous !== c.before) return 'conflict';
    expected.set(c.key, c.value);
  }
  const topic =
    t?.id ??
    Number(
      db
        .prepare(
          'INSERT INTO conversation_topics(chat_id,generation,last_at,last_input) VALUES(?,?,?,?)',
        )
        .run(scope.chatId, scope.generation, m.timestamp, input).lastInsertRowid,
    );
  const revision = t ? t.revision + 1 : 1;
  db.prepare(
    'UPDATE conversation_topics SET revision=?,last_input=?,last_at=max(last_at,?),closed=? WHERE id=?',
  ).run(revision, input, m.timestamp, Number(t?.closed || edit.action === 'close'), topic);
  db.prepare('INSERT INTO topic_inputs VALUES(?)').run(input);
  if (create) put(db, topic, '@title', edit.title!, [input, ...edit.evidence]);
  for (const c of edit.incoming) put(db, topic, c.key, c.value, [input, ...c.sources]);
  const link =
    db.prepare(`INSERT INTO topic_messages(message_id,topic_id,contribution) VALUES(?,?,1)
    ON CONFLICT(message_id) DO UPDATE SET topic_id=excluded.topic_id,contribution=1,pending=0`);
  link.run(input, topic);
  for (const id of new Set(edit.incoming.flatMap((c) => c.sources))) {
    db.prepare(
      `INSERT INTO topic_messages(message_id,topic_id,contribution)
       SELECT id,?,1 FROM context_visible_messages WHERE id=? AND chat_id=? AND role='user' AND purpose='conversation'
       ON CONFLICT(message_id) DO UPDATE SET contribution=1,pending=0
       WHERE topic_messages.topic_id=excluded.topic_id AND topic_messages.pending=1`,
    ).run(topic, id, scope.chatId);
  }
  if (edit.action === 'close') closeTopic(db, topic, edit.summary!, sources);
  return { topic, revision, input, changes: edit.outgoing, evidence: sources };
}
function closeTopic(db: Database, topic: number, summary: string, sources: number[]) {
  put(db, topic, '@summary', summary, sources);
  db.prepare("DELETE FROM topic_facts WHERE topic_id=? AND key NOT IN ('@summary','@title')").run(
    topic,
  );
  db.prepare('UPDATE topic_messages SET pending=0 WHERE topic_id=?').run(topic);
  db.prepare('UPDATE conversation_topics SET closed=1 WHERE id=?').run(topic);
}
export function confirmTopicDelivery(
  db: Database,
  scope: ConnectionScope,
  receipt: TopicReceipt,
  platformIds: readonly string[],
) {
  const t = topicAt(db, scope, receipt.topic, Number.MAX_SAFE_INTEGER);
  if (
    t?.revision !== receipt.revision ||
    !platformIds.length ||
    !historySourcesVisible(db, scope.chatId, receipt.evidence)
  )
    return;
  const parts = db
    .prepare(
      `SELECT m.id,m.timestamp FROM context_visible_messages m
    WHERE m.chat_id=? AND m.role='assistant' AND m.platform_message_id IN (SELECT value FROM json_each(?))
    AND NOT EXISTS(SELECT 1 FROM topic_messages l WHERE l.message_id=m.id) ORDER BY m.id`,
    )
    .all(scope.chatId, JSON.stringify(platformIds)) as { id: number; timestamp: number }[];
  if (parts.length !== platformIds.length) return;
  const link = db.prepare('INSERT INTO topic_messages(message_id,topic_id) VALUES(?,?)');
  for (const part of parts) link.run(part.id, t.id);
  const ids = parts.map((p) => p.id);
  for (const c of receipt.changes)
    put(db, t.id, c.key, c.value, [...ids, receipt.input, ...c.sources]);
  if (receipt.summary) closeTopic(db, t.id, receipt.summary, [...ids, ...receipt.evidence]);
  db.prepare(
    `UPDATE conversation_topics SET last_at=max(last_at,?),revision=revision+?,
    last_input=max(last_input,?) WHERE id=?`,
  ).run(
    Math.max(...parts.map((p) => p.timestamp)),
    Number(receipt.changes.length > 0),
    receipt.changes.length ? ids.at(-1)! : receipt.input,
    t.id,
  );
  return true;
}

// Порядок задаёт журнал. Старая метка времени поздно полученной реплики
// не переносит её за границу исходного вопроса.
export function topicEvidence(db: Database, scope: ConnectionScope, topic: number, cutoff: number) {
  const selected = topicAt(db, scope, topic, cutoff);
  if (!selected) return;
  const b = bounds(db, scope, cutoff);
  const seeds = db
    .prepare(
      `WITH linked(id) AS (
      SELECT message_id FROM topic_messages WHERE topic_id=? AND (pending=1 OR contribution=1)
      UNION
      SELECT s.message_id FROM topic_facts f JOIN topic_fact_sources s ON s.fact_id=f.id
        WHERE f.topic_id=? AND ${visibleFact})
    SELECT m.id FROM linked l JOIN context_visible_messages m ON m.id=l.id
    WHERE m.chat_id=? AND m.id>? AND m.timestamp>? AND m.id<? AND m.purpose='conversation'
    ORDER BY m.id DESC LIMIT 5`,
    )
    .pluck()
    .all(topic, topic, ...b, ...b) as number[];
  return journalEvidence(db, scope, cutoff, seeds, selected.revision);
}

/** Только адресный вопрос о встрече. Реплики с ответами отбираются до отсечки вопроса. */
export function meetingEvidence(db: Database, scope: ConnectionScope, cutoff: number) {
  // Сначала берём совпадения FTS. Повторное соединение найденных строк
  // с тем же представлением заставляло SQLite повторять поиск на каждой строке чата.
  const seeds = db
    .prepare(
      `SELECT m.id FROM messages_fts CROSS JOIN context_visible_messages m ON m.id=messages_fts.rowid
      WHERE messages_fts MATCH 'встреч* OR сбор OR собираемся' AND m.chat_id=? AND m.id>? AND m.timestamp>?
       AND m.id<? AND m.purpose='conversation' ORDER BY messages_fts.rowid DESC LIMIT 5`,
    )
    .pluck()
    .all(...bounds(db, scope, cutoff)) as number[];
  return journalEvidence(db, scope, cutoff, seeds);
}

/** Объединяем опоры по журналу. У соседних списков нет общей нумерации. */
export function journalEvidence(
  db: Database,
  scope: ConnectionScope,
  cutoff: number,
  seeds: readonly number[],
  revision = 0,
) {
  return mergeBranches(decisionReader(db, scope, cutoff), seeds, revision);
}

export function mergeBranches(
  reader: ReturnType<typeof decisionReader>,
  seeds: readonly number[],
  revision = 0,
) {
  type Row = NonNullable<ReturnType<typeof reader.get>> & { branch?: number };
  const groups = new Map<number, number>();
  const pool = new Map<number, Row>();
  const roots = new Set<number>();
  const anchors = [...new Set(seeds)];
  let incomplete = anchors.length > 4;
  for (const id of anchors.slice(0, 4)) {
    const branch = reader.branch(id);
    if (!branch) {
      incomplete = true;
      continue;
    }
    incomplete ||= branch.incomplete;
    roots.add(branch.root);
    if (!groups.has(branch.root)) groups.set(branch.root, groups.size + 1);
    for (const row of branch.rows) pool.set(row.id, { ...row, branch: groups.get(branch.root)! });
  }
  const all = [...pool.values()].sort((a, b) => a.id - b.id);
  // Начало и привязка выбора важнее середины длинной ветки.
  const keep = new Set([...roots, ...anchors.filter((id) => pool.has(id)).slice(0, 4)]);
  for (const row of [...all].reverse()) {
    if (keep.size >= 8) break;
    keep.add(row.id);
  }
  const rows = all.filter((r) => keep.has(r.id));
  if (groups.size === 1) for (const row of rows) delete row.branch;
  return {
    revision,
    incomplete:
      incomplete ||
      all.length > rows.length ||
      rows.some(
        (r) =>
          r.truncated ||
          (r.parentRef && !rows.some((p) => p.id < r.id && p.localRef === r.parentRef)),
      ),
    rows,
  };
}
