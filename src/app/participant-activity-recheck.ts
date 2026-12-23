import { setTimeout as delay } from 'node:timers/promises';
import type { Storage } from '../storage/types';
import type { PollMaintenance } from '../core/chat-queue/maintenance';
import {
  activityRecheckStore,
  type ActivityBatch,
  type ActivityConfirmation,
} from '../storage/participant-recheck';
import { isVkGroupChatId } from '../channels/vk/normalize';

interface Options {
  storage: Storage;
  signal: AbortSignal;
  idle: () => boolean;
  poll: PollMaintenance;
  verify: (batch: ActivityBatch, current: () => boolean) => Promise<ActivityConfirmation>;
  now?: () => number;
}

export function participantActivityRecheck(options: Options) {
  const store = activityRecheckStore(options.storage);
  const now = options.now ?? Date.now;
  let running = false,
    next = 0;
  const step = async () => {
    if (running || options.signal.aborted || now() < next) return;
    running = true;
    try {
      const batch = options.poll(() =>
        options.idle() ? store.next(now(), isVkGroupChatId) : undefined,
      );
      if (!batch) return;
      const live = () =>
        !options.signal.aborted && !!options.poll(() => options.idle() && store.current(batch));
      if (!live()) return;
      let verified: ActivityConfirmation | undefined;
      try {
        verified = batch.rows.length
          ? await options.verify(batch, live)
          : { confirmed: new Set<number>(), excluded: new Set<number>() };
      } catch {
        // Сетевой отказ сохраняет позицию, не подтверждая пропуски.
      }
      next = now() + 2000;
      if (!options.signal.aborted) options.poll(() => store.finish(batch, verified, now()));
    } finally {
      running = false;
    }
  };
  return {
    step,
    async run() {
      while (!options.signal.aborted) {
        try {
          await delay(2000, undefined, { signal: options.signal });
        } catch (error) {
          if (options.signal.aborted) return;
          throw error;
        }
        await step();
      }
    },
  };
}
