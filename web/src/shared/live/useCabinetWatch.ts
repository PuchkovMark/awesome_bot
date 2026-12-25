import { guardedTopic, type RefreshTopic } from '../../../../src/contracts/cabinet-refresh';
import { isEditor, type Section } from '../local-route';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import type { CabinetWatch } from '../../../../src/contracts/cabinet-live';
import { CabinetError, type CabinetClient } from '../api';

import type { Changes } from './LiveChanges';

export type Status = 'connecting' | 'live' | 'retry' | 'manual' | 'votes' | 'onDemand';
type Access = 'checking' | 'open' | 'paused' | 'failed' | 'denied' | 'schedule';
type State = {
  scope: string;
  client: CabinetClient;
  changes: Changes | null;
  status: Status;
  access: Access;
  guard: string | undefined;
};
function watchTopic(section: Section | 'mine' | 'list'): RefreshTopic {
  if (section === 'overview') return 'overview_reports';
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
  const guarded = guardedTopic(topic);
  const manual = topic === 'access' || topic === 'mine';
  const [attempt, retry] = useState(0);
  const identity = [view, chatId, generation].join('/');
  const scope = [identity, section, attempt].join('/');
  const [result, set] = useState<State>();
  const position = useRef<{ scope: string; element: Element | null; y: number } | null>(null);
  const deny = useEffectEvent(unavailable);
  useEffect(() => {
    let paused = document.hidden || !navigator.onLine;
    let ended = false,
      cursor: string | undefined,
      changes: Changes | null = null,
      failures = 0;
    let controller: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined,
      expiry: ReturnType<typeof setTimeout> | undefined;
    // За пределами видимой вкладки разрешение не продлевается.
    let session: string | undefined,
      expires = 0,
      revision = 0,
      unsupported = false;
    function publish(status: Status, access: Access = 'open') {
      if (ended) return;
      const next = { scope, client, changes, status, access, guard: session };
      set((previous) =>
        previous?.client === client &&
        previous.scope === scope &&
        previous.changes === next.changes &&
        previous.status === status &&
        previous.guard === session &&
        previous.access === access
          ? previous
          : next,
      );
    }
    function refreshOverview() {
      const stamp = 'manual/' + ++revision;
      changes = { messages: stamp, participants: stamp, reports: stamp, refreshOverview };
      publish('onDemand');
    }
    function enableRead() {
      if (ended || paused || changes) return;
      // Без подтверждения доступны только обычные запросы аналитики.
      if (topic === 'overview_reports') refreshOverview();
      else if (!guarded || topic === 'members') {
        changes = topic === 'members' ? { canManage: false } : {};
        publish('retry');
      }
    }
    function stop() {
      clearTimeout(timer);
      clearTimeout(fallback);
      clearTimeout(expiry);
      controller?.abort();
      controller = undefined;
    }
    function block(access: Access = 'failed') {
      stop();
      changes = null;
      publish('retry', access);
      ended = true;
    }
    // Срок отсчитывается с начала успешного запроса, включая время ответа.
    function limit(start: number) {
      clearTimeout(expiry);
      expires = start + 15000;
      expiry = setTimeout(() => block(), Math.max(0, expires - Date.now()));
    }
    function startWatch() {
      watch().catch(() => block());
    }
    async function watch() {
      if (ended || paused || unsupported || controller) return;
      const start = Date.now();
      if (guarded && !expires) limit(start);
      if (guarded && expires <= start) return block();
      if (!changes) fallback = setTimeout(enableRead, 1300);
      const flight = new AbortController();
      controller = flight;
      let wait = 100,
        expired = false;
      const deadline = setTimeout(() => {
        expired = true;
        flight.abort();
      }, 23000);
      try {
        const reply = await client.detail(
          {
            operation: 'watch',
            topic,
            view,
            ...(guarded && { guard: true }),
            ...(chatId !== undefined && generation !== undefined && { chatId, generation }),
            ...(!manual && cursor && { cursor }),
          },
          flight.signal,
        );
        if (ended || flight.signal.aborted) return;
        if (typeof reply.cursor !== 'string' || !reply.changes) throw new Error();
        if (guarded) {
          if (!reply.guard || Date.now() >= expires) return block();
          if (session && session !== reply.guard)
            throw new CabinetError('sign_in_required', 'Сессия изменилась.');
          if (topic === 'mine' && changes && reply.changes.settings !== changes.settings)
            return block('schedule');
          session = reply.guard;
          limit(start);
          if (manual) wait = Math.max(0, start + 10000 - Date.now());
        }
        if (reply.cursor !== cursor) changes = reply.changes;
        cursor = reply.cursor;
        failures = 0;
        publish(manual ? 'manual' : topic === 'polls' ? 'votes' : 'live');
      } catch (error) {
        if (ended || (flight.signal.aborted && !expired)) return;
        if (
          error instanceof CabinetError &&
          ['forbidden', 'stale_request', 'sign_in_required'].includes(error.reason)
        ) {
          block('denied');
          deny(error);
          return;
        }
        if (guarded) {
          if (topic !== 'members' || session) return block();
          clearTimeout(expiry);
          expires = 0;
        }
        enableRead();
        if (topic === 'overview_reports' && !cursor) {
          unsupported = error instanceof CabinetError && error.reason === 'invalid_request';
        } else publish('retry');
        wait = Math.min(1000 * 2 ** failures++, 10000);
      } finally {
        clearTimeout(deadline);
        if (controller === flight) {
          controller = undefined;
          clearTimeout(fallback);
          if (!ended && !paused && !unsupported) timer = setTimeout(startWatch, wait);
        }
      }
    }
    const pause = () => {
      if (ended) return;
      // При скрытии формы браузер сбрасывает фокус и сокращает высоту страницы.
      if (guarded && changes && !paused)
        position.current = { scope, element: document.activeElement, y: window.scrollY };
      paused = true;
      stop();
      cursor = undefined;
      expires = 0;
      if (topic === 'diagnostics') {
        // После возврата даже прежняя отметка требует свежего чтения с проверкой прав.
        changes = null;
        publish(navigator.onLine ? 'connecting' : 'retry');
      } else if (guarded) {
        if (!navigator.onLine && !document.hidden) publish('retry', 'failed');
        else publish('manual', changes ? 'paused' : 'checking');
      } else if (!navigator.onLine && !document.hidden) publish('retry');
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
      position.current = null;
      stop();
      window.removeEventListener('pagehide', pause);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [client, view, chatId, generation, scope, topic, manual, guarded]);
  const active = result?.scope === scope && result.client === client ? result : undefined;
  const status: Status = active?.status ?? (manual ? 'manual' : 'connecting');
  const access: Access = active?.access ?? (guarded && topic !== 'members' ? 'checking' : 'open');
  useLayoutEffect(() => {
    const saved = position.current;
    if (!saved || access === 'paused') return;
    position.current = null;
    if (access !== 'open' || saved.scope !== scope || document.activeElement !== document.body)
      return;
    if (saved.element instanceof HTMLElement && saved.element.isConnected)
      saved.element.focus({ preventScroll: true });
    if (saved.y) window.scrollTo(0, saved.y);
  }, [access, scope]);
  return {
    identity,
    guard: active?.guard,
    changes: active?.changes ?? null,
    status,
    access,
    retry: () => retry((n) => n + 1),
  };
}
