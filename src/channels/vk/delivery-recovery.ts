import type { ChatId, ConnectionScope } from '../../contracts/index';
import type { VkInboundOptions } from './inbound';
import { isVkGroupChat } from './normalize';
import { waitForVkRead } from './rate-limit';

// Блокировка живёт только в процессе. При перезапуске действует полная сверка подключения.
export function vkDeliveryRecovery(options: VkInboundOptions, signal: AbortSignal) {
  const { lifecycle, verifyDelivery } = options;
  type Check = {
    scope: ConnectionScope;
    ready: PromiseWithResolvers<boolean>;
    state: 'idle' | 'requested' | 'checking';
  };
  const pending = new Map<ChatId, Check>();
  let offline = false;

  function clear(again: boolean) {
    for (const check of pending.values()) check.ready.resolve(again);
    pending.clear();
  }

  function verify(chat: ChatId, check: Check) {
    if (check.state === 'checking') return;
    if (offline) {
      check.state = 'requested';
      return;
    }
    check.state = 'checking';
    const active = () =>
      !signal.aborted && pending.get(chat) === check && lifecycle.isAdmissionCurrent(check.scope);
    void (async () => {
      let allowed = false;
      try {
        if (!active()) return;
        allowed = (await verifyDelivery?.(chat, active).catch(() => false)) === true && active();
        if (!active()) return;
        options.onDiagnostic?.(allowed ? 'delivery_allowed' : 'delivery_unavailable');
        if (!allowed) await lifecycle.verify(chat, 'observation_lost', { isCurrent: active });
      } finally {
        if (pending.get(chat) === check) {
          check.ready.resolve(allowed && active());
          pending.delete(chat);
        }
      }
    })().catch(() => check.ready.resolve(false));
  }

  return {
    offline: () => offline,
    blocked: (chat: ChatId) => offline || pending.has(chat),
    suspend() {
      offline = true;
      // При повторном сбое ожидающие перейдут к новой проверке. Поздний ответ старой
      // проверки не вправе открыть отправку или приостановить новое подключение.
      clear(true);
      for (const chat of lifecycle.activeChatIds('vk')) {
        pending.set(chat, {
          scope: lifecycle.admissionScope(chat),
          ready: Promise.withResolvers<boolean>(),
          state: 'idle',
        });
      }
    },
    resume() {
      if (!offline) return;
      offline = false;
      for (const [chat, check] of pending)
        if (isVkGroupChat(Number(chat.slice(3))) || check.state === 'requested')
          verify(chat, check);
    },
    cancel() {
      offline = false;
      clear(false);
    },
    async wait(scope: ConnectionScope, abort: AbortSignal) {
      for (;;) {
        if (abort.aborted || signal.aborted || !lifecycle.isAdmissionCurrent(scope)) return false;
        const check = pending.get(scope.chatId);
        if (!check) return !offline;
        verify(scope.chatId, check);
        if (!(await waitForVkRead(check.ready.promise, abort).catch(() => false))) return false;
      }
    },
  };
}
