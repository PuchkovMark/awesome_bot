import { recordMemberMetrics } from './member-metrics';
import { readTokenBreakdown } from './token-breakdown';
import { receiptWork } from './token-work';
import { recordCost, endCost } from './token-cost';
import type { AttemptDetail } from '../contracts/token-breakdown';
import { participantForJob } from './participant-activity-store';
import { readMediaBuckets } from './media-activity-store';
import { readMediaTokens } from './media-token-store';
import { metricsRetention } from './metrics-retention';
import { StorageError } from './errors';
import type { Database } from 'better-sqlite3';
import { metricCounters } from '../contracts/chat-metrics';
import type {
  MetricDelta,
  MetricsBucket,
  MetricsGrain,
  MetricsScope,
  MetricsSeries,
  MetricTotals,
  ModelStep,
} from '../contracts/chat-metrics';
import type { ConnectionScope } from '../contracts/index';
import type { LlmUsage } from '../llm/types';
import type { Connection } from './connection';
import { requireInput, timestamp } from './validation';

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
const batchSize = 200;

function floor(at: number, interval: number) {
  return at - (at % interval);
}

function collection(db: Database, { chatId, generation }: MetricsScope) {
  return db
    .prepare('SELECT started_at FROM chat_metrics_collection WHERE chat_id=? AND generation=?')
    .pluck()
    .get(chatId, generation) as number | undefined;
}

function collected(db: Database, scope: MetricsScope, at: number, now: number) {
  const start = collection(db, scope);
  return start !== undefined && at >= start && at >= metricsRetention(now).day;
}

export function addChatMetrics(
  db: Database,
  scope: MetricsScope,
  at: number,
  series: MetricsSeries,
  delta: MetricDelta,
  now = Date.now(),
  message?: number,
): boolean {
  requireInput(db.inTransaction);
  timestamp(at);
  timestamp(now);
  if (!collected(db, scope, at, now)) return false;

  const keys = metricCounters.filter((key) => delta[key] !== undefined);
  if (!keys.length) return false;
  const values = keys.map((key) => delta[key]!);
  const correction = values.some((value) => value < 0);
  const write = db.prepare(
    correction
      ? `UPDATE chat_metrics_buckets SET ${keys.map((key) => `${key}=min(9223372036854775807,${key}+?)`).join(',')}
       WHERE chat_id=? AND generation=? AND grain=? AND bucket_at=? AND series=?`
      : `INSERT INTO chat_metrics_buckets(chat_id,generation,grain,bucket_at,series,${keys.join(',')})
     VALUES(?,?,?,?,?,${keys.map(() => '?').join(',')})
     ON CONFLICT(chat_id,generation,grain,bucket_at,series) DO UPDATE SET
     ${keys.map((key) => `${key}=min(9223372036854775807,${key}+excluded.${key})`).join(',')}`,
  );
  const apply = (grain: MetricsGrain, bucket: number) => {
    const id = [scope.chatId, scope.generation, grain, bucket, series];
    if (correction) write.run(...values, ...id);
    else write.run(...id, ...values);
  };
  if (message !== undefined) recordMemberMetrics(db, scope, at, { message }, delta);
  const day = floor(at, dayMs);
  apply('day', day);
  if (day === floor(now, dayMs)) apply('hour', floor(at, hourMs));
  return true;
}

export function markMediaRequest(
  db: Database,
  work: import('./queue-types').QueueWork,
  kind: 'web' | 'image',
  now = Date.now(),
) {
  if (
    !work.route ||
    work.route.kind === 'initiative' ||
    work.receivedAt < metricsRetention(now).day
  )
    return;
  const { chatId, generation } = work.scope;
  const added = db
    .prepare(
      `INSERT INTO chat_media_requests(chat_id,generation,message_id,kind,received_at)
    SELECT chat_id,generation,?,?,? FROM chat_media_collection
    WHERE chat_id=? AND generation=? AND started_at<=? ON CONFLICT DO NOTHING`,
    )
    .run(work.messageId, kind, work.receivedAt, chatId, generation, work.receivedAt).changes;
  if (added)
    addChatMetrics(
      db,
      work.scope,
      work.receivedAt,
      'requests',
      kind === 'image' ? { image_requests: 1 } : { web_requests: 1 },
      now,
    );
}

export function recordChatMetric(
  db: Database,
  scope: MetricsScope,
  jobId: number,
  key: string,
  at: number,
  series: MetricsSeries,
  delta: MetricDelta,
  now = Date.now(),
): boolean {
  requireInput(db.inTransaction);
  if (!collected(db, scope, at, now)) return false;
  const inserted = db
    .prepare(
      `INSERT INTO chat_metrics_job_events(job_id,event_key)
       SELECT id,? FROM queue_jobs WHERE id=? AND chat_id=? AND generation=? AND state='running'
       ON CONFLICT DO NOTHING`,
    )
    .run(key, jobId, scope.chatId, scope.generation).changes;
  if (inserted && (series === 'main' || series === 'subagent' || series === 'requests'))
    recordMemberMetrics(db, scope, at, { job: jobId, key }, delta);
  return inserted === 1 && addChatMetrics(db, scope, at, series, delta, now);
}

