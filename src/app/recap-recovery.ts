import { setTimeout as delay } from 'node:timers/promises';
import type { VerifyRecapMessages } from '../contracts/recap-recovery';
import type { ChatId } from '../contracts/index';
import { recapRecoveryStore } from '../storage/recap-recovery-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { StorageError } from '../storage/errors';

function stale(error: unknown) {
  return (
    error instanceof StorageError &&
    (error.code === 'stale_scope' || error.code === 'uncertain_connection')
  );
}
export function recapRecoveryWorker(
  storage: object,
  verify: VerifyRecapMessages,
  owns: () => boolean,
  signal: AbortSignal,
) {
  const life = lifecycleBackend(storage),
    store = recapRecoveryStore(storage);
  return {
    change(chatId: ChatId, id: string, deleted: boolean) {
      try {
        if (owns()) store.invalidate(life.current(chatId, true), id, deleted);
      } catch (error) {
        if (!stale(error)) throw error;
      }
    },
    async run() {
      while (!signal.aborted) {
        let progress = false;
        for (const chat of life.activeChatIds('vk')) {
          if (signal.aborted || !owns()) break;
          try {
            const batch = store.batch(life.current(chat, true));
            if (!batch) continue;
            const owner = () => !signal.aborted && owns();
            const current = () => owner() && store.current(batch);
            let results;
            try {
              results = batch.rows.length ? await verify(chat, batch.rows, current) : [];
            } catch (error) {
              if (signal.aborted) return;
              if (stale(error)) continue;
            }
            progress = store.finish(batch, results, owner) || progress;
          } catch (error) {
            if (!stale(error)) throw error;
          }
        }
        if (!progress) {
          try {
            await delay(1000, undefined, { signal });
          } catch (error) {
            if (!signal.aborted) throw error;
          }
        }
      }
    },
  };
}
