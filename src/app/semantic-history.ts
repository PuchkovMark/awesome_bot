import type { ConnectionScope } from '../contracts/index';
import type { HistoryEncoder } from '../embeddings/e5';
import { semanticHistoryStore } from '../storage/semantic-history-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { watchHistory } from '../storage/history-wakeup';
import { hybridHistory } from '../storage/hybrid-history';
import type { HistorySelection } from '../storage/context-reader';

export function applicationSemanticHistory(
  storage: object,
  encoder: HistoryEncoder,
  platform: string,
  signal: AbortSignal,
  allowed: (scope: ConnectionScope) => boolean = () => true,
) {
  const store = semanticHistoryStore(storage),
    life = lifecycleBackend(storage);
  let timer: ReturnType<typeof setTimeout> | undefined, wake: (() => void) | undefined;
  let signalled = false,
    preferFresh = true;
  function notify() {
    signalled = true;
    wake?.();
  }
  async function pause(ms: number) {
    if (signalled || signal.aborted) {
      signalled = false;
      return;
    }
    await new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, ms);
    });
    clearTimeout(timer);
    wake = undefined;
    signalled = false;
  }
  return {
    async run() {
      let nextCheck = 0,
        retryAt = 0;
      signal.addEventListener('abort', notify, { once: true });
      try {
        while (!signal.aborted) {
          const now = Date.now();
          let progressed = false;
          const check = now >= nextCheck;
          if (check) nextCheck = now + 60000;
          for (const id of life.activeChatIds(platform)) {
            if (signal.aborted) break;
            try {
              const scope = life.current(id, true);
              life.transaction(scope, (db) => watchHistory(db, notify));
              if (!allowed(scope) || !store.prepare(scope, check) || now < retryAt) continue;
              const batch = store.take(scope, preferFresh);
              if (!batch) continue;
              try {
                const vectors = await encoder.encode(
                  'passage',
                  batch.rows.map((row) => row.text),
                );
                if (!signal.aborted && allowed(scope)) store.finish(scope, batch, vectors);
              } catch (error) {
                if ((error as Error).message !== 'history_model_unavailable') throw error;
                retryAt = Date.now() + 30000;
              } finally {
                store.release(scope, batch);
              }
              progressed = true;
            } catch (error) {
              if (
                !['stale_scope', 'uncertain_connection'].includes((error as { code: string }).code)
              )
                throw error;
            }
          }
          preferFresh = !preferFresh;
          if (!progressed) await pause(1000);
        }
      } finally {
        signal.removeEventListener('abort', notify);
        clearTimeout(timer);
      }
    },
    async search(scope: ConnectionScope, selection: HistorySelection) {
      let vector: Float32Array | undefined;
      try {
        [vector] = await encoder.encode('query', [selection.query!]);
      } catch (error) {
        if ((error as Error).message !== 'history_model_unavailable') throw error;
      }
      return hybridHistory(storage, scope, selection, vector);
    },
  };
}
