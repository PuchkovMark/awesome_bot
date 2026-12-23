import { documentRequestStore } from '../storage/document-request-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { personalDataStore } from '../storage/personal-data-store';
import { noticeBackend } from '../storage/notice-store';
import { updatePublishedText } from '../storage/published-text';
import type { ActionResult } from '../contracts/actions';
import type { Storage } from '../storage/types';
import type { QueueHandlerInput, QueueSettlement } from '../core/chat-queue/types';
import type { ChannelAdapter } from '../contracts/adapter';
import type { AuthoredReply } from '../contracts/persona-reply';
import { longTaskStore, type LongTask } from '../storage/long-task-store';
import { planText } from '../core/agent-loop/long-task';

export async function settleLongTask(
  storage: Storage,
  work: QueueSettlement,
  outcome: 'sent' | 'failed' | 'unknown' | 'retry',
  adapter: ChannelAdapter,
  limit: number,
) {
  const jobId = work.jobId;
  if (jobId === undefined) return;
  const store = longTaskStore(storage, work.scope, jobId);
  // При остановке очередь сама подхватит подготовленный документ.
  // Сохранённая отметка начала отправки разрешает только сверку квитанции.
  if (outcome === 'unknown' && work.signal.aborted) {
    const document = documentRequestStore(storage, work.scope, jobId);
    if (document.answerBinding()?.longTask && document.read()?.result_text) return;
  }
  const deferred = outcome === 'retry' ? store.deferUpload() : undefined;
  if (deferred === 'refused') {
    store.settle('unknown');
    return;
  }
  const exhausted = deferred === 'exhausted';
  try {
    const update =
      exhausted || outcome === 'sent'
        ? store.clearDelay()
        : deferred === 'scheduled'
          ? store.read()
          : undefined;
    if (update?.message && !update.fixed && update.shown < update.revision)
      await showPlan(storage, adapter, { ...work, jobId }, update, limit, work.isCurrent);
  } finally {
    if (!exhausted) store.settle(outcome);
  }
  if (exhausted) return 'exhausted' as const;
}

async function planWording(
  adapter: ChannelAdapter,
  scope: QueueHandlerInput['scope'],
  text: string,
  key: string,
  signal: AbortSignal,
  current: () => boolean,
  reconcileOnly = false,
): Promise<AuthoredReply | undefined> {
  if (signal.aborted || !current()) return;
  const reply = await adapter.personaReplies?.({
    chatId: scope.chatId,
    scope,
    kind: 'plan',
    text,
    key,
    signal,
    current,
    ...(reconcileOnly && { reconcileOnly }),
  });
  if (!reply?.current() || signal.aborted || !current() || reply.chatId !== scope.chatId) return;
  // Номера, отметки, вопрос и состояние берём только из этой редакции.
  if (
    reply.origin === 'model' &&
    (!reply.text.includes(text) || reply.text.indexOf(text) !== reply.text.lastIndexOf(text))
  )
    return;
  return reply;
}

