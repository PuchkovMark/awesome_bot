import { participantForJob } from './participant-activity-store';
import { writeMediaBucket } from './media-activity-store';
import type { Database } from 'better-sqlite3';
import type { MetricsScope } from '../contracts/chat-metrics';
import type { CabinetTokenBreakdown, SplitAmounts } from '../contracts/cabinet-reports';

export function tagModelAttempt(
  db: Database,
  scope: MetricsScope,
  key: string,
  kind: 'image' | 'web',
) {
  db.prepare(
    `UPDATE chat_metrics_attempts SET media_mask=media_mask|?
     WHERE chat_id=? AND generation=? AND attempt_key=? AND admitted_at>=(
       SELECT started_at FROM chat_token_collection WHERE chat_id=? AND generation=?)`,
  ).run(
    kind === 'image' ? 1 : 2,
    scope.chatId,
    scope.generation,
    key,
    scope.chatId,
    scope.generation,
  );
}
export function startGeneratorUsage(
  db: Database,
  scope: MetricsScope,
  job: number,
  ordinal: number,
  at: number,
  source: 'answer' | 'slide' = 'answer',
) {
  const changed = db
    .prepare(
      `INSERT INTO chat_generator_tokens(chat_id,generation,job,ordinal,at,source,participant_id)
    SELECT chat_id,generation,?,?,?,?,? FROM chat_token_collection WHERE chat_id=? AND generation=? AND started_at<=?
    ON CONFLICT DO NOTHING`,
    )
    .run(
      job,
      ordinal,
      at,
      source,
      participantForJob(db, scope, job),
      scope.chatId,
      scope.generation,
      at,
    ).changes;
  if (changed) {
    writeMediaBucket(db, scope, at, { operation: 'image_attempt', source, outcome: 'started' });
    writeMediaBucket(db, scope, at, { operation: 'image_result', source, outcome: 'unknown' });
  }
}
export function finishGeneratorUsage(
  db: Database,
  scope: MetricsScope,
  job: number,
  ordinal: number,
  input: number | undefined,
  output: number | undefined,
  outcome: 'ready' | 'failed' = 'ready',
) {
  const row = db
    .prepare(
      `UPDATE chat_generator_tokens SET outcome=?,input_tokens=coalesce(input_tokens,?),output_tokens=coalesce(output_tokens,?)
  WHERE chat_id=? AND generation=? AND job=? AND ordinal=? AND outcome='unknown' RETURNING at,source`,
    )
    .get(outcome, input ?? null, output ?? null, scope.chatId, scope.generation, job, ordinal) as
    { at: number; source: 'answer' | 'slide' } | undefined;
  if (row) {
    writeMediaBucket(
      db,
      scope,
      row.at,
      { operation: 'image_result', source: row.source, outcome: 'unknown' },
      -1,
    );
    writeMediaBucket(db, scope, row.at, { operation: 'image_result', source: row.source, outcome });
  }
}
function empty() {
  return { attempts: 0n, input: 0n, output: 0n, unknownInput: 0n, unknownOutput: 0n };
}
type Totals = ReturnType<typeof empty>;
function wire(t: Totals): SplitAmounts {
  return {
    attempts: String(t.attempts),
    input: String(t.input),
    output: String(t.output),
    unknownInput: String(t.unknownInput),
    unknownOutput: String(t.unknownOutput),
  };
}
export function readMediaTokens(
  db: Database,
  scope: MetricsScope,
  from: number,
  through: number,
): CabinetTokenBreakdown {
  const startedAt =
    (db
      .prepare('SELECT started_at FROM chat_token_collection WHERE chat_id=? AND generation=?')
      .pluck()
      .get(scope.chatId, scope.generation) as number | undefined) ?? null;
  const totals = [empty(), empty(), empty(), empty(), empty()];
  const args = [scope.chatId, scope.generation, Math.max(from, startedAt ?? through + 1), through];
  const rows = db
    .prepare(
      `SELECT media_mask AS mask,input_tokens AS input,output_tokens AS output FROM chat_metrics_attempts
    WHERE chat_id=? AND generation=? AND media_mask<>0 AND admitted_at BETWEEN ? AND ?
    UNION ALL SELECT 4,input_tokens,output_tokens FROM chat_generator_tokens WHERE chat_id=? AND generation=? AND at BETWEEN ? AND ?`,
    )
    .safeIntegers()
    .iterate(...args, ...args) as Iterable<{
    mask: bigint;
    input: bigint | null;
    output: bigint | null;
  }>;
  for (const r of rows) {
    const t = totals[Number(r.mask)]!;
    t.attempts++;
    if (r.input === null) t.unknownInput++;
    else t.input += r.input;
    if (r.output === null) t.unknownOutput++;
    else t.output += r.output;
  }
  return {
    startedAt,
    image: wire(totals[1]!),
    web: wire(totals[2]!),
    both: wire(totals[3]!),
    generator: wire(totals[4]!),
  };
}
