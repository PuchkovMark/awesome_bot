// Сверка обязательна до активации импортированных маршрутов. Контрольная сумма
// охватывает позицию и все категории, включая квитанции исходящих сообщений.
export const gatewayDeliverySql = `
CREATE TABLE gateway_transfer (
  id INTEGER PRIMARY KEY CHECK(id=1), peer INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest)=64), verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1)),
  retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1))
) STRICT;
CREATE TABLE gateway_transfer_gaps (
  chat_id TEXT PRIMARY KEY, generation INTEGER NOT NULL
) STRICT;
`;

// В памяти только сигнал для пробуждения. Решения, сроки, номера и квитанции
// частей перечитываются из SQLite и при старте, и после паузы связи.
export function deliveryRetry(signal: AbortSignal, resume: () => void) {
  let timer: NodeJS.Timeout | undefined;
  let delay = 1000;
  function schedule() {
    if (signal.aborted || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!signal.aborted) {
        delay = Math.min(delay * 2, 30_000);
        try {
          resume();
        } catch {
          schedule();
        }
      }
    }, delay);
    timer.unref();
  }
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    delay = 1000;
  };
  signal.addEventListener('abort', clear, { once: true });
  return { schedule, clear };
}
