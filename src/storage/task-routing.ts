import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts';
import type { TaskRoute } from '../core/agent-loop/task-choice';
import { lifetimeMs, validPlan } from '../core/agent-loop/long-task';
import { lifecycleBackend } from './lifecycle-store';
import { longTaskStore } from './long-task-store';
import { editableTaskStates, interruptAuthorStage } from './long-task-queue';
import { historySourcesVisible } from './history-retention-store';

export function taskRouting(storage: object, scope: ConnectionScope, jobId: number) {
  const tx = <T>(fn: (db: Database) => T) => lifecycleBackend(storage).transaction(scope, fn);
  const key = [jobId, scope.chatId, scope.generation] as const;
  const own = `SELECT id FROM queue_jobs WHERE id=? AND chat_id=? AND generation=? AND state='running'`;
  const target = (db: Database) =>
    db
      .prepare('SELECT job_id FROM long_task_edits WHERE reply_job IN (' + own + ')')
      .pluck()
      .get(...key) as number | undefined;
  return {
    held: () =>
      tx((db) =>
        Boolean(
          db.prepare('SELECT 1 FROM long_task_edits WHERE job_id IN (' + own + ')').get(...key),
        ),
      ),
    // Разбор срочен, само новое поручение выполняется в обычной очереди.
    // Решение хранится в task_choices и второй раз не оплачивается.
    releaseCheck(defer: boolean) {
      return tx((db) => {
        if (!db.prepare(own).get(...key)) return false;
        db.prepare('DELETE FROM author_work_checks WHERE reply_job=?').run(jobId);
        db.prepare('DELETE FROM long_task_edits WHERE reply_job=?').run(jobId);
        if (!defer) return false;
        return (
          db
            .prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id IN (" + own + ')')
            .run(...key).changes === 1
        );
      });
    },
    edit() {
      const id = tx(target);
      if (!id) return;
      const row = longTaskStore(storage, scope, id).read();
      return row && { id, row };
    },
    read: () =>
      tx((db) => {
        const value = db
          .prepare('SELECT decision FROM task_choices WHERE job_id IN (' + own + ')')
          .pluck()
          .get(...key);
        return typeof value === 'string' ? (JSON.parse(value) as TaskRoute) : undefined;
      }),
    remember(route: TaskRoute, start: number) {
      if (route.mode !== 'direct' && route.mode !== 'package') return false;
      return tx((db) => {
        const saved = db
          .prepare(
            `INSERT OR IGNORE INTO task_choices(job_id,decision,started_at,decided_at)
    SELECT id,?,?,? FROM queue_jobs WHERE id IN (${own})`,
          )
          .run(JSON.stringify(route), start, Date.now(), ...key).changes;
        if (saved && route.mode === 'direct')
          db.prepare(
            'UPDATE token_work_reports SET direct=1 WHERE job_id=? AND chat_id=? AND generation=?',
          ).run(...key);
        return !!saved;
      });
    },
    bind(id: number) {
      return tx(
        (db) =>
          db
            .prepare(
              `INSERT OR IGNORE INTO long_task_edits(reply_job,job_id)
        SELECT c.reply_job,c.job_id FROM author_work_checks c JOIN long_tasks t ON t.job_id=c.job_id
        WHERE c.reply_job IN (${own}) AND c.job_id=? AND
          (SELECT count(*) FROM author_work_checks WHERE reply_job=c.reply_job)=1`,
            )
            .run(...key, id).changes === 1,
      );
    },
    resolve(id: number, revision: number, route: TaskRoute | undefined, now = Date.now()) {
      return tx((db) => {
        if (target(db) !== id) return false;
        const row = longTaskStore(storage, scope, id).read(now);
        if (
          !row ||
          row.revision !== revision ||
          row.pending !== null ||
          (row.pendingCalls && row.state !== 'active') ||
          (row.retry && row.state !== 'ready') ||
          !editableTaskStates.includes(row.state)
        )
          return false;
        const messageId = db
          .prepare(
            `SELECT j.message_id FROM queue_jobs j JOIN messages m ON m.id=j.message_id AND m.chat_id=j.chat_id
       WHERE j.id=? AND j.chat_id=? AND j.generation=? AND m.role='user' AND m.user_id=? AND (m.reply_to_message_id IN (?,?) OR
        EXISTS(SELECT 1 FROM author_work_checks c WHERE c.reply_job=j.id AND c.job_id=?
          AND (SELECT count(*) FROM author_work_checks WHERE reply_job=j.id)=1))`,
          )
          .pluck()
          .get(...key, row.author, row.source, row.message, id) as number | undefined;
        if (!messageId || !historySourcesVisible(db, scope.chatId, [messageId], now)) return false;
        // Чтение статуса и независимые просьбы не меняют подготовленный файл.
        // Обновление и уточнение снимают его с выдачи до пересчёта разделов.
        const discardFile = () => {
          const file = db.prepare('SELECT 1 FROM document_requests WHERE job_id=?').get(id);
          if (!file) return !row.retry;
          return (
            row.state === 'ready' &&
            row.sections.length === row.completed &&
            db
              .prepare(
                `DELETE FROM document_requests WHERE job_id=? AND source_id=? AND fingerprint LIKE 'answer:%'
              AND attempted_at IS NULL AND receipt IS NULL`,
              )
              .run(id, row.sourceId).changes === 1
          );
        };
        if (route?.mode === 'update') {
          const plan = {
            ...row.plan,
            title: route.plan.title,
            stages: route.plan.stages,
            ...(route.plan.finalOnly !== undefined && { finalOnly: route.plan.finalOnly }),
          };
          if (
            !validPlan(plan, row.plan.stages.length) ||
            plan.stages.length !== row.plan.stages.length
          )
            return false;
          if (!discardFile()) return false;
          // При смене режима рабочие записи нельзя опубликовать под видом готовых разделов.
          const changedMode = Boolean(plan.finalOnly) !== Boolean(row.plan.finalOnly);
          const redo = new Set(changedMode ? plan.stages.map((_, i) => i + 1) : route.redo);
          if (plan.finalOnly) redo.add(plan.stages.length);
          // Нулевая версия хранит только заготовку для пересчёта. В выдачу она не входит.
          for (const n of redo)
            db.prepare('UPDATE long_task_sections SET revision=0 WHERE job_id=? AND ordinal=?').run(
              id,
              n - 1,
            );
          // Новые условия не устраняют причину паузы и не продлевают срок хранения.
          if (!route.hold) db.prepare('DELETE FROM author_work_pauses WHERE job_id=?').run(id);
          const paused = row.state === 'quota' || row.state === 'blocked';
          db.prepare(
            `UPDATE long_tasks SET plan=?,release_parts=NULL,clarification_id=?,state=?,completed=(SELECT count(*) FROM long_task_sections WHERE job_id=? AND revision>0),
          revision=revision+1,retry=0,paused_at=?,wake_at=0,question=NULL,expires_at=coalesce(upload_deadline,?),stage_started=? WHERE job_id=?`,
          ).run(
            JSON.stringify(plan),
            messageId,
            paused ? row.state : 'active',
            id,
            paused ? row.pausedAt : null,
            paused ? row.expires : now + lifetimeMs,
            now,
            id,
          );
          db.prepare(
            `INSERT INTO long_task_sources(job_id,message_id,amendment) VALUES(?,?,1)
            ON CONFLICT(job_id,message_id) DO UPDATE SET amendment=1`,
          ).run(id, messageId);
        } else if (!route || route.mode === 'clarify') {
          if (!discardFile()) return false;
          const question = route?.question ?? 'Уточни, что изменить в этой работе.';
          db.prepare(
            `UPDATE long_tasks SET state=CASE WHEN state IN ('blocked','quota') THEN state ELSE 'input' END,
         question=?,revision=revision+1,retry=0,paused_at=coalesce(paused_at,?),
         expires_at=coalesce(upload_deadline,coalesce(paused_at,?)+?) WHERE job_id=?`,
          ).run(question, now, now, lifetimeMs, id);
        }
        if (!route || route.mode === 'clarify' || route.mode === 'update')
          interruptAuthorStage(db, id, jobId);
        db.prepare('DELETE FROM long_task_edits WHERE reply_job=?').run(jobId);
        return true;
      });
    },
  };
}
