import { abortable } from './public-resource';

// Общий остаток чтения страниц, Extract и исследования, в том числе у помощников.
// Пересекающиеся загрузки расходуют общее время один раз. Между ними
// не работает таймер, поэтому размышления модели остаток не меняют.
export function networkTime(parent: AbortSignal) {
  const exhausted = new AbortController();
  const signal = AbortSignal.any([parent, exhausted.signal]);
  let remainingMs = 28_000;
  let startedAt = 0;
  let pending = 0;
  let timer: NodeJS.Timeout | undefined;
  function expire() {
    exhausted.abort(new DOMException('Время сетевых операций исчерпано.', 'TimeoutError'));
  }
  function expired() {
    if (pending && performance.now() - startedAt >= remainingMs) expire();
    return exhausted.signal.aborted;
  }
  async function run<T>(deadline: AbortSignal, operation: () => Promise<T>) {
    if (expired()) signal.throwIfAborted();
    deadline.throwIfAborted();
    if (pending++ === 0) {
      startedAt = performance.now();
      timer = setTimeout(expire, Math.ceil(remainingMs));
    }
    try {
      return await abortable(operation(), deadline);
    } finally {
      if (--pending === 0) {
        clearTimeout(timer);
        remainingMs -= performance.now() - startedAt;
        if (remainingMs <= 0) expire();
      }
    }
  }
  return { signal, expired, run };
}
