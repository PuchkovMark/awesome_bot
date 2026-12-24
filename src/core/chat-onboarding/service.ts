import { setTimeout as delay } from 'node:timers/promises';
import type { ChatId, ConnectionScope } from '../../contracts/index';
import {
  introductionStore,
  type IntroductionPublication,
  type IntroductionReason,
} from '../../storage/chat-introduction-store';
import type { Storage } from '../../storage/index';
import type { createLifecycleService } from '../lifecycle/service';
import { introductionText } from './introduction-text';
import type { IntroductionGuard, IntroductionPort } from './ports';

export function createChatOnboarding(options: {
  storage: Storage;
  lifecycle: ReturnType<typeof createLifecycleService>;
  port: IntroductionPort;
  signal: AbortSignal;
  groups: () => readonly ChatId[];
  intervalMs?: number;
  replayWindowMs?: number;
}) {
  const store = introductionStore(options.storage);
  const recovered = new Set<number>();
  // Однократно при первом обращении после запуска. Параллельный запрос
  // не должен превращать ещё выполняемую отправку в неизвестную.
  function recover(scope: ConnectionScope) {
    if (recovered.has(scope.generation)) return;
    store.recover(scope);
    recovered.add(scope.generation);
  }
  async function send(
    scope: ConnectionScope,
    row: IntroductionPublication,
    target: 'chat' | 'owner',
    text: string,
    guard: IntroductionGuard,
    reason: IntroductionReason,
  ) {
    if (!guard.isCurrent() || (row.state !== 'pending' && row.state !== 'unknown')) return;
    const replay = row.state === 'unknown';
    const now = Date.now();
    if (
      replay &&
      (row.kind !== 'introduction' ||
        row.replayed ||
        row.attemptedAt === null ||
        now - row.attemptedAt >= (options.replayWindowMs ?? 0))
    )
      return;

    const claim = store.claim(scope, row.id, row.text ?? text, now, options.replayWindowMs);
    if (!claim) return;
    const outcome = await options.port
      .publish(scope, target, claim.text!, claim.sendId!, guard, claim.replayUntil)
      .catch(() => ({ kind: 'unknown' as const }));
    try {
      if (outcome.kind === 'delivered')
        store.finish(scope, claim, 'delivered', Date.now(), null, outcome.receipt);
      else if (outcome.kind === 'failed')
        store.finish(scope, claim, 'pending', Date.now(), reason, null);
      else store.finish(scope, claim, 'unknown', Date.now(), 'unconfirmed', null);
    } catch {
      /* Если область менялась во время отправки, запись будет сверена заново. */
    }
  }

  async function reconcile(chatId: ChatId) {
    if (options.signal.aborted) return;
    const scope = options.lifecycle.admissionScope(chatId);
    const { settings } = await options.storage.chats.create(scope, {
      responseMode: 'normal',
      enabled: true,
      createdAt: Date.now(),
    });
    if (!settings.enabled) return;
    const isCurrent = () => !options.signal.aborted && options.lifecycle.isAdmissionCurrent(scope);
    const guard: IntroductionGuard = {
      signal: options.signal,
      isCurrent,
      async allow() {
        return isCurrent() && (await options.storage.chats.get(scope))?.enabled === true;
      },
    };
    if (!isCurrent()) return;
    recover(scope);

    const candidate = store.ensure(scope, 'introduction');
    const warnings = store.publications(scope).find((row) => row.kind === 'owner');
    if (
      candidate.state !== 'pending' &&
      candidate.state !== 'unknown' &&
      warnings?.state !== 'pending'
    )
      return;
    const rights = await options.port.writing(scope, 'chat', guard);
    if (!isCurrent()) return;
    if (rights === 'allowed') {
      if (warnings?.state === 'pending') store.cancel(scope, warnings.id, 'rights');
      await send(
        scope,
        candidate,
        'chat',
        introductionText(settings.timezone),
        guard,
        'unavailable',
      );
      return;
    }
    if (rights !== 'denied' || candidate.state !== 'pending') return;
    store.wait(scope, candidate.id, 'rights');
    const notification = store.ensure(scope, 'owner');
    if (notification.state !== 'pending') return;
    const ownerRights = await options.port.writing(scope, 'owner', guard);
    if (!isCurrent()) return;
    if (ownerRights !== 'allowed') {
      store.wait(scope, notification.id, ownerRights === 'denied' ? 'owner_closed' : 'unavailable');
      return;
    }
    const fresh = await options.port.writing(scope, 'chat', guard);
    if (!isCurrent()) return;
    if (fresh === 'allowed') store.cancel(scope, notification.id, 'rights');
    if (fresh === 'denied')
      await send(
        scope,
        notification,
        'owner',
        `Пенёк ждёт права отправки в беседе ${chatId}.`,
        guard,
        'unavailable',
      );
  }

  const privateWork = new Set<Promise<void>>();
  async function greet(scope: ConnectionScope, current: () => boolean) {
    const guard = {
      replyToInput: true,
      signal: options.signal,
      isCurrent: () =>
        current() && !options.signal.aborted && options.lifecycle.isAdmissionCurrent(scope),
    };
    if (!guard.isCurrent()) return;
    const { settings } = await options.storage.chats.create(scope, {
      responseMode: 'normal',
      enabled: true,
      createdAt: Date.now(),
    });
    if (!settings?.enabled || !guard.isCurrent()) return;
    recover(scope);
    const row = store.ensure(scope, 'introduction');
    await send(scope, row, 'chat', introductionText(settings.timezone), guard, 'unavailable');
  }
  return {
    reconcile,
    greetPrivate(scope: ConnectionScope, current: () => boolean) {
      const work = greet(scope, current)
        .catch(() => {
          /* Приветствие не должно прерывать обработку личного сообщения. */
        })
        .finally(() => privateWork.delete(work));
      privateWork.add(work);
    },
    async run() {
      while (!options.signal.aborted) {
        for (const chatId of options.groups()) {
          try {
            await reconcile(chatId);
          } catch {
            /* Состояние будет проверено при следующей сверке. */
          }
        }
        try {
          await delay(options.intervalMs ?? 2000, undefined, { signal: options.signal });
        } catch {
          break;
        }
      }
      await Promise.allSettled(privateWork);
    },
  };
}
