/// <reference lib="esnext.temporal" />
import type { Database } from 'better-sqlite3';
import type { ChatId } from '../contracts/index';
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
  const buckets = db
    .prepare(
      `SELECT CASE
    WHEN m.purpose<>'conversation' THEN 'service'
    WHEN m.id<=@clearedThrough THEN 'cleared'
    WHEN m.timestamp<=@expiredThrough THEN 'expired'
    WHEN v.id IS NOT NULL THEN 'available'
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
