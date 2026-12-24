import { copyFileSync } from 'node:fs';
import { beforeAll, onTestFinished } from 'vitest';
import { openMastra } from '../../src/app/mastra/runtime';
import { openStorage } from '../../src/storage/index';
import { fixture } from './application-response-fixture';
import { storageFixture } from './storage-fixture';

// Для серий с полным запуском приложения копируем только закрытую пустую
// базу. Журнал, очередь, подмены модели и часы у каждого запуска свои.
export function applicationSuite() {
  let empty: ReturnType<typeof storageFixture>;
  beforeAll(async () => {
    empty = storageFixture();
    try {
      const storage = await openStorage(empty.path);
      await storage.close();
      const [runtime] = await Promise.all([
        openMastra(),
        import('../../src/app/mastra/observations'),
      ]);
      await runtime.shutdown();
      return empty.cleanup;
    } catch (error) {
      empty.cleanup();
      throw error;
    }
  }, 20000);

  return async (options: Omit<NonNullable<Parameters<typeof fixture>[0]>, 'files'> = {}) => {
    const files = storageFixture();
    const ready = (async () => {
      copyFileSync(empty.path, files.path);
      const app = await fixture({ ...options, files });
      const close = app.close;
      let closing: ReturnType<typeof close> | undefined;
      app.close = (expected) => (closing ??= close(expected));
      return app;
    })();
    // При таймауте Vitest может закончить тест раньше его finally. До запуска
    // следующего сценария дожидаемся остановки и восстановления часов.
    onTestFinished(async () => {
      try {
        const app = await ready;
        await app.close();
      } finally {
        files.cleanup();
      }
    });
    return ready;
  };
}
