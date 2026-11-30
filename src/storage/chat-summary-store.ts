import { createHash, randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { historyBounds, historySourcesVisible } from './history-retention-store';
import { readRecapInput } from './recap-clarifications';
import { lifecycleBackend } from './lifecycle-store';

export interface SummaryPeriod {
  readonly from: number;
  readonly to: number;
  readonly timezone: string;
}
export type SummaryLevel = 'fragment' | 'day' | 'rolling';
export interface SummaryEntry {
  readonly id: number;
  readonly level: SummaryLevel;
  readonly text: string;
  readonly from: number;
  readonly to: number;
  readonly lastId: number;
  readonly count: number;
}
export interface SummaryMessage {
  readonly id: number;
  readonly timestamp: number;
  readonly author: string;
  readonly text: string;
}
const fields =
  's.id,s.level,s.text,s.starts_at AS "from",s.ends_at AS "to",s.last_id AS lastId,s.source_count AS count';
const visible = "m.chat_id=? AND m.purpose='conversation' AND m.id>? AND m.timestamp>?";

function parameters(db: Database, scope: ConnectionScope) {
  const bounds = historyBounds(db, scope.chatId);
  return [scope.chatId, bounds.clearedThrough, bounds.expiredThrough];
}
function sourceIds(db: Database, id: number): number[] {
  return db
    .prepare('SELECT message_id FROM chat_summary_sources WHERE summary_id=? ORDER BY message_id')
    .pluck()
    .all(id) as number[];
}
export function chatSummaryStore(storage: object, access: 'ordinary' | 'recap' = 'ordinary') {
  const life = lifecycleBackend(storage);
  const sourceView = access === 'recap' ? 'recap_visible_messages' : 'personal_visible_messages';
  function sourcesCurrent(db: Database, scope: ConnectionScope, ids: readonly number[]) {
    if (access === 'ordinary') return historySourcesVisible(db, scope.chatId, ids);
    return (
      db
        .prepare(
          `SELECT count(*) FROM recap_visible_messages m WHERE ${visible} AND m.id IN (SELECT value FROM json_each(?))`,
        )
        .pluck()
        .get(...parameters(db, scope), JSON.stringify(ids)) === ids.length
    );
  }
  function valid(db: Database, scope: ConnectionScope, id: number) {
    const stored = db
      .prepare('SELECT source_count FROM chat_summaries WHERE chat_id=? AND generation=? AND id=?')
      .pluck()
      .get(scope.chatId, scope.generation, id);
    if (typeof stored !== 'number' || stored === 0) return false;
    const ids = sourceIds(db, id);
    return ids.length === stored && sourcesCurrent(db, scope, ids);
  }
  return {
    recapInput(scope: ConnectionScope, input: number) {
      return life.transaction(scope, (db) => readRecapInput(db, scope, input));
    },
    hasComposites(scope: ConnectionScope) {
      return life.transaction(
        scope,
        (db) =>
          !!db
            .prepare(
              "SELECT 1 FROM chat_summaries WHERE chat_id=? AND generation=? AND level IN ('day','rolling') AND text IS NOT NULL LIMIT 1",
            )
            .get(scope.chatId, scope.generation),
      );
    },
    inputsCurrent(scope: ConnectionScope, ids: readonly number[]) {
      return life.transaction(scope, (db) => sourcesCurrent(db, scope, ids));
    },
    recoveryCoverage(scope: ConnectionScope, period: SummaryPeriod, cutoff: number) {
      return life.transaction(scope, (db) => {
        const params = {
          chatId: scope.chatId,
          generation: scope.generation,
          ...period,
          cutoff,
          ...historyBounds(db, scope.chatId),
        };
        const pass = db
          .prepare(
            `SELECT min(done) FROM recap_recovery_days
          WHERE chat_id=@chatId AND generation=@generation AND starts_at<@to AND ends_at>@from`,
          )
          .pluck()
          .get(params);
        if (pass === 0) return { pending: true, partial: true };
        const excluded = db
          .prepare(
            `SELECT 1 FROM recap_source_exclusions x JOIN messages m ON m.id=x.message_id
            WHERE x.chat_id=@chatId AND x.generation=@generation AND m.timestamp>=@from AND m.timestamp<@to
            AND m.id<=@cutoff AND m.id>@clearedThrough AND m.timestamp>@expiredThrough
            AND (EXISTS(SELECT 1 FROM personal_visible_messages v WHERE v.id=m.id)
              OR EXISTS(SELECT 1 FROM recap_recovery_candidates c WHERE c.id=m.id)) LIMIT 1`,
          )
          .get(params);
        const clipped =
          period.from <= params.expiredThrough ||
          (params.clearedThrough > 0 &&
            period.from <
              ((db
                .prepare(
                  `SELECT min(m.timestamp) FROM ${sourceView} m WHERE ${visible} AND m.id<=?`,
                )
                .pluck()
                .get(...parameters(db, scope), cutoff) as number | null) ?? period.from));
        const joinedDuringPeriod =
          db
            .prepare('SELECT 1 FROM chats WHERE chat_id=? AND created_at>? AND created_at<?')
            .get(scope.chatId, period.from, period.to) &&
          db
            .prepare(
              `SELECT 1 FROM ${sourceView} m JOIN chats c ON c.chat_id=m.chat_id WHERE m.chat_id=? AND m.timestamp<c.created_at AND m.id<=? LIMIT 1`,
            )
            .get(scope.chatId, cutoff) === undefined;
        if (excluded || clipped || joinedDuringPeriod) return { pending: false, partial: true };
        const missing = db
          .prepare(
            `SELECT 1 FROM recap_recovery_candidates m LEFT JOIN recap_recovery_sources r ON r.message_id=m.id
          WHERE m.chat_id=@chatId AND m.generation=@generation AND m.timestamp>=@from AND m.timestamp<@to
          AND m.id<=@cutoff AND m.id>@clearedThrough AND m.timestamp>@expiredThrough AND (r.outcome IS NULL OR r.outcome IN ('missing','mismatch')) LIMIT 1`,
          )
          .get(params);
        return { pending: false, partial: !!missing };
      });
    },
    bounds(scope: ConnectionScope, cutoff = Number.MAX_SAFE_INTEGER) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT min(m.timestamp) AS first, max(m.timestamp) AS last, max(m.id) AS cutoff FROM ${sourceView} m WHERE ${visible} AND m.id<=?`,
            )
            .get(...parameters(db, scope), cutoff) as {
            first: number | null;
            last: number | null;
            cutoff: number | null;
          },
      );
    },
    chronologicalIds(scope: ConnectionScope, period: SummaryPeriod, cutoff: number) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT m.id FROM ${sourceView} m WHERE ${visible} AND m.timestamp>=? AND m.timestamp<? AND m.id<=? ORDER BY m.timestamp,m.id`,
            )
            .pluck()
            .all(...parameters(db, scope), period.from, period.to, cutoff) as number[],
      );
    },
    ids(scope: ConnectionScope, period: SummaryPeriod, cutoff: number) {
      return life.transaction(scope, (db) => {
        const query = db
          .prepare(
            `SELECT m.id FROM ${sourceView} m WHERE ${visible} AND m.timestamp>=? AND m.timestamp<? AND m.id<=? AND m.id>? ORDER BY m.id LIMIT 512`,
          )
          .pluck();
        const args = [...parameters(db, scope), period.from, period.to, cutoff];
        const ids: number[] = [];
        for (;;) {
          const page = query.all(...args, ids.at(-1) ?? 0) as number[];
          ids.push(...page);
          if (page.length < 512) return ids;
        }
      });
    },
    messages(scope: ConnectionScope, ids: readonly number[]) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT m.id,m.timestamp,m.author_name AS author,m.text FROM ${sourceView} m WHERE ${visible} AND m.id IN (SELECT value FROM json_each(?)) ORDER BY m.timestamp,m.id`,
            )
            .all(...parameters(db, scope), JSON.stringify(ids)) as SummaryMessage[],
      );
    },
    entries(scope: ConnectionScope, period: SummaryPeriod, level: SummaryLevel, cutoff: number) {
      return life.transaction(scope, (db) => {
        const rows = db
          .prepare(
            `SELECT ${fields} FROM chat_summaries s WHERE chat_id=? AND generation=? AND level=? AND timezone=? AND starts_at=? AND ends_at=? AND last_id<=? AND text IS NOT NULL ORDER BY id DESC`,
          )
          .all(
            scope.chatId,
            scope.generation,
            level,
            period.timezone,
            period.from,
            period.to,
            cutoff,
          ) as SummaryEntry[];
        return rows.filter((row) => valid(db, scope, row.id));
      });
    },
    chronologicalCoverage(scope: ConnectionScope, entry: number, ids: readonly number[]) {
      return life.transaction(scope, (db) => {
        // Порядок вставки child совпадает с порядком заметок в запросе сжатия.
        const ordered = db
          .prepare(
            `WITH RECURSIVE tree(id,path) AS (
          SELECT id,'' FROM chat_summaries WHERE id=? AND chat_id=? AND generation=?
          UNION ALL SELECT p.child, t.path || '/' || printf('%020d',p.rowid) FROM tree t JOIN chat_summary_parts p ON p.parent=t.id
        )
        SELECT m.id FROM tree t JOIN chat_summary_sources x ON x.summary_id=t.id JOIN messages m ON m.id=x.message_id
        WHERE NOT EXISTS (SELECT 1 FROM chat_summary_parts p WHERE p.parent=t.id)
        ORDER BY t.path,m.timestamp,m.id`,
          )
          .pluck()
          .all(entry, scope.chatId, scope.generation);
        return ordered.length === ids.length && ordered.every((id, i) => id === ids[i]);
      });
    },
    sources(scope: ConnectionScope, entry: number) {
      return life.transaction(scope, (db) => (valid(db, scope, entry) ? sourceIds(db, entry) : []));
    },
    current(scope: ConnectionScope, entries: readonly number[]) {
      return life.transaction(scope, (db) => entries.every((id) => valid(db, scope, id)));
    },
    claim(
      scope: ConnectionScope,
      period: SummaryPeriod,
      level: SummaryLevel,
      ids: readonly number[],
      parts: readonly number[],
      now: number,
      background = false,
      jobId?: number,
    ) {
      return life.transaction(scope, (db) => {
        if (
          !ids.length ||
          !sourcesCurrent(db, scope, ids) ||
          !parts.every((id) => valid(db, scope, id))
        )
          return null;
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([ids, parts]))
          .digest('hex');
        const key = [
          scope.chatId,
          scope.generation,
          level,
          period.timezone,
          period.from,
          period.to,
          fingerprint,
        ];
        const inserted = db
          .prepare(
            'INSERT OR IGNORE INTO chat_summaries(chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count) VALUES(?,?,?,?,?,?,?,?,?)',
          )
          .run(
            ...key,
            ids.reduce((highest, id) => Math.max(highest, id), 0),
            ids.length,
          );
        const row = db
          .prepare(
            `SELECT ${fields},s.retry_after AS retryAfter FROM chat_summaries s WHERE chat_id=? AND generation=? AND level=? AND timezone=? AND starts_at=? AND ends_at=? AND fingerprint=?`,
          )
          .get(...key) as Omit<SummaryEntry, 'text'> & { text: string | null; retryAfter: number };
        if (row.text !== null) return { kind: 'ready' as const, entry: { ...row, text: row.text } };
        if (background && row.retryAfter > now) return { kind: 'deferred' as const };
        if (inserted.changes) {
          db.prepare('INSERT INTO chat_summary_sources SELECT ?,value FROM json_each(?)').run(
            row.id,
            JSON.stringify(ids),
          );
          db.prepare('INSERT INTO chat_summary_parts SELECT ?,value FROM json_each(?)').run(
            row.id,
            JSON.stringify(parts),
          );
        }
        const token = randomUUID();
        const changed = db
          .prepare(
            'UPDATE chat_summaries SET claim=?,claimed_until=?,recap_job_id=? WHERE id=? AND (claim IS NULL OR claimed_until<=?)',
          )
          .run(token, now + 120_000, jobId ?? null, row.id, now);
        return changed.changes ? { kind: 'owned' as const, id: row.id, token } : null;
      });
    },
    hold(scope: ConnectionScope, id: number, token: string) {
      return life.transaction(
        scope,
        (db) =>
          valid(db, scope, id) &&
          db
            .prepare('UPDATE chat_summaries SET claimed_until=? WHERE id=? AND claim=?')
            .run(Date.now() + 120000, id, token).changes === 1,
      );
    },
    release(scope: ConnectionScope, id: number, token: string, retryAfter?: number) {
      life.transaction(scope, (db) =>
        db
          .prepare(
            'UPDATE chat_summaries SET claimed_until=0,claim=NULL,recap_job_id=NULL,retry_after=coalesce(?,retry_after) WHERE id=? AND claim=? AND chat_id=? AND generation=?',
          )
          .run(retryAfter ?? null, id, token, scope.chatId, scope.generation),
      );
    },
    finish(scope: ConnectionScope, id: number, token: string, text: string | null) {
      return life.transaction(scope, (db) => {
        if (!valid(db, scope, id)) return null;
        const row = db
          .prepare(
            `UPDATE chat_summaries SET text=?,claim=NULL,claimed_until=0,recap_job_id=NULL,retry_after=0 WHERE id=? AND claim=? RETURNING id,level,text,starts_at AS "from",ends_at AS "to",last_id AS lastId,source_count AS count`,
          )
          .get(text, id, token) as SummaryEntry | undefined;
        return text !== null && row ? row : null;
      });
    },
    reserveNotice(scope: ConnectionScope, id: number) {
      return life.transaction(
        scope,
        (db) =>
          historySourcesVisible(db, scope.chatId, [id]) &&
          db.prepare('INSERT OR IGNORE INTO chat_summary_notices(message_id) VALUES(?)').run(id)
            .changes === 1,
      );
    },
    confirmNotice(scope: ConnectionScope, id: number) {
      life.transaction(scope, (db) =>
        db
          .prepare(
            'UPDATE chat_summary_notices SET delivered=1 WHERE message_id=? AND EXISTS(SELECT 1 FROM messages WHERE id=? AND chat_id=?)',
          )
          .run(id, id, scope.chatId),
      );
    },
  };
}
export type ChatSummaryStore = ReturnType<typeof chatSummaryStore>;
