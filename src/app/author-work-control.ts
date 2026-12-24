import type { PlatformMessageId, UserId } from '../contracts';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import type { WorkChoice, WorkOptions } from '../core/agent-loop/author-work-choice';
import { releasableParts } from '../core/agent-loop/long-task';
import { authorWork, type AuthorWork } from '../storage/author-work-control';
import { controlTask } from '../storage/task-control';
import { progressText } from './long-task-tools';

function elapsed(start: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return Math.floor(seconds / 60) + ' мин ' + (seconds % 60) + ' с.';
}

function describe(item: AuthorWork, now: number) {
  const { task } = item;
  const pending = task?.message
    ? progressText(
        {
          state: task.state,
          completed: task.completed,
          total: task.plan.stages.length,
          delayed: task.retry,
          ...(task.question && { question: task.question }),
        },
        true,
        true,
      )
    : item.recap
      ? item.running
        ? 'Готовлю пересказ.'
        : 'Пересказ в очереди.'
      : item.fileUntil
        ? 'Файл готов. Ожидает отправки.'
        : progressText(item.running ? 'running' : 'queued');
  const status = item.sending
    ? 'Передача уже началась. Проверяю результат.'
    : item.paused
      ? 'Работа на паузе. До удаления ' +
        elapsed(now, item.paused) +
        (task ? ' Готово этапов — ' + task.completed + ' из ' + task.plan.stages.length + '.' : '')
      : pending;
  const helpers = item.helpers
    ? ' Подтверждено проверок помощников — ' + item.useful + ' из ' + item.helpers + '.'
    : '';
  return (
    status +
    (item.recap ? ' Подготовлено частей пересказа — ' + item.recapParts + '.' : '') +
    helpers +
    ' Прошло ' +
    elapsed(item.received, now) +
    (item.stage ? ' На текущем этапе ' + elapsed(item.stage, now) : '')
  );
}

const missing = 'В этом разговоре у тебя нет подходящей незавершённой работы.';
const ambiguous = 'Ответь на нужный план или исходную просьбу и уточни, что сделать.';
const sending = 'Передача уже началась или требует сверки. Не могу подтвердить остановку.';

export function workControls(
  storage: object,
  work: Pick<QueueHandlerInput, 'scope' | 'jobId' | 'messageId' | 'signal' | 'isCurrent'>,
  author: UserId,
  reply?: PlatformMessageId,
) {
  const store = authorWork(storage, work.scope, author, work.jobId);
  const candidates = () => store.list(reply);
  const initial = candidates();
  const previousPauses = (reply ? store.list() : initial).filter((row) => row.paused);
  let cancelled = false;
  const target = initial.length === 1 ? initial[0] : undefined;
  const choices: WorkOptions = {
    count: initial.length,
    paused: !!target?.paused,
    finishing: !!target?.finishing,
    available: target?.task ? releasableParts(target.task) : [],
  };
  const same = () => {
    const fresh = candidates();
    return fresh.length === 1 && fresh[0]!.id === target?.id ? fresh[0] : undefined;
  };
  const ready = () => work.isCurrent() && !work.signal.aborted;
  const note = (row: AuthorWork) => store.link(row.id, work.messageId);
  function answer(choice: WorkChoice | { mode: 'status' }) {
    const now = Date.now();
    if (!ready()) return missing;
    if (choice.mode === 'control' && choice.action === 'clear') {
      const all = store.list(undefined, now);
      const removed = all.filter((row) => store.remove(row.id, now)).length;
      return all.length
        ? 'Удалено незавершённых работ — ' +
            removed +
            '.' +
            (removed < all.length ? ' Требуют сверки — ' + (all.length - removed) + '.' : '')
        : missing;
    }
    if (!target)
      return initial.length
        ? ambiguous
        : choice.mode === 'status'
          ? progressText(undefined, !!reply)
          : missing;
    const row = same();
    if (!row) return 'Работа уже завершена или недоступна. Проверь, пришёл ли результат.';
    if (choice.mode === 'status') {
      note(row);
      if (row.paused) store.remind(row.id, now);
      return describe(row, now);
    }
    if (row.sending || row.task?.state === 'unknown') return sending;
    if (choice.action === 'cancel') {
      cancelled = store.remove(row.id, now);
      if (cancelled && row.recap)
        return 'Запрос на пересказ отменён. Общие сводки беседы сохранены.';
      return cancelled ? 'Работа отменена. Черновики удалены.' : sending;
    }
    if (choice.action === 'deliver') {
      if (!store.deliver(row.id, choice.sections, now))
        return 'Не удалось подтвердить выбранные разделы. Уточни, что выдать.';
      note(row);
      return 'Подготовлю к выдаче выбранные разделы.';
    }
    if (choice.action === 'resume') {
      if (row.task?.state === 'input' || row.task?.question)
        return 'Сначала нужно уточнение. ' + (row.task.question ?? 'Ответь на вопрос в плане.');
      if (row.task?.state === 'quota' || row.task?.state === 'blocked') {
        const result = controlTask(
          storage,
          work.scope,
          author,
          row.request,
          false,
          now,
          work.jobId,
        );
        if (!result.jobId) return result.text;
      } else if (!row.paused) return describe(row, now);
      if (row.paused && !store.resume(row.id, now)) return missing;
      note(row);
      return 'Продолжаю с сохранённого места.';
    }
    const finish = choice.action === 'finish';
    const until = store.pause(row.id, now, finish);
    if (!until) return sending;
    note(row);
    const time = ' До удаления ' + elapsed(now, until);
    if (finish) {
      const parts = row.task ? releasableParts(row.task) : [];
      if (!parts.length)
        return (
          'Работа на паузе. Готовых частей для выдачи пока нет. Продолжить или отменить?' + time
        );
      const names = parts.map((n) => n + '. ' + row.task!.plan.stages[n - 1]).join('\n');
      return 'Работа на паузе. Что из готового выдать?' + time + '\n' + names;
    }
    if (choice.action === 'uncertain')
      return 'Приостановил выдачу. Уточни, что сделать с работой.' + time;
    return 'Поставил работу на паузу. Ничего не отправлю до продолжения или поправки.' + time;
  }
  return {
    choices,
    current: () => !!same(),
    cancelled: () => cancelled,
    target,
    answer,
    replace() {
      if (!ready()) return;
      for (const old of previousPauses)
        if (
          old.paused &&
          store.list().some((row) => row.id === old.id && row.paused === old.paused)
        )
          store.remove(old.id);
    },
    reminder() {
      const row = same();
      if (!row?.paused || row.reminded || !ready() || !store.remind(row.id)) return;
      note(row);
      return 'У тебя есть работа на паузе. До удаления ' + elapsed(Date.now(), row.paused);
    },
    hold() {
      return target && store.pause(target.id);
    },
  };
}
