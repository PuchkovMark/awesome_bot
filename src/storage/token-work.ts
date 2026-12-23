import type { Database } from 'better-sqlite3';
import type { MetricsScope } from '../contracts/chat-metrics';

export function enterWork(db: Database, id: number, at: number) {
  db.prepare(
    `INSERT OR IGNORE INTO token_work_reports(job_id,chat_id,generation,received_at,started_at)
 SELECT j.id,j.chat_id,j.generation,j.received_at,max(?,j.received_at) FROM queue_jobs j JOIN chat_metrics_collection c USING(chat_id,generation)
 WHERE j.id=? AND j.received_at>=c.started_at AND j.route_kind IS NOT NULL`,
  ).run(at, id);
  db.prepare(
    `UPDATE token_work_reports SET pause_ms=pause_ms+max(0,?-paused_at),paused_at=NULL WHERE job_id=? AND paused_at IS NOT NULL`,
  ).run(at, id);
}
export function exitWork(db: Database, id: number, outcome: string, at: number) {
  db.prepare(
    `UPDATE token_work_reports SET finished_at=max(?,started_at),result=coalesce(result,?) WHERE job_id=?`,
  ).run(
    at,
    outcome === 'completed' ? 'completed' : outcome === 'interrupted' ? 'interrupted' : 'failed',
    id,
  );
}

export type IntervalKind = 'tool' | 'assembly' | 'upload' | 'mode' | 'stage';
export function workInterval(
  db: Database,
  scope: MetricsScope,
  id: number,
  kind: IntervalKind,
  from: number,
  at: number,
  stage?: number,
) {
  const start = Math.max(0, Math.trunc(from));
  const end = Math.max(start, Math.trunc(at));
  db.prepare(
    `INSERT INTO token_work_intervals(job_id,stage,start,end,kind)
 SELECT r.job_id,coalesce(?,t.completed+1,0),?,?,? FROM token_work_reports r LEFT JOIN long_tasks t USING(job_id,chat_id,generation) WHERE r.job_id=? AND r.chat_id=? AND r.generation=?`,
  ).run(stage ?? null, start, end, kind, id, scope.chatId, scope.generation);
}
export function beginDispatch(db: Database, scope: MetricsScope, id: number, now: number) {
  db.prepare(
    'UPDATE token_work_reports SET sending_at=?,sends=sends+1 WHERE job_id=? AND chat_id=? AND generation=?',
  ).run(now, id, scope.chatId, scope.generation);
}
export function beginTransmission(db: Database, scope: MetricsScope, id: number, now: number) {
  db.prepare(
    'UPDATE token_work_reports SET sending_at=? WHERE job_id=? AND chat_id=? AND generation=? AND delivered_at IS NULL',
  ).run(now, id, scope.chatId, scope.generation);
}
export function receiptWork(
  db: Database,
  scope: MetricsScope,
  id: number,
  outcome: string,
  now: number,
) {
  db.prepare(
    `UPDATE token_work_reports SET delivered_at=max(?,started_at),result=? WHERE job_id=? AND chat_id=? AND generation=? AND result IS NOT 'delivered'`,
  ).run(now, outcome, id, scope.chatId, scope.generation);
}
