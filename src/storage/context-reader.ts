import { privateMemory } from './private-context-memory';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { historyBounds } from './history-retention-store';
import type { Connection } from './connection';
import type { LifecycleBackend } from './lifecycle-store';
import type { ContextMessage, ContextMessageReader, ContextRecord } from './context-types';
import { createMessageStore } from './messages';
import { requireInput } from './validation';
function positive(n: number, max = Number.MAX_SAFE_INTEGER) {
  requireInput(Number.isSafeInteger(n) && n > 0 && n <= max);
}
const columns = `m.id,m.chat_id AS chatId,m.platform_message_id AS messageId,m.user_id AS userId,m.role,
 m.reply_to_message_id AS replyToMessageId,m.timestamp,m.purpose,m.attachment_count AS attachmentCount,m.sender_bot AS senderBot`;
export const projection = `${columns},
 coalesce(CAST(substr(CAST(m.text AS BLOB),1,?) AS TEXT),'') AS text,
 coalesce(CAST(substr(CAST(m.author_name AS BLOB),1,?) AS TEXT),'') AS authorName,
 length(CAST(m.text AS BLOB)) AS textBytes,length(CAST(m.author_name AS BLOB)) AS nameBytes`;
export const authorJoin = `LEFT JOIN chat_author_labels a
 ON a.chat_id=m.chat_id AND a.generation=? AND a.user_id=m.user_id AND m.role='user'`;
export const visibleHistory = `m.chat_id=? AND m.purpose='conversation' AND m.id>? AND m.timestamp>?`;
export const searchableHistoryText =
  "trim(m.text, ' \t\r\n\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff') NOT IN ('', '+', '👍', 'ок', 'ОК', 'Ок', 'оК')";
type MessageRow = Omit<
  ContextMessage,
  'replyToMessageId' | 'authorNumber' | 'senderBot' | 'replyHasPhoto'
> & {
  replyToMessageId: string | null;
  senderBot: number | null;
  authorNumber: number | null;
  forwardedIdsJson?: string | null;
  replyHasPhoto?: number;
};
export type HistoryRow = MessageRow & {
  textBytes: number;
  nameBytes: number;
};
function contextMessage(row: MessageRow): ContextMessage {
  const { replyToMessageId, authorNumber, senderBot, replyHasPhoto, forwardedIdsJson, ...message } =
    row;
  return {
    ...message,
    ...(senderBot == null ? {} : { senderBot: senderBot !== 0 }),
    ...(forwardedIdsJson && { forwardedIds: JSON.parse(forwardedIdsJson) }),
    ...(replyHasPhoto === 1 ? { replyHasPhoto: true } : {}),
    ...(replyToMessageId !== null ? { replyToMessageId } : {}),
    ...(authorNumber !== null ? { authorNumber } : {}),
  };
}
export function historyRecord(row: HistoryRow, limit: number): ContextRecord {
  const { textBytes, nameBytes, ...rest } = row;
  const text = Array.from(row.text),
    name = Array.from(row.authorName);
  return {
    ...contextMessage(rest),
    text: text.slice(0, limit).join(''),
    authorName: name.slice(0, limit).join(''),
    truncated:
      text.length > limit || name.length > limit || textBytes > limit * 4 || nameBytes > limit * 4,
  };
}
export interface HistorySelection {
  readonly kind: 'search' | 'period';
  readonly before?: { readonly timestamp: number; readonly id: number };
  readonly cutoffId: number;
  readonly from?: number;
  readonly to?: number;
  readonly query?: string;
  readonly author?: UserId;
  readonly authorNumber?: number;
  readonly limit: number;
}

export interface HybridHit {
  message: ContextRecord;
  replies: ContextRecord[];
  replyCount: number;
  lexical?: boolean;
}
export interface HybridSnapshot {
  hits: HybridHit[];
  found: number;
  coverage: 'complete' | 'partial' | 'unavailable';
  current(): boolean;
}

