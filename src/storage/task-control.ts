import type { ConnectionScope, PlatformMessageId, UserId } from '../contracts';
import { lifecycleBackend } from './lifecycle-store';
import { longTaskStore, taskProgress, type LongTask } from './long-task-store';
import { readBudget } from './token-budget-read';

export type TaskControlResult = { text: string; jobId?: number; cancelled?: LongTask };
export function controlTask(
  storage: object,
  scope: ConnectionScope,
  author: UserId,
  reply: PlatformMessageId | undefined,
  stop: boolean,
  now = Date.now(),
  replyJob?: number,
): TaskControlResult {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    let jobId = 0;
    const state = taskProgress(storage, scope, author, reply, now, 'control', (id) => {
      jobId = id;
    });
    if (!state || !jobId) return { text: 'В этом разговоре нет подходящей работы.' };
    if (state === 'multiple')
      return {
        text: 'У тебя несколько работ. Ответь на нужный план или свою исходную просьбу.',
      };
    const job = db
      .prepare(
        `SELECT j.state,j.route_group AS inGroup,t.needed,
   EXISTS(SELECT 1 FROM document_requests WHERE job_id=j.id AND (attempted_at IS NOT NULL OR receipt IS NOT NULL)) AS sent
   FROM queue_jobs j LEFT JOIN long_tasks t ON t.job_id=j.id WHERE j.id=? AND j.chat_id=? AND j.generation=?`,
      )
      .get(jobId, scope.chatId, scope.generation) as
      { state: string; inGroup: number; needed: number; sent: number } | undefined;
    if (!job || job.state === 'terminal' || job.sent)
      return { text: 'Передача уже началась. Сначала проверю её результат.' };
    const task = longTaskStore(storage, scope, jobId).read(now);
    if (task?.state === 'unknown' || (task?.pending !== null && task?.pending !== undefined))
      return { text: 'Проверяю отправку. Повторно ничего не запускаю.' };
    if (stop) {
      if (!task) {
        if (
          db
            .prepare(
              `SELECT 1 FROM task_choices WHERE job_id=? UNION ALL SELECT 1 FROM document_requests WHERE job_id=?
       UNION ALL SELECT 1 FROM image_generation_requests WHERE job_id=? UNION ALL SELECT 1 FROM long_tasks WHERE job_id=?`,
            )
            .get(jobId, jobId, jobId, jobId)
        )
          return { text: 'У этой просьбы нет доступного плана для остановки.' };
        if (job.state === 'queued')
          db.prepare(
            "UPDATE queue_jobs SET state='terminal',outcome='interrupted',owner=NULL WHERE id=?",
          ).run(jobId);
      } else db.prepare('DELETE FROM long_tasks WHERE job_id=?').run(jobId);
      if (job.state === 'queued')
        db.prepare(
          "UPDATE response_traces SET finished_at=max(started_at,?),outcome='interrupted' WHERE job_id=? AND finished_at IS NULL",
        ).run(now, jobId);
      return {
        text: 'Работа отменена. Черновики удалены.',
        jobId,
        ...(task && { cancelled: task }),
      };
    }
    if (!task || task.state === 'active')
      return { text: 'Работа уже выполняется или ждёт очереди.' };
    if (task.state === 'input' || task.question)
      return { text: 'Сначала ответь на уточнение. Спроси, какие данные нужны.' };
    if (task.state === 'ready')
      return { text: 'Результат готов. Его отправкой уже занимается очередь.' };
    if (
      db
        .prepare('SELECT 1 FROM long_task_edits WHERE job_id=? AND reply_job IS NOT ?')
        .get(jobId, replyJob ?? null)
    )
      return { text: 'Сначала проверю твой ответ на план.' };
    if (task.pendingCalls || job.state !== 'queued')
      return { text: 'Сначала нужно подтвердить завершение предыдущего действия.' };
    if (readBudget(db, scope, !!job.inGroup, now).total.remaining < job.needed)
      return { text: 'Квоты пока недостаточно. Срок паузы остался прежним.' };
    if (
      !db
        .prepare(
          `UPDATE long_tasks SET state='active',wake_at=0,revision=revision+1,stage_started=?
    WHERE job_id=? AND revision=? AND state IN ('blocked','quota') AND expires_at>? AND pending_calls=0`,
        )
        .run(now, jobId, task.revision, now).changes
    )
      return { text: 'Эту работу уже нельзя продолжить.' };
    return { text: 'Продолжаю с сохранённого этапа.', jobId };
  });
}
