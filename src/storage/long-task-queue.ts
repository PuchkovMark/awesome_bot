import { exitWork } from './token-work';
import { privateNumber } from './private-context-scope';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import type { TaskState } from '../core/agent-loop/long-task';
import { readBudget } from './token-budget-read';

export const editableTaskStates: readonly TaskState[] = [
  'active',
  'input',
  'ready',
  'quota',
  'blocked',
];

// Готовый прямой ответ в файле имеет те же границы отправки, что и итог
// плана. Это не заказ преобразования, пересказ или произвольное вложение.
export const preparedAuthorFile = `d.fingerprint LIKE 'answer:%' AND d.source_id=j.message_id
 AND d.result_text IS NOT NULL AND NOT EXISTS(SELECT 1 FROM recap_requests WHERE job_id=j.id)
 AND EXISTS(SELECT 1 FROM document_request_notes n WHERE n.job_id=j.id AND n.fingerprint='prepared-answer')`;

// Область автора и исходная просьба проверяются даже при уточнении периода.
export const visibleAuthorRecap = `EXISTS(
 SELECT 1 FROM recap_requests rr JOIN context_visible_messages origin ON origin.id=rr.root_id
 WHERE rr.job_id=j.id AND origin.chat_id=j.chat_id AND origin.user_id=m.user_id
 AND origin.role='user' AND origin.purpose='conversation')`;

export const recapDispatchStarted = `EXISTS(
 SELECT 1 FROM recap_request_parts target WHERE target.job_id=j.id
 AND (target.attempted_at IS NOT NULL OR target.receipt IS NOT NULL))`;

// Адресованный ход автора получает короткую проверку даже при занятой
// беседе. Право что-либо изменить проверяется отдельно по живым источникам.
export function holdAuthorWork(db: Database, scope: ConnectionScope, reply: number, now: number) {
  db.prepare(
    `INSERT OR IGNORE INTO author_work_checks(reply_job,job_id)
 SELECT r.id,j.id FROM queue_jobs r JOIN messages a ON a.id=r.message_id
 JOIN queue_jobs j ON j.chat_id=r.chat_id AND j.generation=r.generation AND j.id<r.id
 JOIN context_visible_messages m ON m.id=j.message_id AND m.user_id=a.user_id
 LEFT JOIN long_tasks t ON t.job_id=j.id
 LEFT JOIN document_requests d ON d.job_id=j.id
 WHERE r.id=? AND r.chat_id=? AND r.generation=? AND a.role='user' AND a.purpose='conversation'
   AND j.route_kind IS NOT NULL AND j.route_kind<>'initiative'
   AND (j.state IN ('running','queued') OR (j.state='terminal' AND j.outcome='completed' AND (t.state='ready' OR (t.job_id IS NULL AND (${preparedAuthorFile} OR ${visibleAuthorRecap})))))
   AND ((t.job_id IS NOT NULL AND t.expires_at>? AND t.context_number IS ?)
     OR (t.job_id IS NULL AND ((d.job_id IS NULL AND (j.state='running' OR j.expires_at>?)) OR (d.expires_at>? AND ${preparedAuthorFile}))
       AND NOT EXISTS(SELECT 1 FROM image_generation_requests WHERE job_id=j.id)
       AND NOT EXISTS(SELECT 1 FROM recap_requests WHERE job_id=j.id))
     OR (t.job_id IS NULL AND ${visibleAuthorRecap}))
   AND NOT EXISTS(SELECT 1 FROM author_work_checks c WHERE c.reply_job=j.id)
   AND (a.reply_to_message_id IS NULL OR a.reply_to_message_id IN (m.platform_message_id,t.plan_message)
     OR EXISTS(SELECT 1 FROM context_visible_messages b JOIN context_visible_messages p
       ON p.chat_id=b.chat_id AND p.platform_message_id=b.reply_to_message_id
       JOIN author_work_links l ON l.message_id=p.id AND l.job_id=j.id
       WHERE b.chat_id=r.chat_id AND b.platform_message_id=a.reply_to_message_id AND b.role='assistant' AND p.user_id=a.user_id))`,
  ).run(reply, scope.chatId, scope.generation, now, privateNumber(db, scope), now, now);
  const held = db
    .prepare(
      `UPDATE queue_jobs SET state='queued',owner=NULL,outcome=NULL,author_revision=author_revision+1
    WHERE id IN (SELECT job_id FROM author_work_checks WHERE reply_job=?) AND state='terminal' AND outcome='completed'
      AND EXISTS (SELECT 1 FROM document_requests d WHERE d.job_id=queue_jobs.id AND d.attempted_at IS NULL AND d.receipt IS NULL)
    RETURNING id`,
    )
    .pluck()
    .all(reply) as number[];
  for (const id of held) {
    db.prepare('UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id=?').run(id);
    // Только снятый с выдачи готовый ответ можно продолжить без новой генерации.
    const marked = db
      .prepare(
        `INSERT OR IGNORE INTO document_request_notes(job_id,fingerprint,note)
       SELECT job_id,'author-release','1' FROM document_requests WHERE job_id=? AND result_text IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM long_tasks WHERE job_id=?)`,
      )
      .run(id, id).changes;
    if (marked)
      db.prepare(
        'UPDATE queue_jobs SET expires_at=(SELECT expires_at FROM document_requests WHERE job_id=?) WHERE id=?',
      ).run(id, id);
  }
}

