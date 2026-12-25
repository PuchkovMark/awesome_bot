import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { MemberStatistics } from '../contracts/cabinet-participants';
import type { metricsWindow } from '../core/chat-request-metrics';
import { historyBounds } from './history-retention-store';
import {
  activityMessages,
  priorJobs,
  priorModelAttempts,
  reportRequests,
} from './participant-history';
import { messageChecks, messageTimeline } from './participant-message-timeline';
import { movementWindow, coverage } from './participant-movements';

export function memberStatistics(
  db: Database,
  scope: ConnectionScope,
  user: UserId,
  window: ReturnType<typeof metricsWindow>,
  now: number,
): MemberStatistics | null {
  const { chatId, generation } = scope;
  const { meta, gaps, retention, started } = movementWindow(db, scope, window, now);
  if (!meta) return null;
  const { from, through } = window;
  const bounds = historyBounds(db, chatId, now);
  const sources = {
    chatId,
    generation,
    cleared: bounds.clearedThrough,
    expired: bounds.expiredThrough,
  };
  const args = { ...sources, user, from: Math.max(from, retention), through };
  const journal = gaps.filter((g) => g.kind !== 'roster');
  const { incomplete } = messageChecks(db, sources, window);
  const timeline = messageTimeline(
    db,
    sources,
    window,
    incomplete,
    (a, b) => coverage(Math.max(started, sources.expired + 1, meta.clearedAt ?? 0), a, b, journal),
    user,
  );
  const lastMessage = db
    .prepare(
      `WITH ${activityMessages} SELECT max(timestamp) FROM activity_messages WHERE user_id=@user`,
    )
    .pluck()
    .get({ ...args, through: now }) as number | null;
  const matches = 'chat_id=@chatId AND generation=@generation AND user_id=@user';
  const changes = db
    .prepare(
      `SELECT count(*) FROM participant_movements WHERE ${matches} AND latest>=@from AND earliest<=@through`,
    )
    .pluck()
    .get(args) as number;
  const movements = db
    .prepare(
      `SELECT change,earliest,latest,exact FROM participant_movements WHERE ${matches} AND latest>=@from AND earliest<=@through ORDER BY latest DESC LIMIT 100`,
    )
    .all(args) as MemberStatistics['movements'];
  const actions = db
    .prepare(
      `SELECT operation,outcome,sum(amount) AS amount FROM member_events WHERE ${matches} AND at BETWEEN @from AND @through GROUP BY operation,outcome ORDER BY operation,outcome`,
    )
    .all(args) as MemberStatistics['actions'];
  const startedAt = db.prepare('SELECT at FROM member_events_start').pluck().get() as number;
  const orderKinds = db
    .prepare(
      `WITH ${activityMessages},${priorJobs},${reportRequests},
 kinds AS (SELECT r.message_id,max(m.kind='image') AS i,max(m.kind='web') AS w FROM report_requests r JOIN chat_media_requests m ON m.message_id=r.message_id AND m.chat_id=@chatId AND m.generation=@generation WHERE r.user_id=@user AND r.at BETWEEN @from AND @through GROUP BY r.message_id)
 SELECT count(*) FILTER(WHERE i) AS image,count(*) FILTER(WHERE w) AS web,count(*) FILTER(WHERE i AND w) AS both FROM kinds`,
    )
    .get(args) as MemberStatistics['orderKinds'];
  const tokens = db
    .prepare(
      `WITH ${activityMessages},${priorJobs},${priorModelAttempts}
 SELECT coalesce(d.purpose,a.series) AS purpose,a.media_mask AS media,count(*) AS attempts,sum(a.failed) AS errors,
 coalesce(sum(d.retry),0) AS retries,coalesce(sum(a.input_tokens),0) AS input,coalesce(sum(a.output_tokens),0) AS output,
 count(*)-count(a.input_tokens) AS unknownInput,count(*)-count(a.output_tokens) AS unknownOutput
 FROM chat_metrics_attempts a LEFT JOIN model_cost_details d USING(chat_id,generation,attempt_key)
 WHERE a.chat_id=@chatId AND a.generation=@generation AND a.admitted_at BETWEEN @from AND @through AND a.series IN ('main','subagent')
 AND (a.participant_id=@user OR (a.participant_id IS NULL AND a.attempt_key IN
   (SELECT attempt_key FROM prior_model_attempts WHERE user_id=@user)))
 GROUP BY 1,2 ORDER BY 1,2`,
    )
    .safeIntegers()
    .all(args) as {
    purpose: string;
    media: bigint;
    attempts: bigint;
    errors: bigint;
    retries: bigint;
    input: bigint;
    output: bigint;
    unknownInput: bigint;
    unknownOutput: bigint;
  }[];
  return {
    timeline,
    lastMessage,
    changes,
    movements,
    startedAt: Math.max(startedAt, started),
    actions,
    orderKinds,
    tokens: tokens.map((t) => ({
      purpose: t.purpose,
      media: Number(t.media),
      attempts: String(t.attempts),
      errors: Number(t.errors),
      retries: Number(t.retries),
      input: String(t.input),
      output: String(t.output),
      unknownInput: String(t.unknownInput),
      unknownOutput: String(t.unknownOutput),
    })),
  };
}
