import type { Database } from 'better-sqlite3';
import type { MetricsScope } from '../contracts/chat-metrics';
import type { CostRow, PurposeReport, WorkCosts, SummaryCosts } from '../contracts/token-breakdown';
import { waitReasons } from '../contracts/token-breakdown';
import { historyBounds } from './history-retention-store';
import { readBudget } from './token-budget-read';

const stateSql = `CASE WHEN r.static=1 THEN 'static' WHEN r.confirmed_at IS NOT NULL THEN 'confirmed'
 WHEN r.planned_at IS NOT NULL THEN 'pending' WHEN r.direct=1 THEN 'direct' ELSE 'none' END`;
const resultSql = "coalesce(r.result,'running')";
const amountSql = `d.purpose,CAST(count(*) AS TEXT) attempts,CAST(coalesce(sum(a.input_tokens),0) AS TEXT) input,
 CAST(coalesce(sum(a.output_tokens),0) AS TEXT) output,CAST(count(*)-count(a.input_tokens) AS TEXT) unknownInput,
 CAST(count(*)-count(a.output_tokens) AS TEXT) unknownOutput,CAST(coalesce(sum(d.reasoning),0) AS TEXT) reasoning,
 CAST(count(*)-count(d.reasoning) AS TEXT) withoutReasoning,CAST(sum(d.retry) AS TEXT) repeats,
 CAST(sum(d.history_estimate) AS TEXT) history,CAST(sum(d.schema_estimate) AS TEXT) schema,CAST(sum(d.tool_estimate) AS TEXT) tool`;
const detailsSql = `FROM model_cost_details d JOIN chat_metrics_attempts a USING(chat_id,generation,attempt_key)`;
const scopeSql =
  'a.chat_id=@chatId AND a.generation=@generation AND a.admitted_at BETWEEN @from AND @through';
type Row = Omit<CostRow, 'estimates'> & {
  history: string | null;
  schema: string | null;
  tool: string | null;
};
function unpack({ history, schema, tool, ...cost }: Row): CostRow {
  return {
    ...cost,
    ...(history !== null &&
      schema !== null &&
      tool !== null && { estimates: { history, schema, tool } }),
  };
}
interface Range extends MetricsScope {
  from: number;
  through: number;
}
function workReport(db: Database, params: Range): WorkCosts[] {
  const where =
    'r.chat_id=@chatId AND r.generation=@generation AND r.received_at BETWEEN @from AND @through';
  const times = db
    .prepare(
      `WITH measures AS (
   SELECT job_id,sum(CASE WHEN kind='mode' THEN end-start END) mode,
   sum(CASE WHEN kind='assembly' THEN end-start ELSE 0 END) assembly,
   sum(CASE WHEN kind='upload' THEN end-start ELSE 0 END) upload
   FROM token_work_intervals JOIN token_work_reports r USING(job_id) WHERE ${where} GROUP BY job_id)
   SELECT ${stateSql} AS state,${resultSql} AS outcome,count(*) count,
   sum(r.started_at-r.received_at) waiting,sum(m.mode) mode,
   sum(max(0,r.confirmed_at-r.received_at)) firstPlan,
   sum(max(0,coalesce(r.delivered_at,r.finished_at)-r.received_at)) total,
   sum(r.pause_ms+coalesce(max(0,@through-r.paused_at),0)) pause,sum(coalesce(m.assembly,0)) assembly,
   sum(coalesce(m.upload,0)) upload,sum(CASE WHEN r.result='delivered' THEN max(0,r.delivered_at-r.sending_at) END) delivery,sum(r.sends) sends
   FROM token_work_reports r LEFT JOIN measures m USING(job_id)
   WHERE ${where} GROUP BY 1,2 ORDER BY 1,2`,
    )
    .all(params) as Omit<WorkCosts, 'stages'>[];
  const reports = times.map((t): WorkCosts => ({ ...t, stages: [] }));
  type Group = Pick<WorkCosts, 'outcome' | 'state'> & { stage: number };
  function stage(group: Group) {
    const report = reports.find((r) => r.state === group.state && r.outcome === group.outcome)!;
    let entry = report.stages.find((s) => s.number === group.stage);
    if (!entry) {
      entry = { number: group.stage, ms: null, tool: 0, rows: [] };
      report.stages.push(entry);
    }
    return entry;
  }
  const intervals = db
    .prepare(
      `SELECT ${stateSql} state,${resultSql} outcome,i.stage,
 sum(CASE WHEN i.kind='stage' THEN end-start END) ms,sum(CASE WHEN i.kind='tool' THEN end-start ELSE 0 END) tool
 FROM token_work_intervals i JOIN token_work_reports r USING(job_id) WHERE ${where} AND i.kind IN ('stage','tool') GROUP BY 1,2,3`,
    )
    .all(params) as (Group & { ms: number | null; tool: number })[];
  for (const entry of intervals) {
    const s = stage(entry);
    s.ms = entry.ms;
    s.tool = entry.tool;
  }
  const costs = db
    .prepare(
      `SELECT ${stateSql} state,${resultSql} outcome,d.stage,${amountSql} ${detailsSql}
 JOIN token_work_reports r ON r.job_id=d.job_id AND r.chat_id=d.chat_id AND r.generation=d.generation
 WHERE ${where} AND ${scopeSql} GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`,
    )
    .all(params) as (Group & Row)[];
  for (const { state, outcome, stage: n, ...row } of costs)
    stage({ state, outcome, stage: n }).rows.push(unpack(row));
  for (const item of reports) item.stages.sort((a, b) => a.number - b.number);
  return reports;
}

