import { setTimeout as delay } from 'node:timers/promises';
import type { ServiceReply } from '../contracts/bot-service';

/** Позиция страницы сохраняется до выхода из enterPage. Уже полученные задания могут закончить публикацию. */
export function botRestartDrain(signal: AbortSignal, idle: () => boolean, timeoutMs: number) {
  let parked: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let activePages = 0;
  let lease: ReturnType<typeof setTimeout> | undefined;
  function resume() {
    clearTimeout(lease);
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
