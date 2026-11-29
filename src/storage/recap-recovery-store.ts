/// <reference lib="esnext.temporal" />
import type { Database } from 'better-sqlite3';
import type { RecapCandidate, RecapVerification } from '../contracts/recap-recovery';
import { lifecycleBackend } from './lifecycle-store';
import type { ChatId, ConnectionScope } from '../contracts/index';
import { historyBounds } from './history-retention-store';

export function recoveryPeriods(first: string, last: string, timezone: string) {
  if (![first, last].every((value) => /^\d{4}-\d{2}-\d{2}$/u.test(value)) || first > last)
    throw new RangeError('invalid_dates');
  const end = Temporal.PlainDate.from(last);
  const periods = [];
  for (
    let date = Temporal.PlainDate.from(first);
    Temporal.PlainDate.compare(date, end) <= 0;
    date = date.add({ days: 1 })
  ) {
    const start = date.toZonedDateTime(timezone);
    periods.push({
      date: date.toString(),
      timezone,
      from: start.epochMilliseconds,
      to: start.add({ days: 1 }).startOfDay().epochMilliseconds,
    });
  }
  return periods;
}

export type RecoveryPeriod = ReturnType<typeof recoveryPeriods>[number];

export function recoveryTimezone(db: Database, chatId: ChatId, generation: number) {
  return db
    .prepare(
      'SELECT timezone FROM chats JOIN chat_connections USING(chat_id) WHERE chat_id=? AND generation=?',
    )
    .pluck()
    .get(chatId, generation) as string | undefined;
}

export function recoveryStatus(
  db: Database,
  chatId: ChatId,
  generation: number,
  period: RecoveryPeriod,
) {
  const limits = historyBounds(db, chatId);
  const params = { chatId, generation, ...period, ...limits };
  // Оператор может читать базу версии 65 до первого запуска обновлённого приложения.
  const exclusion = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE name='recap_source_exclusions'")
    .get()
    ? "WHEN EXISTS(SELECT 1 FROM recap_source_exclusions x WHERE x.message_id=m.id AND x.generation=@generation) THEN 'operator_excluded'"
    : '';
  const buckets = db
    .prepare(
      `SELECT CASE
    WHEN m.purpose<>'conversation' THEN 'service'
    WHEN m.id<=@clearedThrough THEN 'cleared'
    WHEN m.timestamp<=@expiredThrough THEN 'expired'
    WHEN v.id IS NOT NULL THEN 'available'
    ${exclusion}
    WHEN c.id IS NULL THEN 'hidden'
    ELSE coalesce(r.outcome,'unverified') END AS reason, count(*) AS count
    FROM messages m LEFT JOIN recap_visible_messages v ON v.chat_id=m.chat_id AND v.id=m.id
    LEFT JOIN recap_recovery_candidates c ON c.chat_id=m.chat_id AND c.id=m.id AND c.generation=@generation
    LEFT JOIN recap_recovery_sources r ON r.message_id=c.id AND r.generation=c.generation
    WHERE m.chat_id=@chatId AND m.timestamp>=@from AND m.timestamp<@to GROUP BY reason`,
    )
    .all(params) as { reason: string; count: number }[];
  const counts: Record<string, number> = Object.fromEntries(
    buckets.map(({ reason, count }) => [reason, count]),
  );
  const { service = 0, available = 0, ...excluded } = counts;
  const summaries = db
    .prepare(
      `WITH ready AS (
    SELECT s.id,s.level,s.source_count FROM chat_summaries s
    WHERE s.chat_id=@chatId AND s.generation=@generation AND s.starts_at=@from AND s.ends_at=@to AND s.timezone=@timezone AND s.text IS NOT NULL
    AND s.source_count>0 AND s.source_count=(
      SELECT count(*) FROM chat_summary_sources x JOIN recap_visible_messages v ON v.id=x.message_id AND v.chat_id=s.chat_id
      WHERE x.summary_id=s.id AND v.purpose='conversation' AND v.id>@clearedThrough AND v.timestamp>@expiredThrough AND v.timestamp>=@from AND v.timestamp<@to))
    SELECT (SELECT count(*) FROM ready WHERE level='fragment') AS fragments,
    (SELECT count(DISTINCT message_id) FROM chat_summary_sources WHERE summary_id IN (SELECT id FROM ready WHERE level='fragment')) AS covered,
    EXISTS(SELECT 1 FROM ready WHERE level='day' AND source_count=@available) AS dayReady`,
    )
    .get({ ...params, available }) as { fragments: number; covered: number; dayReady: number };
  const progress = db
    .prepare(
      'SELECT done,retry_at AS retryAt FROM recap_recovery_days WHERE chat_id=@chatId AND generation=@generation AND timezone=@timezone AND starts_at=@from',
    )
    .get(params) as { done: number; retryAt: number } | undefined;
  return {
    date: period.date,
    conversation: available + Object.values(excluded).reduce((a, b) => a + b, 0),
    service,
    available,
    excluded,
    fragments: summaries.fragments,
    covered: summaries.covered,
    dayReady: !!summaries.dayReady,
    state: progress
      ? progress.done
        ? 'checked'
        : progress.retryAt > Date.now()
          ? 'retry'
          : 'pending'
      : 'not_requested',
  };
}
interface PendingDay {
  id: number;
  cursor: number;
  pass: number;
  from: number;
  to: number;
  control: number;
}
export interface RecoveryBatch extends PendingDay {
  scope: ConnectionScope;
  rows: RecapCandidate[];
  last: boolean;
}

