import type {
  ChatAction,
  ChatChoice,
  ConnectionScope,
  IncomingMessage,
  UserId,
} from '../../contracts/index';
import {
  acceptVote,
  answerPollConsent,
  closePoll,
  pollByMessage,
  pollSources,
  preparePollText,
  readPoll,
  settlePoll,
  stagePollUpdate,
  type PollDefinition,
  type ChatPoll,
} from '../../storage/chat-polls';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { actionsAllowed } from '../../storage/action-guards';
import { chatControlStore } from '../../storage/chat-control-store';
import {
  recordActionMessage,
  type ActionRuntime,
  performBackgroundAction,
  writeActionText,
} from './choice-publication';

export function pollText(
  input: PollDefinition,
  counts = input.options.map(() => 0) as readonly number[],
  closed = false,
) {
  const total = counts.reduce((a, b) => a + b, 0);
  const lines = input.options.map((option, index) => {
    const n = counts[index] ?? 0;
    const fraction = total ? n / total : 0;
    const bars = Math.round(fraction * 10);
    return (
      index +
      1 +
      '. ' +
      option +
      ' — ' +
      n +
      ' (' +
      Math.round(fraction * 100) +
      ' %) ' +
      '█'.repeat(bars) +
      '░'.repeat(10 - bars)
    );
  });
  return [
    (closed ? 'Голосование завершено. ' : 'Голосование Пенька. ') + input.title,
    ...lines,
    'Проголосовали ' + total + '.',
    ...(closed
      ? []
      : [
          ...(input.deadline === null
            ? []
            : [
                'Завершение ' +
                  new Date(input.deadline)
                    .toISOString()
                    .replace('T', ' ')
                    .replace(/\.\d{3}Z$/u, ' UTC') +
                  '.',
              ]),
          'Я считаю голоса по участникам. Можно изменить выбор. ' +
            (input.buttons
              ? 'Беседа видит общий счёт, я вижу выбор каждого.'
              : 'Ответь на это сообщение номером варианта. Твой выбор виден всей беседе.'),
        ]),
  ].join('\n');
}
function keyboard(input: PollDefinition) {
  return input.buttons
    ? {
        choice: {
          version: input.deadline === null ? 1 : 2,
          labels: [...input.options.map((_, i) => String(i + 1)), 'Завершить опрос'],
          ...(input.deadline !== null && { expiresAt: input.deadline }),
        },
      }
    : {};
}
export function openRequest(
  scope: ConnectionScope,
  id: number,
  author: UserId,
  question: string,
  input: PollDefinition,
): ChatAction {
  return {
    kind: 'publish',
    id: 'poll-' + scope.generation + '-' + id,
    purpose: 'poll',
    userId: author,
    target: question,
    text: pollText(input),
    ...keyboard(input),
  };
}
export function updateRequest(scope: ConnectionScope, poll: ChatPoll): ChatAction {
  const closed = poll.state === 'closed';
  return {
    kind: poll.backup ? 'publish' : 'edit',
    purpose: 'poll',
    userId: poll.author,
    id:
      'poll-' +
      scope.generation +
      '-' +
      poll.id +
      (poll.backup ? '-final' : '-edit-' + poll.revision),
    target: poll.messageId!,
    text: pollText(poll, poll.counts, closed),
    ...(!poll.backup && { version: poll.remoteVersion }),
    ...(!closed && keyboard(poll)),
  };
}