type ModelSeries = Exclude<MetricsSeries, 'requests'>;
type AttemptFact = { readonly at: number; readonly series: ModelSeries };

export function recordSentModelAttempt(
  db: Database,
  scope: MetricsScope,
  key: string,
  job?: { readonly id: number; readonly step: ModelStep | undefined },
  now = Date.now(),
  detail?: AttemptDetail,
): void {
  requireInput(db.inTransaction);
  const reservation = db
    .prepare(
      'SELECT admitted_at AS at,purpose FROM token_budget_attempts WHERE chat_id=? AND generation=? AND attempt_key=?',
    )
    .get(scope.chatId, scope.generation, key) as
    | {
        at: number;
        purpose:
          'direct' | 'initiative' | 'summary' | 'profile_update' | 'gate_name' | 'gate_initiative';
      }
    | undefined;
  if (!reservation || !collected(db, scope, reservation.at, now)) return;
  const { at, purpose } = reservation;
  const step = job?.step;
  const executor = step?.executor ?? 'main';
  const series: ModelSeries =
    purpose === 'direct' ? executor : purpose === 'initiative' ? `initiative_${executor}` : purpose;
  const inserted = db
    .prepare(
      `INSERT INTO chat_metrics_attempts(chat_id,generation,attempt_key,admitted_at,series,participant_id)
     VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
    )
    .run(
      scope.chatId,
      scope.generation,
      key,
      at,
      series,
      purpose === 'direct' && job ? participantForJob(db, scope, job.id) : null,
    ).changes;
  if (!inserted) return;
  recordCost(db, scope, key, series, now, job, detail);
  addChatMetrics(db, scope, at, series, { attempts: 1, unknown_input: 1, unknown_output: 1 }, now);
  if (job && step) {
    const branch = step.executor === 'subagent' ? step.branch : 0;
    recordChatMetric(
      db,
      scope,
      job.id,
      `${executor}:${branch}:step:${step.step}`,
      at,
      series,
      { steps: 1 },
      now,
    );
  }
}

export function recordFailedModelAttempt(db: Database, scope: MetricsScope, key: string) {
  requireInput(db.inTransaction);
  const attempt = db
    .prepare(
      `UPDATE chat_metrics_attempts SET failed=1 WHERE chat_id=? AND generation=? AND attempt_key=? AND failed=0
     RETURNING admitted_at AS at,series`,
    )
    .get(scope.chatId, scope.generation, key) as AttemptFact | undefined;
  if (attempt) endCost(db, scope, key, Date.now());
  if (attempt) addChatMetrics(db, scope, attempt.at, attempt.series, { errors: 1 });
}

export function reconcileModelMetrics(
  db: Database,
  scope: MetricsScope,
  key: string,
  usage: LlmUsage,
) {
  requireInput(db.inTransaction);
  endCost(db, scope, key, Date.now(), usage);
  if (usage.input === null && usage.output === null) return false;
  const attempt = db
    .prepare(
      `SELECT admitted_at AS at,series,input_tokens AS input,output_tokens AS output
     FROM chat_metrics_attempts WHERE chat_id=? AND generation=? AND attempt_key=?`,
    )
    .get(scope.chatId, scope.generation, key) as (AttemptFact & LlmUsage) | undefined;
  if (!attempt) return false;
  const input = attempt.input === null ? usage.input : null;
  const output = attempt.output === null ? usage.output : null;
  if (input === null && output === null) return true;
  db.prepare(
    `UPDATE chat_metrics_attempts SET input_tokens=coalesce(input_tokens,?),output_tokens=coalesce(output_tokens,?)
     WHERE chat_id=? AND generation=? AND attempt_key=?`,
  ).run(input, output, scope.chatId, scope.generation, key);
  addChatMetrics(db, scope, attempt.at, attempt.series, {
    ...(input === null ? {} : { input_tokens: input, unknown_input: -1 }),
    ...(output === null ? {} : { output_tokens: output, unknown_output: -1 }),
  });
  return true;
}

export type DeliveryOutcome = 'delivered' | 'unknown' | 'failed';
type DeliveryFact = MetricsScope & {
  job: number;
  readonly at: number;
  readonly series: 'requests' | 'initiative_main';
  readonly confirmed: 0 | 1;
};

export function beginMeasuredPublication(db: Database, scope: MetricsScope, jobId: number) {
  requireInput(db.inTransaction);
  db.prepare(
    `INSERT INTO chat_metrics_publications(job_id,chat_id,generation,received_at,series)
     SELECT j.id,j.chat_id,j.generation,j.received_at,
       CASE WHEN j.initiative_cause IS NOT NULL OR j.group_reply_assessment='initiative'
         THEN 'initiative_main' ELSE 'requests' END
     FROM queue_jobs j JOIN chat_metrics_collection c USING(chat_id,generation)
     WHERE j.id=? AND j.chat_id=? AND j.generation=? AND j.state='terminal' AND j.outcome='completed'
       AND (j.route_kind IS NOT NULL OR j.initiative_cause IS NOT NULL OR j.group_reply_assessment='initiative')
       AND j.received_at>=c.started_at AND j.received_at>=?
     ON CONFLICT DO NOTHING`,
  ).run(jobId, scope.chatId, scope.generation, metricsRetention(Date.now()).day);
}

function countDelivery(db: Database, fact: DeliveryFact, outcome: DeliveryOutcome, now: number) {
  const counter = fact.confirmed
    ? outcome === 'delivered'
      ? 'delivered'
      : 'partial'
    : outcome === 'failed'
      ? 'delivery_failed'
      : 'unknown_delivery';
  if (fact.series === 'requests')
    recordMemberMetrics(db, fact, fact.at, { job: fact.job, key: 'publication' }, { [counter]: 1 });
  addChatMetrics(db, fact, fact.at, fact.series, { [counter]: 1 }, now);
}

export function finishMeasuredPublication(
  db: Database,
  scope: MetricsScope,
  jobId: number,
  outcome: DeliveryOutcome,
) {
  requireInput(db.inTransaction);
  const fact = db
    .prepare(
      `UPDATE chat_metrics_publications SET finished=1
     WHERE job_id=? AND chat_id=? AND generation=? AND finished=0
     RETURNING job_id AS job,chat_id AS chatId,generation,received_at AS at,series,confirmed`,
    )
    .get(jobId, scope.chatId, scope.generation) as DeliveryFact | undefined;
  if (fact) {
    receiptWork(db, scope, jobId, outcome, Date.now());
    countDelivery(db, fact, outcome, Date.now());
  }
}

export function confirmMeasuredPart(
  db: Database,
  scope: MetricsScope,
  jobId: number,
  last: boolean,
) {
  requireInput(db.inTransaction);
  db.prepare(
    'UPDATE chat_metrics_publications SET confirmed=1 WHERE job_id=? AND chat_id=? AND generation=? AND finished=0 AND confirmed=0',
  ).run(jobId, scope.chatId, scope.generation);
  if (last) finishMeasuredPublication(db, scope, jobId, 'delivered');
}

export function recoverMeasuredPublications(db: Database, now: number) {
  requireInput(db.inTransaction);
  const unfinished = db
    .prepare(
      `UPDATE chat_metrics_publications SET finished=1 WHERE finished=0 AND job_id NOT IN (SELECT job_id FROM recap_requests WHERE publishing=1
       UNION ALL SELECT job_id FROM document_requests WHERE result_text IS NOT NULL AND expires_at>?
       UNION ALL SELECT job_id FROM image_generation_requests WHERE standalone=1 AND publishing=1 AND expires_at>?)
     RETURNING job_id AS job,chat_id AS chatId,generation,received_at AS at,series,confirmed`,
    )
    .all(now, now) as DeliveryFact[];
  for (const fact of unfinished) countDelivery(db, fact, 'unknown', now);
}

export function pruneChatMetrics(db: Database, now: number): void {
  requireInput(db.inTransaction);
  const { hour, day } = metricsRetention(now);
  db.prepare(
    'DELETE FROM member_events WHERE rowid IN (SELECT rowid FROM member_events WHERE at<? LIMIT ?)',
  ).run(day, batchSize);
  db.prepare(
    'DELETE FROM participant_requests WHERE rowid IN (SELECT rowid FROM participant_requests WHERE at<? LIMIT ?)',
  ).run(day, batchSize);
  db.prepare(
    'DELETE FROM participant_movements WHERE rowid IN (SELECT rowid FROM participant_movements WHERE latest<? LIMIT ?)',
  ).run(day, batchSize);
  db.prepare(
    'DELETE FROM participant_activity_gaps WHERE rowid IN (SELECT rowid FROM participant_activity_gaps WHERE ended_at<? LIMIT ?)',
  ).run(day, batchSize);
  db.prepare(
    'DELETE FROM token_work_reports WHERE job_id IN (SELECT job_id FROM token_work_reports WHERE received_at<? ORDER BY received_at LIMIT ?)',
  ).run(day, batchSize);
  db.prepare('DELETE FROM summary_wait WHERE at<?').run(day);
  const bucket = db.prepare(
    `DELETE FROM chat_metrics_buckets WHERE rowid IN (
       SELECT rowid FROM chat_metrics_buckets WHERE grain=? AND bucket_at<?
       ORDER BY bucket_at LIMIT ?)`,
  );
  db.prepare(
    'DELETE FROM chat_generator_tokens WHERE rowid IN (SELECT rowid FROM chat_generator_tokens WHERE at<? ORDER BY at LIMIT ?)',
  ).run(day, batchSize);
  bucket.run('hour', hour, batchSize);
  bucket.run('day', day, batchSize);
  const media = db.prepare(
    'DELETE FROM chat_operation_buckets WHERE rowid IN (SELECT rowid FROM chat_operation_buckets WHERE grain=? AND at<? ORDER BY at LIMIT ?)',
  );
  media.run('hour', hour, batchSize);
  media.run('day', day, batchSize);
  db.prepare(
    'DELETE FROM chat_media_assets WHERE rowid IN (SELECT rowid FROM chat_media_assets WHERE at<? ORDER BY at LIMIT ?)',
  ).run(day, batchSize);
  db.prepare(
    `DELETE FROM chat_media_requests WHERE (chat_id,generation,message_id,kind) IN (
    SELECT chat_id,generation,message_id,kind FROM chat_media_requests WHERE received_at<? ORDER BY received_at LIMIT ?)`,
  ).run(day, batchSize);
  db.prepare(
    `DELETE FROM chat_metrics_attempts WHERE rowid IN (
       SELECT rowid FROM chat_metrics_attempts WHERE admitted_at<? ORDER BY admitted_at LIMIT ?)`,
  ).run(day, batchSize);
  db.prepare(
    `DELETE FROM chat_metrics_publications WHERE job_id IN (
       SELECT job_id FROM chat_metrics_publications WHERE received_at<? ORDER BY received_at LIMIT ?)`,
  ).run(day, batchSize);
}

function readBuckets(
  db: Database,
  scope: MetricsScope,
  grain: MetricsGrain,
  from: number,
  through: number,
) {
  const startedAt = collection(db, scope) ?? null;
  const bounds = metricsRetention(through);
  const rows = db
    .prepare(
      `SELECT bucket_at AS at,series,${metricCounters.join(',')}
             FROM chat_metrics_buckets WHERE chat_id=? AND generation=? AND grain=?
             AND bucket_at>=? AND bucket_at<=? ORDER BY bucket_at,series`,
    )
    .safeIntegers()
    .all(
      scope.chatId,
      scope.generation,
      grain,
      Math.max(from, bounds[grain]),
      through,
    ) as (MetricTotals & { at: bigint; series: MetricsSeries })[];
  const buckets: readonly MetricsBucket[] = rows.map(({ at, series, ...totals }) => ({
    at: Number(at),
    series,
    totals,
  }));
  return { startedAt, buckets };
}

export function createChatRequestMetricsStore(
  transaction: <T>(scope: ConnectionScope, operation: (db: Database) => T) => T,
  connection: Pick<Connection, 'run'>,
) {
  return Object.freeze({
    cabinetSnapshot(scope: MetricsScope, grain: MetricsGrain, from: number, through: number) {
      return connection.run((db) =>
        db
          .transaction(() => {
            if (
              !db
                .prepare('SELECT 1 FROM chat_connections WHERE chat_id=? AND generation=?')
                .get(scope.chatId, scope.generation)
            )
              throw new StorageError('stale_scope');
            return {
              base: readBuckets(db, scope, grain, from, through),
              media: readMediaBuckets(db, scope, grain, from, through),
              split: readMediaTokens(db, scope, from, through),
              purposes: readTokenBreakdown(db, scope, from, through),
            };
          })
          .deferred(),
      );
    },
    finishPublication(scope: MetricsScope, jobId: number, outcome: DeliveryOutcome) {
      return connection.run((db) =>
        db.transaction(() => finishMeasuredPublication(db, scope, jobId, outcome)).immediate(),
      );
    },
    read(scope: ConnectionScope, grain: MetricsGrain, from: number, through: number) {
      timestamp(from);
      timestamp(through);
      requireInput(grain === 'hour' || grain === 'day');
      return transaction(scope, (db) => {
        return readBuckets(db, scope, grain, from, through);
      });
    },
  });
}

const stores = new WeakMap<object, ReturnType<typeof createChatRequestMetricsStore>>();

export function registerChatRequestMetrics(
  storage: object,
  store: ReturnType<typeof createChatRequestMetricsStore>,
) {
  stores.set(storage, store);
}

export function chatRequestMetricsStore(storage: object) {
  const store = stores.get(storage);
  requireInput(store);
  return store;
}