function controlRevision(db: Database, scope: ConnectionScope) {
  return db
    .prepare(
      `SELECT coalesce(k.response_revision,0) FROM chats c LEFT JOIN chat_controls k ON k.chat_id=c.chat_id AND k.generation=?
    WHERE c.chat_id=? AND c.enabled=1`,
    )
    .pluck()
    .get(scope.generation, scope.chatId) as number | undefined;
}

export function recapRecoveryStore(storage: object) {
  const life = lifecycleBackend(storage);
  function current(db: Database, batch: RecoveryBatch) {
    return (
      controlRevision(db, batch.scope) === batch.control &&
      !!db
        .prepare(
          'SELECT 1 FROM recap_recovery_days WHERE id=? AND chat_id=? AND generation=? AND pass=? AND cursor=? AND done=0',
        )
        .get(batch.id, batch.scope.chatId, batch.scope.generation, batch.pass, batch.cursor)
    );
  }
  return {
    enqueue(scope: ConnectionScope, periods: readonly RecoveryPeriod[]) {
      return life.transaction(scope, (db) => {
        if (controlRevision(db, scope) === undefined) throw new Error('recovery_disabled');
        const insert =
          db.prepare(`INSERT INTO recap_recovery_days(chat_id,generation,timezone,starts_at,ends_at) VALUES (?,?,?,?,?)
          ON CONFLICT(chat_id,generation,timezone,starts_at) DO UPDATE SET pass=pass+1,cursor=0,done=0,retry_at=0 WHERE done=1`);
        for (const p of periods)
          insert.run(scope.chatId, scope.generation, p.timezone, p.from, p.to);
      });
    },
    batch(scope: ConnectionScope): RecoveryBatch | undefined {
      return life.transaction(scope, (db) => {
        const control = controlRevision(db, scope);
        if (control === undefined) return;
        const day = db
          .prepare(
            'SELECT id,pass,cursor,starts_at AS "from",ends_at AS "to" FROM recap_recovery_days WHERE chat_id=? AND generation=? AND done=0 AND retry_at<=? ORDER BY retry_at,id LIMIT 1',
          )
          .get(scope.chatId, scope.generation, Date.now()) as
          Omit<PendingDay, 'control'> | undefined;
        if (!day) return;
        const { clearedThrough, expiredThrough } = historyBounds(db, scope.chatId);
        const rows = db
          .prepare(
            `SELECT m.id,m.platform_message_id AS platformId,m.user_id AS authorId,m.role,m.timestamp,m.text
          FROM recap_recovery_candidates m WHERE m.chat_id=? AND m.generation=? AND m.timestamp>=? AND m.timestamp<? AND m.id>? AND m.timestamp>?
          AND NOT EXISTS(SELECT 1 FROM recap_source_exclusions x WHERE x.message_id=m.id)
          AND NOT EXISTS(SELECT 1 FROM recap_recovery_sources r WHERE r.message_id=m.id AND r.outcome='deleted') ORDER BY m.id LIMIT 100`,
          )
          .all(
            scope.chatId,
            scope.generation,
            day.from,
            day.to,
            Math.max(day.cursor, clearedThrough),
            expiredThrough,
          ) as RecapCandidate[];
        return { ...day, scope, control, rows, last: rows.length < 100 };
      });
    },
    current(batch: RecoveryBatch) {
      return life.transaction(batch.scope, (db) => current(db, batch));
    },
    finish(
      batch: RecoveryBatch,
      results: readonly RecapVerification[] | undefined,
      owns: () => boolean,
    ) {
      return life.transaction(batch.scope, (db) => {
        if (!current(db, batch) || !owns()) return false;
        if (!results) {
          db.prepare('UPDATE recap_recovery_days SET retry_at=? WHERE id=?').run(
            Date.now() + 30_000,
            batch.id,
          );
          return false;
        }
        if (
          results.length !== batch.rows.length ||
          results.some((row, i) => row.id !== batch.rows[i]?.id)
        )
          throw new Error('invalid_recap_batch');
        const { clearedThrough, expiredThrough } = historyBounds(db, batch.scope.chatId);
        const save =
          db.prepare(`INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome,edited_text)
          SELECT id,chat_id,generation,?,? FROM recap_recovery_candidates WHERE id=? AND chat_id=? AND generation=? AND id>? AND timestamp>?
          AND NOT EXISTS(SELECT 1 FROM recap_source_exclusions x WHERE x.message_id=recap_recovery_candidates.id)
          ON CONFLICT(message_id) DO UPDATE SET outcome=excluded.outcome,edited_text=excluded.edited_text
          WHERE recap_recovery_sources.outcome<>'deleted'`);
        for (const result of results)
          save.run(
            result.outcome,
            result.outcome === 'confirmed' ? result.editedText : null,
            result.id,
            batch.scope.chatId,
            batch.scope.generation,
            clearedThrough,
            expiredThrough,
          );
        db.prepare('UPDATE recap_recovery_days SET cursor=?,done=?,retry_at=0 WHERE id=?').run(
          batch.rows.at(-1)?.id ?? batch.cursor,
          Number(batch.last),
          batch.id,
        );
        return true;
      });
    },
    invalidate(scope: ConnectionScope, platformId: string, deleted: boolean) {
      return life.transaction(scope, (db) => {
        const row = db
          .prepare(
            `SELECT m.id,m.timestamp FROM recap_recovery_candidates m WHERE m.chat_id=? AND m.generation=? AND m.platform_message_id=?
          AND EXISTS(SELECT 1 FROM recap_recovery_days d WHERE d.chat_id=m.chat_id AND d.generation=m.generation AND m.timestamp>=d.starts_at AND m.timestamp<d.ends_at)`,
          )
          .get(scope.chatId, scope.generation, platformId) as
          { id: number; timestamp: number } | undefined;
        if (!row) return;
        db.prepare(
          `INSERT INTO recap_recovery_sources VALUES(?,?,?,?,NULL)
          ON CONFLICT(message_id) DO UPDATE SET edited_text=NULL,outcome=excluded.outcome WHERE outcome<>'deleted'`,
        ).run(row.id, scope.chatId, scope.generation, deleted ? 'deleted' : 'mismatch');
        db.prepare(
          'UPDATE recap_recovery_days SET pass=pass+1,cursor=min(cursor,?),done=0,retry_at=0 WHERE chat_id=? AND generation=? AND starts_at<=? AND ends_at>?',
        ).run(row.id - 1, scope.chatId, scope.generation, row.timestamp, row.timestamp);
      });
    },
  };
}
