import type { ConnectionScope } from '../contracts/index';
import type { LlmUsage } from '../llm/types';
import { lifecycleBackend } from './lifecycle-store';
import { metricsRetention } from './metrics-retention';

export interface RecapUsage {
  model: string;
  purpose: 'direct' | 'summary';
  phase: 'period' | 'prepare' | 'recap' | 'merge' | 'update' | 'recovery' | 'cached';
  method: 'bytes' | 'local' | 'none';
  estimate: number;
  started: number;
  calls: number;
  retry?: boolean;
  waitMs?: number;
  elapsedMs?: number;
  usage?: LlmUsage;
}

/** Отдельный разрез тех же списаний. Не добавляется к расходу token_budget_attempts. */
export function recordRecapUsage(storage: object, scope: ConnectionScope, item: RecapUsage) {
  const day = item.started - (item.started % 86_400_000);
  const receipt = item.usage;
  lifecycleBackend(storage).transaction(scope, (db) => {
    db.prepare('DELETE FROM recap_usage WHERE day<?').run(metricsRetention(item.started).day);
    db.prepare(
      `INSERT INTO recap_usage(chat_id,generation,day,model,purpose,phase,method,
      calls,cache_hits,retries,estimate,input_tokens,output_tokens,reasoning_tokens,wait_ms,elapsed_ms,incomplete)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET calls=calls+excluded.calls,cache_hits=cache_hits+excluded.cache_hits,
        retries=retries+excluded.retries,estimate=estimate+excluded.estimate,input_tokens=input_tokens+excluded.input_tokens,
        output_tokens=output_tokens+excluded.output_tokens,reasoning_tokens=reasoning_tokens+excluded.reasoning_tokens,
        wait_ms=wait_ms+excluded.wait_ms,elapsed_ms=elapsed_ms+excluded.elapsed_ms,incomplete=incomplete+excluded.incomplete`,
    ).run(
      scope.chatId,
      scope.generation,
      day,
      item.model,
      item.purpose,
      item.phase,
      item.method,
      item.calls,
      Number(item.phase === 'cached'),
      Number(!!item.retry),
      item.estimate,
      receipt?.input ?? 0,
      receipt?.output ?? 0,
      receipt?.reasoningTokens ?? 0,
      Math.round(item.waitMs ?? 0),
      Math.round(item.elapsedMs ?? 0),
      Number(item.calls > 0 && (receipt?.input == null || receipt.output == null)),
    );
  });
}