function summaryReport(db: Database, range: Range): SummaryCosts | undefined {
  const { chatId, generation, through } = range;
  if (
    !db
      .prepare(
        `SELECT 1 FROM chat_connections c JOIN chats h USING(chat_id)
 WHERE c.chat_id=? AND c.generation=? AND h.enabled=1 AND c.state='active' AND c.creator_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM private_context_heads p WHERE p.chat_id=c.chat_id)`,
      )
      .get(chatId, generation)
  )
    return;
  const limits = readBudget(db, range, true, through).summary!;
  const params = { ...range, ...historyBounds(db, chatId, through) };
  // Иначе проверка покрытия может заново обходить источники сводок для каждого сообщения.
  const valid = `WITH visible AS MATERIALIZED (SELECT m.id,m.timestamp FROM context_recap_messages m WHERE m.chat_id=@chatId AND m.purpose='conversation'
 AND m.id>@clearedThrough AND m.timestamp>@expiredThrough AND m.timestamp<=@through),
 ready AS MATERIALIZED (SELECT s.id,s.level,s.ends_at FROM chat_summaries s WHERE s.chat_id=@chatId AND s.generation=@generation
 AND s.text IS NOT NULL AND s.recap_format<>1 AND s.source_count>0 AND s.source_count=(SELECT count(*) FROM chat_summary_sources x JOIN visible v ON v.id=x.message_id WHERE x.summary_id=s.id))`;
  const ready = db
    .prepare(
      `${valid} SELECT count(*) FILTER(WHERE level='fragment') fragment,count(*) FILTER(WHERE level='day') day,
 count(*) FILTER(WHERE level='rolling') rolling,max(ends_at) FILTER(WHERE ends_at<=@through) readyThrough,
 (SELECT count(*) FROM visible v WHERE NOT EXISTS (SELECT 1 FROM chat_summary_sources x JOIN ready r ON r.id=x.summary_id WHERE x.message_id=v.id)) pending FROM ready`,
    )
    .get(params) as SummaryCosts['ready'] & Pick<SummaryCosts, 'readyThrough' | 'pending'>;
  const counters = db
    .prepare(
      'SELECT coalesce(sum(cache_hits),0) hits,coalesce(sum(retries),0) retries FROM recap_usage WHERE chat_id=@chatId AND generation=@generation AND day BETWEEN @from AND @through',
    )
    .get(params) as Pick<SummaryCosts, 'hits' | 'retries'>;
  const reason = db
    .prepare(
      'SELECT reason FROM summary_wait WHERE chat_id=? AND generation=? AND at BETWEEN ? AND ?',
    )
    .pluck()
    .get(chatId, generation, through - 3600000, through);
  return {
    confirmed: String(limits.confirmed),
    reserved: String(limits.reserved),
    ...counters,
    ready: { fragment: ready.fragment, day: ready.day, rolling: ready.rolling },
    readyThrough: ready.readyThrough,
    pending: ready.pending,
    reason:
      ready.pending === 0
        ? 'ready'
        : limits.remaining <= 0
          ? 'quota'
          : (waitReasons.find((r) => r === reason) ?? 'unknown'),
  };
}
export function readTokenBreakdown(
  db: Database,
  scope: MetricsScope,
  from: number,
  through: number,
): PurposeReport {
  const params = { chatId: scope.chatId, generation: scope.generation, from, through };
  const rows = db
    .prepare(
      `SELECT ${amountSql} ${detailsSql} WHERE ${scopeSql} GROUP BY d.purpose ORDER BY d.purpose`,
    )
    .all(params) as Row[];
  const startedAt = db
    .prepare(
      'SELECT min(sent_at) FROM model_cost_details WHERE chat_id=? AND generation=? AND sent_at<=?',
    )
    .pluck()
    .get(scope.chatId, scope.generation, through) as number | null;
  const summary = summaryReport(db, params);
  return {
    startedAt,
    rows: rows.map(unpack),
    work: workReport(db, params),
    ...(summary && { summary }),
  };
}
