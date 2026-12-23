import type { Database } from 'better-sqlite3';
import type { MetricsScope, MetricsSeries, ModelStep } from '../contracts/chat-metrics';
import type { AttemptDetail, Purpose } from '../contracts/token-breakdown';
import type { LlmUsage } from '../llm/types';

function purpose(
  series: MetricsSeries,
  step: ModelStep | undefined,
  detail?: AttemptDetail,
): Purpose {
  if (series === 'initiative_main' || series === 'initiative_subagent') return 'initiative';
  if (series === 'requests') return 'other';
  if (series === 'subagent' && detail?.use === 'summary') return 'summary';
  if (series === 'summary') return detail?.use ?? 'summary';
  if (series === 'main') return detail?.use ?? (step ? 'main' : 'other');
  return series;
}
export function recordCost(
  db: Database,
  scope: MetricsScope,
  key: string,
  series: MetricsSeries,
  at: number,
  job?: { id: number; step: ModelStep | undefined },
  detail?: AttemptDetail,
) {
  const step = job?.step;
  const use = purpose(series, step, detail);
  const stage = job
    ? (db
        .prepare('SELECT completed+1 FROM long_tasks WHERE job_id=? AND chat_id=? AND generation=?')
        .pluck()
        .get(job.id, scope.chatId, scope.generation) as number | undefined)
    : undefined;
  const branch = step?.executor === 'subagent' ? step.branch : 0;
  const retry =
    detail?.retry ||
    (job &&
      step &&
      db
        .prepare(
          'SELECT 1 FROM model_cost_details WHERE chat_id=? AND generation=? AND job_id=? AND stage=? AND purpose=? AND step=? AND branch=? LIMIT 1',
        )
        .get(scope.chatId, scope.generation, job.id, stage ?? 0, use, step.step, branch));
  db.prepare(
    `INSERT INTO model_cost_details(chat_id,generation,attempt_key,purpose,job_id,stage,step,branch,sent_at,retry,history_estimate,schema_estimate,tool_estimate)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    scope.chatId,
    scope.generation,
    key,
    use,
    job?.id ?? null,
    job ? (stage ?? 0) : null,
    step?.step ?? null,
    branch,
    at,
    Number(!!retry),
    detail?.estimate?.history ?? null,
    detail?.estimate?.schema ?? null,
    detail?.estimate?.tool ?? null,
  );
}
export function endCost(
  db: Database,
  scope: MetricsScope,
  key: string,
  now: number,
  usage?: LlmUsage,
) {
  const n = usage?.reasoningTokens;
  const reasoning =
    typeof n === 'number' &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    usage?.output != null &&
    n <= usage.output
      ? n
      : null;
  db.prepare(
    `UPDATE model_cost_details SET ended_at=coalesce(ended_at,max(sent_at,?)),reasoning=coalesce(reasoning,?) WHERE chat_id=? AND generation=? AND attempt_key=?`,
  ).run(now, reasoning, scope.chatId, scope.generation, key);
}