export interface HistorySnapshot {
  readonly found: number;
  readonly rows: readonly ContextRecord[];
  countsCurrent(): boolean;
}

function selectHistory(
  lifecycle: LifecycleBackend,
  scope: ConnectionScope,
  selection: HistorySelection,
): HistorySnapshot {
  const { kind, cutoffId, limit, from, to, query, author, authorNumber } = selection;
  positive(cutoffId);
  positive(limit, 40);
  requireInput(kind === 'search' || kind === 'period');
  if (kind === 'period') requireInput(from !== undefined && to !== undefined);
  if (from !== undefined) requireInput(Number.isSafeInteger(from));
  if (to !== undefined) requireInput(Number.isSafeInteger(to));
  if (from !== undefined && to !== undefined) requireInput(from < to);
  const filters = [visibleHistory, 'm.id<=?'];
  const values: (string | number)[] = [cutoffId];
  if (selection.before) {
    requireInput(kind === 'period' && Number.isSafeInteger(selection.before.timestamp));
    positive(selection.before.id);
    filters.push('(m.timestamp,m.id)<(?,?)');
    values.push(selection.before.timestamp, selection.before.id);
  }
  if (from !== undefined) {
    filters.push('m.timestamp>=?');
    values.push(from);
  }
  if (to !== undefined) {
    filters.push('m.timestamp<?');
    values.push(to);
  }
  if (author !== undefined) {
    filters.push('m.user_id=?');
    values.push(author);
  }
  if (authorNumber !== undefined) {
    positive(authorNumber);
    filters.push('a.author_number=?');
    values.push(authorNumber);
  }
  if (query !== undefined) {
    requireInput(query.trim().length > 0 && query.length <= 512 && !query.includes('\0'));
    filters.push('m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)');
    values.push('"' + query.replaceAll('"', '""') + '"');
  }
  if (kind === 'search') {
    // SQLite lower() распознаёт только ASCII. Варианты русской реакции перечислены явно.
    filters.push(searchableHistoryText);
  }
  const source = `FROM context_visible_messages m ${authorJoin} WHERE ${filters.join(' AND ')}`;
  function parameters(db: Database) {
    const bounds = historyBounds(db, scope.chatId);
    return [
      scope.generation,
      scope.chatId,
      bounds.clearedThrough,
      bounds.expiredThrough,
      ...values,
    ];
  }
  return lifecycle.transaction(scope, (db) => {
    const count = db.prepare('SELECT count(*) ' + source).pluck();
    const args = parameters(db);
    const found = count.get(...args) as number;
    const textLimit = 2048;
    const rows = db
      .prepare(
        `SELECT ${projection},a.author_number AS authorNumber ${source}
      ORDER BY m.timestamp DESC,m.id DESC LIMIT ?`,
      )
      .all(textLimit * 4, textLimit * 4, ...args, limit) as HistoryRow[];
    return {
      found,
      rows: rows.map((row) => historyRecord(row, textLimit)),
      countsCurrent: () =>
        lifecycle.transaction(scope, (db) => count.get(...parameters(db)) === found),
    };
  });
}

