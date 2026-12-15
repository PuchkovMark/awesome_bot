import type { Database } from 'better-sqlite3';
import type {
  ActionResult,
  ChannelAdapter,
  ChatAction,
  ChatChoice,
  ConnectionScope,
  IncomingMessage,
  UserId,
} from '../../contracts/index';
import type { Storage } from '../../storage/index';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { noticeBackend } from '../../storage/notice-store';
import { personalDataStore } from '../../storage/personal-data-store';
import { chatControlStore } from '../../storage/chat-control-store';
import type { ResponsePublication, ResponsePublicationBudget } from '../../storage/queue-types';
import { actionsAllowed } from '../../storage/action-guards';
import { createPinController } from './chat-pins';
import { chooseReplyCard } from './reply-cards';
import { createReplyController } from './reply-actions';
import { createPollController } from './chat-polls';

export interface ActionRuntime {
  storage: Storage;
  adapter: ChannelAdapter;
  author: UserId;
  current: (scope: ConnectionScope) => boolean;
  budget: () => ResponsePublicationBudget | undefined;
  admin: (scope: ConnectionScope, id: UserId) => Promise<boolean>;
  signal: AbortSignal;
}

export function recordActionMessage(
  db: Database,
  runtime: ActionRuntime,
  scope: ConnectionScope,
  request: ChatAction,
  messageId: string,
  sources: readonly number[],
) {
  noticeBackend(runtime.storage).recordAnswer(
    scope,
    { messageId, userId: runtime.author, authorName: '', timestamp: Date.now() },
    request.text!,
    request.target,
    () => runtime.current(scope),
    request.attachments?.length ?? (request.kind === 'sticker' ? 1 : undefined),
  );
  personalDataStore(runtime.storage).recordAnswerSources(db, scope, messageId, sources);
}

export async function performBackgroundAction(
  runtime: ActionRuntime,
  scope: ConnectionScope,
  source: number,
  request: ChatAction,
  current: () => boolean,
): Promise<ActionResult> {
  const { storage, adapter, signal } = runtime;
  const allowed = () =>
    !signal.aborted &&
    runtime.current(scope) &&
    actionsAllowed(storage, scope, [source]) &&
    current();
  const port = adapter.actions;
  if (!port || !allowed()) return { status: 'rejected' };
  const budget = runtime.budget();
  let meter: ResponsePublication | undefined;
  if (request.kind === 'publish' && !request.reconcileOnly) {
    const state = chatControlStore(storage).read(scope);
    if (!budget || state.mode === 'silent') return { status: 'rejected' };
    meter = {
      scope,
      messageId: source,
      key: 'action:' + request.id,
      route: { kind: 'reply', isGroupChat: true, mode: state.mode },
    };
    if (!budget.start(meter, allowed).allowed) return { status: 'rejected' };
  }
  let outcome: ActionResult = { status: 'unknown' };
  try {
    outcome = await port.perform(scope, request, allowed, signal);
    return outcome;
  } catch {
    return outcome;
  } finally {
    if (meter)
      budget!.finish(
        meter,
        outcome.status === 'confirmed'
          ? 'delivered'
          : outcome.status === 'rejected'
            ? 'failed'
            : 'unknown',
      );
  }
}

export interface ReplyActions {
  recognizes(scope: ConnectionScope, message: IncomingMessage): boolean;
  reply(scope: ConnectionScope, message: IncomingMessage, inputId: number): Promise<void>;
}

export function installChatActions(runtime: ActionRuntime): ReplyActions {
  const { adapter, storage, signal, author } = runtime;
  const lifecycle = lifecycleBackend(storage);
  const polls = createPollController(runtime);
  const replies = createReplyController(runtime);
  const controllers = [polls, createPinController(runtime)];
  const choose = async (event: ChatChoice) => {
    if (
      signal.aborted ||
      !event.eventId ||
      !event.messageId ||
      event.userId === author ||
      !event.userId.startsWith(adapter.platform + ':') ||
      !event.chatId.startsWith(adapter.platform + ':') ||
      !Number.isSafeInteger(event.sequence) ||
      event.sequence < 1 ||
      !Number.isSafeInteger(event.index) ||
      event.index < 1
    )
      return;
    try {
      const scope = lifecycle.current(event.chatId, true);
      if (
        event.generation !== scope.generation ||
        !runtime.current(scope) ||
        !actionsAllowed(storage, scope)
      )
        return;
      if (event.purpose === 'card') return await chooseReplyCard(runtime, scope, event);
      for (const controller of controllers) await controller.choice(scope, event);
    } catch {
      // Смена подключения отзывает событие. Только незавершённая доставка требует сверки.
    }
  };
  adapter.onAction?.(choose);
  let sweeping = false;
  async function sweep() {
    if (sweeping || signal.aborted) return;
    sweeping = true;
    try {
      for (const chatId of lifecycle.activeChatIds(adapter.platform)) {
        if (signal.aborted) return;
        try {
          const scope = lifecycle.current(chatId, true);
          if (!runtime.current(scope)) continue;
          for (const controller of controllers) await controller.sweep(scope);
          await replies.sweep(scope);
        } catch {
          // Временная недоступность одной беседы не прерывает проверку остальных.
        }
      }
    } finally {
      sweeping = false;
    }
  }
  const timer = setInterval(() => {
    void sweep().catch(() => {});
  }, 5000);
  timer.unref();
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  return {
    recognizes: (scope, message) => controllers.some((c) => c.recognizes(scope, message)),
    async reply(scope, message, inputId) {
      for (const controller of controllers) {
        if (!controller.recognizes(scope, message)) continue;
        await controller.reply(scope, message, inputId);
        return;
      }
    },
  };
}
