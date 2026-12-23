import type { Database } from 'better-sqlite3';
import type { MetricsScope } from '../contracts/chat-metrics';

// Сначала проверяем связь с принятым обращением. На один его исход приходится одна запись.
export function recordMemberMetrics(
  db: Database,
  scope: MetricsScope,
  at: number,
  source: { message: number } | { job: number; key: string },
  values: Readonly<Record<string, number | bigint | undefined>>,
) {
  const job = 'job' in source;
  const origin = job ? 'job:' + source.job + ':' + source.key : 'message:' + source.message;
  db.prepare(
    `INSERT OR IGNORE INTO member_events(chat_id,generation,user_id,at,origin,operation,outcome,amount)
 SELECT r.chat_id,r.generation,r.user_id,@at,@origin,v.key,'count',v.value
 FROM participant_requests r JOIN json_each(@values) v
 WHERE r.chat_id=@chatId AND r.generation=@generation AND r.message_id=${
   job
     ? `(SELECT message_id FROM queue_jobs
 WHERE id=@id AND chat_id=@chatId AND generation=@generation AND initiative_cause IS NULL AND group_reply_assessment IS NOT 'initiative')`
     : '@id'
 }
 AND v.type='integer'`,
  ).run({
    chatId: scope.chatId,
    generation: scope.generation,
    id: job ? source.job : source.message,
    origin,
    at,
    values: JSON.stringify(values, (_key, value) =>
      typeof value === 'bigint' ? Number(value) : value,
    ),
  });
}
