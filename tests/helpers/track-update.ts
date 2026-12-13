import { onTestFinished } from 'vitest';

/** В тесте можно продолжить приём входов до конца страницы. Отклонение видно тому же тесту. */
export function trackUpdate(result: unknown) {
  const settled = Promise.allSettled([result]);
  onTestFinished(async () => {
    const [outcome] = await settled;
    if (outcome.status === 'rejected') throw outcome.reason;
  });
}
