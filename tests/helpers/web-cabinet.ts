import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWebConfig } from '../../src/config/application';
import { openWebAuthStore } from '../../src/storage/web-auth-store';
import { createWebServer } from '../../src/web/server';

export async function webFixture(
  options: Parameters<typeof createWebServer>[2] = {},
  clock = Date.now,
) {
  const dir = mkdtempSync(join(tmpdir(), 'awesome-web-test-'));
  const config = loadWebConfig({
    env: {
      BOT_OWNER_ID: 'vk:17',
      WEB_AUTH_DATABASE_PATH: join(dir, 'sessions.sqlite'),
      VK_MINI_APP_ID: '42',
      VK_MINI_APP_SECRET: 'test-only-secret',
      VK_ID_CLIENT_ID: '72',
    },
    readFile: () => '',
  });
  const store = await openWebAuthStore(config.authPath, clock);
  const server = createWebServer(config, store, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    store,
    config,
    base,
    dir,
    async close() {
      await new Promise<void>((done) => server.close(() => done()));
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
