import type { ChatChoice, ConnectionScope, IncomingMessage } from '../../contracts/index';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { actionsAllowed } from '../../storage/action-guards';
import type { ActionRuntime } from './choice-publication';
import { createPinController } from './chat-pins';
import { chooseReplyCard } from './reply-cards';
import { createReplyController } from './reply-actions';
import { createPollController } from './chat-polls';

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
