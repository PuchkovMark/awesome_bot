import { useEffect, useEffectEvent, useState } from 'react';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { CabinetLiveSnapshot, CabinetWatch } from '../../../../src/contracts/cabinet-live';
import { CabinetError, type CabinetClient } from '../api';

import type { Changes } from './LiveChanges';

export type Status = 'connecting' | 'live' | 'retry';
export function useCabinetWatch(
  client: CabinetClient,
  view: CabinetWatch['view'],
  target: CabinetTarget | undefined,
  unavailable: (error: CabinetError) => void,
) {
  const chatId = target?.chatId,
    generation = target?.generation;
  const scope = [view, chatId, generation].join('/');
  const [result, set] = useState<{ scope: string; changes: Changes | null; status: Status }>();
  const deny = useEffectEvent(unavailable);
  useEffect(() => {
    let ended = false,
      cursor: string | undefined,
      changes: Changes | null = null,
      failures = 0;
    let controller: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const publish = (status: Status) => {
      if (!ended)
        set((previous) =>
          previous?.scope === scope && previous.changes === changes && previous.status === status
            ? previous
            : { scope, changes, status },
        );
    };
    // Даже при недоступном канале изменений экран можно открыть обычным запросом.
    const fallback = setTimeout(() => {
      if (!changes) {
        changes = {};
        publish('retry');
      }
    }, 1300);
    function startWatch() {
      watch().catch(() => {
        if (!ended) publish('retry');
      });
    }
    async function watch() {
      if (ended || document.hidden || !navigator.onLine || controller) return;
      const flight = new AbortController();
      controller = flight;
      let wait = 100,
        expired = false;
      const deadline = setTimeout(() => {
        expired = true;
        flight.abort();
      }, 23_000);
      try {
        const result = await client.detail<CabinetLiveSnapshot>(
          {
            operation: 'watch',
            view,
            ...(chatId !== undefined && generation !== undefined && { chatId, generation }),
            ...(cursor && { cursor }),
          },
          flight.signal,
        );
        if (ended || flight.signal.aborted) return;
        if (typeof result.cursor !== 'string' || !result.changes) throw new Error();
        if (result.cursor !== cursor) changes = result.changes;
        cursor = result.cursor;
        failures = 0;
        publish('live');
      } catch (error) {
        if (ended || (flight.signal.aborted && !expired)) return;
        if (
          error instanceof CabinetError &&
          ['forbidden', 'stale_request', 'sign_in_required'].includes(error.reason)
        ) {
          ended = true;
          deny(error);
          return;
        }
        changes ??= {};
        publish('retry');
        wait = Math.min(1000 * 2 ** failures++, 10000);
      } finally {
        clearTimeout(deadline);
        if (controller === flight) {
          controller = undefined;
          if (!ended && (!flight.signal.aborted || expired)) timer = setTimeout(startWatch, wait);
        }
      }
    }
    const resume = () => {
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
      if (!document.hidden && navigator.onLine) startWatch();
      else publish('retry');
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    startWatch();
    return () => {
      ended = true;
      clearTimeout(fallback);
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [client, view, chatId, generation, scope]);
  return result?.scope === scope ? result : { changes: null, status: 'connecting' as const };
}
