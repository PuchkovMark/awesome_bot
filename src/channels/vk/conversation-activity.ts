import type { ChatId, ConnectionScope } from '../../contracts/index';
import type { PublicationGuard } from '../../core/index';
import type { createVkOutbound } from './outbound';
import { waitForVkRead } from './rate-limit';

// У индикатора нет отдельной команды остановки. С прекращением обновлений он гаснет в VK.
export function conversationActivity(
  outbound: Pick<ReturnType<typeof createVkOutbound>, 'markRead' | 'sendTyping'>,
  guardFor: (chatId: ChatId, scope: ConnectionScope) => PublicationGuard,
  blocked: (chat: ChatId) => boolean,
) {
  const active = new Map<ChatId, AbortController>();
  let typingFailed = 0,
    readFailed = 0;
  return {
    stats: () => ({ typingFailed, readFailed }),
    failedTyping: () => {
      typingFailed++;
    },
    async markRead(scope: ConnectionScope, id: string, current: () => boolean) {
      try {
        const guard = guardFor(scope.chatId, scope);
        if (!guard.isCurrent() || !current()) return;
        const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(4000)]);
        await waitForVkRead(
          outbound.markRead(scope.chatId, id, {
            ...guard,
            signal,
            isCurrent: () => current() && guard.isCurrent(),
          }),
          signal,
        );
      } catch {
        readFailed++;
      }
    },
    async showTyping(scope: ConnectionScope, work: Pick<PublicationGuard, 'signal' | 'isCurrent'>) {
      const chat = scope.chatId;
      const guard = guardFor(chat, scope);
      if (work.signal.aborted || !work.isCurrent()) return;
      active.get(chat)?.abort();
      const cancel = new AbortController();
      active.set(chat, cancel);
      const signal = AbortSignal.any([guard.signal, work.signal, cancel.signal]);
      const current = () => !signal.aborted && work.isCurrent() && guard.isCurrent();
      let failures = 0;
      try {
        while (!signal.aborted && work.isCurrent()) {
          if (!blocked(chat)) {
            if (!current()) return;
            try {
              const attempt = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
              await waitForVkRead(
                outbound.sendTyping(chat, {
                  ...guard,
                  signal: attempt,
                  isCurrent: () => !attempt.aborted && current(),
                }),
                attempt,
              );
              failures = 0;
            } catch {
              if (signal.aborted) return;
              if (!blocked(chat)) {
                typingFailed++;
                if (++failures >= 2) return;
              }
            }
          }
          if (signal.aborted || !work.isCurrent()) return;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(finish, 5000);
            function finish() {
              clearTimeout(timer);
              signal.removeEventListener('abort', finish);
              resolve();
            }
            signal.addEventListener('abort', finish, { once: true });
          });
        }
      } finally {
        if (active.get(chat) === cancel) active.delete(chat);
      }
    },
  };
}