export async function showPlan(
  storage: Storage,
  adapter: ChannelAdapter,
  work: Pick<QueueHandlerInput, 'scope' | 'jobId' | 'signal'>,
  task: LongTask,
  limit: number,
  current: () => boolean,
) {
  const capability = adapter.planCapability?.(work.scope);
  if (!adapter.actions || !capability || capability === 'unavailable' || !current()) return;
  if (task.shown >= task.revision || (task.fixed && task.message)) return task;
  const store = longTaskStore(storage, work.scope, work.jobId);
  const reconcile = task.pending !== null;
  const revision = task.pending ?? task.revision;
  const id = task.operation ?? 'plan:' + work.jobId + ':' + revision;
  const fixed = reconcile ? !!task.fixed : capability === 'static';
  const unchanged = () => {
    if (!current() || work.signal.aborted) return false;
    const live = store.read();
    return live?.revision === revision && live.version === task.version && live.shown < revision;
  };
  // Пока подбирается формулировка, остановка и поправки остаются доступны.
  // Состояние «отправляется» относится только к действию канала.
  const reply = await planWording(
    adapter,
    work.scope,
    planText(task, fixed),
    id,
    work.signal,
    unchanged,
    reconcile,
  );
  if (!unchanged()) return 'stale' as const;
  if (reply?.origin !== 'model') {
    if (reconcile) return store.receipt(revision, id, { status: 'unknown' });
    // Сбой оформления очередной правки не заменяет план ошибкой
    // и не препятствует доставке готового результата.
    if (task.message) return task;
    return reply ?? ('stale' as const);
  }
  if (!reconcile && !store.beginPlan(revision, id, limit, fixed)) return;
  const allow = () => unchanged() && reply.current() && store.read()?.pending === revision;
  const text = reply.text;
  const result: ActionResult = await adapter.actions
    .perform(
      work.scope,
      {
        id,
        purpose: 'plan',
        ...(reconcile && { reconcileOnly: true }),
        ...(task.message
          ? { kind: 'edit', target: task.message, version: task.version }
          : { kind: 'publish', target: task.source, userId: task.author }),
        text,
      },
      allow,
      work.signal,
    )
    .catch(() => ({ status: 'unknown' as const }));
  if (work.signal.aborted) return;
  // Сама цитата плана могла временно исчезнуть из доступной истории.
  // В этом случае рассматриваем лишь квитанцию уже выполненной правки.
  if (!current() && (!task.message || result.status !== 'confirmed')) return;
  return lifecycleBackend(storage).transaction(work.scope, (db) => {
    const live = store.read();
    if (!live || live.pending !== revision || live.operation !== id) return;
    const active = current();
    if (!active && (!live.message || result.status !== 'confirmed')) return;
    const unknown = () => (active ? store.receipt(revision, id, { status: 'unknown' }) : undefined);
    if (result.status === 'confirmed') {
      const messageId = result.messageId;
      const author = adapter.planAuthor;
      if (
        !messageId ||
        !author ||
        result.version !== live.version + 1 ||
        (live.message && live.message !== messageId) ||
        messageId === live.source
      ) {
        return unknown();
      }
      if (live.message) {
        // Уведомление о правке своего плана может опередить квитанцию.
        // Сверяем только идентификатор подтверждённого плана этой работы.
        // Шлюз сверил новую редакцию в VK. Запись её текста сбросит mismatch
        // прежней редакции. Удалённое или закрытое сообщение не меняем.
        const previous = db
          .prepare(
            `SELECT m.id FROM messages m
            WHERE m.chat_id=? AND m.platform_message_id=? AND m.role='assistant'
              AND m.purpose='conversation' AND m.user_id=? AND m.reply_to_message_id=?
              AND (EXISTS(SELECT 1 FROM context_visible_messages v WHERE v.id=m.id)
                OR (EXISTS(SELECT 1 FROM recap_recovery_sources r WHERE r.message_id=m.id
                       AND r.chat_id=m.chat_id AND r.generation=? AND r.outcome='mismatch')
                  AND NOT EXISTS(SELECT 1 FROM private_context_heads h WHERE h.chat_id=m.chat_id)
                  AND NOT EXISTS(SELECT 1 FROM personal_hidden_messages h WHERE h.message_id=m.id)
                  AND NOT EXISTS(SELECT 1 FROM departed_profile_answers d WHERE d.answer_id=m.id)
                  AND NOT EXISTS(SELECT 1 FROM connection_source_boundaries b
                    WHERE b.chat_id=m.chat_id AND m.id<=b.message_floor)))`,
          )
          .pluck()
          .get(work.scope.chatId, messageId, author, live.source, work.scope.generation) as
          number | undefined;
        if (!previous || live.sources.includes(previous)) return unknown();
        if (active) updatePublishedText(db, work.scope, previous, text);
        else {
          // Снять mismatch можем только для своего плана. Если после этого
          // хотя бы одна проверка всё ещё не проходит, откатываем и сам текст.
          const stale = new Error('stale_plan');
          try {
            db.transaction(() => {
              updatePublishedText(db, work.scope, previous, text);
              if (work.signal.aborted || !current()) throw stale;
            })();
          } catch (error) {
            if (error === stale) return;
            throw error;
          }
        }
      } else {
        noticeBackend(storage).recordAnswer(
          work.scope,
          { messageId, userId: author, authorName: '', timestamp: result.timestamp ?? Date.now() },
          text,
          live.source,
          current,
        );
        personalDataStore(storage).recordAnswerSources(db, work.scope, messageId, live.sources);
      }
    }
    return store.receipt(revision, id, result);
  });
}

// После отмены черновики уже недоступны. Разрешена ровно одна правка
// последней подтверждённой версии, без возможности создать новый план.
export async function showCancellation(
  storage: Storage,
  adapter: ChannelAdapter,
  scope: QueueHandlerInput['scope'],
  jobId: number,
  row: LongTask,
  signal: AbortSignal,
  current: () => boolean,
) {
  const target = row.message,
    author = adapter.planAuthor;
  if (
    !target ||
    row.fixed ||
    !author ||
    !adapter.actions ||
    adapter.planCapability?.(scope) !== 'edit' ||
    !current()
  )
    return;
  const facts =
    'Работа отменена автором. Выполнено этапов — ' +
    row.completed +
    ' из ' +
    row.plan.stages.length +
    '.';
  const key = 'plan:' + jobId + ':' + (row.revision + 1);
  const reply = await planWording(adapter, scope, facts, key, signal, current);
  if (reply?.origin !== 'model') return;
  const text = reply.text;
  const result = await adapter.actions
    .perform(
      scope,
      {
        id: key,
        purpose: 'plan',
        kind: 'edit',
        target,
        version: row.version,
        text,
      },
      () => current() && !signal.aborted && reply.current(),
      signal,
    )
    .catch(() => undefined);
  if (
    result?.status !== 'confirmed' ||
    result.messageId !== target ||
    result.version !== row.version + 1 ||
    !current()
  )
    return;
  lifecycleBackend(storage).transaction(scope, (db) => {
    const id = db
      .prepare(
        `SELECT id FROM context_visible_messages WHERE chat_id=? AND platform_message_id=?
 AND user_id=? AND role='assistant' AND purpose='conversation' AND reply_to_message_id=?`,
      )
      .pluck()
      .get(scope.chatId, target, author, row.source) as number | undefined;
    if (id) updatePublishedText(db, scope, id, text);
  });
}
