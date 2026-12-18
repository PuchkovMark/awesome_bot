import { privateNumber } from './private-context-scope';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import { readBudget } from './token-budget-read';

// Связь создаётся только при принятии адресованной просьбы в очередь. До её
// разбора следующий ход исходной работы уступает место ответу автора.
export function linkTaskReply(db: Database, scope: ConnectionScope, replyJob: number, now: number) {
  db.prepare(
    `INSERT OR IGNORE INTO long_task_edits(reply_job,job_id)
 SELECT r.id,t.job_id FROM queue_jobs r JOIN messages x ON x.id=r.message_id AND x.chat_id=r.chat_id
 JOIN long_tasks t ON t.chat_id=r.chat_id AND t.generation=r.generation AND t.author=x.user_id
 JOIN queue_jobs j ON j.id=t.job_id JOIN messages m ON m.id=j.message_id AND m.chat_id=t.chat_id
 WHERE r.id=? AND r.chat_id=? AND r.generation=? AND x.role='user' AND x.purpose='conversation'
 AND t.managed=1 AND t.plan_message IS NOT NULL AND x.reply_to_message_id IN(t.plan_message,m.platform_message_id)
 AND j.state IN ('queued','running') AND t.state IN ('active','input','ready') AND t.expires_at>?
 AND t.context_number IS ? AND t.retry=0 AND NOT EXISTS (SELECT 1 FROM document_requests WHERE job_id=t.job_id)
 LIMIT 1`,
  ).run(replyJob, scope.chatId, scope.generation, now, privateNumber(db, scope));
}

export function maintainLongTasks(db: Database, now: number) {
  db.prepare('DELETE FROM long_tasks WHERE expires_at<=?').run(now);
  const waiting = db
    .prepare(
      `SELECT t.job_id AS id,t.chat_id AS chatId,t.generation,j.route_group AS inGroup,t.needed
    FROM long_tasks t JOIN queue_jobs j ON j.id=t.job_id WHERE t.state='quota' AND j.state='queued' AND t.wake_at<=?`,
    )
    .all(now) as {
    id: number;
    chatId: ConnectionScope['chatId'];
    generation: number;
    inGroup: number;
    needed: number;
  }[];
  for (const row of waiting) {
    const available = readBudget(db, row, !!row.inGroup, now).total.remaining;
    if (available >= row.needed)
      db.prepare(
        "UPDATE long_tasks SET state='active',revision=revision+1,wake_at=0 WHERE job_id=?",
      ).run(row.id);
    else db.prepare('UPDATE long_tasks SET wake_at=? WHERE job_id=?').run(now + 60000, row.id);
  }
}

export function consumeLongClarification(
  db: Database,
  scope: ConnectionScope,
  messageId: number,
  now: number,
) {
  const row = db
    .prepare(
      `SELECT t.job_id FROM long_tasks t JOIN messages m ON m.id=? AND m.chat_id=t.chat_id
    WHERE t.chat_id=? AND t.generation=? AND t.author=m.user_id AND m.role='user' AND length(trim(m.text))>0
      AND t.state='input' AND t.managed=0 AND m.reply_to_message_id=t.plan_message AND t.expires_at>?
      AND (t.context_number IS NULL OR EXISTS(SELECT 1 FROM private_context_messages p WHERE p.message_id=m.id AND p.number=t.context_number))`,
    )
    .get(messageId, scope.chatId, scope.generation, now) as { job_id: number } | undefined;
  if (!row) return false;
  db.prepare(
    "UPDATE long_tasks SET state='active',revision=revision+1,wake_at=0,clarification_id=? WHERE job_id=?",
  ).run(messageId, row.job_id);
  db.prepare('INSERT OR IGNORE INTO long_task_sources(job_id,message_id) VALUES(?,?)').run(
    row.job_id,
    messageId,
  );
  return true;
}
