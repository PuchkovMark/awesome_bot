import { setTimeout as delay } from 'node:timers/promises';
import { QueueError } from '../core/chat-queue/errors';
import { queueConfig } from '../core/chat-queue/validation';
import type { ChatQueue } from '../core/chat-queue/types';
import type { ServiceReply } from '../contracts/bot-service';

/** После SIGKILL прежняя аренда живёт до срока, даже когда её держатель уже завершился. */
export async function startServiceQueue(queue: Pick<ChatQueue, 'start'>, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(queueConfig().leaseMs + 2000);
  while (!signal.aborted) {
    try {
      await queue.start();
      return;
    } catch (error) {
      if (!(error instanceof QueueError) || error.code !== 'owned' || deadline.aborted) throw error;
      await delay(300, undefined, { signal }).catch(() => {});
    }
  }
}

/** Позиция страницы сохраняется до выхода из enterPage. Уже полученные задания могут закончить публикацию. */
export function botRestartDrain(signal: AbortSignal, idle: () => boolean, timeoutMs: number) {
  let parked: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let activePages = 0;
  let lease: ReturnType<typeof setTimeout> | undefined;
  function resume() {
    clearTimeout(lease);
    lease = undefined;
    parked?.resolve();
    parked = undefined;
  }
  signal.addEventListener('abort', resume, { once: true });
  async function enterPage() {
    while (parked && !signal.aborted) await parked.promise;
    activePages++;
    return () => {
      activePages--;
    };
  }
  async function prepare(): Promise<ServiceReply> {
    if (parked || signal.aborted) return { ok: false, error: 'busy' };
    parked = Promise.withResolvers<void>();
    const deadline = AbortSignal.timeout(timeoutMs);
    try {
      while (!signal.aborted && !deadline.aborted) {
        if (activePages === 0 && idle()) {
          // Если ответ IPC не дошёл до супервизора, приём восстановится самостоятельно.
          lease = setTimeout(resume, 5000);
          lease.unref();
          return { ok: true, value: { prepared: true } };
        }
        await delay(25);
      }
      return { ok: false, error: 'busy' };
    } finally {
      if (!lease) resume();
    }
  }
  return { enterPage, prepare };
}
