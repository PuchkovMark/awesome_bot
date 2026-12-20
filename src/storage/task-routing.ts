import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts';
import type { TaskRoute } from '../core/agent-loop/task-choice';
import { lifetimeMs, validPlan } from '../core/agent-loop/long-task';
import { lifecycleBackend } from './lifecycle-store';
import { longTaskStore } from './long-task-store';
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
      return tx(
        (db) =>
          !!db
            .prepare(
              `INSERT OR IGNORE INTO task_choices(job_id,decision,started_at,decided_at)
    SELECT id,?,?,? FROM queue_jobs WHERE id IN (${own})`,
            )
            .run(JSON.stringify(route), start, Date.now(), ...key).changes,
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
          row.pendingCalls ||
          row.retry ||
          !['ready', 'active', 'input'].includes(row.state)
        )
          return false;
        const messageId = db
          .prepare(
            `SELECT j.message_id FROM queue_jobs j JOIN messages m ON m.id=j.message_id AND m.chat_id=j.chat_id
       WHERE j.id=? AND j.chat_id=? AND j.generation=? AND m.role='user' AND m.user_id=? AND m.reply_to_message_id IN (?,?)`,
          )
          .pluck()
          .get(...key, row.author, row.source, row.message) as number | undefined;
        if (!messageId || !historySourcesVisible(db, scope.chatId, [messageId], now)) return false;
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
          db.prepare(
            `UPDATE long_tasks SET plan=?,clarification_id=?,state='active',completed=(SELECT count(*) FROM long_task_sections WHERE job_id=? AND revision>0),
          revision=revision+1, paused_at=NULL,wake_at=0,question=NULL,expires_at=?,stage_started=? WHERE job_id=?`,
          ).run(JSON.stringify(plan), messageId, id, now + lifetimeMs, now, id);
          db.prepare(
            `INSERT INTO long_task_sources(job_id,message_id,amendment) VALUES(?,?,1)
            ON CONFLICT(job_id,message_id) DO UPDATE SET amendment=1`,
          ).run(id, messageId);
        } else if (!route || route.mode === 'clarify') {
          const question = route?.question ?? 'Уточни, что изменить в этой работе.';
          db.prepare(
            `UPDATE long_tasks SET state='input',question=?,revision=revision+1,paused_at=coalesce(paused_at,?),
         expires_at=coalesce(paused_at,?)+? WHERE job_id=?`,
          ).run(question, now, now, lifetimeMs, id);
        }
        db.prepare('DELETE FROM long_task_edits WHERE reply_job=?').run(jobId);
        return true;
      });
    },
  };
}
