import type { Database } from 'better-sqlite3';
import type { MediaActivity } from '../contracts/media-activity';
import type { MetricsScope, MetricsGrain } from '../contracts/chat-metrics';
import { metricsRetention } from './chat-request-metrics-store';

type AssetSource = 'generated' | 'internet' | 'attachment';
export interface ActivityRow extends MediaActivity {
  readonly at: number;
  readonly count: number;
  readonly durationTotal: number;
  readonly measured: number;
}
export function writeMediaBucket(
  db: Database,
  scope: MetricsScope,
  at: number,
  event: MediaActivity,
  count = 1,
  now = Date.now(),
) {
  const bounds = metricsRetention(now);
  if (at < bounds.day) return;
  const insert = db.prepare(`INSERT INTO chat_operation_buckets
    SELECT chat_id,generation,?,?,?,?,?,?,?,? FROM chat_operation_collection
    WHERE chat_id=? AND generation=? AND started_at<=?
    ON CONFLICT(chat_id,generation,grain,at,operation,source,outcome) DO UPDATE SET
    count=count+excluded.count,duration_ms=duration_ms+excluded.duration_ms,measured=measured+excluded.measured`);
  const add = (grain: MetricsGrain, width: number) =>
    insert.run(
      grain,
      at - (at % width),
      event.operation,
      event.source ?? '',
      event.outcome,
      count,
      event.durationMs ?? 0,
      Number(event.durationMs !== undefined),
      scope.chatId,
      scope.generation,
      at,
    );
  add('day', 86_400_000);
  if (at >= bounds.hour) add('hour', 3_600_000);
}
export function rememberMediaAsset(
  db: Database,
  scope: MetricsScope,
  job: number,
  asset: string,
  source: AssetSource,
  quantity: number,
  at: number,
) {
  return (
    db
      .prepare(
        `INSERT INTO chat_media_assets (chat_id,generation,job_id,asset,source,quantity,at)
    SELECT chat_id,generation,?,?,?,?,? FROM chat_operation_collection WHERE chat_id=? AND generation=? AND started_at<=?
    ON CONFLICT DO NOTHING`,
      )
      .run(job, asset, source, quantity, at, scope.chatId, scope.generation, at).changes === 1
  );
}
// Квитанция фиксируется вместе с журналом сообщения. Повтор после восстановления не меняет итог.
export function confirmMediaAssets(
  db: Database,
  scope: MetricsScope,
  job: number,
  at: number,
  options: { generated: boolean; found: number; slides: boolean; replyPhoto: boolean },
) {
  if (options.generated) rememberMediaAsset(db, scope, job, 'answer:generated', 'generated', 1, at);
  if (options.found)
    rememberMediaAsset(db, scope, job, 'answer:internet', 'internet', options.found, at);
  if (options.replyPhoto) rememberMediaAsset(db, scope, job, 'answer:slide', 'internet', 1, at);
  const rows = db
    .prepare(
      `UPDATE chat_media_assets SET confirmed=1 WHERE chat_id=? AND generation=? AND job_id=? AND confirmed=0 AND
    ((asset LIKE 'slide:%' AND ?) OR (asset LIKE 'answer:%' AND ?))
    RETURNING asset,source,quantity`,
    )
    .all(
      scope.chatId,
      scope.generation,
      job,
      Number(options.slides),
      Number(options.generated || options.found > 0 || options.replyPhoto),
    ) as { asset: string; source: AssetSource; quantity: number }[];
  for (const row of rows)
    writeMediaBucket(
      db,
      scope,
      at,
      {
        operation: row.asset.startsWith('slide:') ? 'delivered_slide' : 'delivered_photo',
        source: row.source,
        outcome: 'ok',
      },
      row.quantity,
    );
}
export function readMediaBuckets(
  db: Database,
  scope: MetricsScope,
  grain: MetricsGrain,
  from: number,
  through: number,
) {
  const start = (table: 'chat_operation_collection' | 'chat_media_collection') =>
    (db
      .prepare('SELECT started_at FROM ' + table + ' WHERE chat_id=? AND generation=?')
      .pluck()
      .get(scope.chatId, scope.generation) as number | undefined) ?? null;
  const rows = db
    .prepare(
      `SELECT at,operation,nullif(source,'') AS source,outcome,count,duration_ms AS durationTotal,measured
    FROM chat_operation_buckets WHERE chat_id=? AND generation=? AND grain=? AND count>0 AND at BETWEEN ? AND ? ORDER BY at,operation,source,outcome`,
    )
    .all(
      scope.chatId,
      scope.generation,
      grain,
      Math.max(from, metricsRetention(through)[grain]),
      through,
    ) as ActivityRow[];
  return {
    startedAt: start('chat_operation_collection'),
    requestsStartedAt: start('chat_media_collection'),
    rows,
  };
}
