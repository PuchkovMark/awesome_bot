import { workInterval, type IntervalKind } from './token-work';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, PlatformMessageId, UserId } from '../contracts';
import {
  lifetimeMs,
  nextTaskSection,
  validPlan,
  shortLabel,
  type LongPlan,
  type TaskState,
  type TaskSnapshot,
} from '../core/agent-loop/long-task';
import { lifecycleBackend } from './lifecycle-store';
import { historySourcesVisible } from './history-retention-store';
import { privateNumber } from './private-context-scope';
import {
  startResponse,
  finishResponse,
  responseSlotAvailable,
  responseAlreadyStarted,
} from './response-rate-store';
import type { ActionResult } from '../contracts/actions';

// Смещения от первого отказа. Пропущенные при простое попытки не догоняем.
const uploadOffsets = [5, 60, 300, 1800, 7200, 21600, 43200, 82800].map(
  (seconds) => seconds * 1000,
);

export interface LongTask extends TaskSnapshot {
  managed: number;
  source: PlatformMessageId;
  sourceId: number;
  author: UserId;
  message: PlatformMessageId | null;
  version: number;
  shown: number;
  fixed: number;
  pending: number | null;
  operation: string | null;
  turns: number;
  pendingCalls: number;
  branchMask: number;
  helperBonus: number;
  retry: number;
  pausedAt: number | null;
  uploadDeadline: number | null;
}
type Row = Omit<LongTask, 'plan' | 'sources' | 'sections'> & {
  plan: string;
  release: string | null;
  heldByAuthor: number;
  contextNumber: number | null;
};

interface PlanProgress {
  state: TaskState;
  completed: number;
  total: number;
  delayed: number;
  question?: string;
}
export type TaskProgress =
  PlanProgress | 'queued' | 'running' | 'publishing' | 'unconfirmed' | 'multiple';

// Промежуточный ответ своему автору разрешает только просмотр статуса.
// Номер плана и исходная просьба сохраняют точную привязку.
function progressTarget(
  db: Database,
  scope: ConnectionScope,
  author: UserId,
  reply: PlatformMessageId,
  now: number,
) {
  const link = db
    .prepare(
      `SELECT a.id AS answer,q.id AS question,
      CASE WHEN EXISTS(SELECT 1 FROM long_tasks WHERE job_id=j.id)
        THEN q.platform_message_id END AS original
    FROM context_visible_messages a JOIN context_visible_messages q
    ON a.chat_id=q.chat_id AND a.reply_to_message_id=q.platform_message_id
    JOIN queue_jobs j ON j.message_id=q.id AND j.chat_id=q.chat_id AND j.generation=?
    WHERE a.chat_id=? AND a.platform_message_id=? AND a.role='assistant'
      AND q.role='user' AND q.user_id=? AND q.purpose='conversation'
      AND NOT EXISTS(SELECT 1 FROM long_tasks t WHERE t.chat_id=a.chat_id
        AND t.plan_message=a.platform_message_id)`,
    )
    .get(scope.generation, scope.chatId, reply, author) as
    { answer: number; question: number; original: PlatformMessageId | null } | undefined;
  return link && historySourcesVisible(db, scope.chatId, [link.answer, link.question], now)
    ? (link.original ?? undefined)
    : reply;
}