// Связь создаётся только при принятии адресованной просьбы в очередь. До её
// разбора следующий ход исходной работы уступает место ответу автора.
export function linkTaskReply(db: Database, scope: ConnectionScope, replyJob: number, now: number) {
  const held = db
    .prepare(
      `INSERT OR IGNORE INTO long_task_edits(reply_job,job_id)
 SELECT r.id,t.job_id FROM queue_jobs r JOIN messages x ON x.id=r.message_id AND x.chat_id=r.chat_id
 JOIN long_tasks t ON t.chat_id=r.chat_id AND t.generation=r.generation AND t.author=x.user_id
 JOIN queue_jobs j ON j.id=t.job_id JOIN messages m ON m.id=j.message_id AND m.chat_id=t.chat_id
 WHERE r.id=? AND r.chat_id=? AND r.generation=? AND x.role='user' AND x.purpose='conversation'
 AND t.managed=1 AND t.plan_message IS NOT NULL AND x.reply_to_message_id IN(t.plan_message,m.platform_message_id)
 AND t.state IN (${editableTaskStates.map(() => '?').join(',')}) AND t.expires_at>?
 AND t.context_number IS ? AND (
   (j.state IN ('queued','running') AND t.retry=0 AND NOT EXISTS (SELECT 1 FROM document_requests WHERE job_id=t.job_id))
   OR (t.state='ready' AND (j.state IN ('queued','running') OR (j.state='terminal' AND j.outcome='completed'))
     AND t.completed=(SELECT count(*) FROM long_task_sections WHERE job_id=t.job_id AND revision>0)
     AND ((t.retry=0 AND json_extract(t.plan,'$.format') IN ('txt','pdf')
           AND NOT EXISTS (SELECT 1 FROM document_requests WHERE job_id=t.job_id))
       OR EXISTS (SELECT 1 FROM document_requests d WHERE d.job_id=t.job_id AND d.source_id=j.message_id
        AND d.fingerprint LIKE 'answer:%' AND d.attempted_at IS NULL AND d.receipt IS NULL))))
 LIMIT 1 RETURNING job_id`,
    )
    .pluck()
    .get(
      replyJob,
      scope.chatId,
      scope.generation,
      ...editableTaskStates,
      now,
      privateNumber(db, scope),
    ) as number | undefined;
  // Пока VK загружает вложение, очередь уже отметила ход завершённым.
  // Отзываем допуск к публикации в той же транзакции, что и привязку ответа.
  if (
    held &&
    db
      .prepare(
        "UPDATE queue_jobs SET state='queued',owner=NULL,outcome=NULL,author_revision=author_revision+1 WHERE id=? AND state='terminal' AND outcome='completed'",
      )
      .run(held).changes
  )
    db.prepare('UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id=?').run(held);
}

// Только решение автора отзывает текущий ход. Квитанции старой редакции
// по-прежнему закрывают резервы токенов, но не вызовы новой редакции.
// При обычном сбое оставляем защиту от повтора неизвестного вызова.
export function interruptAuthorStage(db: Database, id: number, reply?: number) {
  const revoked = db
    .prepare(
      `UPDATE queue_jobs SET state='queued',owner=NULL,author_revision=author_revision+1
     WHERE id=? AND state='running' AND (? IS NULL OR EXISTS(
       SELECT 1 FROM author_work_checks c WHERE c.job_id=queue_jobs.id AND c.reply_job=?))`,
    )
    .run(id, reply ?? null, reply ?? null);
  if (revoked.changes) db.prepare('UPDATE long_tasks SET pending_calls=0 WHERE job_id=?').run(id);
}

