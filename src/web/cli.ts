import { cabinetBotClient } from './cabinet-bot';
import { resolve, sep } from 'node:path';
import { loadWebConfig } from '../config/application';
import { ConfigError } from '../config/errors';
import { createLogger, reportConfigError } from '../logger/index';
import { createWebServer } from './server';
import { openWebAuthStore } from '../storage/web-auth-store';
import { loadCabinetSite } from './site';

if (import.meta.main) {
  try {
    const config = loadWebConfig();
    const serveSite = process.argv[2] === '--serve-site';
    const sessionDirectory = process.env.CABINET_DATA_DIR;
    if (
      serveSite &&
      sessionDirectory &&
      !config.authPath.startsWith(resolve(sessionDirectory) + sep)
    ) {
      throw new ConfigError('invalid', ['WEB_AUTH_DATABASE_PATH']);
    }
    const site = serveSite ? loadCabinetSite('web/dist') : undefined;
    const store = await openWebAuthStore(config.authPath);
    const server = createWebServer(config, store, {
      logger: createLogger(),
      ...(process.env.BOT_CABINET_SOCKET && {
        cabinet: cabinetBotClient(process.env.BOT_CABINET_SOCKET),
      }),
      ...(site && { site }),
    });
    server.once('close', () => store.close());
    server.on('error', () => {
      server.close();
      process.stderr.write('Не удалось запустить API кабинета.\n');
      process.exitCode = 1;
    });
    const host = site ? '0.0.0.0' : '127.0.0.1';
    server.listen(5174, host, () => process.stdout.write(`Кабинет готов на ${host}:5174\n`));
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
  } catch (error) {
    if (error instanceof ConfigError) reportConfigError(error);
    else process.stderr.write('Не удалось открыть кабинет.\n');
    process.exitCode = 1;
  }
}