// Сам вопрос доступен автору и при неудачной правке плана. Источники,
// активный контекст и принадлежность проверяем до возврата статуса.
export function taskProgress(
  storage: object,
  scope: ConnectionScope,
  author: UserId,
  reply?: PlatformMessageId | undefined,
  now = Date.now(),
  view: 'command' | 'published' | 'control' = 'command',
  observe?: (id: number, received: number, stage: number | null) => void,
): TaskProgress | undefined {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const target =
      view === 'published' && reply ? progressTarget(db, scope, author, reply, now) : reply;
    let selected: TaskProgress | undefined;
    let stopped: TaskProgress | undefined;
    // Срок очереди ограничивает ожидание старта. Уже начатый вызов модели
    // может длиться дольше. В подсказку самой модели её запрос не включаем.
    if (view !== 'published') {
      const requests = db
        .prepare(
          `SELECT j.id,j.received_at AS received,j.state,j.message_id AS source
          FROM queue_jobs j JOIN messages m ON m.id=j.message_id AND m.chat_id=j.chat_id
          WHERE j.chat_id=? AND j.generation=? AND j.state IN ('queued','running')
            AND (j.state='running' OR j.expires_at>?) AND j.route_kind IS NOT NULL
            AND m.user_id=? AND m.role='user' AND m.purpose='conversation'
            AND (? IS NULL OR m.platform_message_id=?)
            AND NOT EXISTS(SELECT 1 FROM long_tasks t WHERE t.job_id=j.id)`,
        )
        .all(scope.chatId, scope.generation, now, author, reply ?? null, reply ?? null) as {
        id: number;
        received: number;
        state: 'running' | 'queued';
        source: number;
      }[];
      for (const request of requests) {
        if (!historySourcesVisible(db, scope.chatId, [request.source], now)) continue;
        if (selected) return 'multiple';
        observe?.(request.id, request.received, null);
        selected = request.state;
      }
    }
    const rows = db
      .prepare(
        `SELECT t.job_id AS id,j.received_at AS received,t.stage_started AS stage,j.message_id AS source,t.state,t.completed,t.plan_message IS NOT NULL AS published,t.retry,
      CASE WHEN ?<>'control' AND t.state IN ('input','blocked','quota') THEN t.question END AS question,
      json_array_length(t.plan,'$.stages') AS total,t.paused_at IS NOT NULL AND t.retry>0 AS delayed
      FROM long_tasks t JOIN queue_jobs j ON j.id=t.job_id AND j.chat_id=t.chat_id AND j.generation=t.generation
      JOIN messages m ON m.chat_id=t.chat_id AND m.id=j.message_id AND m.user_id=t.author
      WHERE t.chat_id=? AND t.generation=? AND t.author=? AND t.context_number IS ?
        AND t.expires_at>? AND (t.plan_message IS NOT NULL OR ?<>'published')
        AND (? IS NULL OR t.plan_message=? OR m.platform_message_id=?)`,
      )
      .all(
        view,
        scope.chatId,
        scope.generation,
        author,
        privateNumber(db, scope),
        now,
        view,
        target ?? null,
        target ?? null,
        target ?? null,
      ) as (PlanProgress & {
      id: number;
      received: number;
      stage: number | null;
      source: number;
      published: number;
      retry: number;
    })[];
    for (const row of rows) {
      const ids = db
        .prepare('SELECT message_id FROM long_task_sources WHERE job_id=?')
        .pluck()
        .all(row.id) as number[];
      if (!ids.includes(row.source) || !historySourcesVisible(db, scope.chatId, ids, now)) continue;
      const { state, completed, total, delayed } = row;
      const progress = row.published
        ? { state, completed, total, delayed, ...(row.question && { question: row.question }) }
        : state !== 'active' || row.retry
          ? 'unconfirmed'
          : 'publishing';
      if (state === 'blocked' && view === 'command') {
        if (!selected) observe?.(row.id, row.received, row.stage);
        stopped = stopped ? 'multiple' : progress;
        continue;
      }
      if (selected) return 'multiple';
      observe?.(row.id, row.received, row.stage);
      selected = progress;
    }
    return selected ?? stopped;
  });
}