export function discardAuthorWork(db: Database, id: number, now: number) {
  db.prepare(
    `UPDATE response_traces SET finished_at=max(started_at,?),outcome='interrupted',
       payload=json_set(payload,'$.resultKind','interrupted','$.publication',
        json_object('rowId','silent_outcome','tableVersion',1,'reaction','silence','status','suppressed','reason','guard'))
       WHERE job_id=? AND finished_at IS NULL`,
  ).run(now, id);
  db.prepare(
    "UPDATE queue_jobs SET state='terminal',owner=NULL,outcome='interrupted',final_budget=0 WHERE id=? AND state<>'terminal'",
  ).run(id);
  // Завершённую задачу до первой попытки отправки ещё можно отозвать.
  db.prepare(
    `UPDATE queue_jobs SET outcome='interrupted',state='terminal',owner=NULL,final_budget=0
    WHERE id=? AND state='terminal' AND outcome='completed'
      AND EXISTS(SELECT 1 FROM recap_requests WHERE job_id=queue_jobs.id)
      AND NOT EXISTS(SELECT 1 FROM recap_request_parts WHERE job_id=queue_jobs.id AND (attempted_at IS NOT NULL OR receipt IS NOT NULL))`,
  ).run(id);
  exitWork(db, id, 'interrupted', now);
  db.prepare('DELETE FROM long_tasks WHERE job_id=?').run(id);
}

export function expireAuthorPauses(db: Database, now: number) {
  const ids = db
    .prepare('SELECT job_id FROM author_work_pauses WHERE until_at<=?')
    .pluck()
    .all(now) as number[];
  for (const id of ids) discardAuthorWork(db, id, now);
}

export function maintainLongTasks(db: Database, now: number) {
  expireAuthorPauses(db, now);
  // Триггер удаления завершит задание очереди. Закрываем его открытую
  // диагностику в той же транзакции, пока известна связь с работой.
  db.prepare(
    `UPDATE response_traces SET finished_at=max(started_at,?),outcome='interrupted'
    WHERE finished_at IS NULL AND job_id IN (
      SELECT t.job_id FROM long_tasks t JOIN queue_jobs j ON j.id=t.job_id
      WHERE t.expires_at<=? AND j.state='queued')`,
  ).run(now, now);
  db.prepare('DELETE FROM long_tasks WHERE expires_at<=?').run(now);
  const waiting = db
    .prepare(
      `SELECT t.job_id AS id,t.chat_id AS chatId,t.generation,j.route_group AS inGroup,t.needed
    FROM long_tasks t JOIN queue_jobs j ON j.id=t.job_id WHERE t.state='quota' AND j.state='queued' AND t.wake_at<=?
      AND t.pending_calls=0 AND NOT EXISTS(SELECT 1 FROM author_work_pauses WHERE job_id=t.job_id) AND NOT EXISTS(SELECT 1 FROM long_task_edits WHERE job_id=t.job_id)`,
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
        `UPDATE long_tasks SET state=CASE WHEN question IS NULL THEN 'active' ELSE 'input' END,
         revision=revision+1,wake_at=0 WHERE job_id=?`,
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
    JOIN queue_jobs j ON j.id=t.job_id JOIN messages original ON original.id=j.message_id AND original.chat_id=t.chat_id
    WHERE t.chat_id=? AND t.generation=? AND t.author=m.user_id AND m.role='user' AND length(trim(m.text))>0
      AND t.state='input' AND t.managed=0 AND t.plan_message IS NOT NULL
      AND m.reply_to_message_id IN(t.plan_message,original.platform_message_id) AND t.expires_at>?
      AND (t.context_number IS NULL OR EXISTS(SELECT 1 FROM private_context_messages p WHERE p.message_id=m.id AND p.number=t.context_number))`,
    )
    .get(messageId, scope.chatId, scope.generation, now) as { job_id: number } | undefined;
  if (!row) return false;
  db.prepare(
    "UPDATE long_tasks SET state='active',question=NULL,revision=revision+1,wake_at=0,clarification_id=? WHERE job_id=?",
  ).run(messageId, row.job_id);
  db.prepare('INSERT OR IGNORE INTO long_task_sources(job_id,message_id) VALUES(?,?)').run(
    row.job_id,
    messageId,
  );
  return true;
}
