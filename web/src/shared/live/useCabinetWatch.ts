import type { RefreshTopic } from '../../../../src/contracts/cabinet-refresh';
import { isEditor, type Section } from '../local-route';
import { useEffect, useEffectEvent, useState } from 'react';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { CabinetWatch } from '../../../../src/contracts/cabinet-live';
import { CabinetError, type CabinetClient } from '../api';

import type { Changes } from './LiveChanges';

export type Status = 'connecting' | 'live' | 'retry' | 'manual' | 'votes';
function watchTopic(section: Section | 'mine' | 'list'): RefreshTopic {
  if (section === 'memory' || section === 'polls') return section;
  return isEditor(section) || section === 'controls' ? 'access' : section;
}
export function useCabinetWatch(
  client: CabinetClient,
  view: CabinetWatch['view'],
  target: CabinetTarget | undefined,
  unavailable: (error: CabinetError) => void,
  section: Section | 'list' | 'mine',
) {
  const chatId = target?.chatId,
    generation = target?.generation;
  const topic = watchTopic(section);
  const scope = [view, chatId, generation, topic].join('/');
  const [result, set] = useState<{ scope: string; changes: Changes | null; status: Status }>();
  const deny = useEffectEvent(unavailable);
  useEffect(() => {
    const manual = topic === 'access' || topic === 'mine';
    let paused = document.hidden || !navigator.onLine;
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
    let fallback: ReturnType<typeof setTimeout> | undefined;
    function enableRead() {
      if (!ended && !paused && !changes) {
        changes = {};
        publish('retry');
      }
    }
    function startWatch() {
      watch().catch(() => {
        if (!ended) publish('retry');
      });
    }
    async function watch() {
      if (ended || paused || controller) return;
      if (!changes) fallback = setTimeout(enableRead, 1300);
      const flight = new AbortController();
      controller = flight;
      let wait = 100,
        expired = false;
      const deadline = setTimeout(() => {
        expired = true;
        flight.abort();
      }, 23_000);
      try {
        const result = await client.detail(
          {
            operation: 'watch',
            topic,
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
        publish(manual ? 'manual' : topic === 'polls' ? 'votes' : 'live');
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
          clearTimeout(fallback);
          if (!ended && !paused && (!manual || failures)) timer = setTimeout(startWatch, wait);
        }
      }
    }
    const pause = () => {
      paused = true;
      clearTimeout(fallback);
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
      cursor = undefined;
      if (!navigator.onLine && !document.hidden) publish('retry');
    };
    const resume = (event: Event) => {
      if (document.hidden || !navigator.onLine) return pause();
      if (!paused && !(event.type === 'online' && failures && !controller)) return;
      clearTimeout(timer);
      paused = false;
      startWatch();
    };
    window.addEventListener('pagehide', pause);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    if (paused) pause();
    else startWatch();
    return () => {
      ended = true;
      clearTimeout(fallback);
      clearTimeout(timer);
      controller?.abort();
      window.removeEventListener('pagehide', pause);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [client, view, chatId, generation, scope, topic]);
  return result?.scope === scope
    ? result
    : {
        changes: null,
        status:
          topic === 'mine' || topic === 'access' ? ('manual' as const) : ('connecting' as const),
      };
}