export function createPollController(runtime: ActionRuntime) {
  const { storage } = runtime;
  const lifecycle = lifecycleBackend(storage);
  const controls = chatControlStore(storage);
  const active = new Set<number>();
  const ready = (scope: ConnectionScope) =>
    runtime.current(scope) && actionsAllowed(storage, scope);
  // Сохраняем право на единственную правку до первого сетевого вызова. При сбое сверяем тот же запрос.
  async function flush(scope: ConnectionScope, id: number, first?: ChatAction) {
    if (active.has(id)) return;
    active.add(id);
    try {
      for (let attempt = 0; attempt < 5 && ready(scope); attempt++) {
        const delivery = lifecycle.transaction(scope, (db) => {
          closePoll(db, scope, id);
          const poll = readPoll(db, scope, id);
          if (!poll) return;
          if (poll.pending) {
            const initial = first?.id === poll.pending.id;
            if (!initial && (poll.nextCheck ?? 0) > Date.now()) return;
            db.prepare('UPDATE chat_polls SET next_check=? WHERE question_id=?').run(
              Date.now() + 30_000,
              id,
            );
            return { poll, request: poll.pending, recovery: !initial };
          }
          if (!poll.messageId || poll.displayed === poll.revision || poll.failed === poll.revision)
            return;
          const request = updateRequest(scope, poll);
          if (!stagePollUpdate(db, scope, poll, request)) return;
          return { poll, request, recovery: false };
        });
        if (!delivery) return;
        const { poll, recovery } = delivery;
        let request = delivery.request;
        const current = (beforeSend = false) =>
          ready(scope) &&
          lifecycle.transaction(scope, (db) => {
            const latest = readPoll(db, scope, id);
            if (latest?.pending?.id !== request.id) return false;
            // Проверяем голоса и срок до отправки. Полученную квитанцию
            // учитываем и при новом голосе, уже ожидающем следующей правки.
            return (
              !beforeSend ||
              (latest.revision === poll.revision &&
                controls.read(scope).responseRevision === poll.control &&
                (poll.state === 'closed' || poll.deadline === null || poll.deadline > Date.now()))
            );
          });
        let allow = current;
        if (!recovery) {
          // Отказ канала править закрытый опрос разрешает опубликовать тот же итог.
          const key = poll.backup
            ? updateRequest(scope, { ...poll, backup: false }).id
            : request.id;
          const prepared = await writeActionText(
            runtime,
            scope,
            request,
            pollSources(poll),
            () => current(true),
            key,
          );
          if (!current()) return;
          const saved = lifecycle.transaction(scope, (db) =>
            preparePollText(
              db,
              scope,
              poll,
              request,
              prepared?.current() ? prepared.request.text : undefined,
            ),
          );
          if (!saved || !prepared) continue;
          request = prepared.request;
          allow = prepared.current;
        }
        const result = await performBackgroundAction(
          runtime,
          scope,
          poll.consentId ?? poll.id,
          recovery ? { ...request, reconcileOnly: true } : request,
          allow,
        );
        if (!current() || result.status === 'unknown') return;
        const settled = lifecycle.transaction(scope, (db) => {
          if (result.status === 'confirmed' && request.kind === 'publish') {
            if (!result.messageId || !request.text || !request.target) return false;
            recordActionMessage(db, runtime, scope, request, result.messageId, pollSources(poll));
          }
          return settlePoll(db, scope, id, request, result);
        });
        if (!settled) return;
      }
    } finally {
      active.delete(id);
    }
  }
  function recognizes(scope: ConnectionScope, message: IncomingMessage) {
    const receipt = message.replyToMessageId;
    if (!receipt || !/^(?:да|нет|\d{1,3})$/iu.test(message.text.trim())) return false;
    return lifecycle.transaction(scope, (db) => {
      const poll = pollByMessage(db, scope, receipt);
      return (
        !!poll &&
        (receipt === poll.prompt
          ? !/^\d/u.test(message.text.trim())
          : /^\d/u.test(message.text.trim()))
      );
    });
  }
  async function reply(scope: ConnectionScope, message: IncomingMessage, inputId: number) {
    const receipt = message.replyToMessageId;
    if (!receipt || !ready(scope)) return;
    const text = message.text.trim().toLowerCase();
    const result = lifecycle.transaction(scope, (db) => {
      const poll = pollByMessage(db, scope, receipt);
      if (!poll || poll.buttons) return;
      if (poll.prompt === receipt && (text === 'да' || text === 'нет')) {
        const request =
          text === 'да' ? openRequest(scope, poll.id, poll.author, poll.question, poll) : null;
        if (answerPollConsent(db, scope, poll, inputId, request) && request)
          return { id: poll.id, request };
      }
      if (
        poll.messageId === receipt &&
        /^[1-9]$/u.test(text) &&
        acceptVote(db, scope, poll.id, {
          userId: message.userId,
          index: Number(text),
          sequence: inputId,
          eventId: 'reply-' + inputId,
          inputId,
        })
      )
        return { id: poll.id, request: undefined };
    });
    if (result) await flush(scope, result.id, result.request);
  }
  async function choice(scope: ConnectionScope, event: ChatChoice) {
    if (event.purpose !== 'poll' || !ready(scope)) return;
    const poll = lifecycle.transaction(scope, (db) => pollByMessage(db, scope, event.messageId));
    if (
      !poll ||
      !poll.buttons ||
      event.version !== (poll.deadline === null ? 1 : 2) ||
      poll.messageId !== event.messageId ||
      poll.state !== 'open' ||
      controls.read(scope).responseRevision !== poll.control
    )
      return;
    if (event.index === poll.options.length + 1) {
      if (event.userId !== poll.author && !(await runtime.admin(scope, event.userId))) return;
      if (
        !ready(scope) ||
        !lifecycle.transaction(scope, (db) => closePoll(db, scope, poll.id, Date.now(), true))
      )
        return;
    } else {
      if (!lifecycle.transaction(scope, (db) => acceptVote(db, scope, poll.id, event))) return;
    }
    await flush(scope, poll.id);
  }
  async function sweep(scope: ConnectionScope) {
    if (!ready(scope)) return;
    const ids = lifecycle.transaction(
      scope,
      (db) =>
        db
          .prepare(
            `SELECT question_id FROM chat_polls
      WHERE chat_id=? AND generation=? AND ((state='open' AND deadline<=?) OR
        (pending IS NOT NULL AND next_check<=?) OR
        (state IN ('open','closed') AND displayed<revision AND failed_revision IS NOT revision AND pending IS NULL))
      ORDER BY question_id LIMIT 40`,
          )
          .pluck()
          .all(scope.chatId, scope.generation, Date.now(), Date.now()) as number[],
    );
    for (const id of ids) await flush(scope, id);
  }
  return { recognizes, reply, choice, sweep };
}