export interface ContextSearch {
  history(scope: ConnectionScope, selection: HistorySelection): HistorySnapshot;
  thread(
    scope: ConnectionScope,
    id: number,
    cutoffId: number,
    limit: number,
    parents?: number,
  ): ContextRecord[];
  search(
    scope: import('../contracts/index').ConnectionScope,
    query: string,
    limit: number,
    textLimit: number,
  ): Promise<readonly ContextRecord[]>;
}
export function createContextReader(
  connection: Connection,
  lifecycle: LifecycleBackend,
): ContextMessageReader & ContextSearch {
  const reader = createMessageStore(connection, true);
  return Object.freeze({
    conversation(scope, id) {
      const material = lifecycle.transaction(scope, (db) => privateMemory(db, scope, id));
      return (
        material && {
          ...material,
          current: () => {
            try {
              return lifecycle.transaction(
                scope,
                (db) => privateMemory(db, scope, id)?.field === material.field,
              );
            } catch {
              return false;
            }
          },
        }
      );
    },
    history(scope, selection) {
      return selectHistory(lifecycle, scope, selection);
    },
    thread(scope, id, cutoffId, limit, parents = 0) {
      positive(parents + 1, 13);
      positive(id);
      positive(cutoffId);
      positive(limit, 17);
      const textLimit = 2048;
      return lifecycle.transaction(scope, (db) => {
        const bounds = historyBounds(db, scope.chatId);
        const visibility = [scope.chatId, bounds.clearedThrough, bounds.expiredThrough, cutoffId];
        const rows = db
          .prepare(
            `WITH RECURSIVE branch(id, message_id) AS (
            SELECT m.id,m.platform_message_id FROM context_visible_messages m
            WHERE ${visibleHistory} AND m.id<=? AND m.id=?
            UNION ALL
            SELECT m.id,m.platform_message_id FROM branch b
            JOIN context_visible_messages m ON m.reply_to_message_id=b.message_id AND m.id>b.id
            WHERE ${visibleHistory} AND m.id<=? AND m.id<>?
            ORDER BY 1 LIMIT ?
          )
          SELECT ${projection},a.author_number AS authorNumber FROM branch b
          JOIN context_visible_messages m ON m.id=b.id ${authorJoin} ORDER BY m.id`,
          )
          .all(
            ...visibility,
            id,
            ...visibility,
            cutoffId,
            limit,
            textLimit * 4,
            textLimit * 4,
            scope.generation,
          ) as HistoryRow[];
        const origin = rows[0];
        if (parents && origin?.replyToMessageId) {
          const parent = db.prepare(`SELECT ${projection},a.author_number AS authorNumber
            FROM context_visible_messages m ${authorJoin} WHERE ${visibleHistory}
            AND m.id<? AND m.platform_message_id=? LIMIT 1`);
          let child = origin;
          // Через недоступное звено не переходим. Ближайшие родители занимают место первыми.
          for (
            let depth = 1;
            depth <= parents && depth < limit && child.replyToMessageId;
            depth++
          ) {
            const row = parent.get(
              textLimit * 4,
              textLimit * 4,
              scope.generation,
              ...visibility.slice(0, 3),
              child.id,
              child.replyToMessageId,
            ) as HistoryRow | undefined;
            if (!row) break;
            rows.splice(depth, 0, row);
            child = row;
          }
        }
        return rows.slice(0, limit).map((row) => historyRecord(row, textLimit));
      });
    },
    async get(scope, id) {
      return lifecycle.transaction(scope, (db) => {
        positive(id);
        const bounds = historyBounds(db, scope.chatId);
        const row = db
          .prepare(
            `SELECT ${columns},m.text,m.author_name AS authorName,a.author_number AS authorNumber,
            m.forwarded_sources AS forwardedIdsJson,
            (SELECT p.reply_has_photo FROM message_photos p
            WHERE p.message_id=m.id AND p.chat_id=m.chat_id AND p.generation=?) AS replyHasPhoto
            FROM context_visible_messages m ${authorJoin} WHERE ${visibleHistory} AND m.id=?`,
          )
          .get(
            scope.generation,
            scope.generation,
            scope.chatId,
            bounds.clearedThrough,
            bounds.expiredThrough,
            id,
          ) as MessageRow | undefined;
        return row ? contextMessage(row) : null;
      });
    },
    async list(scope, query) {
      return lifecycle.transaction(scope, () => reader.list(scope.chatId, query));
    },
    async page(scope, q) {
      return lifecycle.transaction(scope, (db) => {
        positive(q.cutoffId);
        positive(q.limit, 256);
        positive(q.textLimit, 16384);
        if (q.beforeId !== undefined) positive(q.beforeId);
        const bounds = historyBounds(db, scope.chatId);
        // Правки текущих планов не должны отменять соседние задания, которые
        // прочитали недавнюю историю. Явную цитату по-прежнему читает reply.
        const rows = db
          .prepare(
            `SELECT ${projection},a.author_number AS authorNumber FROM context_visible_messages m ${authorJoin}
            WHERE ${visibleHistory} AND m.id<=? AND m.id<?
              AND (m.role<>'assistant' OR NOT EXISTS (
                SELECT 1 FROM long_tasks t WHERE t.chat_id=m.chat_id AND t.generation=?
                  AND t.plan_message=m.platform_message_id AND t.static=0
              ))
            ORDER BY m.id DESC LIMIT ?`,
          )
          .all(
            q.textLimit * 4,
            q.textLimit * 4,
            scope.generation,
            scope.chatId,
            bounds.clearedThrough,
            bounds.expiredThrough,
            q.cutoffId,
            q.beforeId ?? Number.MAX_SAFE_INTEGER,
            scope.generation,
            q.limit,
          ) as HistoryRow[];
        return rows.map((r) => historyRecord(r, q.textLimit));
      });
    },
    async reply(scope, id, cutoff, limit) {
      return lifecycle.transaction(scope, (db) => {
        positive(cutoff);
        positive(limit, 16384);
        requireInput(typeof id === 'string' && id.length > 0);
        const bounds = historyBounds(db, scope.chatId);
        const row = db
          .prepare(
            `SELECT ${projection},a.author_number AS authorNumber FROM context_visible_messages m ${authorJoin}
            WHERE ${visibleHistory} AND m.platform_message_id=? AND m.id<=?`,
          )
          .get(
            limit * 4,
            limit * 4,
            scope.generation,
            scope.chatId,
            bounds.clearedThrough,
            bounds.expiredThrough,
            id,
            cutoff,
          ) as HistoryRow | undefined;
        return row ? historyRecord(row, limit) : null;
      });
    },
    async search(scope, query, limit, textLimit) {
      return lifecycle.transaction(scope, (db) => {
        positive(limit, 100);
        positive(textLimit, 16384);
        requireInput(typeof query === 'string' && query.trim().length > 0 && query.length <= 512);
        const bounds = historyBounds(db, scope.chatId);
        const phrase = '"' + query.replaceAll('"', '""') + '"';
        const rows = db
          .prepare(
            `SELECT ${projection},NULL AS authorNumber FROM context_visible_messages m WHERE m.id IN (
     SELECT messages_fts.rowid FROM messages_fts JOIN context_visible_messages m ON m.id=messages_fts.rowid
     WHERE messages_fts MATCH ? AND m.chat_id=? AND m.purpose='conversation' AND m.id>? AND m.timestamp>?
     ORDER BY messages_fts.rowid DESC LIMIT ?
   ) ORDER BY m.id DESC`,
          )
          .all(
            textLimit * 4,
            textLimit * 4,
            phrase,
            scope.chatId,
            bounds.clearedThrough,
            bounds.expiredThrough,
            limit,
          ) as HistoryRow[];
        return rows.map((row) => historyRecord(row, textLimit));
      });
    },
  } satisfies ContextMessageReader & ContextSearch);
}

