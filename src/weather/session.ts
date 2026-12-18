import { abortable } from '../web-search/public-resource';
import type { City } from './location';
import type { Forecast } from './forecast';
import { openMeteo } from './open-meteo';

type Read = ReturnType<typeof openMeteo>;
export type WeatherSession = ReturnType<ReturnType<typeof weatherService>>;
interface Pending {
  controller: AbortController;
  listeners: Set<() => boolean>;
  result: Promise<Forecast | undefined>;
}

// Запас для нескольких групп переменных на запрос. Пределы относятся к одному процессу.
function requestBudget() {
  const recent: number[] = [];
  return (now: number) => {
    while (recent.length && recent[0]! <= now - 86400000) recent.shift();
    if (
      recent.length >= 4000 ||
      (recent.at(-2000) ?? -Infinity) > now - 3600000 ||
      (recent.at(-250) ?? -Infinity) > now - 60000
    )
      return false;
    recent.push(now);
    return true;
  };
}

export function weatherService(read: Read = openMeteo(), now: () => number = Date.now) {
  const cache = new Map<string, Forecast>();
  const inFlight = new Map<string, Pending>();
  const permit = requestBudget();

  function start(place: City, key: string, listener: () => boolean) {
    if (inFlight.size >= 8 || !permit(now())) return;
    const listeners = new Set([listener]);
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && [...listeners].some((check) => check());
    const result = Promise.resolve()
      .then(async () => {
        if (!current()) return;
        const data = await read(place, controller.signal, current);
        if (!current() || !data || data.expires <= now()) return;
        if (cache.size >= 64) cache.delete(cache.keys().next().value!);
        cache.set(key, data);
        return data;
      })
      .catch(() => undefined)
      .finally(() => {
        if (inFlight.get(key)?.controller === controller) inFlight.delete(key);
      });
    const pending = { listeners, controller, result };
    inFlight.set(key, pending);
    return pending;
  }

  return (signal: AbortSignal, allowed: () => boolean) => {
    const failed = new Set<string>();
    return async (place: City) => {
      const current = () => !signal.aborted && allowed();
      if (!current()) return { kind: 'denied' } as const;
      const key = place.lat + ',' + place.lon;
      const cached = cache.get(key);
      if (cached && cached.expires > now()) return { kind: 'cached', data: cached } as const;
      cache.delete(key);
      if (failed.has(key)) return { kind: 'unavailable' } as const;
      const existing = inFlight.get(key);
      const pending = existing ?? start(place, key, current);
      if (!pending) return { kind: 'limit' } as const;
      pending.listeners.add(current);
      try {
        const data = await abortable(pending.result, signal).catch(() => undefined);
        if (!current()) return { kind: 'denied' } as const;
        if (!data || data.expires <= now()) {
          failed.add(key);
          return { kind: 'unavailable' } as const;
        }
        return { kind: existing ? ('shared' as const) : ('loaded' as const), data };
      } finally {
        pending.listeners.delete(current);
        if (!pending.listeners.size && inFlight.get(key) === pending) {
          inFlight.delete(key);
          pending.controller.abort();
        }
      }
    };
  };
}