export function reserveProgressReply(
  storage: object,
  scope: ConnectionScope,
  messageId: PlatformMessageId,
  limit: number,
  now = Date.now(),
) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const key = 'task-status:' + messageId;
    if (responseAlreadyStarted(db, scope, key) || !responseSlotAvailable(db, scope, limit, now))
      return false;
    // У служебного ответа нет отдельной квитанции. Учитываем попытку один раз.
    startResponse(db, scope, key, now);
    finishResponse(db, scope, key, 'unknown');
    return true;
  });
}
export function longTaskStore(storage: object, scope: ConnectionScope, jobId: number) {
  const tx = <T>(fn: (db: Database) => T) => lifecycleBackend(storage).transaction(scope, fn);
  function load(db: Database, now: number): LongTask | undefined {
    const row = db
      .prepare(
        `SELECT t.managed,t.release_parts AS release,EXISTS(SELECT 1 FROM author_work_pauses WHERE job_id=t.job_id) AS heldByAuthor,t.plan,t.revision,t.state,t.completed,t.question,t.branch_mask AS branchMask,t.helper_bonus AS helperBonus,t.steps,t.attempts,
      t.allowed_steps AS allowed,t.expires_at AS expires,t.author,t.plan_message AS message,t.turns,
      t.plan_version AS version,t.shown_revision AS shown,t.static AS fixed,t.pending_revision AS pending,
      t.operation_key AS operation,t.pending_calls AS pendingCalls,t.retry,t.paused_at AS pausedAt,t.upload_deadline AS uploadDeadline,t.context_number AS contextNumber,
      m.platform_message_id AS source,m.id AS sourceId,c.text AS clarification
      FROM long_tasks t JOIN queue_jobs j ON j.id=t.job_id JOIN messages m ON m.id=j.message_id
      LEFT JOIN messages c ON c.id=t.clarification_id
      WHERE t.job_id=? AND t.chat_id=? AND t.generation=? AND t.expires_at>? AND t.author=m.user_id`,
      )
      .get(jobId, scope.chatId, scope.generation, now) as Row | undefined;
    if (!row || row.contextNumber !== privateNumber(db, scope)) return;
    const sources = db
      .prepare('SELECT message_id FROM long_task_sources WHERE job_id=?')
      .pluck()
      .all(jobId) as number[];
    if (!sources.includes(row.sourceId) || !historySourcesVisible(db, scope.chatId, sources, now))
      return;
    const parts = db
      .prepare(
        'SELECT ordinal,body FROM long_task_sections WHERE job_id=? AND revision>0 ORDER BY ordinal',
      )
      .all(jobId) as { ordinal: number; body: string }[];
    const sections: string[] = [];
    for (const part of parts) {
      while (sections.length < part.ordinal) sections.push('');
      sections.push(part.body);
    }
    // У прежних отложенных выдач остался только файл. Доставить его можно, изменить нельзя.
    if (
      parts.length !== row.completed &&
      !(row.state === 'ready' && row.pausedAt !== null && !sections.length)
    )
      return;
    // Изменение времени и следующая за ним правка места действуют одновременно.
    // Отмечаем только принятые уточнения автора, без копирования текста сообщений.
    const clarification =
      row.managed && row.clarification
        ? db
            .prepare(
              `SELECT m.text FROM long_task_sources s JOIN messages m ON m.id=s.message_id
        WHERE s.job_id=? AND s.amendment=1 AND m.chat_id=? AND m.user_id=? AND m.role='user'
        ORDER BY s.message_id`,
            )
            .pluck()
            .all(jobId, scope.chatId, row.author)
            .join('\n')
        : row.clarification;
    const previousSection =
      row.clarification === null
        ? undefined
        : (db
            .prepare(
              'SELECT body FROM long_task_sections WHERE job_id=? AND ordinal=? AND revision=0',
            )
            .pluck()
            .get(jobId, nextTaskSection({ sections, completed: row.completed })) as
            string | undefined);
    return {
      ...row,
      ...(row.heldByAuthor && { authorPaused: true }),
      clarification,
      plan: JSON.parse(row.plan),
      ...(row.release && { releaseParts: JSON.parse(row.release) as number[] }),
      sources,
      sections,
      ...(previousSection && { previousSection }),
    };
  }
  function link(db: Database, ids: readonly number[]) {
    const add = db.prepare(
      'INSERT OR IGNORE INTO long_task_sources(job_id,message_id) VALUES(?,?)',
    );
    for (const id of ids) add.run(jobId, id);
  }
  const belongs = 'job_id=? AND chat_id=? AND generation=?';
  const key = [jobId, scope.chatId, scope.generation] as const;
  return {
    read: (now = Date.now()) => tx((db) => load(db, now)),
    interval(kind: IntervalKind, from: number, at = Date.now(), stage?: number) {
      try {
        tx((db) => workInterval(db, scope, jobId, kind, from, at, stage));
      } catch {
        /* Закрытие подключения не меняет уже выполненную операцию. */
      }
    },
    exists: () => tx((db) => !!db.prepare('SELECT 1 FROM long_tasks WHERE ' + belongs).get(...key)),
    create(
      plan: LongPlan,
      sources: readonly number[],
      steps: number,
      attempts: number,
      allowed: number,
      now = Date.now(),
      expandedHelpers = false,
      managed = false,
    ) {
      return tx((db) => {
        if (
          !validPlan(plan, 5) ||
          // Поле allowed_steps осталось для совместимости со схемой 116.
          // Количество сохранённых действий на допуск следующего этапа не влияет.
          !Number.isSafeInteger(allowed) ||
          allowed > 16 ||
          steps < 1 ||
          attempts < steps
        )
          return;
        const root = db
          .prepare(
            `SELECT m.id,m.user_id FROM queue_jobs j JOIN messages m ON m.id=j.message_id
          WHERE j.id=? AND j.chat_id=? AND j.generation=? AND j.state='running' AND m.role='user'`,
          )
          .get(...key) as { id: number; user_id: string } | undefined;
        if (!root) return;
        const ids = [...new Set([root.id, ...sources])];
        if (!historySourcesVisible(db, scope.chatId, ids, now)) return;
        if (
          !db
            .prepare(
              `INSERT OR IGNORE INTO long_tasks(job_id,chat_id,generation,author,context_number,plan,steps,attempts,allowed_steps,expires_at,helper_bonus,managed,stage_started)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              ...key,
              root.user_id,
              privateNumber(db, scope),
              JSON.stringify(plan),
              steps,
              attempts,
              allowed,
              now + lifetimeMs,
              expandedHelpers ? 5 : 0,
              Number(managed),
              now,
            ).changes
        )
          return;
        db.prepare(
          'UPDATE token_work_reports SET planned_at=coalesce(planned_at,?) WHERE job_id=?',
        ).run(now, jobId);
        link(db, ids);
        return load(db, now);
      });
    },
    save(
      revision: number,
      body: string,
      sources: readonly number[],
      steps: number,
      now = Date.now(),
      corrections: ReadonlyMap<number, string> = new Map(),
    ) {
      return tx((db) => {
        const row = load(db, now);
        if (
          !row ||
          row.revision !== revision ||
          row.state !== 'active' ||
          !row.message ||
          row.pendingCalls ||
          !Number.isSafeInteger(steps) ||
          steps <= 0 ||
          !body.trim() ||
          // Только финал краткого отчёта публикуется. Он может повторять рабочую запись.
          (row.sections.includes(body) &&
            !(row.plan.finalOnly && nextTaskSection(row) === row.plan.stages.length - 1)) ||
          Buffer.byteLength(body) > 4 * 1048576 ||
          !historySourcesVisible(db, scope.chatId, sources, now)
        )
          return;
        for (const [index, changed] of corrections) {
          if (
            !Number.isSafeInteger(index) ||
            !row.sections[index] ||
            !changed.trim() ||
            Buffer.byteLength(changed) > 4 * 1048576
          )
            return;
        }
        for (const [index, changed] of corrections) {
          db.prepare(
            'UPDATE long_task_sections SET body=?,revision=? WHERE job_id=? AND ordinal=?',
          ).run(changed, revision + 1, jobId, index);
        }
        link(db, sources);
        db.prepare(
          `INSERT INTO long_task_sections VALUES(?,?,?,?)
          ON CONFLICT(job_id,ordinal) DO UPDATE SET body=excluded.body,revision=excluded.revision
          WHERE long_task_sections.revision=0`,
        ).run(jobId, nextTaskSection(row), body, revision + 1);
        db.prepare(
          `INSERT INTO token_work_intervals(job_id,stage,start,end,kind) SELECT t.job_id,t.completed+1,t.stage_started,max(t.stage_started,?),'stage' FROM long_tasks t JOIN token_work_reports r USING(job_id) WHERE t.job_id=?`,
        ).run(now, jobId);
        const ready = row.completed + 1 === row.plan.stages.length;
        db.prepare(
          `UPDATE long_tasks SET completed=completed+1,revision=revision+1,steps=steps+?,
          state=?,question=NULL,paused_at=NULL,wake_at=0,expires_at=coalesce(upload_deadline,?),stage_started=? WHERE job_id=?`,
        ).run(steps, ready ? 'ready' : 'active', now + lifetimeMs, now, jobId);
        return load(db, now);
      });
    },
    pause(
      revision: number,
      reason: 'quota' | 'input' | 'blocked',
      question?: string,
      now = Date.now(),
      steps = 0,
    ) {
      return tx((db) => {
        const row = load(db, now);
        if (
          !row ||
          row.revision !== revision ||
          row.state !== 'active' ||
          (reason === 'input' && !shortLabel(question, 240))
        )
          return;
        // Последний запрос мог получить лишь остаток квоты. Оцениваем
        // следующий вызов по наибольшему резерву работы, завершение — по
        // расходу одного её вызова. Оценка сама по себе ничего не списывает.
        if (reason === 'quota')
          db.prepare(
            `UPDATE long_tasks SET needed=max(needed,coalesce((
              SELECT max(input_reserve+output_reserve)
                   + max(coalesce(input_tokens,input_reserve)+coalesce(output_tokens,output_reserve))
              FROM token_budget_attempts
              WHERE chat_id=? AND generation=? AND purpose='direct' AND attempt_key GLOB ?
            ),1)) WHERE job_id=?`,
          ).run(scope.chatId, scope.generation, 'job:' + jobId + ':*', jobId);
        db.prepare(
          `UPDATE long_tasks SET state=?,question=?,revision=revision+1,steps=steps+?,
         expires_at=coalesce(upload_deadline,coalesce(paused_at,?)+?), paused_at=coalesce(paused_at,?),wake_at=? WHERE job_id=?`,
        ).run(reason, question ?? null, steps, now, lifetimeMs, now, now + 60000, jobId);
        db.prepare(
          'UPDATE token_work_reports SET paused_at=coalesce(paused_at,?) WHERE job_id=?',
        ).run(now, jobId);
        return load(db, now);
      });
    },
    beginPlan(revision: number, id: string, limit: number, fixed: boolean, now = Date.now()) {
      return tx((db) => {
        const row = load(db, now);
        if (
          !row ||
          row.revision !== revision ||
          row.shown >= revision ||
          row.pending !== null ||
          (row.fixed && row.message)
        )
          return false;
        if (!row.message) {
          if (!responseSlotAvailable(db, scope, limit, now)) return false;
          startResponse(db, scope, id, now);
        }
        db.prepare(
          'UPDATE long_tasks SET pending_revision=?,operation_key=?,static=? WHERE job_id=?',
        ).run(revision, id, Number(fixed), jobId);
        return true;
      });
    },
    receipt(revision: number, id: string, result: ActionResult, now = Date.now()) {
      return tx((db) => {
        const row = load(db, now);
        if (!row || row.pending !== revision || row.operation !== id) return;
        if (!row.message)
          finishResponse(
            db,
            scope,
            id,
            result.status === 'confirmed'
              ? 'delivered'
              : result.status === 'unknown'
                ? 'unknown'
                : 'failed',
          );
        if (
          result.status === 'confirmed' &&
          (result.messageId || row.message) &&
          (!row.message || !result.messageId || row.message === result.messageId) &&
          (result.version === undefined || result.version === row.version + 1)
        ) {
          db.prepare(
            `UPDATE long_tasks SET plan_message=?,plan_version=plan_version+1,shown_revision=?,
            retry=CASE WHEN plan_message IS NULL THEN 0 ELSE retry END,
            pending_revision=NULL,operation_key=NULL WHERE job_id=?`,
          ).run(row.message ?? result.messageId!, revision, jobId);
          db.prepare(
            'UPDATE token_work_reports SET confirmed_at=coalesce(confirmed_at,?),static=(SELECT static FROM long_tasks WHERE job_id=?) WHERE job_id=?',
          ).run(now, jobId, jobId);
        } else if (row.message) {
          db.prepare('UPDATE token_work_reports SET static=1 WHERE job_id=?').run(jobId);
          db.prepare(
            'UPDATE long_tasks SET static=1,pending_revision=NULL,operation_key=NULL WHERE job_id=?',
          ).run(jobId);
        } else if (result.status === 'unknown') {
          db.prepare(
            "UPDATE long_tasks SET wake_at=?,retry=retry+1,state=CASE WHEN retry>=1 THEN 'unknown' ELSE state END WHERE job_id=?",
          ).run(now + 10000, jobId);
        } else db.prepare('DELETE FROM long_tasks WHERE job_id=?').run(jobId);
        return load(db, now);
      });
    },
    deferUpload(now = Date.now()) {
      return tx((db) => {
        const row = load(db, now);
        if (!row || row.state !== 'ready' || !row.message) return 'refused' as const;
        const first = row.uploadDeadline === null ? now : row.uploadDeadline - lifetimeMs;
        const next = uploadOffsets.find((delay) => first + delay > now);
        const expires = first + lifetimeMs;
        // Результат канала и состояние SQLite проверяются независимо.
        const saved = db
          .prepare(
            `UPDATE document_requests SET expires_at=?
          WHERE job_id=? AND source_id=? AND fingerprint LIKE 'answer:%'
          AND attempted_at IS NULL AND receipt IS NULL AND result_text IS NOT NULL AND expires_at>?
          AND EXISTS (SELECT 1 FROM document_request_files WHERE job_id=? AND ordinal=0 AND attachment IS NULL)
          AND EXISTS (SELECT 1 FROM queue_jobs WHERE id=? AND state='terminal' AND outcome='completed')`,
          )
          .run(expires, jobId, row.sourceId, now, jobId, jobId);
        if (!saved.changes) return 'refused' as const;
        if (next === undefined) {
          db.prepare('DELETE FROM document_requests WHERE job_id=?').run(jobId);
          db.prepare(
            "UPDATE token_work_reports SET result='failed',finished_at=? WHERE job_id=? AND delivered_at IS NULL",
          ).run(now, jobId);
          return 'exhausted' as const;
        }
        db.prepare(
          'UPDATE token_work_reports SET paused_at=coalesce(paused_at,?),finished_at=NULL,result=NULL WHERE job_id=? AND delivered_at IS NULL',
        ).run(now, jobId);
        const retry = row.pausedAt === null ? 1 : row.retry + 1;
        db.prepare(
          `UPDATE long_tasks SET retry=?,paused_at=?,wake_at=?,expires_at=?,upload_deadline=?,
            revision=revision+? WHERE job_id=?`,
        ).run(retry, first, first + next, expires, expires, Number(retry === 2), jobId);
        return 'scheduled' as const;
      });
    },
    clearDelay() {
      return tx((db) => {
        if (
          !db
            .prepare(
              `UPDATE long_tasks SET retry=0,revision=revision+1 WHERE ` +
                belongs +
                " AND state='ready' AND paused_at IS NOT NULL AND retry>=2",
            )
            .run(...key).changes
        )
          return;
        return load(db, Date.now());
      });
    },
    settle(outcome: 'sent' | 'failed' | 'unknown' | 'retry', now = Date.now()) {
      tx((db) => {
        // Запоздалое завершение отменённой загрузки не трогает работу,
        // уже переданную обратно в очередь для разбора ответа автора.
        if (db.prepare("SELECT 1 FROM queue_jobs WHERE id=? AND state='queued'").get(jobId)) return;
        if (outcome === 'unknown') {
          db.prepare("UPDATE long_tasks SET state='unknown',question=NULL WHERE " + belongs).run(
            ...key,
          );
          db.prepare(
            'DELETE FROM long_task_sections WHERE job_id IN (SELECT job_id FROM long_tasks WHERE ' +
              belongs +
              ')',
          ).run(...key);
          return;
        }
        if (
          outcome === 'retry' &&
          db
            .prepare(
              'SELECT 1 FROM long_tasks WHERE ' +
                belongs +
                " AND state='ready' AND paused_at IS NOT NULL AND retry>0 AND expires_at>?",
            )
            .get(...key, now)
        ) {
          db.prepare(
            "UPDATE queue_jobs SET state='queued',owner=NULL,outcome=NULL WHERE id=? AND state='terminal'",
          ).run(jobId);
          db.prepare('UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id=?').run(
            jobId,
          );
          return;
        }
        db.prepare('DELETE FROM long_tasks WHERE ' + belongs).run(...key);
      });
    },
  };
}
