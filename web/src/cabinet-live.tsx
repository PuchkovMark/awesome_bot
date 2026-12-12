import Typography from '@mui/material/Typography';
import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CabinetTarget } from '../../src/contracts/cabinet-bot';
import type { CabinetLiveSnapshot, CabinetWatch } from '../../src/contracts/cabinet-live';
import { CabinetError, type CabinetClient } from './api';

type Changes = CabinetLiveSnapshot['changes'];
export const LiveChanges = createContext<Changes | null>({});
export function useLiveStamp(section: keyof Changes) {
  const changes = useContext(LiveChanges);
  return changes === null ? undefined : (changes[section] ?? '');
}
type Status = 'connecting' | 'live' | 'retry';
export function LiveStatus({ status }: { status: Status }) {
  return (
    <Typography component="span" variant="caption" color="text.secondary" className="live-status">
      <span aria-hidden="true" data-live={status === 'live'} />
      {status === 'live'
        ? 'Обновляется автоматически'
        : status === 'retry'
          ? 'Восстанавливаем связь…'
          : 'Подключаем обновления…'}
    </Typography>
  );
}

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
          if (!ended && (!flight.signal.aborted || expired))
            timer = setTimeout(() => void watch(), wait);
        }
      }
    }
    const resume = () => {
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
      if (!document.hidden && navigator.onLine) void watch();
      else publish('retry');
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    void watch();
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

interface LiveReadResult<T> {
  data?: T;
  error?: Error;
  // Пока загружаются строки, таблица использует сведения о периоде и общем числе участников.
  previous?: T | undefined;
}

// Один выполняющийся запрос на блок. Пока он идёт, любое число изменений запланирует одно повторное чтение.
export function useLiveRead<T>(
  identity: string | object,
  stamp: string | undefined,
  read: (background: boolean, signal: AbortSignal) => Promise<T>,
  scope: string | object = identity,
): LiveReadResult<T> | undefined {
  const load = useEffectEvent(read);
  const refresh = useRef<() => void>(undefined);
  const [result, set] = useState<
    LiveReadResult<T> & { identity: typeof identity; scope: typeof scope }
  >();
  useEffect(() => {
    let active = true,
      running = false,
      pending = false,
      loaded = false;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined,
      failed = false,
      backoff = 1000;
    const resume = () => {
      if (failed && !document.hidden && navigator.onLine) void drain();
    };
    async function drain() {
      clearTimeout(retry);
      pending = true;
      if (running) return;
      running = true;
      while (active && pending) {
        pending = false;
        try {
          const data = await load(loaded, controller.signal);
          if (active) {
            loaded = true;
            failed = false;
            backoff = 1000;
            set({ identity, scope, data });
          }
        } catch (reason) {
          if (active) {
            const error =
              reason instanceof Error ? reason : new Error('Данные бота временно недоступны');
            const denied =
              error instanceof CabinetError &&
              [
                'forbidden',
                'stale_request',
                'unauthorized',
                'sign_in_required',
                'denied',
                'signin',
                'reopen',
              ].includes(error.reason);
            set((previous) => {
              if (denied || previous?.scope !== scope) return { identity, scope, error };
              if (loaded) return { ...previous, identity, error };
              return { identity, scope, error, previous: previous.data ?? previous.previous };
            });
            failed = !denied;
            if (failed && !pending) {
              retry = setTimeout(resume, backoff);
              backoff = Math.min(backoff * 2, 10_000);
            }
          }
        }
      }
      running = false;
    }
    refresh.current = () => void drain();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      active = false;
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      refresh.current = undefined;
      controller.abort();
    };
  }, [identity, scope]);
  useEffect(() => {
    if (stamp !== undefined) refresh.current?.();
  }, [identity, scope, stamp]);
  if (result?.scope !== scope) return;
  if (result.identity === identity) return result;
  return { previous: result.data ?? result.previous };
}