// Внутренняя сверка использует ту же видимость, что и history_read. Вопрос всегда за границей.
export function decisionReader(
  db: Database,
  scope: ConnectionScope,
  cutoff: number,
  period?: { from: number; to: number },
) {
  const current = db
    .prepare("SELECT 1 FROM chat_connections WHERE chat_id=? AND generation=? AND state='active'")
    .get(scope.chatId, scope.generation);
  const bounds = historyBounds(db, scope.chatId);
  const params = [
    scope.chatId,
    bounds.clearedThrough,
    bounds.expiredThrough,
    cutoff,
    ...(period ? [period.from, period.to] : []),
  ] as const;
  const visible =
    `${visibleHistory} AND m.id<?` + (period ? ' AND m.timestamp>=? AND m.timestamp<?' : '');
  const projection = `m.id, m.user_id AS authorId, m.platform_message_id AS localRef, m.reply_to_message_id AS parentRef,
    m.role,substr(m.author_name,1,60) AS author, a.author_number AS number,
    substr(m.text,1,240) AS text, length(m.text)>240 AS truncated`;
  const select = `SELECT ${projection} FROM context_visible_messages m ${authorJoin} WHERE ${visible}`;
  const byId = db.prepare(`${select} AND m.id=?`);
  const byRef = db.prepare(`${select} AND m.id<? AND m.platform_message_id=?`);
  const descendants = db.prepare(`WITH RECURSIVE branch(id, ref) AS (
    SELECT m.id,m.platform_message_id FROM context_visible_messages m WHERE ${visible} AND m.id=?
    UNION ALL
    SELECT m.id,m.platform_message_id FROM branch b
    JOIN context_visible_messages m ON m.reply_to_message_id=b.ref AND m.id>b.id
    WHERE ${visible} ORDER BY 1 LIMIT 14
  ) SELECT ${projection} FROM branch b JOIN context_visible_messages m ON m.id=b.id
    ${authorJoin} ORDER BY m.id`);
  const recent = db.prepare(
    `${select} AND m.id>? AND m.reply_to_message_id=? ORDER BY m.id DESC LIMIT 4`,
  );
  type Row = {
    id: number;
    authorId: string;
    localRef: string;
    parentRef: string | null;
    role: string;
    author: string;
    number: number | null;
    text: string;
    truncated: number;
  };
  function get(id: number) {
    if (!current) return;
    return byId.get(scope.generation, ...params, id) as Row | undefined;
  }
  function branch(id: number) {
    const origin = get(id);
    if (!origin) return;
    const selected = new Map([[origin.id, origin]]);
    let root = origin;
    for (let depth = 0; root.parentRef && depth < 4; depth++) {
      const parent = byRef.get(scope.generation, ...params, root.id, root.parentRef) as
        Row | undefined;
      if (!parent) break;
      selected.set(parent.id, parent);
      root = parent;
    }
    const all = descendants.all(...params, root.id, ...params, scope.generation) as Row[];
    if (all.length > 13) {
      // В широкой ветке ранние ответы могли вытеснить даже последнюю прямую поправку.
      for (const anchor of root.id === id ? [root] : [origin, root]) {
        const last = recent.all(scope.generation, ...params, anchor.id, anchor.localRef) as Row[];
        for (const row of last) if (selected.size < 13) selected.set(row.id, row);
      }
    }
    for (const row of all) if (selected.size < 13) selected.set(row.id, row);
    return {
      root: root.id,
      rows: [...selected.values()].sort((a, b) => a.id - b.id),
      incomplete: !!root.parentRef || all.length > 13,
    };
  }
  function search(subject: string, prefixes = false) {
    if (!current) return [];
    const words = subject.match(/[\p{L}\p{N}]+/gu)?.slice(0, 8);
    if (!words?.length) return [];
    const match = prefixes
      ? words.map((word) => '"' + (word.length > 5 ? word.slice(0, -2) : word) + '"*').join(' AND ')
      : '"' + words.join(' ') + '"';
    return db
      .prepare(
        `SELECT m.id FROM messages_fts JOIN context_visible_messages m ON m.id=messages_fts.rowid
      WHERE messages_fts MATCH ? AND ${visible} ORDER BY m.id DESC LIMIT 12`,
      )
      .pluck()
      .all(match, ...params) as number[];
  }
  function neighbors(id: number) {
    if (!current) return [];
    const before = db
      .prepare(`${select} AND m.id<? ORDER BY m.id DESC LIMIT 2`)
      .all(scope.generation, ...params, id) as Row[];
    const after = db
      .prepare(`${select} AND m.id>? ORDER BY m.id LIMIT 2`)
      .all(scope.generation, ...params, id) as Row[];
    return [...before.reverse(), ...after];
  }
  return { get, branch, search, neighbors };
}
