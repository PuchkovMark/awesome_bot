import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { CabinetError } from '../api';

interface LiveReadResult<T> {
  data?: T;
  error?: Error;
  refreshing?: boolean;
  // Пока загружаются строки, таблица использует сведения о периоде и общем числе участников.
  previous?: T | undefined;
}

// Один выполняющийся запрос на блок. Пока он идёт, любое число изменений запланирует одно повторное чтение.
export function useLiveRead<T>(
  identity: string | object,
  stamp: string | undefined,
  read: (background: boolean, signal: AbortSignal) => Promise<T>,
  scope: string | object = identity,
  automaticRetry = true,
  retryAttempt = 0,
): LiveReadResult<T> | undefined {
  const load = useEffectEvent(read);
  const refresh = useRef<(cause: 'change' | 'retry') => void>(undefined);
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
      if (failed && !running && !document.hidden && navigator.onLine) startDrain();
    };
    async function drain() {
      clearTimeout(retry);
      pending = true;
      if (running) return;
      running = true;
      while (active && pending) {
        pending = false;
        if (loaded)
          set((previous) =>
            previous?.identity === identity ? { ...previous, refreshing: true } : previous,
          );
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
              reason instanceof CabinetError
                ? reason
                : new Error('Данные бота временно недоступны');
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
              if (loaded) return { ...previous, identity, error, refreshing: false };
              return { identity, scope, error, previous: previous.data ?? previous.previous };
            });
            if (denied) {
              loaded = false;
              pending = false;
            }
            failed = automaticRetry && !denied;
            if (failed && !pending) {
              retry = setTimeout(resume, backoff);
              backoff = Math.min(backoff * 2, 10_000);
            }
          }
        }
      }
      running = false;
    }
    function startDrain() {
      drain().catch(() => {
        running = false;
        failed = true;
        if (active) set({ identity, scope, error: new Error('Данные бота временно недоступны') });
      });
    }
    refresh.current = (cause) => {
      if (cause === 'retry') {
        if (!loaded)
          set((previous) =>
            previous?.identity === identity && previous.error
              ? { identity, scope, previous: previous.previous }
              : previous,
          );
        // Уже выполняемое чтение отвечает на тот же вопрос. Новая отметка данных требует ещё одного.
        if (running) return;
      }
      startDrain();
    };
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
  }, [identity, scope, automaticRetry]);
  useEffect(() => {
    if (stamp !== undefined) refresh.current?.('change');
  }, [identity, scope, stamp]);
  useEffect(() => {
    if (retryAttempt) refresh.current?.('retry');
  }, [retryAttempt]);
  if (result?.scope !== scope) return;
  if (result.identity === identity) return result;
  return { previous: result.data ?? result.previous };
}
