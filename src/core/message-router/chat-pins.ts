import { randomUUID } from 'node:crypto';
import type {
  ActionResult,
  ChatChoice,
  ConnectionScope,
  IncomingMessage,
  UserId,
} from '../../contracts/index';
import {
  consumePin,
  finishPin,
  pinChange,
  readPinRequest,
  type PinRequest,
} from '../../storage/pin-requests';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { actionsAllowed } from '../../storage/action-guards';
import { writeActionText, type ActionRuntime } from './choice-publication';
import { updatePublishedText } from '../../storage/published-text';

export function createPinController(runtime: ActionRuntime) {
  const { storage, adapter, signal } = runtime;
  const port = adapter.actions!;
  const lifecycle = lifecycleBackend(storage);
  const read = (scope: ConnectionScope, prompt: string) =>
    lifecycle.transaction(scope, (db) => readPinRequest(db, scope, prompt));
  function recognizes(scope: ConnectionScope, message: IncomingMessage) {
    return (
      !!message.replyToMessageId &&
      /^(?:подтверждаю|отказываю|да|нет)$/iu.test(message.text.trim()) &&
      !!read(scope, message.replyToMessageId)
    );
  }
  async function report(
    scope: ConnectionScope,
    request: PinRequest,
    state: 'declined' | 'confirmed' | 'rejected' | 'unknown',
  ) {
    // Только правка запроса, без второй реплики. Неизвестный результат сначала требует сверки.
    const current = () =>
      runtime.current(scope) &&
      actionsAllowed(storage, scope, [request.promptId]) &&
      read(scope, request.prompt)?.state === state;
    if (state === 'unknown' || !current()) return;
    const text =
      state === 'declined'
        ? 'Изменение закрепа отменено.'
        : state === 'rejected'
          ? 'Изменить именно этот закреп не удалось.'
          : request.operation === 'pin'
            ? 'Сообщение закреплено.'
            : 'Закреп снят.';
    const edit = await writeActionText(
      runtime,
      scope,
      {
        id: 'pin-result-' + scope.generation + '-' + request.promptId,
        kind: 'edit',
        purpose: 'pin',
        target: request.prompt,
        version: 1,
        text,
      },
      [request.promptId],
      current,
    );
    if (!edit) return;
    const result = await port.perform(scope, edit.request, edit.current, signal);
    if (result.status === 'confirmed' && result.messageId === request.prompt && current())
      lifecycle.transaction(scope, (db) =>
        updatePublishedText(db, scope, request.promptId, edit.request.text),
      );
  }
  async function perform(
    scope: ConnectionScope,
    request: PinRequest,
    actor: UserId,
    recovery = false,
  ) {
    const allow = async () => {
      const latest = read(scope, request.prompt);
      if (!latest || !runtime.current(scope) || !['unknown', 'confirming'].includes(latest.state))
        return false;
      if (recovery) return true;
      return (
        latest.current &&
        (await runtime.admin(scope, actor)) &&
        runtime.current(scope) &&
        read(scope, request.prompt)?.current === true
      );
    };
    let result: ActionResult = { status: 'unknown' };
    try {
      if (!(await allow())) result = { status: 'rejected' };
      else
        result = await port.perform(
          scope,
          { ...pinChange(scope, request, actor), ...(recovery && { reconcileOnly: true }) },
          allow,
          signal,
        );
    } catch {
      // Исход может быть установлен только сверкой по тому же ключу.
    }
    if (!runtime.current(scope)) return;
    const status = result.status;
    lifecycle.transaction(scope, (db) => finishPin(db, scope, request.promptId, status));
    await report(scope, request, status);
  }
  async function decide(
    scope: ConnectionScope,
    prompt: string,
    actor: UserId,
    accept: boolean,
    button: boolean,
  ) {
    const request = read(scope, prompt);
    if (
      !request?.current ||
      request.buttons !== button ||
      request.state !== 'pending' ||
      !runtime.current(scope) ||
      !(await runtime.admin(scope, actor))
    )
      return;
    const current = () =>
      runtime.current(scope) &&
      read(scope, prompt)?.current === true &&
      read(scope, prompt)?.state === 'pending';
    if (!current()) return;
    let decision: 'declined' | 'confirming' | 'rejected' = 'declined';
    if (accept) {
      const status = await port.perform(
        scope,
        {
          id: randomUUID(),
          kind: 'inspect',
          purpose: 'pin',
          target: request.target.messageId,
          userId: actor,
        },
        current,
        signal,
      );
      if (!current()) return;
      decision =
        status.status === 'confirmed' &&
        status.canPin === true &&
        status.targetHash === request.target.hash &&
        status.pinned === (request.previous?.messageId ?? null) &&
        status.previousHash === request.previous?.hash
          ? 'confirming'
          : 'rejected';
    }
    if (!(await runtime.admin(scope, actor)) || !current()) return;
    if (!lifecycle.transaction(scope, (db) => consumePin(db, scope, request, actor, decision)))
      return;
    if (decision === 'confirming') await perform(scope, request, actor);
    else await report(scope, request, decision);
  }
  async function choice(scope: ConnectionScope, event: ChatChoice) {
    if (event.purpose !== 'pin' || event.version !== 1 || ![1, 2].includes(event.index)) return;
    await decide(scope, event.messageId, event.userId, event.index === 1, true);
  }
  async function reply(scope: ConnectionScope, message: IncomingMessage, inputId: number) {
    if (!message.replyToMessageId || !actionsAllowed(storage, scope, [inputId])) return;
    const text = message.text.trim().toLowerCase();
    if (text !== 'подтверждаю' && text !== 'отказываю') return;
    await decide(scope, message.replyToMessageId, message.userId, text === 'подтверждаю', false);
  }
  async function sweep(scope: ConnectionScope) {
    const pending = lifecycle.transaction(
      scope,
      (db) =>
        db
          .prepare(
            `SELECT m.platform_message_id AS prompt,r.actor
      FROM pin_requests r JOIN messages m ON m.id=r.prompt_id
      WHERE r.chat_id=? AND r.generation=? AND r.state IN ('unknown','confirming')
        AND r.next_check<=? AND r.actor IS NOT NULL LIMIT 10`,
          )
          .all(scope.chatId, scope.generation, Date.now()) as { prompt: string; actor: UserId }[],
    );
    for (const { prompt, actor } of pending) {
      const request = read(scope, prompt);
      if (request && runtime.current(scope)) await perform(scope, request, actor, true);
    }
  }
  return { choice, reply, sweep, recognizes };
}
