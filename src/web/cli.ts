import { loadWebConfig } from '../config/application';
import { ConfigError } from '../config/errors';
import { createLogger, reportConfigError } from '../logger/index';
import { createWebServer } from './server';
import { openWebAuthStore } from '../storage/web-auth-store';

if (import.meta.main) {
  try {
    const config = loadWebConfig();
    const store = await openWebAuthStore(config.authPath);
    const server = createWebServer(config, store, { logger: createLogger() });
    server.once('close', () => store.close());
    server.on('error', () => {
      server.close();
      process.stderr.write('Не удалось запустить API кабинета.\n');
      process.exitCode = 1;
    });
    server.listen(5174, '127.0.0.1', () =>
      process.stdout.write('API кабинета готов на 127.0.0.1:5174\n'),
    );
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
  } catch (error) {
    if (error instanceof ConfigError) reportConfigError(error);
    else process.stderr.write('Не удалось открыть кабинет.\n');
    process.exitCode = 1;
  }
}
